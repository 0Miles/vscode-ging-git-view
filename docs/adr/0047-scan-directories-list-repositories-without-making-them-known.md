---
status: accepted
---

# 掃描目錄找到的存放庫只列進最近變更，不加入已知存放庫

[#760](https://github.com/0Miles/vscode-ging-git-view/issues/760) 的最近變更清單原本只有最近使用清單上的存放庫：在 app 外 clone 的、還沒開過的都看不到。[#765](https://github.com/0Miles/vscode-ging-git-view/issues/765) 讓使用者在 Home 頁指定根目錄(如 `~/code`),底下的存放庫與它們的 worktree 也列進來。這種根目錄叫**掃描目錄**,只有桌面 host 有。

## 決定

- **掃描結果是獨立的來源。** 最近變更的存放庫 = 最近使用清單 ∪ 掃描結果，由 [recentChanges.ts](../../apps/desktop/src/recentChanges.ts) 合併，以 `identifyRepository` 的 `key`(common dir)認出同一個存放庫，最近使用清單的名稱與路徑優先;同一個 worktree 只列一次。
- **不加入已知存放庫。** 掃描不呼叫 `addRepo`,Open Recent 選單、最近使用清單與圖形的 per-repo 狀態都不受影響。從清單點開一個 worktree,走的是既有的開啟流程，那時存放庫才加入。
- **清單存在 `HostStorage` 的 global 層，結果只在記憶體。** [scanDirectories.ts](../../apps/desktop/src/scanDirectories.ts) 的 key 是 `desktopScanDirectories`,只存路徑。它不是設定:沒有設定頁的項目，在 Home 頁左欄增刪。每個目錄上次找到什麼只有一份快取，重啟後重掃。
- **用 core 的 `searchDirectoryForRepos`,深度固定為 2。** 不把已知存放庫交給它略過：最近使用清單最多 20 筆，已知但不在清單上的存放庫要靠掃描列出來。
- **掃描目錄在另一個存放庫的 working tree 裡時，只列它底下的存放庫。** 例如家目錄本身是放 dotfiles 的存放庫，使用者加入 `~/code`:外層那個不列。掃描目錄自己有 `.git` 時，它就是要列的存放庫。
- **讀取沒開過的存放庫時，不執行它設定的 `core.fsmonitor`。** 清單會對掃描到的每個 worktree 執行 `git status`,而解壓縮或複製來的資料夾可能帶著別人的 `.git/config`。
- **更新採混合做法：低頻率的淺層監看，加上顯示時掃描。** Home 頁顯示時重掃，30 秒內不重複，和活動時間共用同一個間隔;主區標題列的「重新掃描」不受這個間隔限制。app 執行期間的背景監看只看掃描目錄與它的直接子資料夾，不遞迴，由 [#766](https://github.com/0Miles/vscode-ging-git-view/issues/766) 實作。三者都經過 `check` / `rescan`,寫同一份快取。
- **讀不到的目錄只標示，不移除。** 目錄不存在、沒有權限或 5 秒內沒有回應，左欄標示「無法讀取」,它找到過的存放庫從清單消失，其他目錄照常掃描。沒有回應的那次讀取結束之前，不對同一個目錄開始第二次。

## 為什麼未來的讀者會困惑

- **同樣叫掃描，VS Code host 的工作區搜尋會加入已知存放庫，這裡不會。** 已知存放庫在 VS Code host 是存放庫選單的內容;在桌面 host 是「使用者開啟過的」,Open Recent 與最近使用清單由它而來。掃描 `~/code` 可能一次找到上百個從沒開過的存放庫，加進去這兩份清單就失去意義，移除掃描目錄時也分不出哪些該跟著移除。
- **移除掃描目錄後，有些存放庫還在清單上。** 它們也在最近使用清單上，或在另一個掃描目錄底下。
- **`repoSearchDepth` 仍不在桌面的設定裡。** 它決定的是工作區搜尋的深度;掃描目錄的深度是常數，要讓使用者調整時再另外決定。

## 考慮過但否決的方案

- **只做「導入 repo」(一次性手動加入)。** 看不到之後在 app 外 clone 的存放庫或新增的 worktree,而那正是最近變更清單要回答的;它也只是掃描目錄的子集：加一個掃描目錄、掃一次。
- **遞迴監看掃描目錄。** Linux 上每個目錄佔一個 inotify watch,`~/code` 底下的 `node_modules` 就能用完名額;網路磁碟上的監看不可靠。要知道的只是存放庫的出現與消失，淺層就夠。
- **只在顯示時掃描。** 沒開 Home 頁時找不到新的存放庫，打開時第一眼是舊結果。
- **只以 worktree 的路徑去重。** 同一個存放庫可能經由 symlink、或從它的 linked worktree 被找到，而且從不同的 worktree 問，git 列出的 worktree 不一定相同(`git init --separate-git-dir`);只比路徑會讓它的 worktree 分屬兩個名稱。
