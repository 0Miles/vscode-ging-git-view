---
status: accepted
---

# 會留下半套狀態的動作,失敗時依工作目錄的狀態判定,不解析 git 的輸出

一個動作如果可能停在一半——跑完了,卻留下衝突——它有沒有成功、停在哪裡,一律看**工作目錄的狀態**:執行前、後各讀一次 unmerged 路徑(`diff --name-only --diff-filter=U`,core 的 `unmergedFiles`),不讀 git 印了什麼。判定放在 core,在 host 端做;圖形與側檢視收到的是同一份結果,各自用同一組 l10n 字串回報。

今天的呼叫端是 stash 的 apply 與 pop(#337,`StashApplyFailure`):

- 執行前已經有 unmerged 路徑:拒絕,不跑 stash 指令。
- 執行後有 unmerged 路徑:有衝突,stash 仍保留,位置用它的 SHA 重新查出來。
- 執行後沒有、但指令失敗:沒有變更。

## 為什麼未來的讀者會困惑

- **git 明明說了發生什麼事,為什麼不讀?** 因為那是給人看的文字,不是介面:會隨版本、語系(`LANG`)、`advice.*` 設定改變,同一件事在 stdout 還是 stderr 也不固定。工作目錄的狀態是 git 自己之後也要讀的東西,穩定得多。
- **「結束碼不是 0」也不夠。** 有衝突的 `git stash apply` 以非零結束,但報告只寫在 stdout,simple-git 會把它當成功 resolve。#337 之前,圖形就因此把衝突的 apply 說成成功,一句話也沒有。所以就算指令「成功」,執行後也一樣要讀一次。
- **執行前的那次讀取,不是多餘的。** 工作目錄如果本來就有衝突(例如 merge 到一半),git 會拒絕 apply(`needs merge`),而那些衝突仍然留著;只看執行後,就會把它們誤報成這筆 stash 造成的。執行前讀一次,才分得出「本來就有」和「這次造成的」。
- **執行前的檢查只是縮小空窗,不是關閉。** 讀完到真正執行之間,工作目錄仍然可能改變;這和 #365 讓 apply 依 SHA 執行、保證套用內容是同一件事以外的另一個空窗。

## 考慮過但否決的方案

- **解析 git 的輸出(`CONFLICT (content)`、`needs merge`、`would be overwritten`)。** 理由見上。`formatGitError` 仍然會挑出 git 的一行附在訊息下面給人看,但不拿它做判斷。
- **只看結束碼。** 見上:有衝突的 apply 在 simple-git 眼裡是成功。
- **在 webview 裡判定。** webview 拿到的 `status` 已經被 `formatGitError` 縮成一行,也讀不到工作目錄;判定只能在 host 做,所以和既有的 response extras(`notFullyMerged`、`movedSelector`)一樣,以事實的形式跨過 bridge。

## 後果

- **有一種情況分不出來。** pop 的 apply 成功、drop 卻失敗時,工作目錄沒有 unmerged 路徑,會被說成「沒有變更」,其實已經套用了。要分辨就得讀 git 的輸出,這裡選擇不讀,並寫在 `StashApplyFailure` 的註解裡。
- **讀不到工作目錄時,沿用指令本身的結果。** 指令失敗就照 git 的錯誤回報,成功就算成功;不會在不知道的時候說「沒有變更」。執行後查 stash 位置失敗時,只把位置降成「已不在清單中」,衝突照樣回報。
- **之後的動作**——cherry-pick、revert、merge、rebase 這類會停在衝突上的——要回報衝突時,照這個做法:在 core 讀前後狀態,把結果當成事實送給兩邊,不在 webview 解析字串。今天它們靠的是 `operationState` 的衝突橫幅,還沒有改。

## 補記(2026-11-17,#410)

**第二個呼叫端:桌面版的 merge tool([conflictCommands.ts](../../packages/core/src/extension/conflictCommands.ts))。工具關掉之後,那個檔案還在不在 unmerged 路徑裡,就是「解決了沒有」。**

`git mergetool` 的結束碼與輸出都不可靠:工具的結束碼由 `mergetool.<名稱>.trustExitCode` 決定信不信,不信的時候 git 看檔案有沒有被改過,再問一句「Was the merge successful [y/n]?」;桌面版把 stdin 關掉,這句讀到 EOF 就當成「否」。結束碼為 0 也不保證那個檔案已經 stage,為非 0 也不代表什麼都沒動。所以照這份 ADR:事後讀 `unmergedFiles`,檔案不在裡面就是解決了(git 在工具成功時自己 `git add`),還在就說工具已結束但檔案仍有衝突(不說「關了」,理由見 ADR-0027 的同日補記)。執行前同樣讀一次:檔案本來就不在衝突中時不執行,說它沒有衝突要解決。

## 補記(2026-12-03,#507)

**第三個呼叫端:分支的 checkout、move(`branch -f`)與 delete([branch.ts](../../packages/core/src/backend/actions/branch.ts) 的 `worktreeHolding`)。git 拒絕之後讀一次 `git worktree list`,那個分支如果由另一個 worktree checkout,就回報 `BranchCheckedOutElsewhere { worktreePath }`,兩個 host 用同一個 l10n 字串指名那個 worktree;否則照舊顯示 git 的那一行。**

- **只在失敗之後讀,不在之前。** 成功的動作不多 spawn 任何 git;這裡沒有「本來就有、還是這次造成的」要分,不需要執行前那一次。
- **git 的措辭不能用。** 這句拒絕在 git 2.40 與 2.5x 之間就寫得不一樣,開發機與 CI 的版本也不同。測試因此只比對 worktree 的路徑與錯誤的類型,不比對 git 的輸出。
- **「這一個 worktree」用 HEAD 認,不用路徑。** 分支就是這裡 checkout 的那一個時不算「別的 worktree」;比路徑要先讓 git 與檔案系統的拼法一致(macOS 的 `/var` 與 `/private/var`、Windows 的短檔名),比 HEAD 不必。
- **讀不到 worktree 列表時,沿用指令本身的錯誤。**
- **批次動作在規劃時就排除這種分支**(`BatchSkipped.reason` 的 `checkedOutElsewhere`),依據是 branch facts 一起讀的同一份 worktree 列表;只有 head guard 擋下的動作(delete、fast-forward)會排除,push 與 copy name 不受影響。
- **`checkout -b <新分支> <遠端分支>` 不判定。** 它建立新分支,失敗只可能是名字已被占用;那個分支在哪個 worktree checkout 與失敗無關,所以照舊顯示 git 的那一行。`-B` 與 checkout 既有分支才判定。
- **清理對話框是另一個批次刪除來源(ADR-0017),同樣不提議別的 worktree checkout 中的分支**:候選的豁免和 checked-out 的那個一樣排除它們。
- **watcher 看 `.git/worktrees/<名稱>/HEAD` 與該目錄的出現、消失**:別的 worktree 切換分支或被移除時只寫那裡,不看就會讓 branch facts 留著已經不成立的「別的 worktree checkout 中」,批次動作照它誤跳過。

## 補記(2026-12-03,#510)

**第四個呼叫端:桌面版的移除 worktree([worktreeRemoval.ts](../../packages/core/src/extension/worktreeRemoval.ts))。`git worktree remove` 跑完之後,讀兩件事:`git worktree list` 還有沒有登記這個 worktree,以及它的資料夾還在不在。結果照「登記 × 資料夾」判定,不讀 git 的輸出,也不只看結束碼。**

- **不在 × 不在:成功,不另外說明。**
- **不在 × 還在:** git 已經放掉登記,卻刪不掉資料夾(Windows 上有程式的 cwd 在裡面時,exit 255、登記已消失)。說明資料夾無法刪除、可能有程式正在使用,並提供「在檔案總管中顯示」;拆掉的連結不重建——它們會留在一個已經不是 worktree 的資料夾裡。
- **還在 × 還在:失敗。** 用記下的目標重建拆掉的連結(有重建失敗的才逐條列出),被關掉的獨立分頁在背景重開;存放庫 Tab 不自動切回那個 worktree。
- **還在 × 不在:** 表格之外的情況,照失敗回報 git 的那一行,不重建連結(沒有資料夾可放),也不重開分頁(沒有東西可顯示)。
- **讀不到列表時,沿用指令本身的結果**,和本文一致。
- **什麼時候提議 `--force` 也看狀態,不看措辭。** 沒有連結時先不加 force;失敗之後,仍有登記、資料夾還在,而且 `git status`(git 自己判斷能不能移除時讀的同一件事；submodule 裡的變更也算，見 #783)不是空的,才問要不要 force。有連結時在拆連結之前就讀這一次,好讓使用者取消時連結和 worktree 都原封不動。這次讀取和 `git worktree remove` 都帶 `-c status.showUntrackedFiles=normal`(#782):使用者設成 `no` 時,git 不列出也不保護未追蹤的檔案,會不問就刪掉。
- **autostash 另外看，另外問(#779)。** rebase 或 merge 的 `--autostash` 把未提交的變更收在 worktree 自己的 git dir 裡(`rebase-merge/autostash`、`rebase-apply/autostash`、`MERGE_AUTOSTASH`),`git status` 看不到，git 也不會拒絕，移除後沒有任何 ref 指向它。所以跑 git 之前先看有沒有，有就要使用者明確同意才移除;`--force` 的同意不算。git dir 從存放庫的 `worktrees/*/gitdir` 找，不在 worktree 裡跑 git:資料夾不在時，git 照樣會刪掉它的 git dir。`MERGE_AUTOSTASH` 是 ref,用 `git --git-dir=<git dir> rev-parse` 讀，不看檔案：reftable 的存放庫沒有那個檔案。squash merge 停在衝突時沒有 `MERGE_HEAD`,只剩這個 ref,所以有沒有 autostash 不以找到操作為前提。
- **已初始化的 submodule 也另外看，另外問(#783)。** 這種 worktree 不加 `--force` 時，不管乾不乾淨 git 都拒絕；加了就連同 submodule 的 git dir(`.git/worktrees/<id>/modules/`)一起刪掉，只存在那裡、還沒 push 的 commit 也跟著消失，而 `git status` 看不出來。所以跑 git 之前先看有沒有(條件和 git 自己的一樣：git dir 裡有 `modules`,或 index 裡的 submodule 在資料夾裡有 `.git`),有就要使用者明確同意才加 `--force`。這個同意不包含未提交的變更：git 不會再替我們擋，所以加 `--force` 之前先讀一次變更，有就照樣另外問。變更逐層讀：worktree 和每個 submodule 各跑一次自己的 `git status --ignore-submodules=dirty`([worktreeChanges.ts](../../packages/core/src/backend/queries/worktreeChanges.ts))。在 worktree 跑一次 `--ignore-submodules=none` 不夠：它管不到 submodule 裡的 submodule(那一層設了 `ignore = all` 就看不到),也只說哪個 submodule 變了，不說裡面變了什麼，分不出是拆掉的連結還是使用者的變更。
- **git 跑之前,連結先拆掉,watcher 先停。** 指向資料夾的 junction / symlink 不跟著走、不限深度、不跳過 ignored 地掃出來,逐一拆掉連結本身;開著這個 worktree 的分頁先切回主 worktree 或關掉,graph instance 的 dispose 先停 watcher,其他部分丟出錯誤也不影響。
