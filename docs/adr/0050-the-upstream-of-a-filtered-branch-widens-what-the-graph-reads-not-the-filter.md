---
status: accepted
---

# 篩選 local branch 時帶出的 upstream 只擴大圖形的讀取範圍，不寫進 branch filter

只篩選一條 local branch 時，圖形跑的是 `git log <branch>`。它的 upstream 若有 local 還沒有的 commit(領先或已分岔),那些 commit 和 upstream 的標籤都不會出現。多人共用一條分支時，這正是 reset 或 force push 之前需要看到的狀態;兩邊同步或 upstream 落後時，標籤反而看得到。

設定 `show.upstreamOfFilteredBranches` 開啟時，圖形一併讀取篩選中每條 local branch 的 upstream。預設關閉，每個存放庫可在 Repository Settings 抽屜覆寫。

## 為什麼未來的讀者會困惑

圖形上看得到 `origin/feature`,篩選標示與側檢視的選取卻只有 `feature`,看起來像漏了同步。這是刻意的:選取集同時是批次動作的目標(ADR-0008),在桌面 host,選取就是 filter。把 upstream 寫進 filter,「刪除選取的 branch」就會連遠端分支一起刪，而使用者並沒有選它。VS Code host 則設定不了 TreeView 的多選(ADR-0018),filter 與反白會對不上。

所以展開只發生在組 `git log` 參數的地方([gitLogScope.ts](../../packages/core/src/backend/queries/gitLogScope.ts))。載入 commit、Find 的分支索引與定位 commit 的深度都經過它，三者讀的是同一段歷史;只在其中一處展開，另外兩處算出的位置就會和圖形對不上。

## 規則

- **只認 git 設定的 upstream。** 沒有設定就不顯示，不猜同名的 remote branch:兩者名稱可以不同，也可能有好幾個 remote。
- **upstream 已不存在時略過。** 遠端刪除分支並 prune 之後，設定還在而 ref 沒了;把它交給 `git log` 會整個失敗，圖形變成空白。判斷方式是列出現有的 ref 來比對，不用 `%(upstream:track)` 的 `[gone]`,因為後者會為每條分支計算領先與落後的數量。
- **upstream 是另一條 local branch 時略過。** 這個設定要回答的是遠端的狀態。
- **不蓋過使用者的隱藏。** 該 remote 被隱藏，或沒有顯示 remote branch 時，不帶出 upstream。
- **沒有篩選時不作用。** 那時圖形本來就讀取全部分支。

## 考慮過但否決的方案

**選取 local branch 時自動選取它的 remote branch。** 見上：批次動作會作用到使用者沒選的遠端分支。

**比對同名的 remote branch。** 不必讀設定，但名稱不同時會漏，有多個 remote 時會猜錯。

**預設開啟。** 更容易被發現，但現有使用者的篩選結果會無聲地變多。

## 後果

- 開啟且有篩選時，每次讀取多跑一次 `git for-each-ref`;關閉或沒有篩選時沒有額外成本。
- 看到的是上次 fetch 時的 upstream。這個設定不會觸發 fetch。
- 從 `origin/main` 開出、還沒以 `git push -u` 推送的分支，upstream 可能是 `origin/main`,帶出的就是它。這是 git 的設定，不另外修正。
