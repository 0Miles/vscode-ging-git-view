---
status: accepted
---

# 側檢視分支動作由共用 catalogue 單點宣告

側檢視委派到圖形的分支動作,原本是一條沒有主人的 4-hop 管線:host 註冊端、host 委派端、wire 契約、webview dispatcher 各持有一部分規則,新增一個 action 要動 ≥5 個檔案,head guard 在 webview 被重抄了一份,dispatcher 對未列的 `(action, isRemote)` 組合靜默 no-op。我們決定把規則收進**一份兩邊共讀的 action catalogue**(`packages/shared/src/backend/utils/refActionCatalogue.ts`),每個 action 宣告六件事實:`refKinds`(收本地/遠端/皆可)、`headGuard`(不作用於 checked-out 分支)、`batch`(可否批次)、`needsRemotes`(需要至少一個 remote)、`runsIn`(在圖形或 host 執行)、`cmvKey`(哪些 `contextMenuActionsVisibility` 設定鍵可隱藏它;`null` = 無設定鍵、恆顯示)。host 與 webview 各留一層薄殼讀它;「deep module」指的是這份 catalogue 加上它定義的契約,不是某個單一物件 —— 管線橫跨兩個行程,單一物件本來就不可能。

## 為什麼未來的讀者會困惑

- **command 註冊是一個迴圈,不是清單。** `ging-git-view.branches.*` 的 18 條 command(14 條單一 + 4 條 `<action>Selected`)由遍歷 catalogue 產生(`batch: true` 者加註冊 `<action>Selected`,`runsIn: "host"` 者接 host-handler 表)。grep command ID 只會命中 `package.json` —— 這是刻意的:手寫清單「漏一條」正是要消滅的那類靜默失配,catalogue 有就必然註冊。
- **head guard 在 host,不在 webview。** 直覺上防線該設在執行端,但 guard 設在 webview 意味著 host 先把圖形面板叫到前景、然後 webview 靜默丟棄 —— 使用者看到面板無故彈出。host 的 tree item 本來就帶 `isCurrent`,在 `openGraphView` 之前提早返回,批次的 checkedOut 扣除也本來就在 host,單一與批次的 guard 從此站在同一邊、讀同一份欄位。擋下時維持靜默,與選單語意一致(選單本不該提供這些項目)。
- **錯誤策略是「開發期最早、最大聲」,沒有第二道 runtime 防線。** 不合法組合只有一種來源 —— 我們自己把選單接錯線 —— 所以 host 在送出前查 catalogue、不符就 throw;webview 的 action→handler 表宣告成 `Record<RefAction, …>`,漏列直接編譯不過。host 與 webview 同一個 bundle 出貨,不存在版本歪斜,webview 端的 runtime 再驗證防的是不會發生的事。
- **wire 上只有 canonical ref,沒有 `isRemote`。** `remotes/` 前綴就是「遠端」這件事實(GLOSSARY.md「Ref 的兩種形」),布林與前綴是同一事實的兩份拷貝,必然分岔。單一動作訊息因此從 display ref + `isRemote` 改為 canonical ref,display ref 只在呈現時套用 —— 批次訊息一直如此,單一動作才是被矯正的例外。

## 考慮過但否決的方案

- **delegate 只做 host 半邊,webview 維持現狀。** 修不到重抄的 guard 和靜默 no-op 的 dispatcher —— issue 點名的病灶有一半在 webview,只做半題。
- **兩邊各自一個完整 delegate,靠 convention 對齊。** 這就是現況病灶的成因。
- **單一與批次併成同一種 wire 訊息。** 格式統一後兩種訊息確實長得像,但 Batch action 在領域上是獨立概念(能不能批次由 git 語意決定),`DelegatedBatchAction ⊂ RefAction` 這個子集關係用兩種型別表達最誠實;併掉之後「`rename` 帶 3 個 targets」型別上合法、只能靠 runtime 擋,且「選 2 條被扣到剩 1 條」須走批次流程(要顯示 skipped),用 `targets.length` 判斷流程會走錯。兩種訊息共用 envelope(repo、seq)與同一條 pending/dedupe 佇列。
- **catalogue 併進 `types.ts`。** `types.ts` 是純型別的 wire 契約,塞 runtime 資料會改變它的性質;catalogue 另立一檔,`RefAction` / `BatchAction` 等型別反過來由它的 key 推導。

## 後果

