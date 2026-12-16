---
status: accepted
---

# 宿主的 webview 入口在啟動圖形時，把自己的項目交給圖形的右鍵選單

_取代 ADR-0033 #509 補記中「宿主拿分支名稱去比對自己最後一次讀到的 branches,只接受列出來的」的那一部分(見本文最後一段):宿主對照的是讀到的全部分支，不只是樹上列出的，拒絕之前還會再讀一次。那條補記的其他部分仍然成立。_

圖形的分支與 commit 右鍵選單在兩個宿主共用的 `gitGraphView.ts` / `refContextMenu.ts` 裡。[#513](https://github.com/0Miles/vscode-ging-git-view/issues/513) 要在桌面版的這兩個選單各加一項 worktree 的入口 —— 分支的「Checkout in New Worktree…」(與 Branches 側檢視 #509 的同名項目一樣)、commit 的「從這個 commit 建立 Worktree…」—— 而 worktree 只有桌面版有(#503 的維護者決定)。ADR-0031 不允許共用程式碼用 runtime 的宿主旗標分辨自己在哪個宿主，所以要一個接縫：桌面入口把項目交進共用選單,VS Code 入口什麼都不交，它的選單一項不差。

**接縫是 `startGitGraphView(contributions)` 的參數 `GraphMenuContributions`**([gitGraphView.ts](../../packages/webview/src/gitGraphView.ts)):

- `branch(target)` 在分支選單打開時被問，回答要加的項目(可以沒有)。`target` 是 `GraphBranchMenuTarget`:canonical ref(`kind` 帶著的身分，遠端分支補回 `remotes/` 前綴，見 GLOSSARY.md 的「Ref 的兩種形」)、是不是遠端、是不是 HEAD、哪一個別的 worktree checkout 了它(#508 宿主讀到的)。符號性的 `<remote>/HEAD` 不是分支，不問。項目由 `menuFor` 的 `RefMenuContext.hostItems` 收下，放在 checkout 那一項的後面;HEAD 沒有 checkout,就放在最前面。
- `commit(hash)` 在 commit 選單打開時被問，`hash` 是完整的 hash;項目放在 Create Branch… 後面，與它同一組。
- 標題照圖形自己的項目一樣不經 escape 直接寫進選單，所以由寫它的人 escape。
- 參數只在啟動時給一次，整頁不變。VS Code 入口([main.ts](../../packages/webview/src/main.ts))照舊呼叫 `startGitGraphView()`,沒有參數就沒有項目:[graphMenusVscode.test.ts](../../packages/webview/tests/graphMenusVscode.test.ts) 把它在本地分支、HEAD、別的 worktree 的分支、遠端分支與 commit 上的選單寫成固定清單(#513 改動前錄下的)。[webviewEntries.test.ts](../../apps/vscode/tests/backend/webviewEntries.test.ts) 另外守住:做項目的模組與它們送給宿主的 command 名稱都不在 VS Code 的 bundle 裡，桌面的 bundle 裡找得到(對照組)。

**桌面的項目在 [graphWorktreeMenu.ts](../../packages/webview/src/desktop/graphWorktreeMenu.ts),由桌面入口在 `graph` 頁建起來交給圖形。**

- 分支的項目就是 Branches 側檢視的 `checkoutInNewWorktreeItem`,同一份停用判斷(HEAD、別的 worktree 已 checkout,後者在提示裡寫出路徑)、同一組字(`desktop.sideView.checkoutInNewWorktree*`),選了送同一個 `sideViewAddWorktree`。
- commit 的項目送 `sideViewAddWorktreeAtCommit`(完整 hash)。宿主只收 40 或 64 位小寫十六進位的 hash,再交給 core 的 `WorktreeCommands.addAtCommit`:問新分支的名字、起點(預設就是那個 commit,可以改)、資料夾，接著跑 #509 的 `git worktree add -b`,成功就把 Tab 切過去，與 Branches 側檢視的流程相同。
- 字與「這個 Tab 能不能加 worktree」跟著側檢視的 `sideViewState` 來(`SideViewStrings.createWorktreeFromCommit` 是新加的,l10n 鍵 `desktop.graph.createWorktreeFromCommit`)。state 還沒到時選單沒有這兩項，而不是出現沒有字的項目 —— 與 ADR-0031 #408 補記的檔案歷史項目同一個做法;standalone worktree Tab(#516)沒有 Worktrees 檢視，也沒有這兩項。(2026-12-11,#613 修訂：裁決 592-1 之後，standalone worktree Tab 有分支的「Checkout in New Worktree…」,新增的 worktree 開在新的 standalone worktree Tab;commit 的項目仍沒有。見 ADR-0033 的 #613 補記。)它們是桌面宿主自己的項目，不在 action catalogue 裡,`contextMenuActionsVisibility` 藏不掉(ADR-0033 補記)。

**宿主收 `sideViewAddWorktree` 的分支時，對照的是最近一次讀到的全部分支，不再只是側檢視樹上的葉子。** 側檢視的切換(Show Inactive / Show Merged)會把分支從樹上拿掉，圖形卻照樣畫得出它們;只對照樹，圖形選單點下去就會安靜地什麼都不做。現在的判斷是：分支在最近一次的 branch facts 裡、不是 HEAD、沒有被別的 worktree checkout —— 對樹上的葉子結論一樣，對被切換藏起來的分支也成立。

**不合這個判斷時，宿主先重讀一次分支(hard),再判斷一次，仍不合才拒絕。** 側檢視與圖形各讀各的分支：圖形工具列的 Refresh 只更新圖形，監看又可能漏掉變更(#514 的 linked worktree Tab、repoWatchPaths 的緩衝時段)。這時圖形選單上的分支可能比側檢視最近一次讀到的新，只對照舊的 branch facts,點下去同樣會安靜地什麼都不做。頁面不會送出停用的項目，所以被拒的請求本來就少，多讀一次的代價只落在這種時候。

## 考慮過但否決的方案

- **共用選單裡檢查 runtime 的宿主旗標。** ADR-0031 否決的就是這個：兩個分支都進同一個 bundle,VS Code 的 bundle 會帶著桌面的項目。
- **桌面另抄一份圖形選單。** 共用程式碼分叉，之後每改一次圖形的選單都要改兩份，而且兩份會慢慢不一樣。
- **照 `GraphInPage.addCdvFileMenuItems` / `offerHoldingWorktreeSwitch` 的做法，在圖形啟動之後才登記。** 那兩個是之後才長出來、隨狀態換掉的掛點;這兩項從頁面一開始就屬於桌面入口，啟動時交進去，型別上就看得出 VS Code 入口沒有交任何東西，也不會有「登記之前選單已經打開過」的時段。項目本身要等字到了才出現，這件事由桌面的模組自己判斷，不需要共用程式碼知道。
- **commit 的項目直接跳過起點的提問。** 右鍵的是哪個 commit 已經很清楚，但 #509 的新分支流程本來就問起點;沿用它，起點預設成那個 commit,使用者想從它的前一個或某個分支開也改得到，流程不必多一條。

## 後果

- **之後任何宿主專屬的圖形選單項目，都從 `GraphMenuContributions` 進來。** 要加新的選單種類(例如 tag),在型別上多一個欄位，並在 `gitGraphView.ts` 那個選單的建構處接上;共用程式碼仍然不 import `desktop/` 的任何東西。
- **VS Code 的選單由固定清單守住。** 動到圖形本身的選單時，graphMenusVscode.test.ts 的清單要跟著改 —— 這是刻意的：它要求每次改動都看得見 VS Code 那一側。

## 補記(2026-12-16,#411)

**`GraphMenuContributions` 多了 `conflictFile(filePath)`:圖形衝突橫幅上檔名的右鍵選單。** 橫幅本來沒有選單;這一欄回答的項目就是整個選單，回答空的(VS Code 入口沒有交這一欄)就不打開選單，右鍵什麼都不做。點檔名照舊送圖形的 `openMergeEditor`。

- 桌面的項目在 [conflictMenu.ts](../../packages/webview/src/desktop/conflictOpen/conflictMenu.ts):「以 merge editor 開啟」「以 merge tool 開啟」,選了送桌面自己的 `graphOpenConflict`(檔名與方式),graph instance 交給 opener 的 `openConflict`(ADR-0027 的同日補記)。字與 worktree 項目一樣跟著側檢視的 `sideViewState` 來(`SideViewStrings.openInMergeEditor` / `openInMergeTool`,l10n 鍵 `desktop.conflict.*`),state 還沒到時沒有選單。working tree 面板衝突列的選單用同一組項目，經 `GraphInPage.showContextMenu` 打開。
- VS Code 那一側由 [graphMenusVscode.test.ts](../../packages/webview/tests/graphMenusVscode.test.ts) 新增的一條守住：收到桌面側檢視的 state 之後，橫幅檔名右鍵仍不打開選單、不送任何東西，點下去仍送 `openMergeEditor`。[webviewEntries.test.ts](../../apps/vscode/tests/backend/webviewEntries.test.ts) 另外確認做選單的模組與 `graphOpenConflict` 都不在 VS Code 的 bundle 裡。
