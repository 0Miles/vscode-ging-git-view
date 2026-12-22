---
status: accepted
---

# 從 clone 安裝的副本從那個 clone 更新:跟 main 或跟 release tag,體驗同 electron-updater

開發者可以不用安裝包，改從本 repo 的 clone 建置並安裝桌面版(`scripts/desktop-install.js`,根目錄的 `bun run desktop:install` / `bun run desktop:update`),macOS、Windows、Linux 皆可。主要動機是 macOS:Release 的 DMG 是 ad-hoc 簽章、經瀏覽器下載而帶 quarantine,第一次開啟與每次更新後都要到「系統設定 › 隱私權與安全性」允許(ADR-0040「macOS 只通知」);在本機建置的 GING.app 沒有 quarantine,Gatekeeper 不攔。維護者 2026-12-21 要求這個安裝方式三個平台通用，並且能設定跟 main 的 commit 或跟 GitHub release,提供與 electron 自動更新相同的體驗。

## 決定

- **安裝。** 腳本在 clone 裡 `bun install --frozen-lockfile`、`esbuild.js --production`(都在 bun 上，ADR-0044),再以 electron-builder 的 API 建本機平台與 arch 的 `dir` target(設定照 `apps/desktop/electron-builder.yml`,fuses 與 mac 的 ad-hoc 簽章都和 release 一樣,ADR-0039)。產物先複製到安裝位置旁的 `.new`,齊了才把舊的移開、換上(macOS 用 `ditto` 保留 bundle 的 symlink 與簽章)。位置:macOS `/Applications/GING.app`(不可寫時 `~/Applications`);Windows `%LOCALAPPDATA%\Programs\GING-source`,以既有的 `userPath.ps1` 把 `resources\bin` 加進使用者 PATH,並建開始選單捷徑;Linux `~/.local/share/ging-source`,`~/.local/bin/ging` 連到 shim,加 `.desktop` 項目。`GING_INSTALL_DIR` 可改位置。不與安裝包的位置重疊(Windows / Linux),兩者可並存。
- **標記。** 建置時把 `gingSource`(clone 路徑、commit、建置用的 bun(`runtime`,取 PATH 上的路徑而非 Homebrew 這類會隨版本變動的實際路徑)、終端機的 PATH)寫進 app 的 package.json(`extraMetadata`)。app 由它認出自己是從 clone 安裝的(`apps/desktop/src/sourceUpdate.ts` 的 `readSourceBuild`),關於視窗的版本後面附上 commit。從桌面啟動的 app 沒有 shell 的 PATH,所以執行腳本時用記下的 bun,PATH 前面放 bun 的資料夾、GING 設定的 git 的資料夾、建置時的 PATH(給 git 用)。
- **更新來源是 clone 的 channel**,存在 clone 的 git config `ging.updateChannel`(未設定時為 `main`),以 `--channel main|release` 或 `git config` 改:`main` 是 origin 的 `main` 最新 commit(`git fetch origin main`;已安裝的 commit 是它的祖先且不同才算新，從本地領先的 commit 建的不算落後);`release` 是 origin 最新的 `vX.Y.Z` tag(`git ls-remote`,版本比 `app.getVersion()` 新才算)。目標 commit 沒有 `scripts/desktop-install.js` 的不算新版：那樣的版本無法再自己更新，也沒有腳本可以裝它。
- **體驗沿用 ADR-0040 的控制器。** `updateKind` 對打包且有 `gingSource` 的副本,在任何平台都回傳 `source`,不再看 Releases(否則 Release 的版本會把它換成另一種副本)。`createSourceUpdater` 實作 electron-updater 的 `Updater` 介面：檢查是腳本的 `check`(回一行 JSON);「下載」是 `prepare`:把 clone 移到 channel 的最新處(main 為 fast-forward,release 為 detach 到 tag),建置，記下產物(`apps/desktop/dist/source-update.json`);`quitAndInstall` 與結束時安裝都是以 detached 方式啟動 `apply`:等 GING 的 pid 結束，換掉安裝的副本、重新接上 `ging` 命令,Restart Now 時再啟動它。時機(一分鐘後、每 24 小時、不重疊)、Restart Now / Later、手動檢查的訊息、log 都與 Release 副本相同;選單檢查時說「正在從 clone 建置」(`desktop.update.building`)而非下載。`apply` 沒有終端機，寫 `apps/desktop/dist/source-update.log`。
- **clone 有未 commit 的變更時不更新。** `prepare` 會移動 clone,所以先檢查 `git status --porcelain --untracked-files=no`,有變更就失敗並說明;README 建議另用一個 clone 開發。
- **Linux 的 chrome-sandbox。** 在限制 unprivileged user namespace 的系統(Ubuntu 24.04 起),Electron 的 sandbox helper 要 setuid root。腳本只提示要執行的 `sudo` 指令，不自己提權;更新時若新舊 `chrome-sandbox` 內容相同，就把已 setuid 的舊檔移進新版，保留設定。

## 考慮過的其他做法

- **只做 macOS**:維護者裁決要三個平台通用。
- **只寫 README 指令,app 不知道自己來自 clone**:mac 的 `notify` 會叫使用者下載 DMG,換回要過 Gatekeeper 的副本;Windows 與 AppImage 會照 Release 更新，以安裝包的版本覆蓋它，或在 `dir` 建置上失敗。
- **在 app 裡用 TypeScript 做 git 檢查與建置**:建置本來就得在 clone 裡用 bun 跑，邏輯放在同一支腳本，終端機與 app 共用，不重複。
- **在獨立 worktree 建置，不動使用者的 checkout**:每個 worktree 都要一份 node_modules,而且仍要決定 worktree 跟哪個 ref;改為要求 clone 乾淨，簡單且可預期。
- **加一個 app 內的 channel 設定**:desktop 沒有 desktop 專屬設定的機制(ADR-0040),channel 又是 clone 的屬性，放 git config。

## 驗證

- vitest:`apps/desktop/tests/sourceUpdate.test.ts`(假腳本):標記的讀取、安裝位置、腳本的環境、check / prepare / apply 的參數、Restart Now 與 Later、沒建好時不安裝、失敗原因取自腳本。`apps/desktop/tests/updates.test.ts`:`updateKind` 的 `source`、選單檢查的「建置中」訊息。
- 在 macOS 上手動以本機 bare repo 當 origin 跑過 install、check、prepare、apply(含 release channel 與有未 commit 變更時拒絕)。Windows 與 Linux 的安裝路徑沒有在機器上跑過，也沒有 CI。