- 新增一個 action 只碰 3 個檔案:catalogue 一筆、webview 對應表一格(編譯器逼你補)、`package.json` 選單宣告(VS Code manifest 是靜態的,躲不掉)。
- 批次的 skip 規則不另設欄位,由推導而來:`skipped: checkedOut` ⇔ `headGuard`,`skipped: remote` ⇔ `refKinds: "local"`。已驗證三個批次動作皆成立(delete、fastForward 有 headGuard;push 沒有,也確實不跳過 checked-out)。
- `copyName` 不再是 `extension.ts` 裡的手寫特例,而是 catalogue 中 `runsIn: "host"` 的一筆(分流理由見 ADR-0009)。
- host 半邊第一次有 test surface:`createBranchActionDelegate` factory 依賴全數注入,seq 單調性、雙路送達與 flush、guard 提早返回、refKinds throw、格式正規化、copyName host 路徑、批次全滅訊息,皆可離線測。
- **`flushPendingRefAction` 仍是 caller 要接的線。** 「caller 只剩 `run` / `runBatch`」有一個刻意的例外:selectRepo 事件只有 extension.ts 的 message handler 聽得到,而 delegate 保持 vscode-free,所以「webview (re)load 時 flush」由 caller 在 `onSelectRepo` 裡呼叫 `flushPendingRefAction(repo)` 接上。契約的內容(何者該 flush、repo 不符不丟棄)在 delegate 裡並有測試;caller 承擔的只剩「把事件接到這個方法」一行。
- **單選 remote ref 的 `delete` 從靜默 no-op 變成可執行**(依前綴路由到 remote 刪除流程)。這是 `refKinds: "both"` 的直接後果,不是意外:選單對 remote 提供的措辭是 `deleteRemote`,所以這條路徑觸發不到;但「刪除」作為動作對兩種 ref 都成立,補完表沒有留 no-op 格。若未來想禁止,改 catalogue 為 `"local"` 並給批次 delete 另立欄位 —— 代價是 skip 推導失去單一出處。
- **`needsRemotes` 是唯一留在 webview 的靜默守門,刻意不走「顯式錯誤」策略。** throw 針對的是接錯線的程式錯誤;「repo 沒有 remote」是 runtime 的 git 狀態,只有 webview 知道(remotes 清單住在它那側),而且與圖內選單一致 —— 選單在無 remote 時根本不顯示這些項目,靜默正是選單語意。

## 補記(2026-11-11,#297)

**「後果」裡說 selectRepo 事件只有 `extension.ts` 的 message handler 聽得到,這在 #295 之後不再是字面上的事實;決定不變。**

#295 把 message dispatch 搬進 `packages/core`(`registerMessageHandlers`),它不再住在 `extension.ts`。宿主現在是透過 `MessageHandlerDeps` 的 `onSelectRepo` hook 聽到 selectRepo,而 `extension.ts` 仍然在那個 hook 裡接上 flush —— 方法今天叫 `flushDelegated`(#325 改名)。所以「caller 承擔的只剩把事件接到這個方法一行」照舊成立,只是那一行接的是 hook,不是 handler 本身。為什麼 dispatch 的宿主相依部分走 hook、不走 port,見 ADR-0027。

catalogue 的路徑已改為 `packages/shared`(正文已改),理由見 ADR-0026。

## 補記(2026-11-11,#336)

**`cmvKey` 的宣告延伸到 stash,但放在另一張表;本篇的決定不變。**

Stash 側檢視的選單項目由 `apps/vscode/src/extension/stashActions.ts` 的 `STASH_ACTIONS` 宣告,每一筆是 `cmvKey` 加上它執行的 handler。本篇其他五件事實講的是委派給圖形與批次,stash 兩者都不適用:stash 的動作在 host 執行(ADR-0029),而且一次只作用在一筆。這張表放在 `apps/vscode` 而不是 `packages/shared`,因為 command ID 與 `ging-git-view.cmv.stash.*` context key 只有 VS Code 用得到,圖形沒有讀它。context key 由 `stashMenuContextKeys` 產生,不再在 `extension.ts` 手寫。`stashMenuConsistency.test.ts` 依照 `branchMenuConsistency.test.ts` 的方式,鎖住 `package.json` 的 `stash.*` when 子句。沒有併進 `REF_ACTION_CATALOGUE`,因為 `RefAction` 等型別都從它的 key 推導,stash 放進去會讓「branch 動作」這個集合不再只有 branch。

## 補記(2026-11-17,#399)

