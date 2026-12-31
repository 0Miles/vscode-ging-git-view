---
status: accepted
---

# Tab 的單位是存放庫,worktree 在 Tab 內切換

_取代 ADR-0027 #393 補記中「每個 Tab 交給圖形的 `RepoSource` 只有自己那一個 repo」的那一部分,以及同一條裡 `branchFilterStore` 前提的說法。那條補記的其他部分(`CurrentRepoSlot`、分頁清單由 `TabStates` 保存、不能 resolve 的 Tab 照樣出現)仍然成立,只是清單每一格多記了存放庫。_

桌面版原本一個 Tab 一個路徑:同一個存放庫的 linked worktree 會被當成另一個存放庫，開在另一個 Tab,最近使用清單也一個一個記下它們。[#506](https://github.com/0Miles/vscode-ging-git-view/issues/506) 把 Tab 的單位改成**存放庫**(GLOSSARY.md 的 **Tab**、**Worktree**):

- **存放庫的身分是 common dir。** `git rev-parse --git-common-dir` 解析成 OS 給的那一種拼法(core 的 [repoWorktrees.ts](../../packages/core/src/extension/repoWorktrees.ts) 的 `identifyRepository`),主 worktree 與每個 linked worktree 都得到同一個答案，不管路徑怎麼拼。[tabs.ts](../../apps/desktop/src/tabs.ts) 以它為鍵，同一個存放庫至多一個 Tab。git 說不出來時(資料夾不在、不是存放庫),以路徑當鍵;一個重開時資料夾不在的 Tab 等到之後真的開成功，才換成 common dir(`rekey`)。
- **Tab 有一個目前的 worktree,就是它的 Current repository。** 切換時 Tab 不變(id、view、在分頁列的位置都不變),但它的 graph instance 整個換掉：舊的 dispose,新的以新的 worktree 建立，view 重新載入([tabWindow.ts](../../apps/desktop/src/tabWindow.ts) 的 `switchWorktree`)。圖形、Branches / Remotes / Stash 側檢視、working tree 面板、檔案監看因此都在新的 worktree 上，沒有任何一處要學會「換 repo」。
- **切換之前先問兩件事。** 一是這個資料夾還是不是這個存放庫的 working tree:列表之後它可能被刪掉、不再是 working tree 的頂端，或被換成另一個存放庫(locked 的 worktree 不會被 git 標成 prunable),所以 core 的 `worktreeUnusable` 也比對它的 common dir 與 Tab 的存放庫，不同就說明原因、不切換。二是 Tab 是否正忙：它的 git 還在網路上(fetch、push),或有 prompt 在等回答。切換會 dispose 掉 instance,中止這些，所以忙的時候先在視窗上問使用者;不同意就留在原本的 worktree,只聚焦這個 Tab;若是頁面的圖形自己要求切換(它已經把那個 worktree 當成目前的了),instance 先送一次不含它的 `loadRepos` 讓圖形回到 Tab 自己的 worktree,再送一次含它的。
- **開啟資料夾(Open Folder、最近使用清單、命令列、clone、init)走同一條路:** 先問它屬於哪個存放庫;那個存放庫已有 Tab,就聚焦它並切到這個 worktree;沒有就開一個新的存放庫 Tab。(2026-12-11,#640:「沒有就開一個新的存放庫 Tab」由 ADR-0036 取代:從新分頁開啟時,那個新分頁原地變成存放庫 Tab,不另開;存放庫已有 Tab 時聚焦它,並關掉這個新分頁。)開啟、切換、還原排成一列依序執行，每一個都看得到前一個留下的 Tab。
- **最近使用清單記存放庫。** 記的是主 worktree 的路徑(bare 存放庫沒有主 working tree,記開啟的那個 worktree;submodule 也一樣:git 把它在 superproject `.git/modules` 底下的 git dir 列成「主 worktree」,那不是 working tree,所以 `identifyRepository` 對它回答沒有主 worktree)。known set 仍然記下 Tab 顯示過的每個 worktree,因為圖形的 per-repo 狀態(欄寬、隱藏的 remote、Repository Settings)以 working tree 路徑為鍵;所以清單不再等於 known set,而是 [recentRepos.ts](../../apps/desktop/src/recentRepos.ts) 自己存的一份存放庫清單(workspace 層的 `desktopRecentRepositories`),列出時只列仍在 known set 裡的。#394 時的 `desktopRecentRepos` 只存順序，第一次讀到新 key 不存在時，以舊版會列出的樣子(順序，加上沒有順序的 known repository 依路徑排)當起點，之後不再讀它;舊版把 linked worktree 當成自己的存放庫開過，所以起點裡的每一格再問一次 git,linked worktree 換成它的主 worktree(重複的只留一個)。git 說不出來時(bare、資料夾不在)照原樣留著。(2026-12-23,#763、#765:這份清單不變。Home 頁另有一份每列一個 worktree 的最近變更清單,點一列照上一條開啟;掃描目錄找到的存放庫只列在那裡,開啟時才記進這份清單,見 ADR-0047。)
- **分頁清單每一格記住存放庫與目前的 worktree**(`openTabs` 的 `tabs: [{ repo, worktree }]`)。舊格式的 `repos: [路徑]` 讀成存放庫與 worktree 都是那個路徑;還原時問過 git 之後，把存放庫改成它真正的主 worktree,兩格屬於同一個存放庫的(舊版的兩個 worktree Tab)合成一個 Tab,留下排在前面的那一格;git 這次說不出來時，存過的存放庫留著不改，下一次主 worktree 仍找得到。開啟資料夾時 git 說不出來，就找顯示著這個資料夾、或存放庫就是它的 Tab,不另開一個。目前的 worktree 不能用、主 worktree 可以時，回到主 worktree。
- **每個 Tab 交給圖形的 `RepoSource` 回答這個存放庫的 worktree**,不是整個 known set,也不是單一路徑:Worktrees 側檢視最後一次列出、可以切過去的那些(不是 bare、不是 prunable),目前的 worktree 排第一，還不在 known set 裡的以新 repo 的狀態(`{ columnWidths: null }`)出現。`getBootRepo` 仍只回答目前的 worktree。頁面送來 `selectRepo` 時，指向其中一個 worktree 的放行 —— 但不是交給 dispatch,而是當成在 Worktrees 側檢視點了它，由 Tab 切換;其他的照樣在 channel 上擋下、寫 log。
- **`branchFilterStore` 的前提改成「同一個 working tree 同一時間至多由一個 Tab 顯示」。** 篩選以 working tree 路徑為鍵;存放庫至多一個 Tab、Tab 一次只顯示一個 worktree,所以兩個實例不會共用同一筆。之後「在新分頁開啟 worktree」(#516)會讓同一個存放庫出現第二個 Tab,它必須守住這一條:同一個 working tree 不能同時在兩個 Tab 裡。
- **頁面到 host 的 worktree 請求是一個帶 `action` 的 command**(`sideViewWorktree`,`switch` / `reveal` / `copyPath`),只能指名 host 最後一次列出的那一列:host 以路徑比對，比對不到就什麼都不做。(2026-12-11,#641 修訂:原本寫「之後的新增、移除、Lock、Prune(#509–#511)只需擴充 `action`」,實際只有指名一個列出的 worktree 的動作是這樣。)那些動作擴充了 `action`,現在是 `switch` / `openInNewTab`(#516)/ `reveal` / `copyPath` / `remove`(#510)/ `lock` / `unlock`(#511)(`SideViewWorktreeAction`)。不從列出的那一列出發的請求各是自己的 command([protocol.ts](../../packages/webview/src/desktop/sideViews/protocol.ts) 的 `SideViewRequest`):新增是 `sideViewAddWorktree`(#509,`branch` 是 host 讀到的一個分支,或 `null` 由 host 問),Prune 原本是 `sideViewPruneWorktrees`(#511;2026-12-31 併入清理對話框後移除,見 ADR-0045 的補記),另有 `sideViewAddWorktreeAtCommit`(#513,在一個完整 hash 上建新分支並新增 worktree)與 `sideViewSwitchToHoldingWorktree`(#512,git 因另一個 worktree 持有分支而拒絕 checkout、移動或刪除時,切到那個 worktree;host 只接受它當下列出的存放庫的 worktree)。

## 補記(2026-12-09,#590)

**切換是全有全無，順序改成「先建新的，再 dispose 舊的」。上面「舊的 dispose,新的以新的 worktree 建立」的順序從此不成立;其餘仍然成立。**

- **先建新頁面，建成了才換。** [tabWindow.ts](../../apps/desktop/src/tabWindow.ts) 的 `show` 先以新的 worktree 建 graph 頁面，成功後才寫 Current repository、換掉 Tab 的頁面、dispose 舊的(dispose 失敗照舊只記 log,Tab 留在新的 worktree)。建頁面丟例外時 Tab 原封不動：舊頁面沒被 dispose,worktree 與 Current repository 都沒變，之後可以再切。新分頁原地變成存放庫 Tab(`becomeRepoTab`,ADR-0036)同理：先建好圖形頁面，再 `rekey` 並換上，最後才 dispose Welcome 頁。
- **`switchWorktree` 回帶原因的 `TabSwitch`**:`switched`、`shown`(已經顯示)、`kept`(忙碌、使用者留下)、`gone`(沒有這個存放庫 Tab,或問的期間關掉了)、`standalone`(#516)、`elsewhere`(別的 Tab 顯示著它，改聚焦那個)、`{ unusable }`(#610:不是這個 Tab 的存放庫現在能顯示的 worktree,帶 `WorktreeUnusable` 原因，Tab 留在原處);建頁面失敗是 reject,不是其中一種。graph instance 的 Worktrees 側檢視只看「切了沒」與 `{ unusable }` 的原因(依原因說明),其餘原因寫進 log。
- **Tab 的存放庫與是否獨立只存在 `TabStates`。** `RepoTabContent.repository` / `standalone` 是讀 `TabStates.repositoryOf` / `isStandalone` 的 getter,不另存一份;改存放庫一律經 `TabStates.setRepository`。還原時不論顯示圖形或 notice,都把 Tab 的存放庫告訴 `TabStates`。

## 補記(2026-12-09,#606)

**還原時「兩格屬於同一個存放庫的合成一個 Tab」有一個例外，另外補兩條去重。上面分頁清單那一條的其餘仍然成立。**

- **以自己為存放庫存下的 linked worktree,以獨立 worktree Tab 回來。** 一格存下的存放庫等於它自己的路徑(上次開啟時 git 說不出來而以路徑為鍵，或 #506 前的舊格式),這次 git 卻說它是 linked worktree、主 worktree 是別的資料夾，而同一次還原裡同一個存放庫另有一格以存放庫 Tab 回來時，它不併入那個 Tab,而以獨立 worktree Tab(#516,鍵 `standalone:<路徑>`、存放庫為主 worktree)回來，照清單順序排。存放庫 Tab 是同一個存放庫裡第一格不屬於這種的;全屬於這種時是第一格，其餘都以獨立 Tab 回來。存下的資料分不出「舊格式」與「上次 git 說不出來」,兩者一起這樣處理，不會丟掉任何 Tab。
- **git 這次說不出來的一格，存下的存放庫正是另一格(git 說得出來)的存放庫時，以那一格的鍵(common dir)合併**,照上面的規則留下排在前面的那一格，不另開一個以路徑為鍵的 Tab。
- **去重也看要顯示的 working tree,不只看鍵。** 存放庫 Tab 存下的 worktree 不在了而退回主 worktree,另一格又是顯示同一個資料夾(拼法不同也算，比對的是 `resolve` 的拼法)的獨立 Tab 時，只帶回存放庫 Tab —— 它是這個存放庫唯一能切換 worktree 的 Tab;那一格原本在前面時，聚焦存放庫 Tab。

## 補記(2026-12-11,#610)

**「切換之前先問」的第一件事從側檢視移到 Tab:上面那一條說 core 的 `worktreeUnusable` 比對資料夾的 common dir 與 Tab 的存放庫，現在比對的是 Tab 的鍵，而且由 [tabWindow.ts](../../apps/desktop/src/tabWindow.ts) 自己問;其餘仍然成立。**

- **`switchWorktree` 與 `openStandalone` 自己確認。** 兩者都經注入的 `unusable`(core 的 `worktreeUnusableIn`):從存放庫的 common dir 列出它的 worktree,確認資料夾列在其中、不是 bare、不是 prunable、還在、是 working tree 的頂端、common dir 等於 Tab 的鍵。不是就回 `{ unusable: 原因 }`,Tab 不動、不開新 Tab;呼叫端(側檢視、圖形、移除 worktree)不再各自先檢查。git 列得出清單卻沒有列它(手動搬走或複製的 worktree,common dir 仍相同)時，原因是新增的 `notListed`。原因到訊息的對應只有一處([worktreeRefused.ts](../../apps/desktop/src/worktreeRefused.ts),切換與開新 Tab 各一句),側檢視與移除 worktree(切不回主 worktree 時)都用它。
- **確認有時限。** 它在開啟、切換、還原的同一列裡跑，消失的網路磁碟上的資料夾可能永遠不回答，所以與還原的檢查一樣等 `STORED_CHECK_MS`(5 秒);時間到或失敗都表示沒有東西說它不能顯示，照常切換或開啟(與還原時 git 不回答就照存的顯示一致，也與加上檢查前的行為一致),不以 `missing` 拒絕 —— git 只是慢時那個訊息是錯的;後面排隊的動作照常進行。
- **以 Tab 的鍵比對，不從 Tab 顯示的資料夾重新找 common dir。** 顯示的資料夾可能已被刪除，那時找不到 common dir,舊的比對會把同存放庫的其他 worktree 說成「屬於另一個存放庫」。git 當初說不出存放庫(以路徑為鍵)的 Tab,改問 git 它顯示的資料夾或存放庫;都說不出來時視為另一個存放庫的。
- **「可切換」只有一條規則。** core 的 `listedWorktreeUnusable`(非 bare、非 prunable)是交給圖形的 worktree、側檢視的 `switchable` 欄位與切換前檢查共用的第一步。
- **開啟資料夾時，顯示著它的 Tab 若是另一個存放庫的(git 現在給的鍵不同),不重用那個 Tab。** 資料夾開在它真正存放庫的 Tab(沒有就新開),原 Tab 的鍵與存放庫不變。獨立 worktree Tab 的鍵是 `standalone:<路徑>`,不是存放庫的，所以以它記下的存放庫比對：名稱相同就是同一個，不同時再問 git 那個存放庫的鍵。
- **這是「同一個 working tree 同一時間至多由一個 Tab 顯示」的例外。** 原 Tab 仍顯示著那個資料夾(它的圖形是舊存放庫的),新 Tab 也顯示它，兩個 Tab 以同一個路徑為 `branchFilterStore` 的鍵。驗收要求原 Tab 不變，所以接受這個例外;原 Tab 下一次切換或關閉後就不再重疊。因此「另一個 Tab 已顯示它」(`switchWorktree` 回 `elsewhere`、`openStandalone` 聚焦那個 Tab)只算同一個存放庫的 Tab;另一個存放庫的 Tab 顯示著同一個資料夾，不擋新存放庫的 Tab 切回它。

## 補記(2026-12-21)

**切換仍然重新載入頁面，但側檢視欄的樹回到使用者離開時的樣子。各段的開合另由 #744 記在 app 層(`desktopSideViewSections`,新 Tab 與下次啟動也照它開),所以下面「為什麼未來的讀者會困惑」第二條說 Worktrees 段的開合回到預設，這一點從此不成立;圖形的捲動位置與展開的 CDV 仍然不保留。**

- **量測過，重新載入不是切換慢的原因。** 首圖計時(#490)顯示，從頁面開始載入到圖形發出 `loadBranches` 約 15ms;切換的 1.0–1.5 秒幾乎都花在重新讀分支與 commit。所以沒有改成在頁面內換 repo:那樣省不到多少時間，卻要推翻本 ADR「每一處都不必學會換 repo」的理由。使用者感受到的「整個 Tab 重刷」,是側檢視欄在讀取期間空白、之後又以預設的開合出現。
- **頁面回報、Tab 保存、下一頁帶入。** 側檢視在使用者改變狀態時，送出不屬於 `SideViewRequest` 的 `sideViewUi`([protocol.ts](../../packages/webview/src/desktop/sideViews/protocol.ts) 的 `SideViewUi`):Branches 樹的展開覆寫(以列的 key)、展開的 stash(以 id)、各段的捲動位置。各段開合不在其中：那是 app 層的 `SideViewSectionsOpen`,跨 Tab 共用，與這裡只屬於一個 Tab 不同。展開立即送，捲動停下 150ms 後才送。[main.ts](../../apps/desktop/src/main.ts) 以 Tab 的 view 為鍵存在 `WeakMap` 裡，不經過 instance —— view 在切換前後不變,instance 則會換掉;新頁面以 `sideViewUi` 全域變數(和 `sideViewLayout`、`sideViewSections` 同一種方式)取得它。只存在記憶體，不跨工作階段。
- **這些狀態在 worktree 之間共用是成立的。** 分支、remote、stash 屬於存放庫(common dir),所以 Branches 樹列的 key 與 stash 的 id 切換前後指的是同一個東西;列出的已經不在了,stash 照舊捨棄，展開覆寫只是用不上。分支篩選不在其中：它照舊以 working tree 路徑為鍵,由 `branchFilterStore` 決定。
- **捲動等到那一段可以捲動時才恢復**:列表到了而且該段展開時。關著的段一直保留它要恢復的位置，回報時也帶著，直到使用者打開它。帶入的展開 stash,在列表列出它之後才去要檔案(每個 stash 一次)。
- **舊頁面晚到的回報照樣收下。** 切換後才到達的 `sideViewUi` 由新頁面的 `deliver` 收到，存進同一個 view 的位置;它就是使用者在舊頁面最後留下的狀態。

## 補記(2026-12-31)

**分頁的標題，與從選單列圖示開啟的 worktree。其餘仍然成立。**

- **存放庫 Tab 切到 linked worktree 時，標題是「存放庫名稱 分支名稱」。** 只寫資料夾名稱時，看不出是哪個存放庫。detached HEAD 用縮寫的 commit;使用者替那個 worktree 取了名稱就用那個名稱。分支取自 Worktrees 側檢視最後一次列出的那一份，畫分頁列時不問 git;還沒列出之前先寫資料夾名稱([tabTitles.ts](../../apps/desktop/src/tabTitles.ts))。
- **獨立 worktree Tab 仍以資料夾名稱標示，和別的 Tab 同名時前面加上存放庫名稱。** 幾個存放庫為同一件工作各開一個同名的 worktree 資料夾時，原本的分頁列看起來像同一個分頁開了好幾次。
- **從選單列圖示開啟 linked worktree,開的是獨立 worktree Tab**(`TabWindow.openListed`),不把存放庫 Tab 切換過去。已經有 Tab 顯示它就聚焦那個 Tab,包括正停在它上面的存放庫 Tab;前景是空的新分頁時，新分頁原地變成它。主 worktree 照舊開在存放庫 Tab。Home 頁的最近變更清單不變，仍在存放庫 Tab 裡切換。

## 為什麼未來的讀者會困惑

- **ADR-0027 的 #393 補記說每個 Tab 的 `RepoSource` 只含自己，這裡卻含整個存放庫的 worktree。** 那條的目的是不讓圖形切到別的 Tab 可能開著的 repo;同一個存放庫的 worktree 不會開在別的 Tab(存放庫至多一個 Tab),而且切換不經過圖形自己的流程，而是整個 instance 換掉，所以那條要防的事不會發生。那條補記裡「為什麼不把 `selectRepo` 轉給分頁」的理由 —— 要替圖形補一條把它拉回原 repo 的撤銷路徑 —— 在這裡也不成立：切換之後頁面整個以新的 worktree 重新載入，沒有東西要拉回。
- **切換 worktree 會重新載入頁面，不是在頁面裡換 repo。** 在頁面裡換要讓 watcher、側檢視、working tree 面板、fetch 計時器、askpass 路由、檔案歷史與 blame 都學會改綁 repo,每一個都是一處可能漏掉的地方;重建 instance 只需要 Tab 已經有的「把 notice 換成圖形」那條路。代價是切換時圖形重新載入，滾動位置與展開的 CDV 不保留，而 Worktrees 段的開合回到預設(有 linked worktree 就展開)。
- **known set 裡有 linked worktree,最近使用清單卻沒有。** 兩者在 #394 時是同一個集合(ADR-0027 的 #394 補記)。現在 known set 是「有圖形狀態的 working tree」,清單是「使用者開過的存放庫」,後者另存一份。

## 考慮過但否決的方案

- **一個 worktree 一個 Tab。** #506 的第一版。維護者否決(#503 的討論):同一個存放庫的分支、stash、remote 在每個 worktree 都一樣，開成好幾個 Tab 只是讓同樣的東西重複出現;VS Code 的 Source Control Repositories 也是把 worktree 列在存放庫底下。在新分頁開啟 worktree 仍會有(#516),但那是使用者明確要的。
- **linked worktree 不進 known set,圖形狀態跟著主 worktree。** 這樣最近使用清單可以繼續等於 known set。但圖形的 per-repo 狀態裡有些本來就是 per-working-tree 的(欄寬之外，還有 Repository Settings 的覆寫、CDV 的高度),而且 core 有好幾處以 `getRepos()[repo]` 判斷 current repo 是否已知(`commandKit`、`messageHandler`),全都要改。
- **以主 worktree 的路徑當存放庫的身分。** 不必另外問 common dir,但 bare 存放庫沒有主 working tree 可以當身分;common dir 是 git 自己用來認定「同一個存放庫」的東西，每一種存放庫都有。
