---
status: accepted
---

# Commit 的選取是一組 commit 列

_取代 ADR-0022「後果」第一點的「這是把一個既有的選取手勢再用一次,不是新增一種選取模式。」那一句。其餘仍然成立。_

圖形上 CTRL/CMD 點第二個 commit,原本的意思是「拿這個和展開的那個比較」:選取最多兩個 commit,第三次 CTRL 點擊換掉第二個。[#549](https://github.com/0Miles/vscode-ging-git-view/issues/549) 把它改成**一組 commit**,diff 與 rebase 都作用在這組上;這篇記的是選取本身([#552](https://github.com/0Miles/vscode-ging-git-view/issues/552))。diff 只看選取(#553)交付時補在這篇裡;rebase 搬選取(#554)記在下面〈rebase 作用在選取上〉。

## 選取模型

本篇的詞照 #549:

- **選取**:被選中的一組 commit 列。
- **錨點**:上一次一般點擊或 CTRL/CMD 點擊的那一列,取消選取的那一下也算。Shift 點擊不移動錨點。
- **主列**:上一次一般點擊的那一列,Commit Details View 掛在它下方。

三件事:

1. **選取是一組 commit,只收 commit 列。** 未提交變更列與 stash 列永遠不在選取中。點擊、CTRL/CMD + 點擊各改變選取的成員,不再有「展開的那個 + 比較對象」這種固定兩格的狀態。
2. **Shift 的範圍依畫面列。** Shift + 點擊把選取換成錨點到這一列之間的每一列 —— 照畫面上的列序數,不照 ancestry。多條分支交錯時,夾在中間的別條分支的列也在範圍裡;stash 列與未提交變更列跳過。
3. **CTRL/CMD + Shift 的範圍套用錨點的狀態。** 錨點到這一列之間的每一列都變成錨點的狀態:錨點在選取中就整段加入,錨點不在選取中就整段移出;範圍外的列不變。不是逐列切換。這是 Microsoft 的 Windows 選取準則(<https://learn.microsoft.com/en-us/previous-versions/ms997481(v=msdn.10)>,〈Mouse Selection〉>〈Selection Adjustment〉):Shift 調整的是「從錨點起的範圍」,範圍內每一列的狀態取決於錨點。

   例:第 1–10 列,點第 2 列(選取 {2})、Shift 點第 8 列({2,…,8})、CTRL 點第 5 列取消({2,3,4,6,7,8},錨點移到 5)、CTRL+Shift 點第 10 列 —— 錨點 5 不在選取中,所以 5–10 整段移出 —— 選取是 **{2,3,4}**。

| 操作                                | 結果                                                           |
| ----------------------------------- | -------------------------------------------------------------- |
| 點擊                                | 選取只剩這一列,打開 Commit Details View;錨點與主列都移到這一列 |
| CTRL(Windows/Linux)/ CMD(Mac)+ 點擊 | 這一列沒選就加入選取,已選就移出;錨點移到這一列                 |
| Shift + 點擊                        | 選取換成錨點到這一列之間的每一列(依畫面列)                     |
| CTRL/CMD + Shift + 點擊             | 錨點到這一列之間的每一列套用錨點的狀態,範圍外的列不變          |

Shift 點擊在 mousedown 時 `preventDefault`,瀏覽器的文字選取才不會跟著反白。

## 細節(#552 的 rulings)

- **再點一次就關,只在選取恰為 {主列} 時。** 那是今天唯一的滑鼠關閉手勢,所以保留;選取有多列時一般點擊主列,照上表變成只剩它。
- **stash 列**:一般點擊照舊打開該 stash 的詳細資料,選取隨之清空;CTRL/CMD 點擊 stash 列不改變選取。stash 列打開時帶的是 `stashDetailsOpen`,畫起來與選取中的列相同,但它不是選取。
- **沒有錨點時**(本次載入還沒點過任何列,或錨點已不在已載入的列中),Shift + 點擊等同一般點擊,CTRL/CMD + Shift + 點擊等同 CTRL/CMD + 點擊。
- **面板掛在哪一列**:主列還在選取中就掛在主列下方,不移動;主列被移出後,改掛在選取中畫面最上方的那一列。面板位置是畫面上的事,所以用畫面列序,不用 ancestry。選取只剩一列時面板是那一列的普通詳細資料;沒有列時面板關閉。反過來也成立:關掉面板(關閉鈕、Escape、重新整理)就清空選取,錨點與主列留著。
- **哪些列在選取中,DOM 上就是 `commitDetailsOpen`**:每一個選取中的列都帶它,不在選取中的列都不帶。兩個 commit 時外觀與以前完全相同。
- **保存的狀態是集合**:`WebViewState.selection` 存成員、錨點與主列的 hash。舊狀態沒有這一欄,就由 `expandedCommit` 還原:展開的那個加上 `compareWithHash`,錨點與主列都是展開的那個,所以面板回到同一列下方。
- **多於一列時面板顯示什麼**:~~暫時是選取中畫面最下方與最上方兩列的比較 —— 選兩列時就是以前 CTRL 點兩個 commit 的那個比較。只看選取本身的 diff 由 #553 交付。~~ **#553 起:選取本身的 diff,見下一節。**

程式在 [commitSelection.ts](../../packages/webview/src/commitSelection.ts)(手勢 → 新的選取,純函式)與 `gitGraphView.ts` 的 `showSelection`(依選取畫出 Commit Details View)。

## Diff 作用在選取上(#553)

選取兩個以上 commit 時,Commit Details View 顯示的是**選取本身的改動**,不是兩端的比較:CTRL/CMD 點 `A`、`B` 兩個 commit,diff 從 `diff A B` 變成只含 `A`、`B` 自己的改動;要看整段,用 Shift 把中間的列一起選進來。標題是「選取的 N 個 commit」。

本節多用三個 #549 的詞:

- **外圍**:選取中唯一最舊的 `L`(其他選取都是它的後代)與唯一最新的 `T`(其他選取都是它的祖先),用 ancestry 判斷,不用畫面列序。
- **完整一段**:選取恰好等於 `L^..T` 會列出的 commit。
- **有洞**:有外圍,但不是完整一段。

規則:

1. **起點一律是 `L^`**,兩端都含在內,和 ADR-0023 的 rebase 範圍一致。merge commit 取第一個 parent;`L` 是 root commit 時起點是空 tree。
2. **完整一段**:`git diff-tree L^ T`。不跑 `merge-tree`,所以不需要新版 git;檔案的所有動作(開啟、檢視此版本、與工作中檔案比較、重設)照常,作用在 `T` 上。
3. **有洞**:從 `L` 起,依祖先順序(parent 先於 child),對其餘每個選取 `C` 跑一次 `git merge-tree --write-tree --merge-base=C^ <cur> C`,每一步的結果用 `git commit-tree` 包成暫時 commit 當下一步的 `<cur>`(git 2.40 的 `merge-tree` 只收 commit),最後 `diff-tree L^ <最後那個暫時 commit>`。暫時 commit 只寫物件 —— 不建 ref、不寫 reflog、不動 index 與工作目錄,留給 `git gc`;以固定的身分寫,使用者沒設 git 身分也看得到。這份 diff 的終點是歷史上沒有任何 commit 指向的 tree,所以檔案列只留「檢視 diff」與「複製路徑」:需要真實 commit 的動作,包括 host 加進選單的項目,都不出現。
4. **衝突檔案逐個 commit 顯示**:某一步 `merge-tree` 回報衝突的檔案,表示選取中的 commit 改的地方依賴一個沒選的 commit。這些檔案不進淨 diff,另列在「依賴未選取的 commit」的分組裡;每個檔案下列出選取中改過它的 commit(依祖先順序),點一筆就開那個 commit 自己 `C^..C` 的該檔 diff。其餘檔案照樣顯示淨 diff。
5. **沒有唯一外圍時只顯示提示**:例如兩條無關分支上的 commit,或兩條分岔的 tip。面板寫「選取不在同一條歷史線上」,不顯示 diff,也不退回兩端的 tree diff —— 那正是本節要拿掉的東西。
6. **有洞需要 git 2.40**(`--merge-base`)。判定照 `checkBranchRedundancy` 對 2.38 的做法:不解析版本號,而是 `merge-tree --merge-base` 那一步失敗時回報;衝突不算失敗。面板顯示需要 git 2.40 的提示。

外圍、是否完整一段與套用順序都由 host 用 git 判斷,不用 webview 已載入的列:範圍可能延伸到 loaded commit window 之外(ADR-0023 最後一條後果)。webview 送出選取的整組 hash,host 回傳同一組 hash 與結果;回傳的那組不是目前的選取就丟掉。

程式在 [compareCommits.ts](../../packages/core/src/backend/queries/compareCommits.ts)(四種結果的判斷與算法)與 `gitGraphView.ts` 的 `showCommitComparison`(面板)。

## rebase 作用在選取上(#554)

右鍵 rebase 仍是 commit 選單與 ref 選單上的同一項(#173 的做法):選取框出一段範圍時,它的標籤是「把選取的 N 個 commit Rebase 到這裡」(N 是選取數),做的是把選取搬到按右鍵的 commit 或 branch 上;否則它照舊是「把目前的 branch rebase 到這裡」。

- **外圍**:選取中唯一最舊的 `L`(其他每個選取都走得到它)與唯一最新的 `T`(它走得到其他每個選取)。用 ancestry 判斷,不用畫面列序;在已載入的 commit 上沿 parent 走,和 `rebaseOntoRange` 用同一個 `commitsReachableFrom`,不另跑 `git merge-base` —— 選單打開時就得知道自己長什麼樣(ADR-0022 否決過為一個選單項多跑一趟 git)。
- **範圍**:把 `L`、`T` 交給 `rebaseOntoRange(L, T, …)`,得到 `L^..T`。選取恰好兩個 commit 時直接把那兩個 hash 交給它,所以兩個分岔的 commit 退回圖形順序,和以前 CTRL 點兩個 commit 一樣。
- **範圍只從選取算**,不再讀 Commit Details View 正在比較的兩端;ADR-0022 提到的 `comparedCommitPair` 已經不在了。
- **兩種情況退回普通 rebase**,標籤與送出的訊息都和沒有選取時一樣:
  1. **找不到唯一外圍**:例如兩個選取在兩條兄弟分支上,誰也走不到誰;或 Shift 選了一段夾著別條分支列的畫面範圍;或 ancestry 走出已載入的 commit 而無法判定。答不出來就不猜。
  2. **新基底落在範圍 `L^..T` 內**(`T` 走得到它、`L^` 走不到它,merge commit 也算),或新基底本身就在選取中。這是 ADR-0022「`--onto` 不指向自己範圍的端點」的推廣:指向範圍內任何一個 commit,和指向端點一樣是空操作或自我複製。新基底不在已載入的 commit 中時,無從判定,照舊退回普通 rebase。
- **重放清單的預先勾選等於選取**:範圍 rebase 的對話框打開時,勾的是「重放清單 ∩ 選取」。選取是完整一段(兩個相鄰的 commit、Shift 選整段、或把中間全部選進來)時就是全部勾選,`rebasePickPlan` 走 `unchanged`,送出的仍是原本那一行 `git rebase --onto …`;有洞時沒選的 commit 預先不勾,照 ADR-0023 的表走 `--interactive`,沒勾的寫成 `drop`。選取中的 merge commit 本來就不在重放清單上,不影響勾選。
- **重放清單不完整時一律全部勾選。** 範圍走出已載入的 commit 時清單列為 disabled,不能改,也表達不了洞:勾少了會讓 git 丟掉使用者看不到也勾不回來的 commit。全部勾選走 `unchanged`,和以前一樣不依賴這份清單。
- **普通 rebase 的對話框不變**:沒有範圍時仍全部勾選。

程式在 `utils/git.ts` 的 `selectionRebaseRange`(外圍與範圍)、`rebaseRangeContains`(新基底在不在範圍內),以及 `gitGraphView.ts` 的 `selectionRangeOnto` 與 `openRebasePick`(預先勾選)。

## 為什麼未來的讀者會困惑

- **ADR-0022 說這「不是新增一種選取模式」。** 當時 CTRL 點擊只是「比較兩個 commit」的手勢,rebase 借用它的兩個端點。選取變成一組之後,它就是一種選取模式了,所以那一句在原處標成被本篇取代。
- **Shift 的範圍不是 git 的範圍。** `A..B` 是 ancestry,Shift 範圍是畫面列。兩者在一條直線上一致,分支交錯時不一致 —— 這是刻意的:使用者看到的就是畫面,Shift 點擊選中的必須是他看到夾在中間的那些列。需要 ancestry 的是 diff 與 rebase,它們自己從選取算(#553、#554)。
- **ADR-0023 說 rebase 的範圍是「比對範圍」,兩端是「使用者比對的那兩個 commit」。** 那時面板比較的是兩端;diff 作用在選取上之後(#553),已經沒有「比對的兩個 commit」,所以那一句在原處標成被本篇取代。起點是最舊那個選取的 parent、兩端都含在內,這一點沒有變。
- **有洞的 diff 不是任何一個 `git diff` 指令的輸出。** 它的終點是模擬套用選取得出的 tree,歷史上沒有 commit 指向它;這就是為什麼那時檔案列沒有「開啟檔案」之類的動作,也是為什麼衝突檔案要逐個 commit 看。
- **CTRL/CMD + Shift 不是「對範圍裡每一列各按一次 CTRL」。** 逐列切換會讓一段裡已選與未選的列互換,結果無法從畫面預測;準則要的是範圍內每一列都取決於錨點。

## 考慮過但否決的方案

**Shift 範圍依 ancestry(`A..B`)。** 分支交錯時,Shift 點擊會選出一段在畫面上不連續的列,使用者看不出為什麼某一列沒被選上。ancestry 留給需要它的 diff 與 rebase。

**一般點擊選取恰為 {主列} 時也維持選取,只用關閉鈕關。** 會拿掉今天唯一的滑鼠關閉手勢,而既有測試與使用習慣都依賴它。

**選取沒有唯一外圍、或 git 不到 2.40 時,退回兩端的 tree diff。** 那正是 CTRL 點兩個 commit 以前給的答案,而使用者要排除的中間那些 commit 會全部算進去 —— 看起來像有答案,其實答的是另一個問題。只顯示提示,讓使用者知道為什麼沒有 diff(裁決 553-1)。