**catalogue 多了第三個讀者:桌面版的側檢視選單,從它推導,而不是像 `package.json` 那樣手寫再由測試鎖住。**[branchMenu.ts](../../packages/webview/src/desktop/sideViews/branchMenu.ts) 讀 `refKinds`、`headGuard`、`needsRemotes`、`batch` 與 `cmvKey`;它的呈現表是 `Record<CatalogueRefAction, …>`,所以「後果」第一條說的新增動作要碰的檔案,在桌面版多這一個,而且一樣是編譯器逼你補。正文「head guard 在 host,不在 webview」在桌面版反過來,理由見 ADR-0033:桌面版沒有「先把面板叫到前景」那一步,而握著列的是頁面。

## 補記(2026-12-21,側檢視標題列動作)

**側檢視標題列的動作 —— 每個檢視標題上的按鈕與「…」選單 —— 也照本篇的方式單點宣告:一份兩邊共讀的宣告,桌面版從它推導,`package.json` 照舊手寫、由測試鎖住。本篇的決定不變。**

宣告在 [sideViewTitleActions.ts](../../packages/shared/src/backend/utils/sideViewTitleActions.ts) 的 `SIDE_VIEW_TITLE_ACTIONS`:每個檢視(branches、remotes、stashes、worktrees)依序列出按鈕(VS Code 的 `navigation` 群組)與「…」選單的各群組(VS Code 的其他群組,依群組名排序,群組之間在桌面版畫分隔線)。每一項宣告 action id、VS Code command、codicon 名稱與桌面版的文字鍵;切換鈕另宣告它讀的 repo state 欄位、VS Code 的 context key,以及開與關兩個狀態各自的 command / icon / 文字(遠端分支:顯示中是 `hideRemoteBranches` 加雲,隱藏中是 `showRemoteBranches` 加斜線雲)。

- **桌面版從它畫,漏一格編譯不過。**[titleActions.ts](../../packages/webview/src/desktop/sideViews/titleActions.ts) 的圖示對照表是 `Record<TitleIcon, SvgIconName>`:宣告了 `icons.ts` 沒有的圖示、或對照表少一格,都編譯不過;`sideViews.ts` 的 action→handler 表是 `Record<PlainTitleAction, …>`,文字鍵也必須是 `SideViewStrings` 的鍵。切換項沒有自己的 handler,一律送出 `sideViewToggle` 翻它宣告的欄位。「…」按鈕不在宣告裡:VS Code 只在有非 `navigation` 群組時自己畫它,桌面版照做,只在 `overflow` 非空時畫。
- **`package.json` 照舊手寫,由 `sideViewTitleConsistency.test.ts` 鎖住。**它讀真正的 manifest,比對每個 VS Code 檢視的 `view/title` 列:command、群組內順序、按鈕與「…」的分界、「…」各群組的切分與順序、切換鈕的 when 子句配對(`!<contextKey>` 對 `off`、`<contextKey>` 對 `on`),以及每個宣告的 command 的圖示(`$(<icon>)`,或擴充功能自帶的 `resources/icons/<icon>-light.svg` / `-dark.svg`)。manifest 多出或少了一列、列被挪動,測試都會紅。
- **VS Code 沒有的,宣告成沒有,不假裝有。**`vscodeView: null` 是只有桌面版才有的檢視(Worktrees),`command: null` 是 VS Code 沒有對應 command 的動作;測試跳過它們,並確認標了 `null` 的檢視沒有悄悄變成 VS Code 的檢視。
- **「…」裡的切換項,兩邊呈現不同,是刻意的。**VS Code 換列的文字(Show / Hide),桌面版畫一個項目,依欄位打勾 —— 所以選單切換項只有一份文字(`title`),開與關兩個狀態只宣告 command 與圖示。
- **為了讓「宣告的 command 的圖示必須相符」沒有例外,`viewReflog` 與 `managePullRequestProviders` 在 `package.json` 補上了桌面版本來就畫的圖示**(`history`、`git-pull-request`)。兩者只出現在「…」選單,VS Code 在那裡不畫圖示,所以 VS Code 這側看不到差異。

否決的方案:把 VS Code 的側檢視改成 webview、與桌面版共用同一份實作 —— 會失去原生 tree 的鍵盤操作、無障礙與外觀,而且工程太大。從宣告產生 `package.json` 的 codegen —— 與本篇對 `branches.*` 選單的取捨相同:manifest 是靜態的,手寫加測試鎖住就夠了。
