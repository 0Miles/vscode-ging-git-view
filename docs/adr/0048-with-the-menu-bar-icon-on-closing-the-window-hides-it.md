---
status: accepted
---

# 選單列圖示開著時，關主視窗只是把它藏起來;這個設定存在 `storage.global`,不進 schema

[#751](https://github.com/0Miles/vscode-ging-git-view/issues/751) 要讓 GING 常駐在 macOS 的選單列：點選單列圖示(GLOSSARY.md)就看到最近變更的 worktree,點一下開啟。原本關掉主視窗 app 就結束，圖示跟著消失，常駐就沒有意義。[#752](https://github.com/0Miles/vscode-ging-git-view/issues/752) 先讓主視窗可以藏起來，[#753](https://github.com/0Miles/vscode-ging-git-view/issues/753) 加上圖示與它的設定。

## 決定

- **圖示開著時，關主視窗 = 隱藏。** 紅燈與 Cmd+W 都是。Tab、clone 與正在跑的 git 都留著。結束要用 Cmd+Q、應用程式選單或圖示選單的 Quit。判斷在 [mainWindowHiding.ts](../../apps/desktop/src/mainWindowHiding.ts) 的 `closeAction`。
- **不在 Dock 上顯示 GING 時，圖示一定開著**,不論使用者對圖示的選擇，見 ADR-0049。
- **圖示關著時，行為不變：關視窗就結束。** 圖示預設關閉，沒開過它的人感覺不到差別，Windows 與 Linux 也不受影響。
- **在視窗藏著時關掉圖示，視窗會先顯示回來。** 藏起來的前提是有圖示能叫回它。(2026-12-31:設定頁改為 Tab,見 ADR-0036 的補記;原本「設定視窗仍留在前面」不再適用。)
- **視窗藏著時有事要問，先把它顯示出來。** 系統 dialog 與 Tab 頁面內的提問(git 的帳密、ssh 的確認)都是，否則沒人看得到，發問的 git 會一直等。只有使用者自己做的操作會問;自動 fetch 誰也不問，不會把視窗叫出來。提問的 Tab 不在前景時，照舊由分頁列標示。
- **設定存在 `HostStorage` 的 global 層。** key 是 `desktopMenuBarIcon`,讀寫在 [menuBarIcon.ts](../../apps/desktop/src/menuBarIcon.ts),做法同主題選擇(`themeChoice.ts`)。桌面的設定 schema 由 VS Code 擴充的 manifest 推導(`deriveSchema.ts`),放進去就得在擴充裡宣告一個它沒有的功能。設定頁把它和主題一樣畫在 schema 的項目之前，只在 macOS 上出現。
- **選單顯示的是 Home 頁那一份最近變更清單的前 8 筆。** 資料與順序都來自 [recentChanges.ts](../../apps/desktop/src/recentChanges.ts),不另算。開啟也走同一條路：已開在 Tab 就聚焦它，前景是空的新分頁就用它，否則開新 Tab。(2026-12-31:清單仍是同一份，開啟的方式不再相同:linked worktree 開成獨立 worktree Tab,見 ADR-0034 的補記。)
- **選單在點開時才用快取組出來，同時觸發一次重算。** 重算沿用 30 秒內不重複的節流，結果下次點開才看得到。圖示放上去時先算一次，第一次點開多半就有清單。
- **選單是與平台無關的 template**([trayMenu.ts](../../apps/desktop/src/trayMenu.ts)),只有放圖示的地方限定 macOS。之後要給 Windows 或 Linux 加圖示時可以沿用。

## 為什麼未來的讀者會困惑

- **在 `settings.json` 裡找不到這個設定。** 它和主題一樣是桌面版自己的，不在 schema 裡。
- **沒有用 `tray.setContextMenu`。** 那要預先組好選單，清單一變就得重組;點開時才組，看到的就是當下的快取。
- **選單開著時清單不會更新。** 重算要跑 git,選單不等它。
- **圖示的動作先呼叫 `app.focus({ steal: true })`。** 點選單列圖示不會讓 GING 變成使用中的 app,只顯示視窗的話，它可能留在別的 app 後面。

## 考慮過但否決的方案

- **一律隱藏，不看圖示。** 這是許多 macOS app 的做法，但會改變所有人現在的習慣，而且沒有圖示時只剩 Dock 能叫回視窗。
- **圖示預設開啟。** 會讓沒要求的人關掉視窗後 app 仍在執行。
- **把設定加進 schema,在擴充那邊標示不適用。** VS Code 的設定頁仍會列出它。
