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
  - 等 app ready 之後，在 main process 裡跑 core 的同一份邏輯(`askpassHelper.ts` 的 `runAskpass`、`sequenceEditorHelper.ts` 的 `runSequenceEditor`;VS Code 跑的 `askpassMain` / `sequenceEditorMain` 只是把它們包成 Node 程式),以它們的 exit code `app.exit`。結束前先等 stdout 與 stderr 寫完(最多 1 秒),askpass 說明「為什麼沒有答案」的那一行(#529)才不會被丟掉。
  - **為什麼等 ready。** ready 之前 Electron 的 main loop 還沒開始跑:helper 留著沒做完的事(askpass 對 GING 發出的 request)要等 Chromium 啟動完才有進展，這段時間裡呼叫 `app.exit` 走的是 C runtime 的 `exit()`,不是 Electron 的關閉流程，而 Chromium 的 thread 已經起來了。#708 的 PR dry run(run 49731145058、49733340347)裡，裝好的 Windows 版直接當 askpass 啟動時以 0x80000003(breakpoint,Chromium 的 CHECK)結束、什麼都沒寫、也沒問到 askpass server;同一個執行檔當 sequence editor(沒有 staged todo,同步做完立刻結束)則 exit 0。等 ready 是這個差別所指的修法，是否就是原因要由下一次 dry run 確認;smoke 的 askpass probe 在失敗時另外用 Chromium 的 log(`--enable-logging=stderr`)再啟動一次，workflow 也在 Windows 失敗時印出 Windows Error Reporting 記下的例外與模組。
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

**實測(#708 的 PR dry run,`desktop-release.yml` run [49731145058](https://github.com/0Miles/vscode-ging-git-view/actions/runs/49731145058),head `c85624b`)。** 這次 dry run 的 Windows job 在之後的 askpass 步驟失敗(上一節「為什麼等 ready」),而且當時 helper 不等 ready 就跑;改成等 ready 之後的數字，要換成第一次三個 job 都通過 helper 步驟的 dry run。三個平台最慢的一次都在 1 秒以內，離 3 秒的門檻很遠，所以不改 trampoline。第一次啟動比後兩次慢(macOS 681 ms、Linux 985 ms),應是冷啟動(檔案還不在系統的快取裡);這只是推測，沒有另外驗證。

| 平台                    | 三次啟動(ms)  |
| ----------------------- | ------------- |
| windows-latest(x64)     | 113, 111, 98  |
| macos-latest(arm64)     | 681, 247, 193 |
| ubuntu-latest(x64,xvfb) | 985, 154, 160 |

**Dock 圖示 CI 看不到。** `app.dock.hide()` 在 app ready 之前呼叫;有沒有閃一下 Dock 圖示只能在一台有人看著的 Mac 上確認，是人的工作，結果補記在這裡。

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
