---
status: accepted
---

# Windows 與 Linux 的 AppImage 從 GitHub Releases 自己更新;macOS 只通知新版,.deb 不更新

桌面版([#291](https://github.com/0Miles/vscode-ging-git-view/issues/291) 階段 E 的 E-d1,[#711](https://github.com/0Miles/vscode-ging-git-view/issues/711))用 `electron-updater` 讀本 repo 的 GitHub Releases,自己檢查、下載並安裝新版。只有 Windows 的 NSIS 安裝與 Linux 的 AppImage 這麼做;打包後的 macOS app 只檢查並告訴使用者有新版，由使用者自己下載 DMG;.deb、未打包的建置完全不檢查。平台範圍、Linux 走 AppImage、檢查時機與提示方式是維護者在 run1216 的裁決(記在 #291),其餘細節由 #711 決定。macOS 的通知是維護者 2026-12-21 加的(見「macOS 只通知」)。

## 決定

- **更新來源是本 repo 的 GitHub Releases。** `apps/desktop/electron-builder.yml` 的 `publish` 設為 GitHub provider(`0Miles/vscode-ging-git-view`)。electron-builder 依它把 `resources/app-update.yml` 寫進 app,並在安裝包旁邊寫出 update feed:Windows 是 `latest.yml`(加上安裝檔的 `.blockmap`,供差異下載),Linux 是 `latest-linux.yml`。`--publish never` 時也照寫;electron-builder 自己不上傳，由 `desktop-release.yml` 以 `gh release upload` 連同安裝包一起附到 release-please 建好的 Release 上，只用預設的 `GITHUB_TOKEN`,不加新的 secret。app 讀取時走 `github.com/<owner>/<repo>/releases/latest` 找最新的正式版 tag,再下載那個 tag 的 `latest*.yml`,不經 GitHub API、不需要 token。
- **哪些副本會更新(`apps/desktop/src/updates.ts` 的 `updateKind`)。** 打包後的 Windows(唯一建出的 Windows target 是 NSIS)用 `NsisUpdater`;打包後的 Linux 用 `AppImageUpdater`,條件是 `APPIMAGE` 與 `APPDIR` 都有值，且執行檔(`process.execPath`)在 `APPDIR` 底下。AppImage 的 runtime 把 image 掛載在 `APPDIR`、從那裡執行，並把 `APPIMAGE` 設成 image 檔的路徑;這兩個變數會傳給它啟動的所有程式，所以從另一個 AppImage app 的終端機啟動的 .deb GING(`ging` 命令保留終端機的環境)也帶著它們，指向那個 app 的 image。只看 `APPIMAGE` 的話,`AppImageUpdater` 會刪掉那個 image、換成 GING 的(#711 review 1 的 F1),所以還要確認執行檔是這個 image 自己的。打包後的 macOS 是 `notify`(見「macOS 只通知」),不建立 updater。其他情況也不建立 updater,`electron-updater` 連載入都不載入(main.ts 在第一次檢查時才 `import`),所以不連網;git 的 helper 啟動(ADR-0039)也不載入它。
- **Linux 新增 AppImage target,作為會自動更新的發佈形式。** .deb 照舊發佈、不自動更新。
- **檢查時機。** 第一個視窗出現後一分鐘檢查一次，之後執行中每 24 小時一次。同時最多一個檢查(下載也算在檢查裡);排定的檢查遇到還在跑的就跳過，選單的檢查則等那一次的結果。找到新版就在背景下載;下載好之後不再排定檢查，那一版在結束時安裝。
- **下載好時問「Restart Now / Later」**,用原生訊息框，經既有可注入的對話框 seam(有視窗時掛在視窗上，沒有時不掛)。Restart Now 是 `quitAndInstall(true, true)`:Windows 上安裝程式靜默執行(不再顯示安裝精靈),裝好後重新啟動 GING;AppImage 換掉自己的檔案後重新啟動。Later 交給 electron-updater 的 `autoInstallOnAppQuit`,GING 結束時安裝。
- **應用程式選單在 Windows / Linux 的 Help 選單多一項「Check for Updates...」**,macOS 則放在 app 選單的 About 下面(平台慣例)。它在不會更新的副本(.deb、未打包)上也在，按下時說明這份不會自動更新、去 Releases 頁面下載。手動檢查會說出結果：已是最新版、正在下載(下載好時再問要不要重新啟動)、或檢查失敗(附原因)。自動檢查失敗只寫 log。
- **audit**:每次檢查、找到什麼(已是最新、哪一版)、下載完成、安裝(現在重新啟動，或結束時)、失敗原因，都以 `update:` 開頭寫進 main log;electron-updater 自己的訊息以 `updater:` 開頭也寫進去。
- 新字串(`desktop.menu.checkForUpdates`、`desktop.update.*`)進 l10n bundle(en、zh-tw、zh-cn)。

## 完整性與簽章

- **安裝包沒有簽章**(#291 放棄了簽章與 notarization),所以 `publish` 不設 `publisherName`:`app-update.yml` 裡沒有它,`NsisUpdater` 就不驗 Authenticode 簽章。
- **下載的完整性靠 update feed 的 sha512 與 HTTPS。** electron-updater 下載後比對 `latest*.yml` 裡那個檔案的 sha512,不符就丟掉、不安裝;feed 與安裝檔都從 GitHub 以 HTTPS 下載。這代表能改本 repo Release 附件的人就能換掉更新內容 —— 與使用者自己從 Release 下載安裝包時相同的信任範圍。
- **`desktop-release.yml` 上傳前先檢查 feed**(`apps/desktop/smoke/updateFeed.js`):版本是這次建置的版本，列出的每個檔案都在旁邊、大小與 sha512 相符(Windows 另外要有 `.blockmap`)。不符時該平台不上傳，與 ADR-0039 的安裝包 smoke 一樣。PR 的 dry run 把 feed 與 AppImage 一起存成 artifact。

## macOS 只通知

- **為什麼不自己更新**:`electron-updater` 的 `MacUpdater` 靠 Squirrel.Mac,它要新版符合執行中 app 的 designated requirement;ad-hoc 簽章的 requirement 是 cdhash,每次建置都不同，所以一定驗不過。#291 放棄了 Developer ID 與 notarization,所以 macOS 不做 auto-update。VS Code 與 VSCodium 在 macOS 也是走 Developer ID + Squirrel.Mac,沒有不簽章的做法。
- **怎麼找新版**(`apps/desktop/src/macRelease.ts`):對 `releases/latest` 發 HEAD、不跟轉址，讀它轉去的 `releases/tag/<tag>`;tag 去掉 `v` 是版本(必須是 `X.Y.Z`)。再對那個 tag 的 `GING-<version>-<arch>.dmg`(`process.arch`,arm64 或 x64)發 HEAD,存在才算有新版 —— Release 建好後安裝包還在上傳、或 macOS 建置失敗沒上傳時，不會叫使用者去下載不存在的檔案。兩個請求都打 github.com,不經 GitHub API(未驗證時的額度以 IP 計)、不需要 token。走 Electron 的 `net`,與 electron-updater 一樣經系統 proxy;`net.fetch` 不給轉址目的地，所以轉址用 `net.request` 的 `redirect: "manual"` 讀。沒有 mac 用的 update feed,`desktop-release.yml` 不用改。
- **時機與 Windows / Linux 相同**(一分鐘後、每 24 小時、不重疊)。找到比 `app.getVersion()` 新的版本就跳訊息框，三個按鈕:**Download** 在瀏覽器開那個 DMG 的網址;**Skip This Version** 把版本記在 `HostStorage` 的 global tier(`desktopSkippedUpdate`),之後自動檢查不再提這一版(更新的版本照提);**Later** 這次執行中不再提，下次啟動再提。手動檢查不管有沒有略過都會提;手動檢查等到正在跑的自動檢查時，只跳一次訊息框。
- **下載的 DMG 經瀏覽器下載，會帶 quarantine**:新版第一次打開時，與第一次安裝一樣要到「系統設定 › 隱私權與安全性」允許，訊息框的說明有寫。GING 不自己下載、不替換 app、不碰 quarantine。

## 為什麼 .deb 不更新

- `DebUpdater` 安裝新版要 root,會跳出授權提示，無法在 CI 自動驗證;.deb 使用者照舊從 Release 下載。AppImage 只替換自己的檔案，不需要 root。

## 考慮過的其他做法

- **macOS 自己下載並替換 GING.app**(繞過 Squirrel.Mac):要自己處理 App Translocation、`/Applications` 的寫入權限與 quarantine,完整性只剩 HTTPS + sha512,又是一個只能在 CI 驗的安裝器。不做。
- **macOS 取得 Developer ID 並 notarize,改用 `MacUpdater`**:每年 US$99,CI 要加簽章與 notarize 的 secret、開 hardened runtime 與 entitlements、多建 zip target 與 `latest-mac.yml`;現有 ad-hoc 版無法自動升到第一個簽章版。#291 放棄了，維持現狀;日後做的話,`notify` 換成 `MacUpdater` 即可。

- **.deb 也自動更新**:要 root 授權提示，CI 驗不了(run1216 kickoff 的代答 2,維護者採 AppImage)。
- **只手動檢查 / 只在啟動時檢查**:使用者不會知道有新版，或長時間開著的 GING 一直停在舊版。採啟動後一次加每 24 小時(代答 3)。
- **加一個關掉更新的設定**:desktop 沒有 desktop 專屬設定的機制(設定 schema 由擴充的設定推導),#291 列為範圍外。
- **在產品裡留一個改 feed 位置的測試出口**:違反 ADR-0032。端到端驗證(E-d2,[#712](https://github.com/0Miles/vscode-ging-git-view/issues/712))改在建置時以 electron-builder 的命令列把舊版的 `publish` 換成 runner 本機的 generic server。

## 驗證

- vitest(`apps/desktop/tests/updates.test.ts`,假 updater 與假訊息框):啟用表、排程(一分鐘後一次、每 24 小時、不重疊、下載好後停止)、Restart Now / Later 各自的結果、自動與手動檢查失敗時的不同處置、main log 的紀錄;macOS 的 `notify`:排程、Download / Skip This Version / Later、沒有 DMG 時不提、手動與自動檢查重疊時只提一次、失敗。`apps/desktop/tests/macRelease.test.ts`(假網路):版本比較、從轉址讀 tag、DMG 依 arch、沒有 DMG、轉址異常。`apps/desktop/tests/appMenu.test.ts`:Check for Updates... 在 Windows / Linux 的 Help 選單、macOS 的 app 選單。
- `desktop-release.yml`:feed 檢查、上傳清單，與 ADR-0039 的安裝包 smoke 照舊。下載、安裝、重新啟動的端到端由 E-d2 驗證。
