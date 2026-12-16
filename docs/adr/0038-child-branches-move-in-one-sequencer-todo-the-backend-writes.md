---
status: accepted
---

# 子分支跟著 rebase 時,整串搬動交給 git 的 sequencer,todo 由 backend 寫

rebase 對話框勾選「一併搬動子分支」時([#194](https://github.com/0Miles/vscode-ging-git-view/issues/194)),父鏈與選定的 **子分支** 排進**同一份** interactive todo,由**一次** `git rebase --interactive --onto <newBase> <upstream> <tip>` 跑完:父鏈照 replay list 的勾選寫 `pick` / `drop`,每條子分支用 `reset <label>` 接回父鏈上分岔點的新副本、逐筆 `pick` 自己的 commit,tip 後面寫 `update-ref refs/heads/<name>`。這份 todo 由 backend 產生(`rebaseChildrenTodo`),經既有的 sequence editor 交給 git(`rebaseWithChildren` → `rebaseInteractive`)。

## 為什麼未來的讀者會困惑

**一、為什麼不是逐條 `git rebase --onto`。** 看起來最直接:父分支照常 rebase,完成後對每條子分支跑 `git rebase --onto <父分支新 tip> <父分支舊 tip> <子分支>`。它在三件事上都輸給一份 todo:

- **reload。** 逐條跑的話,「還剩哪幾條沒搬」是 GING 自己記的狀態。VS Code reload、桌面程式關掉,在第二條停在衝突時發生,剩下的就沒人記得了;git 只知道眼前這一條。一份 todo 的狀態全在 git 的 `rebase-merge/` 裡,誰重新打開都接得下去。
- **從 terminal `git rebase --continue`。** 使用者常在 terminal 解衝突、自己打 `--continue`。逐條跑的話,git 收尾在第一條就結束了,其餘幾條要等 GING 下一次注意到才會接著跑 —— 而 GING 無從知道那一次 continue 是誰打的。一份 todo 讓 git 自己一路跑完,`update-ref` 在 rebase 結束時由 git 寫入。
- **`--abort` 一次還原。** 逐條跑的話,第三條中途 abort,只會還原第三條;前兩條已經搬完、父分支也已經搬完,「取消這次操作」沒有一個指令做得到。一份 todo 的 `update-ref` 只在整份 todo 跑完時才落地,`git rebase --abort` 把 HEAD 與所有分支一次放回原位。

還有一件是 #194 本來要解的:逐條 `--onto` 時,子分支的範圍若算錯一筆(例如父分支舊 tip 被 drop 掉),父鏈的 commit 會在子分支上再重放一次,衝突跟著再解一次。todo 裡父鏈的每一筆只出現一次,子分支只 `pick` 自己的 commit。

**二、todo 為什麼在 backend 寫,不在 webview 寫。** 既有的 interactive rebase(ADR-0023)由 webview 寫 todo,因為它要的 commit 都在 replay list 上,而 replay list 本來就在 webview。子分支不是:它們的 commit 常常落在 **loaded commit window** 之外 —— 圖形只讀了歷史的一段,而一條三週前分出去、之後沒人動過的子分支,webview 連它的 commit 都沒看過。所以 webview 只送它看得到的東西:父鏈的勾選結果、使用者選的子分支名與開對話框時看到的 tip。子分支的 commit 由 backend 讀 `<tip>..<子分支>`,todo 也在那裡組。

**三、todo 的最後一行是 `reset tip`,而且非有不可。** interactive rebase 結束時,git 把**被 rebase 的那條分支**(`head-name`)指到**當下的 HEAD**。子分支的段落排在父鏈之後,所以跑完最後一條子分支時 HEAD 停在那條子分支的新 tip 上 —— 少了這一行,父分支會被搬到別人的 tip 上,而且 git 不會抱怨。所以父鏈跑完先 `label tip`,所有子分支跑完再 `reset tip`。

**四、分岔點被丟掉時,子分支接到哪裡。** 接到 todo 裡它前面**最近一筆保留的** commit —— 那正是它在重寫後那條直線歷史裡最近的保留祖先;前面一筆都沒保留時,接到 `<newBase>`,寫成 todo 開頭定義的 `onto` label。使用者在父鏈上丟掉的 commit,對子分支也一併消失:子分支原本就含著它們,沒有理由讓它們從後門回來。

**五、巢狀子分支不需要特別處理。** A ← B ← C 時,C 的 `<tip>..C` 包含它與 B 共有的那幾筆。backend 依 子分支 query 的順序(父子分支在前)處理,B 的段落先放下那幾筆,C 只剩自己的 commit,`reset` 到 B 段落裡分岔點的新副本。同一筆 commit 在 todo 裡永遠只出現一次。

**六、執行前再問一次 子分支 query,任何一條不對就整個拒絕。** 使用者同意的是「這幾條分支、在這幾個 commit 上」。對話框開著的時候,子分支可能被 terminal 推進、被另一個 worktree checkout、或長出一個 merge。任何一條選定的子分支 tip 與對話框看到的不同、或 query 現在會略過它,backend 就拒絕,而且不 spawn git、不動任何 ref —— 與 ADR-0019 的「守衛要在動狀態之前、而且就在那之前」同一條規矩。部分搬動不是選項:它正好是第一節要避開的那種「一半搬了」的狀態。

**七、需要 git 2.38。** `update-ref` 是 2.38 才有的 todo 指令。版本判定由 子分支 query 回答(`supported`),backend 執行前一併確認;不支援時拒絕,而不是退回成只搬父分支。

## 考慮過但否決的方案

**逐條 `git rebase --onto`。** 見第一節。

**直接用 `git rebase --update-refs`。** 它只搬**指在被重放的 commit 上**的分支(也就是 Stranded branch),不搬那些有自己 commit 的子分支 —— 而那正是使用者要的。todo 裡我們自己寫的 `update-ref` 用的是同一個機制,只是多了 `label` / `reset` 讓子分支的 commit 也跟著重放。

**webview 寫 todo,backend 照跑。** 見第二節:webview 看不到子分支的 commit。讓 webview 為此去要那些 commit,等於為了寫一份它不需要讀的 todo 撐大 loaded commit window。

**`--rebase-merges`。** ADR-0023 的 C 案。它保留 merge 的拓撲,是另一個功能,#194 把它列在範圍外。這裡借用的只是它的 `label` / `reset` 兩個指令。

## 後果

- **ADR-0023 的 C 案在這裡部分採用。** C 案的 todo 語法是 `label` / `reset` / `merge`;這裡用了前兩個來把子分支接回父鏈,`merge` 與「保留拓撲」仍然延後。ADR-0023 原地加了一行引用。
- **`--abort` 的意思變大了。** 從 terminal 或 GING 的 abort 都會把**所有**被選的子分支一起放回原位。這是這篇要的結果,不是副作用。
- **含 merge 的子分支、分岔點在被壓平 merge 側枝上的子分支、在其他 worktree 被 checkout 的子分支,一律略過。** 前兩種 todo 接不起來,第三種 git 自己就會拒絕 `update-ref`。由 子分支 query 判定,backend 執行前再確認一次。
- **未選的子分支不出現在 todo 裡,留在原地。** 它底下的父鏈 commit 若被重寫,它就和以前一樣成為 Stranded branch。
