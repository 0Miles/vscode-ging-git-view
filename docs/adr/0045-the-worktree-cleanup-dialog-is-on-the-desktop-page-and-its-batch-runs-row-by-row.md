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
