---
status: accepted
---

# 安裝後的 GING 不能當 Node 跑,git 的 helper 改走 app 自己的 helper 模式

桌面版的安裝包([#291](https://github.com/0Miles/vscode-ging-git-view/issues/291) 階段 E)關掉 Electron 的兩個 fuse:`RunAsNode` 與 `EnableNodeCliInspectArguments`(維護者在 run1216 的裁決點決定,[#708](https://github.com/0Miles/vscode-ging-git-view/issues/708))。git 的 askpass 與 sequence editor helper 原本靠 `RunAsNode` 把 GING 的執行檔當 Node 跑,所以一起改成由 app 自己的 main process 執行。

## 決定

- **`apps/desktop/electron-builder.yml` 用 `electronFuses` 明寫 `runAsNode: false`、`enableNodeCliInspectArguments: false`**,不依賴 electron-builder 的預設;其他 fuse 維持 Electron 的預設。electron-builder 在簽章之前改 fuse,所以 macOS 的 ad-hoc 簽章仍然有效。
- **helper 的啟動方式由 host 決定(`packages/core/src/extension/helperLaunch.ts` 的 `HelperLaunch`)。**
  - VS Code(不給,預設 `runAsNode`):照舊帶 `ELECTRON_RUN_AS_NODE=1`,另外把下面兩個桌面版的變數設成空字串:VS Code 若是由桌面版的 git 啟動的(mergetool),會繼承桌面版的這兩個變數，不清掉的話 VS Code 的 helper 會被當成 Node 帶著 `--no-sandbox` 或 app 路徑啟動而失敗。
  - 桌面版(`app`):不帶 `ELECTRON_RUN_AS_NODE`。`askpass.sh` / `sequenceEditor.sh` 照舊以 `process.execPath` 加上 helper 的 bundle(`askpassMain.js`、`sequenceEditorMain.js`)與 git 的參數啟動，另外在前面放兩個選填的變數:`GING_HELPER_SWITCHES`(Electron 的 switch,以空白切開;目前只有 app 自己帶著的 `--no-sandbox`)與 `GING_HELPER_APP`(未打包時 `electron <app>` 的那個 app 路徑)。空值或沒設時什麼都不加，所以 VS Code 的呼叫與以前逐字相同。桌面版一律把兩者設成值(可能是空字串),GING 自己被啟動時環境裡若有同名變數，也不會傳到 helper。
- **桌面版的 main process 在做任何事之前先辨識 helper 呼叫([helperMode.ts](../../apps/desktop/src/helperMode.ts) 的 `startMainProcess`)。** 使用者的參數裡第一個不是 switch 的，正是 `helperDir`(main bundle 自己的資料夾)裡的 `askpassMain.js` 或 `sequenceEditorMain.js` 時(Windows 不分大小寫;`--repo` 後面的路徑不算),就是 helper 呼叫：
  - 不拿 single-instance lock(不是一次 launch,也不能交給正在跑的 GING),不建視窗、不開 log、不碰最近使用清單 —— main.ts 只有在 `first` 時才做這些。
  - macOS 先 `app.dock.hide()`,並 `disableHardwareAcceleration()`:helper 什麼都不畫。
  - 在 main process 裡跑 core 的同一份邏輯(`askpassHelper.ts`、`sequenceEditorHelper.ts` 的 `runSequenceEditor`;VS Code 跑的 `askpassMain` / `sequenceEditorMain` 只是把它們包成 Node 程式),以它們的 exit code `app.exit`。結束前先等 stdout 與 stderr 寫完(最多 1 秒),askpass 說明「為什麼沒有答案」的那一行(#529)才不會被丟掉。
  - **Windows 上 helper 在 main script 跑完之前就做完、結束。** sequence editor 本來就是同步的;askpass 在 Windows 上用 `runAskpassSync`:把 GING 的 named pipe 當檔案開，以阻塞的讀寫送一個 HTTP/1.0 request、讀到 pipe 關閉為止(`windowsPipeExchange`),不留任何要 event loop 收尾的事。macOS 與 Linux 的 askpass 照舊非同步(`runAskpass`,Unix socket 不能當檔案開)。依據是 #708 的 PR dry run 在 windows-latest 上的結果:run [49733340347](https://github.com/0Miles/vscode-ging-git-view/actions/runs/49733340347)(`5d86e1b`)裡，裝好的 GING.exe 當 sequence editor(同步做完，在 main script 裡就結束)三次都 exit 0,當 askpass(要等 named pipe 的回應，活過 main script)則以 0x80000003 結束、什麼都沒寫、也沒問到 askpass server;run [49760857919](https://github.com/0Miles/vscode-ging-git-view/actions/runs/49760857919)(`96382f3`)讓 helper 等 `app.whenReady()` 才跑，結果連 sequence editor 也以 0x80000003 結束，而 Windows Error Reporting 沒有記下事件。改成上面的做法之後,run [49767452065](https://github.com/0Miles/vscode-ging-git-view/actions/runs/49767452065)(`d995696`)與 [49770023500](https://github.com/0Miles/vscode-ging-git-view/actions/runs/49770023500)(`6354e60`)的 helper 啟動都 exit 0,49770023500 的 askpass clone 與 interactive rebase 也都通過(三個 job 都綠)。
  - **那個 0x80000003 不是安裝包的問題，也不代表裝好的 app 起不來。** run 49767452065 的 smoke 以 `installedApp.js starts` 一般啟動裝好的 app 四次(純啟動、`--disable-gpu-sandbox`、`--no-sandbox`、`--disable-gpu`,都帶 `--enable-logging=stderr --v=1`),全都以 0x80000003 結束。run 49770023500 的「Probe how GING starts (Windows)」step 把它拆開:`win-unpacked` 裡沒有安裝後少掉、也沒有內容不同的檔案;裝好的 GING.exe、electron-builder 的 `win-unpacked/GING.exe`、原版 Electron 45.3.1 的 `electron.exe` 跑 app 資料夾，三者的四種啟動全都以 2147483651(0x80000003)結束，各只寫出兩行 `VERBOSE1` log;在 `cdb` 底下，三者都停在同一個 `int 3`(`electron!uv_prepare_start+0x675`;只有 export symbols,堆疊上的函式名不可靠)。同一個 job 裡,Playwright 啟動裝好的 app 的「可檢查副本」(只多開 `EnableNodeCliInspectArguments`)跑 `askpass.spec.ts` 與 `interactiveRebase.spec.ts`,兩條都通過。原版 Electron 也一樣當掉、Playwright 啟動的副本正常，所以問題在 smoke 啟動它的方式，不在安裝包。與 Playwright 的啟動相比,`installedApp.js` 的 `watchStart` 用 `isolatedEnv`(`HOME` / `USERPROFILE` 指向空的暫存資料夾)、stdin 不接、stdout 與 stderr 接 pipe,也不帶 Playwright 加的 `--inspect` 等參數;是哪一項不同造成的，這幾次 dry run 分不出來。smoke 的 helper 斷言也以同一個 `isolatedEnv` 啟動 helper,所以「活過 main script 就當掉」只在這種啟動方式下確認過，沒有在一般環境下重測;helper 在 Windows 上照舊在 main script 裡結束，這是 CI 上驗過能過的做法。
  - **`askpass.sh` 交給 git 的只有答案檔。** 執行檔自己印到 stdout 的東西改送 stderr:git 只取 askpass 輸出的第一行，前面多一行空白就等於回答空字串。run 49767452065 的 Windows clone 正是這樣失敗：伺服器被問了 username 與 password 也都回答了，但 git 的 password 提示裡沒有 `alice@`(Linux 有),也就是 git 拿到的 username 是空的;smoke 的 probe 把 stdout 與 stderr 合併後 trim,看不出開頭有沒有空白行。run 49770023500 證實了這一點：裝好的執行檔當 askpass 時自己在 stdout 印出 `\r\n`,改送 stderr 之後 `askpass.sh` 的 stdout 只剩 `alice\n`,git 的 password 提示帶著 `alice@`,clone 通過。probe 分開、原樣記下 stdout 與 stderr;clone 失敗時會再以 `sh -x` 包住裝好的 `askpass.sh` clone 一次，用 `od -c` 印出 git 實際讀到的位元組(`askpass traced clone` 那一行)。
- **未打包的建置走同一條路。** `electron <switches> <app> askpassMain.js <prompt>`:`GING_HELPER_APP` 讓 Electron 跑的仍是 app 的 main,`desktop-e2e`(未打包、fuse 全開)因此驗的也是 helper 模式，而不是 `RunAsNode`。
- **app 帶著 `--no-sandbox` 時 helper 也帶。** Linux 上 Chromium 的 sandbox 在 main process 的 JS 跑之前就要起來;app 自己是在沒有 sandbox 的情況下跑的(Playwright 在 Linux 上一律加 `--no-sandbox`,而 CI 的「可檢查副本」複製出來後 `chrome-sandbox` 不再是 setuid),由它啟動的 helper 也拿不到。照抄 app 自己的選擇，不替 helper 另做決定。

## 理由

- **安裝後的 GING 不能被當成 Node 執行。** `RunAsNode` 開著時，任何人都能用 `ELECTRON_RUN_AS_NODE=1 GING script.js` 拿 GING 的身分跑任意程式;macOS 上它借得到使用者授予 GING 的權限(檔案存取等)。
- **也不能用 `--inspect` 注入程式碼。** `EnableNodeCliInspectArguments` 開著時，帶 `--inspect` 啟動 GING 就能連進 main process 執行任意程式碼(`SIGUSR1` 也會打開 inspector)。
- 兩者都是 Electron 的安全建議要關的 fuse;GING 目前沒有 Developer ID 也沒有 notarize(electron-builder.yml),少一個能被借用的入口比較重要。

## 代價

- **每次 git 問帳密或跑 interactive rebase,都會啟動一次完整的 Electron main process**,不是一個輕量的 Node。啟動時間要量(下一節),macOS 不能出現 Dock 圖示。
- **Playwright 不能直接驅動安裝後的 app。** `_electron` 靠 `--inspect` 連進 main process。對安裝包跑 GUI 的 E2E 時，用 CI 另外做的「可檢查副本」(下一節),之後的 E-c([#710](https://github.com/0Miles/vscode-ging-git-view/issues/710))、E-d1([#711](https://github.com/0Miles/vscode-ging-git-view/issues/711))、E-d2([#712](https://github.com/0Miles/vscode-ging-git-view/issues/712))也一樣。
- `process.fork` 在 main process 裡不能用(它靠 `ELECTRON_RUN_AS_NODE`);GING 沒有用到。要另起 Node 行程時用 Electron 的 utility process。

## helper 啟動時間

**門檻:任何一個 CI 平台上超過 3 秒，或 macOS 出現 Dock 圖示，就改用獨立的原生 trampoline**(比照 GitHub Desktop 的 askpass trampoline:一個很小的原生執行檔，把 git 的提示轉給 GING 的 IPC server),並在本篇補記。

**量法。** `apps/desktop/smoke/installedApp.js helpers` 對裝好的執行檔啟動三次 sequence editor helper(沒有 staged todo,什麼都不改、exit 0),從 spawn 到結束各計一次，寫在 `desktop-release.yml` 的「Run git's helpers through the installed app」step 的 log 裡:`helper start-up (ms, <platform> <arch>): a, b, c`。最慢的一次超過 3 秒時，那一步打一個 `::warning::`,不讓 step 失敗(慢的 runner 不該擋住一次 release;要不要換 trampoline 是決定，不是 smoke 的結論)。Linux 在 `xvfb-run` 底下量:Electron 在 Linux 上沒有 display 就起不來，使用者的 git 由 GING 啟動，本來就帶著 GING 的 display。

**實測(#708 的 PR dry run,`desktop-release.yml` run [49770023500](https://github.com/0Miles/vscode-ging-git-view/actions/runs/49770023500),head `6354e60`,三個 job 都通過)。** 量的 sequence editor 啟動走的是 helper 現在的路(同步做完、在 main script 裡結束)。這次 dry run 跑在 `6354e60`;之後 #708 的 commit 只改文件，加上 rebase 到新的 main,helper 的程式(`apps/desktop/src`、`apps/desktop/smoke`、`packages/core/src/extension`、`desktop-release.yml`)與 `6354e60` 相同。最慢的一次是 ubuntu 的第一次啟動,1884 ms(之後兩次 133、147 ms),三個平台都在 3 秒的門檻以內，所以不改 trampoline。

| 平台                    | 三次啟動(ms)   |
| ----------------------- | -------------- |
| windows-latest(x64)     | 131, 119, 116  |
| macos-latest(arm64)     | 317, 240, 138  |
| ubuntu-latest(x64,xvfb) | 1884, 133, 147 |

**Dock 圖示 CI 看不到。** `app.dock.hide()` 在 app ready 之前呼叫;有沒有閃一下 Dock 圖示只能在一台有人看著的 Mac 上確認。維護者指示不做人工驗證(#708 的 2026-12-16 留言),這一項放棄;替代的證據是 `apps/desktop/tests/helperMode.test.ts` 斷言 helper 模式在 app ready 之前就 `dock.hide()`、不拿 lock、不建視窗。之後若實際看到 Dock 圖示，依上面的門檻改用原生 trampoline。

## 驗證:安裝包 smoke

`desktop-release.yml` 在每個平台建出安裝包之後(release 與 PR dry run 都跑),照使用者的方式安裝:Windows 以 NSIS 靜默安裝(`/S /currentuser /D=<暫存目錄>`)、Linux 以 `apt-get install ./ging_*.deb`(裝到 `/opt/GING`)、macOS 掛載 runner 自己架構的 DMG,把 `GING.app` 用 `ditto` 複製出來。之後依序:

1. **fuse 斷言**:`installedApp.js fuses` 用 `@electron/fuses` 讀裝好的執行檔(macOS 讀的是 `Electron Framework`),`RunAsNode` 與 `EnableNodeCliInspectArguments` 都要是 `DISABLE`。
2. **helper 斷言(不經 Playwright)**:`installedApp.js helpers` 自己開一個 askpass 的 IPC 端(core 的協定：收 `{ request, host }`、回 JSON 字串),username 回 `alice`、password 回 `s3cret`;以裝好的 `askpass.sh` 當 `GIT_ASKPASS`、裝好的執行檔當 `NEO_GIT_GRAPH_ASKPASS_NODE`,對一個「帳密對了才交給 `git http-backend`」的本機 server clone,clone 要成功、server 要收到那組帳密。再以裝好的 `sequenceEditor.sh` 當 `GIT_SEQUENCE_EDITOR` 跑 `git rebase -i`,事先寫好的 todo(丟掉一個 commit、對調兩個)要成為結果，staged todo 要被拿走。git 的設定全部隔離(`GIT_CONFIG_NOSYSTEM`、空的全域設定),沒有 credential helper 能代答。log 印出用的是安裝位置的執行檔與 helper 資料夾。
3. **GUI 斷言**:`installedApp.js inspectable` 把裝好的 app 整個複製一份，用 `@electron/fuses` 只打開 `EnableNodeCliInspectArguments`,`RunAsNode` 維持關閉;macOS 再 `codesign --force --deep --sign -` 重新 ad-hoc 簽章(改過 fuse 的 framework 簽章不再相符,Apple silicon 不跑)。Playwright 以 `GING_E2E_APP=<副本的執行檔>` 對這份「可檢查副本」跑 `askpass.spec.ts` 與 `interactiveRebase.spec.ts`(`apps/desktop/e2e/launch.ts` 的打包模式：不帶 app 目錄、不帶 `-r`,原因寫在 launcher)。副本只在 CI 產生，不上傳。
4. **任一步失敗，該平台的 `gh release upload` 不執行**:upload 的條件是 `success() && inputs.tag != ''`,排在所有 smoke step 之後。失敗時 Playwright 的結果另外存成 artifact。

PR dry run 的觸發路徑包含 helper 的來源(`helperLaunch.ts`、askpass / sequence editor 的 manager、main 與 script)、桌面 main process 的辨識(`helperMode.ts`、`launchArgs.ts`、`main.ts`)、`smoke/`,以及這兩條 spec 用到的 e2e 檔案，改到它們的 PR 都會重跑安裝包 smoke。

## 考慮過的其他做法

- **保留兩個 fuse 開著並寫明風險**(run1216 kickoff 的代答):維護者否決，理由見上。
- **一開始就做原生 trampoline**:每個平台的 CI 都要原生工具鏈，多一份要維護的原生程式碼;留作啟動時間或 Dock 圖示不合格時的退路。
- **另外打包一份 Node runtime 給 helper 用**:安裝包變大，多一份要跟著安全更新的 runtime。

## 補記(2026-12-16,#712):自動更新的端到端也用可檢查副本

`.github/workflows/desktop-update-e2e.yml` 在 Windows(NSIS)與 Linux(AppImage)各建 0.0.1 與 0.0.2,安裝 0.0.1,由 Playwright 驅動它的可檢查副本跑 `apps/desktop/e2e/autoUpdate.spec.ts`。副本不在安裝位置，更新仍落在安裝位置:

- **Windows**:副本是安裝資料夾的複製。0.0.1 下載的 NSIS 安裝檔以 `--updated` 執行時，照 registry 記下的安裝位置更新，與誰啟動它無關;斷言讀的是那個安裝的解除安裝 entry 的 `DisplayVersion` 與安裝位置的 `GING.exe` 版本。
- **Linux**:副本是 AppImage 內容(`--appimage-extract`)的複製,E2E 啟動它時把 `APPIMAGE` 設成安裝的 AppImage 路徑、`APPDIR` 設成副本的資料夾(以執行檔的實際路徑拼寫，與 Linux 上 `process.execPath` 讀 `/proc/self/exe` 的結果一致),等同 AppImage runtime 對 image 與掛載點會設的值;ADR-0040 的 `updateKind` 只在執行檔位於 `APPDIR` 內時啟用 updater。electron-updater 換掉的是 `APPIMAGE` 那個檔案。更新後的 AppImage 由 updater 直接啟動，帶著 `APPIMAGE_EXTRACT_AND_RUN=1`,runner 不需要 FUSE。

兩版的 feed 都在建置時指向 `127.0.0.1` 的 generic server(`apps/desktop/smoke/localFeedConfig.js`),產品本身沒有改 feed 的出口(ADR-0032)。ADR-0040 說的「建置時以命令列換掉 `publish`」,做法是命令列的 `--config` 指向這份檔案，而不用 `-c.publish.*`:那些值會併進 `electron-builder.yml` 裡 GitHub provider 的 `owner` / `repo`,generic provider 不接受。
