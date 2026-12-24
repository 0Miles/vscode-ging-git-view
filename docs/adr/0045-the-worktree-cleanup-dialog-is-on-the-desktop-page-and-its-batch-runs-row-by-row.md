---
status: accepted
---

# Worktree 清理對話框在桌面頁面上，不在圖形裡;批次移除逐筆執行，每一列各自依 ADR-0030 判斷

桌面版的 Worktrees 側檢視有「清理 Worktree…」([#759](https://github.com/0Miles/vscode-ging-git-view/issues/759)):列出 worktree cleanup candidate(GLOSSARY.md)、讓使用者逐列勾選、移除勾選的、最後逐列說明結果。它和分支清理(ADR-0017)長得像，但住在別的地方，執行方式也不同。

- **對話框是桌面頁面自己的。** [worktreeCleanupDialog.ts](../../packages/webview/src/desktop/worktreeCleanup/worktreeCleanupDialog.ts) 是 `<html>` 底下的 modal `<dialog>`,做法與 host prompt overlay 相同。勾選的規則(三態全選、清單換掉後保留使用者的勾選)與分支清理共用 [checkedRows.ts](../../packages/webview/src/checkedRows.ts),以列的 key 為單位。
- **對話框的內容屬於 Tab,由 main process 保存。** 移除目前的 worktree 時，Tab 先切回主 worktree,頁面與 graph instance 整個換掉(ADR-0034)。[worktreeCleanupTab.ts](../../apps/desktop/src/worktreeCleanupTab.ts) 每個 Tab 一份，每次把整個畫面送給 Tab 當下的頁面;頁面只保存勾選。還在勾選時頁面換掉，對話框就作廢;批次開始之後才會跟著 Tab 走。
- **批次一次移除一個，每一列各自判斷。** 每一列移除前重新列一次 worktree,移除後依 ADR-0030 看 worktree 的狀態，不看 git 的輸出。一列失敗不影響下一列;取消是「目前這一列做完就停」。結果有五種：已移除、資料夾殘留、失敗、略過、未執行。
- **這個對話框就是唯一的確認**(ADR-0017)。會遺失未提交變更的列在列上寫明，勾選它就是同意 force。深度檢查途中才變成 dirty 的列會取消勾選：先前的勾選不是對「會遺失」的同意。使用者沒動過的列，勾選跟著目前的事實走：先以閒置列出、深度檢查才判定 squash merged 的列會自動勾上;動過的列維持使用者的選擇，曾經不能移除的列則維持不勾。讀不到狀態的列不 force,由 git 決定。
- **有操作進行中的 worktree 照樣列出，但不預先勾選**([#779](https://github.com/0Miles/vscode-ging-git-view/issues/779))。rebase 停在開頭時，HEAD 就在 default branch 上，變更收在 autostash 裡，看起來是「已合併、乾淨」。列上標示是哪一種操作，說明移除會放棄它;有 autostash 就再說明那些變更會遺失。autostash 的同意和 force 是兩個旗標：勾選時說過哪一種遺失，就只同意哪一種，所以說明變了的列會取消勾選。rebase 或 bisect 把 HEAD 從哪條分支拿走，那條分支就決定豁免;三個事實仍然量 HEAD。
- **有已初始化 submodule 的 worktree 也照樣列出，但不預先勾選**([#783](https://github.com/0Miles/vscode-ging-git-view/issues/783))。移除會連同 submodule 一起刪除，包含只存在那裡、還沒 push 的 commit,而 `git status` 看不出來。列上說明這件事，勾選它就是同意;這個同意是第三個旗標，不包含 force,也不包含 autostash。
- **detached 的 worktree 只移除列出時的那個 commit**([#780](https://github.com/0Miles/vscode-ging-git-view/issues/780))。detached HEAD 上的新 commit 不在任何分支上，移除後就沒有 ref 指向它。所以批次的每一列都帶著事實所依據的 HEAD:移除前重新列一次時，以及放開它的 Tab 之後(關 Tab 可能要等使用者回答)，HEAD 不同就略過並說明原因。列出時和移除前都在分支上的 worktree 不比對：commit 還在分支上。
- **分支在批次結束後才刪，由圖形的批次刪除執行**(ADR-0033)。`GraphInPage.deleteConfirmedBranches` 走的就是 `runRefBatchAction('delete')` 的那一套(`BatchRun`、`-d`、force 回合),只少了前面的詢問，結果交回這個對話框的摘要。對象是 Tab 當下顯示的存放庫。

## 為什麼未來的讀者會困惑

- **為什麼不用 ADR-0017 的圖形對話框。** worktree 只有桌面版有，圖形是兩個 host 共用的，而桌面畫面只從桌面入口進來(ADR-0031)。圖形的 `#dialog` 也只有一格，批次跑的時候會被別的對話框蓋掉;它還會在頁面換掉時消失，而這個批次偏偏會換掉頁面。
- **為什麼深度檢查自動開始，分支清理卻要使用者按。** 數量級不同：一個存放庫的分支可以有幾百條，每條都要跑一次合併檢查，所以分支清理讓使用者決定要不要付這個成本。linked worktree 通常只有幾個到十幾個，而 squash merge 的 worktree 正是這個功能最常要清的;不自動檢查，第一眼的清單就漏掉它們。檢查仍然看得到進度、可以停止。
- **為什麼分支不在確認時就算進刪除對象。** worktree 還在時，它的分支是被 checkout 的，批次刪除會把它扣除(#507),git 也會拒絕。只有 worktree 移除成功，分支才成為 action target。所以對象在批次結束後才由結果算出：移除失敗、略過、未執行的列保留分支，摘要會說明。資料夾殘留的列算成功：git 已經沒有登記那個 worktree,分支沒有人佔著。

## 考慮過但否決的方案

- **共用圖形的分支清理對話框，加一種「worktree」列。** 共用的圖形會多出只有桌面用得到的狀態與字串，VS Code 版也得帶著它。
- **一次 git 呼叫移除全部。** `git worktree remove` 一次只收一個;就算包成一個動作，一列失敗也說不清其他列怎麼了。
- **分支清理也改成自動深度檢查，讓兩邊一致。** 成本隨分支數成長，理由見上。
- **摘要改用原生訊息，免得要跨頁面保存。** 它要逐列列出結果，還有「在檔案總管中顯示」,原生訊息放不下。

## 後果

- 頁面重新載入後不再顯示已經看過的摘要，所以分支也不會刪第二次。摘要送到之後、分支刪完之前頁面若被換掉，刪除結果就看不到了;分支側檢視仍會顯示現況。
- 刪除分支時這個對話框先讓開，因為圖形可能要問 force 回合;結束後帶著摘要回來。

## 補記(2026-12-23,#778)

**資料夾裡還有另一個 worktree 的 worktree 不移除，單筆與批次都一樣;批次先做內層的列。**

- **git 不會擋。** 內層在 git 忽略的資料夾時，外層的 `git status` 是乾淨的，`git worktree remove` 會連內層未提交的檔案一起刪除，內層鎖定也擋不住。所以由 GING 讀 `git worktree list` 判斷：外層的資料夾裡有任何登記中的 worktree(包括主 worktree)就不執行 git,訊息指名是哪些。讀不到列表時也不移除。
- **不提供「連內層一起刪除」。** 對外層的確認或 force 不是對內層的同意。要一起移除，就在清理對話框兩列都勾選，或先移除內層。
- **批次的執行順序因此不一定是清單的順序**:git 列 worktree 時外層在前，照順序做的話外層永遠被略過。結果仍照清單的順序呈現。內層那列失敗、略過或沒有執行時，外層略過，即使那時 git 已經不再登記內層。
- **資料夾已經不在的內層不算**(只剩 git 的登記，沒有東西可刪),但鎖定的仍然算：它可能在沒有掛載的磁碟上。
- **詢問前看一次，git 刪除任何東西之前再看一次**:詢問期間可能新增內層的 worktree。
- **不等沒有回應的磁碟。** 判斷內外要用實際路徑，但列表裡的其他 worktree 可能在沒有回應的掛載點上(鎖定的 worktree,git 列表時不碰它的資料夾)。實際路徑最多等 2 秒(同一次移除或批次裡再問只等 0.1 秒),詢問前的等待可以隨時停止。等不到時，git 列出的路徑已經在裡面的照樣擋下;其餘的也不移除，訊息指名是哪個 worktree 查不出位置(單筆是失敗，批次的那列略過)。只看 git 列出的路徑不夠：內層可能是透過外面的連結登記的，會連同未提交的檔案一起刪除。代價是有一個登記中的 worktree 在沒有回應的磁碟上時，其他的也暫時不能移除，要等磁碟恢復，或用 git 解除那筆登記。
- `git worktree list` 沒有列在這個資料夾裡的(另一個存放庫的 worktree 或 clone,登記路徑已過期的內層 worktree),由下面 #793 的補記處理。

## 補記(2026-12-24,#793)

**資料夾裡有 git 清單查不到的 worktree 或 clone 時，單筆移除另外問一次，批次略過那一列;內層已鎖定時一律不移除。**

- **哪些查不到。** 外層用 `git worktree move` 搬過之後，git 仍把內層登記在舊路徑;另一個存放庫的 worktree 或 clone,這個存放庫的 git 不知道它存在。外層的 `git status` 可能是乾淨的，移除會連同裡面沒有 push 的 commit 一起刪除。
- **不多走一趟資料夾。** 移除前本來就要走遍整個資料夾找連結，所以在同一趟順便找出含有 `.git`(資料夾或檔案)的資料夾，也不必另設時限。代價是走完之後才放進來的 clone 看不到;git 清單查得到的內層照 #778 在刪除之前再看一次，已找到的有沒有被鎖定也再看一次。沒有 `.git` 的 bare clone 認不出來。
- **單筆的同意是獨立的。** 訊息列出找到的資料夾;它不包含未提交的變更、autostash、submodule,那些也不包含它。在放開分頁之前問，不同意就什麼都沒動。
- **批次略過，清理清單不為此預先掃描。** 每一個 worktree 都走遍一次才能列清單，太慢;原因寫在結果裡並指名資料夾，要移除就用單筆。同一個批次裡已移除、只剩資料夾的內層不算，它當時含有的 submodule 也不算：已經同意過。
- **鎖定看的是內層自己的 git dir**(`.git` 指到的地方有沒有 `locked`),不看這個存放庫的清單，所以別的存放庫鎖定的也擋得住。`.git` 指到的地方不存在時(相對路徑因為搬動而斷掉，或那個存放庫不在了),改看這個存放庫裡同名、而且不在登記位置的那一筆;登記的位置上有別的東西不算在。**查不出來就當作可能已鎖定**:單筆不移除並指名資料夾，批次略過。只有它的存放庫還在、卻已經沒有那一筆登記時，才算沒有鎖定(git 不會 prune 鎖定的 worktree)。git dir 所在的磁碟沒有及時回應時，不知道有沒有鎖定，也不移除(等待的規則同 #778)。
- **已初始化的 submodule 不算**,由 #783 處理：以 index 裡的 gitlink 認出;切到沒有它的分支後留在資料夾裡的，以它的 git dir 在外層的 `modules/` 裡、而且 `core.worktree` 就是這個資料夾認出。submodule 裡的 submodule 也是。放在 submodule 裡、不屬於它的 clone 照樣要問。
