# GING

一個 VS Code 擴充功能,在編輯器內顯示 git commit 圖形,並整合原生的原始檔控制側邊欄。同一份程式碼也用來產出獨立的桌面版 Git GUI,所以 VS Code 只是 GING 的宿主(**Host**)之一。以下標為 VS Code host 專屬的詞與小節,桌面 host 不適用;標為桌面 host 專屬的反之。同一個詞在桌面 host 另有說法時,寫在該詞的 **桌面 host** 段落([#291](https://github.com/0Miles/vscode-ging-git-view/issues/291))。

工作區裡常同時開著多個存放庫,而「目前是哪一個存放庫」這件事在 VS Code 和 GING 各有一套答案,兩者不一定一致。以下詞彙就是為了把它們釘開。

## Language

### GING 跑在哪裡

**Host**:
GING 執行在其中、並向它要設定、儲存、提示、開檔等能力的應用程式 —— 目前是 VS Code,另一個是桌面版。中文寫作「宿主」。GING 向它要的能力就是 host ports。
這個檔裡另外兩種 host 不是它:單寫 host 或「host 端」時,指的是與 webview 相對、跑 git 的那一側(在 VS Code 裡是 extension host 行程);**Pull request provider** 裡的 host 是 remote 所在主機的名稱。所以指這個意思時不單寫 host,寫「VS Code host」「桌面 host」或「宿主」。
_Avoid_: platform, 平台, 編輯器

**`ging` 命令**:
從終端機在桌面版開啟存放庫的命令([#710](https://github.com/0Miles/vscode-ging-git-view/issues/710))。`ging` 開啟終端機所在資料夾的存放庫,`ging <path>` 開啟該路徑的(相對路徑以終端機的資料夾解析);其他 switch 原樣交給 app。開的是不是存放庫、開在哪一個 Tab,和其他啟動一樣由 app 決定:app 已在跑時交給它，開在既有的視窗，記一筆 `launch: repository …`。命令一啟動 app 就結束，終端機立刻回來;app 與終端機脫離。
它是 app 資源裡的 **shim**(`resources/bin` 的 `ging`,Windows 是 `ging.cmd`),只把參數接在 `--ging-cli` 後面交給 app 自己的執行檔;參數由 app 的 main process 解讀、再以脫離終端機的方式重新啟動自己(`cliShim.ts`),因為安裝包關掉了 `RunAsNode` fuse(#708),而批次檔讀不好自己的參數。放上 PATH 的方式依平台:.deb 的 `/usr/bin/ging` 連到 shim;Windows 安裝程式把 shim 的資料夾加進使用者 PATH,解除安裝時移除;macOS 由應用程式選單的「Install 'ging' Command in PATH」在 `/usr/local/bin` 建立連結。AppImage 沒有。桌面 host 專屬。
_Avoid_: CLI, code 命令, launcher

### 存放庫的身分

**Focused repository**:
使用者在原生「原始檔控制存放庫」清單中選取的那個存放庫。同一時間**至多一個** —— 該清單的多選改變的是哪些存放庫可見,不是誰被聚焦。VS Code 只在它**改變**時通報,重複選取同一個不會有任何訊號。VS Code host 專屬。
_Avoid_: selected repository, current repository

**Active repository**:
VS Code 整體認定的當前存放庫 —— 取 focused repository 與「作用中編輯器所屬存放庫」兩者中較晚變動的那一個。它決定狀態列、變更數徽章等原生 UI 顯示誰。擴充功能無法指定它。VS Code host 專屬。
_Avoid_: current repository, focused repository

**Current repository**:
GING 正在處理的存放庫 —— 圖形顯示它,分支、remote 與 stash 側檢視也一併跟隨它,不跟著作用中的編輯器走,這和 inline blame 刻意不同,見 **Known repository**。它會跨工作階段保存,所以重新開啟的面板會回到同一個存放庫。它與 focused repository 各自獨立:通常同步,但在圖形內自行切換存放庫時就會分岔,而 GING 無法把 focused repository 拉回來對齊。
跨工作階段保存下來的是一個**路徑字串**,不是一個保證仍然成立的存放庫 —— 目錄可能在兩次工作階段之間被刪除,或不再掛載。字串到 current repository 的解析由 `resolveCurrentRepo` 負責;問「現在的 current repository 是誰」一律以它的結果為準,不是 `workspaceState` 裡存著的東西。解析不通過時它是 `null`,而那個字串**留著不刪** —— 沒有任何探測能把「已被刪除」與「現在連不上」分開。
**桌面 host**:每個 **Tab** 各有一個 current repository,也就是 Tab 的存放庫底下目前顯示的那一個 **Worktree**;在同一個 Tab 內可以切換到同一存放庫的其他 worktree,不開新 Tab([#506](https://github.com/0Miles/vscode-ging-git-view/issues/506))。跨工作階段保存的是分頁清單，每一格記住存放庫(主 worktree 的路徑)與目前 worktree 的路徑字串;目前的 worktree 解析不通過、主 worktree 可以時，回到主 worktree。
_Avoid_: graph repository, active repo, last active repo

**Known repository**:
GING 已探索並納入管理的存放庫。來源(VS Code host 專屬)有二:工作區搜尋,以及內建 git 擴充功能已開啟的所有存放庫(含 submodule 與 worktree)。只有 known repository 能出現在存放庫選單中,但明確指名的路徑仍可繞過此集合直接開啟。
這個集合同樣是跨工作階段保存的,所以它也可能列著已經不存在的目錄 —— 集合成員的身分不等於路徑仍然可用,兩者一樣由 `resolveCurrentRepo` 那組判準來分。圖形開機時要落在哪一個存放庫,由 host 端的 `pickBootRepo` 決定後送給 webview;webview 不從這個集合裡自己挑,它拿不到檔案系統。
編輯器內的 inline blame 跟著編輯器走,不跟著 current repository 走:檔案一律在包含它的最深 known repository 裡 blame(submodule 與 worktree 裡的檔案因此用它自己的存放庫),不屬於任何 known repository 的檔案就不顯示;圖形在那期間顯示哪一個存放庫都不影響它。
同一個存放庫的不同路徑拼法(經由 symlink / junction,或 Windows 上的 8.3 短檔名、不同大小寫)算同一個 known repository:先加入的拼法留在集合裡,另一種拼法不再重複加入 —— 每條加入集合的路(內建 git、工作區搜尋、工作區監看)都經過同一個判斷([#521](https://github.com/0Miles/vscode-ging-git-view/issues/521));以另一種拼法開啟的檔案,也比對得到這個存放庫,巢狀的 worktree / clone 只以另一種拼法被知道時也歸到最內層的那一個。
工作區監看移除存放庫後,內建 git 仍開著、仍在磁碟上的存放庫會立刻加回集合,不等內建 git 再回報。
**桌面 host**:主要來源是使用者曾開啟、clone 或 init 的資料夾,包括從命令列指名開啟的;此外還有三條路會把 worktree 加入集合:`openRepo` 開啟一個 worktree 時,連同它所屬存放庫的主 worktree 一起加入;`show` 把 Tab 切換到另一個 worktree 時,加入切換過去的那個 worktree;最近使用清單從舊格式遷移時,清單上每個 linked worktree 所屬存放庫的主 worktree 也加入([#506](https://github.com/0Miles/vscode-ging-git-view/issues/506))。使用者在 **Home 頁** 指定的 **掃描目錄** 不是來源:掃描找到的存放庫只列進 **最近變更清單**,不加入集合,從清單開啟時才加入([#765](https://github.com/0Miles/vscode-ging-git-view/issues/765),ADR-0047)。Submodule 也因此要各自明確開啟,不會像 VS Code host 那樣自動列入。**最近使用清單**記的是**存放庫**(主 worktree 的路徑),不記個別的 worktree:從 linked worktree 開啟時，記的是它所屬的存放庫;Tab 顯示過的 worktree 也在集合裡(圖形的狀態存在那裡),但不列在清單上([#506](https://github.com/0Miles/vscode-ging-git-view/issues/506))。
_Avoid_: discovered repo, tracked repo

**Worktree**:
存放庫底下的一個 working tree(`git worktree`)。一個存放庫有一個**主 worktree**(bare 存放庫的主 worktree 沒有 working tree)與零到多個 **linked worktree**,它們共用同一個 common dir(`git rev-parse --git-common-dir`),所以存放庫的身分是 common dir 解析後的實際路徑,不是哪一個 worktree 的路徑。兩個 host 共用這個詞:VS Code host 的 known repository 把每個 worktree 各列一個;桌面 host 的 **Tab** 以存放庫為單位,worktree 在 Tab 內切換([#506](https://github.com/0Miles/vscode-ging-git-view/issues/506))。
_Avoid_: working copy, checkout

**Tab**:
桌面 host 分頁列上的一格，有自己的 view。開著一個**存放庫**的 Tab 是有自己圖形的工作空間;還沒開存放庫的 Tab 是 **新分頁**;另有一種 **設定分頁**,內容是設定頁，至多一個，再按一次「設定…」就聚焦它(ADR-0036)。關掉前景的 Tab,不論哪一種，都回到它之前在前面的那一個，不是旁邊的(ADR-0036)。視窗永遠至少有一個 Tab([#501](https://github.com/0Miles/vscode-ging-git-view/issues/501))。以下說的是存放庫 Tab:它有一個**目前的 worktree**,就是它的 current repository:圖形、側檢視、working tree 面板與檔案監看都跟著它;在 Worktrees 側檢視點另一個 worktree,就在同一個 Tab 內切換,不開新 Tab。分頁列上以存放庫名稱標示，切到 linked worktree 時是「存放庫名稱 分支名稱」(detached HEAD 用縮寫的 commit,ADR-0034)。同一個存放庫(以 common dir 認定,見 **Worktree**)同一時間**至多開在一個**分頁,所以同一個 working tree 同一時間也至多由那個存放庫的一個分頁顯示([#506](https://github.com/0Miles/vscode-ging-git-view/issues/506));資料夾被換成另一個存放庫的之後，原來顯示它的分頁不動，新存放庫的分頁也可以顯示它(ADR-0034 的 #610 補記)。**獨立 worktree 分頁**是另一種 Tab,不算在「同一個存放庫至多一個分頁」之內:從 Worktrees 側檢視的「在新分頁開啟」或 **選單列圖示** 的清單打開(在獨立 worktree 分頁裡用分支選單的「Checkout in New Worktree…」新增的 worktree,也開在新的獨立 worktree 分頁，裁決 592-1,[#613](https://github.com/0Miles/vscode-ging-git-view/issues/613)),只顯示那一個 worktree,不能切換，沒有 Worktrees 側檢視;分頁列上以 worktree 圖示和資料夾名稱標示(和別的分頁同名時，前面加上存放庫名稱),跨工作階段保存為獨立分頁。它顯示的 working tree 不再由存放庫 Tab 顯示：在存放庫 Tab 點它，或從 Open Folder、最近使用清單、最近變更清單開啟它，都是聚焦那個獨立分頁([#516](https://github.com/0Miles/vscode-ging-git-view/issues/516))。跨工作階段保存的分頁清單只有存放庫 Tab(含獨立 worktree 分頁),不含新分頁與設定分頁。中文寫作「分頁」—— 與 **Loaded commit window** 所避用的「分頁」(分頁載入)無關。桌面 host 專屬。
_Avoid_: window, 視窗, panel

**新分頁**:
還沒開存放庫的 **Tab**,內容是 **Home 頁**。它和存放庫 Tab 一樣在分頁列上可以聚焦、可以關閉，每個新分頁有自己的 view,所以同時開著的兩個新分頁各自獨立。在它裡面以 Open Folder、最近使用清單、最近變更清單、Clone 或 Init 開啟一個存放庫:那個存放庫還沒開在別的 Tab,新分頁就原地(同位置、Tab 數不變)變成它的 Tab;已經開在另一個 Tab,就聚焦那個 Tab、關掉這個新分頁。它發起的 clone 屬於它：進度畫在它上面，帳密提示也問在它裡面，切到別的 Tab 時 clone 在背景繼續;關掉它之前先問「取消 clone 並刪除資料夾？」,答應了才取消它的 clone —— 關閉任何忙碌的 Tab 都和切換它一樣先詢問([#589](https://github.com/0Miles/vscode-ging-git-view/issues/589))。啟動時沒有要開的存放庫、關掉最後一個存放庫 Tab、關掉唯一的新分頁之後，視窗都補一個新分頁並聚焦它。存放庫 Tab 聚焦時從選單 Clone 或 Init,在空的新分頁裡進行(沒有就開一個)。新分頁不跨工作階段保存。分頁列上寫作「新分頁」(英文 New Tab、简体「新标签页」)。桌面 host 專屬([#501](https://github.com/0Miles/vscode-ging-git-view/issues/501),ADR-0036)。
_Avoid_: empty tab, blank tab, 空白分頁, Welcome tab

**Home 頁**:
**新分頁** 的內容，存放庫從這裡開始開啟。置左、兩欄:左欄是 Open Folder、Clone、Init 三個入口、**掃描目錄** 與最近使用清單;主區是啟動時沒開成的說明與 **最近變更清單**(版面見 ADR-0046)。它畫在新分頁自己的 view 裡，不在視窗自己的頁面(分頁列)上，也不再被帶到開著的 Tab 前面([#501](https://github.com/0Miles/vscode-ging-git-view/issues/501),取代 #461 的做法)。原名 Welcome page,只有文件改稱 Home 頁:程式識別名稱仍是 `welcome*`(包括協定、`data-ging-page="welcome"` 與 l10n 的 `desktop.welcome.*`),既有 ADR 與程式註解裡的 Welcome page 就是這一頁(ADR-0046)。UI 字串裡沒有這個名稱，分頁列上寫的是「新分頁」。對應 VS Code host 的 ADR-0011。桌面 host 專屬。
_Avoid_: Welcome page, 歡迎頁, 首頁, start page, empty state

**最近變更清單**:
**Home 頁** 主區的清單，標題是「最近變更」(英文 Recent Changes、简体「最近更改」):每列一個 **Worktree**,依 **活動時間** 由新到舊排序，寫出存放庫名稱、分支、路徑、多久以前變更，並標記有未提交變更的。存放庫的來源是最近使用清單與 **掃描目錄**,以 common dir 認出同一個存放庫，同一個 worktree 只列一次;沒開啟過的 linked worktree 也列，bare、prunable 與資料夾不在的不列。點一列就開啟那個 worktree,和從最近使用清單開啟走同一條路。它不是最近使用清單(左欄的「最近使用」):那一份每列一個存放庫，依最後開啟的時間排序。桌面 host 專屬([#763](https://github.com/0Miles/vscode-ging-git-view/issues/763),來源的合併見 ADR-0047)。
_Avoid_: 最近使用清單, 最近開啟清單(兩者都是左欄那一份), recent worktrees

**活動時間**:
一個 **Worktree** 最後一次變更的時間，**最近變更清單** 依它排序。它是以下兩者中較晚的一個:HEAD reflog 最後一筆紀錄的時間(沒有紀錄時用 HEAD commit 的時間),與 `git status` 列出的變更檔(含未追蹤)中最新的 mtime。`git status` 逾時或讀不出來時只用前者;兩者都沒有的 worktree 排在最後，不寫時間。commit、checkout、reset、merge、rebase、pull 會改變它，fetch 不會 —— 所以取的是紀錄裡的時間，不是 `logs/HEAD` 這個檔案的 mtime:fetch 觸發的 gc 會重寫那個檔案([#764](https://github.com/0Miles/vscode-ging-git-view/issues/764))。桌面 host 專屬。
_Avoid_: 最後開啟時間, 最後修改時間, commit 時間

**掃描目錄**:
使用者在 **Home 頁** 左欄加入的根目錄(如 `~/code`),底下的存放庫與它們的 worktree 列進 **最近變更清單**,不必先開啟過，也不因此成為 **Known repository**。更新採混合做法:低頻率的淺層監看([#766](https://github.com/0Miles/vscode-ging-git-view/issues/766)),加上 Home 頁顯示時掃描;深度、間隔與讀不到時的處理見 ADR-0047。刻意不叫「工作目錄」:那是 git 的 working directory / working tree 的中文說法，會和 **Worktree** 混淆，而掃描目錄本身通常不是存放庫。英文 Scan Directories、简体「扫描目录」。桌面 host 專屬([#765](https://github.com/0Miles/vscode-ging-git-view/issues/765))。
_Avoid_: 工作目錄, 工作區, workspace, working directory, 監看目錄

**選單列圖示**:
macOS 選單列(螢幕頂端右側)上的 GING 圖示，在設定頁的「macOS」項目開啟，預設關閉。點它看到 **最近變更清單** 的前 8 筆(同一份資料、同一個順序),點一筆就開啟那個 **Worktree**:linked worktree 開成獨立 worktree 分頁，主 worktree 開在存放庫的 **Tab**,已經有分頁顯示它就聚焦那個分頁(從 Home 頁點同一筆則是在存放庫的 Tab 裡切換過去);下面是顯示 GING、設定與結束。圖示開著時，關閉主視窗只是把它藏起來，Tab、clone 與正在跑的 git 都留著(ADR-0048)。同一處的「不在 Dock 上顯示 GING」打開時，它一定顯示，是回到 GING 的入口(ADR-0049)。英文 menu bar icon、简体「菜单栏图标」。程式裡的 `tray*` 來自 Electron 的 `Tray`,只當識別名稱用。桌面 host 專屬，只有 macOS 有([#753](https://github.com/0Miles/vscode-ging-git-view/issues/753))。
_Avoid_: tray, 系統匣, 狀態列圖示, 通知欄圖示

**Host prompt**:
宿主替 core 向使用者問的一個問題:從清單挑一列或幾列(pick、pickMany)、在幾個按鈕之間選一個(choose)、或輸入一行字(input),都經過 `Prompts` port。問的是 core 的命令服務與 askpass,不是圖形。VS Code host 用原生的 quick pick、輸入框與 modal;桌面 host 畫在 webview 的 **host prompt overlay** 裡 —— 疊在圖形的對話框之上,一次一個,先來先問,不取代、也不關閉圖形的對話框([#390](https://github.com/0Miles/vscode-ging-git-view/issues/390),ADR-0031)。
圖形自己的對話框(webview 的 `#dialog`)不是 host prompt:那是圖形為自己的動作問的,只有一格。
_Avoid_: dialog, 對話框(這兩個詞留給 `#dialog`)

**指令選單**:
桌面 host 上按 `Ctrl/Cmd+P`(或加 Shift)開啟、打字尋找並執行命令的清單，操作方式比照 VS Code 的 command palette。列的就是應用程式選單裡現在能執行的項目，畫在聚焦 **Tab** 的 **host prompt** overlay 裡，但不是問題:點外面就關閉，也不會把 Tab 標成等待回答(ADR-0051)。介面文字沿用 VS Code 的譯名:「命令選擇區」、简体「命令面板」、英文 Command Palette。桌面 host 專屬。
_Avoid_: quick open, 快速開啟

**Working tree panel**:
桌面 host 上每個 **Tab** 的側檢視欄最上面的「變更」(Changes)檢視,與 VS Code 的「變更」檢視在原始檔控制側邊欄的位置相同(ADR-0042):列出 current repository 已暫存(staged)、未暫存(unstaged,含未追蹤)與衝突中的檔案,整檔 stage / unstage、捨棄未暫存的變更(先問;未追蹤的檔案會被刪除),清單或依資料夾的樹狀顯示，資料夾可以整個處理,並 commit 已暫存的內容([#403](https://github.com/0Miles/vscode-ging-git-view/issues/403),ADR-0031),或 amend 上一個 commit,可選擇 sign off([#407](https://github.com/0Miles/vscode-ging-git-view/issues/407))。它是桌面 host 的「原始檔控制檢視」:圖形的 Open Source Control View 在 VS Code host 打開 VS Code 的原始檔控制檢視,在桌面 host 打開它。點 staged 或 unstaged 的檔案列,在 diff viewer 打開它的改變(#460),在那裡一個一個 stage 或 unstage 它的 **hunk**([#406](https://github.com/0Miles/vscode-ging-git-view/issues/406));行級不做。
衝突中([#410](https://github.com/0Miles/vscode-ging-git-view/issues/410)),衝突檔可以用 **merge tool** 或 **merge editor** 開啟(按鈕照預設規則，右鍵選單兩種都列,[#411](https://github.com/0Miles/vscode-ging-git-view/issues/411)),或直接標記為已解決(整檔 stage,檔案裡還有衝突標記時先問);進行中的 merge、rebase、cherry-pick、revert 可以在這裡 Continue 或 Abort。中文寫作「working tree 面板」。桌面 host 專屬。
_Avoid_: SCM view, source control panel, 暫存區面板

**Hunk**:
一個檔案的 diff 裡,git 切出來的一段(`@@` 開頭的那一段):改動的行加上前後各三行 context,兩段相距不到六行時 git 會把它們併成一段。stage / unstage 的最小單位就是它 —— 是 git 的 hunk,不是 diff viewer 自己算出來、畫成色塊的那些「改變」,兩者的邊界不一定相同。一個 hunk 只在檔案的 diff 仍是顯示時那一份的時候才套用;檔案在那之後改過,就拒絕並重新顯示(ADR-0027)。新檔、刪除、rename、binary、衝突中的檔案沒有自己的 hunk,只能整檔。中文照寫 hunk,UI 上是「區塊」(zh-cn「块」)。桌面 host 專屬。
_Avoid_: block(VS Code 的 Stage Block 指的是 editor 的改變,不是 git 的 hunk), chunk, 片段, 行範圍

**Merge tool**:
使用者替 git 設定的外部合併程式 —— `merge.guitool`,沒有就 `merge.tool`,也就是 `git mergetool --gui` 會用的那一個。GING 只交出檔案(`git mergetool`),不替使用者挑工具;結果看工具結束後檔案還在不在衝突中,不看工具說了什麼(ADR-0030)。它不是 **merge editor**:那是宿主自己的 3-way 合併畫面。在桌面 host,有設定 merge tool 時衝突檔預設交給它，沒有設定時預設開 merge editor;兩個入口的右鍵選單都可以指名另一個，指名 merge tool 而沒有設定時說怎麼設定([#410](https://github.com/0Miles/vscode-ging-git-view/issues/410)、[#411](https://github.com/0Miles/vscode-ging-git-view/issues/411),ADR-0027)。桌面 host 專屬。
_Avoid_: merge editor(留給宿主自己的 3-way 畫面), mergetool driver, merge driver(那是 git 的 `merge.<driver>`,另一回事), 合併編輯器

**Merge editor**:
宿主自己的 3-way 合併畫面:VS Code 的，與桌面 host 內建的那一個([#411](https://github.com/0Miles/vscode-ging-git-view/issues/411))。桌面版的蓋在 Tab 的圖形上(diff viewer 的面板):上方左右兩欄唯讀的「目前」(ours)與「傳入」(theirs),各自對 base 標出差異、每塊衝突可勾選接受;下方是可編輯的結果，存檔時寫回並標記為已解決。只收文字檔(三方都是文字、各不超過 5 MiB);binary、一邊刪除、太大的檔案交給 **merge tool**。在桌面 host,沒有設定 merge tool 時衝突檔預設開它，有設定時從右鍵選單指名開它(ADR-0027)。
_Avoid_: merge tool(那是使用者替 git 設定的外部程式), 合併工具, 3-way diff

**File history**:
一個檔案被哪些 commit 改過 —— 從一個起點 commit 往回的 `git log --follow`:從 CDV 的檔案打開的是到那個 commit 為止,從應用程式選單打開的是到 HEAD 為止。每一筆都帶著檔案在**那個 commit** 的路徑:rename 之前是舊名字,點它打開的 diff 讀的也是舊名字。merge 只有在它自己改了檔案時才算一筆 —— 衝突的解法、merge 裡另外做的改動;乾淨合併兩側各自的改動不算,那些改動列在做出它們的 commit 上。它跟的是 git `--follow` 跟得到的:一個路徑,rename 與 copy 往回跟,遇到 rename 之後整次都跟舊名字(ADR-0027 的 #408 補記)。它畫在 Tab 頁面上自己的面板裡,**不是**圖形的路徑篩選:圖形畫什麼、**Navigation** 與 **Loaded commit window** 都不受它影響([#408](https://github.com/0Miles/vscode-ging-git-view/issues/408))。中文寫作「檔案歷史」。桌面 host 專屬。
_Avoid_: file log, path filter, 路徑篩選, blame(那是 **Blame view**)

**Blame view**:
桌面 host 上,唯讀顯示的一個檔案(某個 commit 的,或 working tree 的)每一行前面標出最後改了它的 commit —— `作者, 多久以前 • 摘要`,與 inline blame 的註記同一份文字;同一個 commit 連續的幾行只在第一行寫。滑到註記上看那個 commit 的完整訊息與含這一行的變更,點註記到圖形裡的那個 commit。working tree 的檔案裡還沒 commit 的行寫成「尚未提交的變更」。它是使用者打開的、看整個檔案的檢視;inline blame 是 VS Code host 跟著游標、只標一行的那一個,兩者不互相取代([#409](https://github.com/0Miles/vscode-ging-git-view/issues/409))。中文寫作「blame 檢視」。桌面 host 專屬。
_Avoid_: annotate, file annotations, inline blame(那是 VS Code host 的)

### 分支的狀態

Default branch 是基準;merged 與 inactive 是兩個彼此獨立的事實,一個分支可以兩者皆是、皆非、或只中其一;hidable 則由前兩者推導而來,是唯一決定淡化與隱藏的集合。Redundant 涵蓋 merged 涵蓋不到的那一半,但它不參與 hidable,也不改變畫面的預設呈現。Cleanup candidate 由三個事實一起推導,決定的卻是另一件事 —— 提議刪除誰;它與 hidable 的豁免規則只差一項,兩者不可互換。以上都是算出來的事實;branch filter 則是使用者自己挑的,兩者一起決定圖形看得到什麼。

**Default branch**:
存放庫的主線分支,由 GING 偵測得來,使用者無法指定。它是判定 merged branch 與 redundant branch 的唯一基準;偵測不到時,已合併相關的顯示與隱藏靜默停用,而隨選的查詢據實回報無從判定。
_Avoid_: base branch, merge base, mainline, 主線

**Merged branch**:
tip 已經是 default branch 祖先的分支 —— 換句話說,`git branch -d` 會允許刪除它。判定純看 ancestry:squash merge 與 rebase merge 產出的分支**不算**,即使它們的內容早已進了主線。default branch 自己與其本地對應也不算。
_Avoid_: stale branch, 可刪除分支, 已合入分支

**Redundant branch**:
合併進 default branch 也不會改變任何內容的分支 —— 它已經沒有東西可以貢獻。判定只看當下內容、不看歷史,所以 squash merge 與 rebase merge 產出的分支算,把改動全數 revert 掉的、以及與他人各自寫出相同修改的也算。每個 merged branch 都是 redundant branch,反之不然;而 redundant **不**保證 `git branch -d` 會放行。
_Avoid_: absorbed branch, landed branch, 已落地分支, squash-merged branch

**Inactive branch**:
最後一個 commit 已超過門檻天數沒動的分支。與 merged branch 完全獨立 —— 剛合併的分支是 merged 但不 inactive,長年沒人碰的實驗分支是 inactive 但不 merged。
_Avoid_: stale branch, old branch, 廢棄分支

**Hidable branch**:
是 merged branch 或 inactive branch,且不在豁免名單上 —— 豁免的是 checked-out 的那個、目前被分支篩選選取的、以及符合「總是顯示」樣式的。它是唯一決定淡化與隱藏的集合:淡化的是它,按下隱藏會消失的也是它。merged 與 inactive 這兩個事實則各自獨立地驅動標記(badge 與年齡標籤),即使該分支被豁免也照標。分支側檢視表達完整的 hidable;圖形只表達其中 merged 的那一半 —— inactive 是側檢視的降噪概念,圖形不隱藏任何東西,也不淡化長期沒動的分支。圖形仍**認得** inactive,但那份知識只決定清理入口出不出現在右鍵選單上,不影響任何渲染。豁免規則兩面共用,所以同一個分支不會一面淡、一面不淡。
_Avoid_: dimmed branch, hidden branch

**Cleanup candidate**:
被提議刪除的分支 —— merged、redundant、inactive 三個事實至少中一個,且不在豁免名單上(checked-out 的那個、default branch 與其同名本地分支、符合「總是顯示」樣式的)。它與 hidable branch **只差在 branch filter**:hidable 豁免篩選中的分支,candidate 不豁免 —— 篩選裡裝的常常正是要刪的那幾條。它只是**提議**,不宣稱分支的任何性質:成員的安全強度天差地別,merged 有 `git branch -d` 的保證,redundant 沒有,inactive 對「刪掉會不會損失東西」完全沒有說任何話。redundant 成員要等清理對話框的深度檢查(開啟後自動進行)判定後才出現,所以同一個 repo 的候選集合會在使用者眼前變長。
_Avoid_: deletable branch, disposable branch, stale branch, 可刪除分支, 遺留分支

**Worktree cleanup candidate**:
被提議移除的 linked **Worktree** —— 它 checkout 的分支(detached 時就是它的 HEAD)merged、redundant、inactive 三個事實至少中一個,且不在豁免名單上([#756](https://github.com/0Miles/vscode-ging-git-view/issues/756))。它與 **Cleanup candidate** 的差別:作用單位是 worktree,不是分支;豁免名單多了主 worktree 與 locked 的,其餘是 checkout default branch(或其同名本地分支)的、分支符合「總是顯示」樣式的;分支清理豁免的「被別的 worktree checkout」在這裡不適用 —— 佔著那條分支的正是這個 worktree 自己。它同樣只是**提議**,不宣稱移除安全:三個事實的強度一如分支,而且每一列另外標出 worktree 有沒有未提交的變更(讀不到就是「無法判斷」,不當成乾淨;指向資料夾的連結不算變更,移除只拆掉連結本身)。rebase 或 bisect 進行中的 worktree 被 git 列為 detached,事實照樣量它的 HEAD,豁免則看被拿走 HEAD 的那條分支;有操作進行中的列會標示出來，有已初始化 submodule 的列會說明 submodule 會一起刪除。預設勾選的只有 merged 或 redundant、乾淨、沒有操作進行中、也沒有已初始化 submodule 的。**prunable 的 worktree(資料夾已不在，只剩 git 的紀錄)是例外**:三個事實都不成立、或分支在豁免名單上也照樣列出，並且預設勾選，除非有操作進行中或有 submodule;移除只清掉 git 的紀錄(ADR-0045 的 2026-12-31 補記)。清理對話框另外把其餘可以移除的 linked worktree 收合在「其他 worktree」裡讓使用者自己勾;它們不是 candidate,不預先勾選。
_Avoid_: stale worktree, removable worktree, 可刪除的 worktree, 遺留 worktree

**Branch filter**:
圖形要顯示哪些分支的選集,每個存放庫一份,空集合表示顯示全部。它決定圖形讀得到哪些 commit,也是 hidable branch 的豁免來源之一。分支側檢視的選取會寫入它,但兩者**不對稱**:選取非空時必定等於 filter;filter 非空時選取卻可能是空的 —— 多選搜尋(一次 direct write)、設定帶來的開場篩選、以及切換存放庫後還原的選集,都沒有對應的樹選取。圖形工具列上的篩選標示讀的是 filter,不是選取。
開啟「一併顯示篩選中 local branch 的 upstream」(`show.upstreamOfFilteredBranches`,可在 Repository Settings 抽屜逐一覆寫)時,圖形還會讀 filter 裡每條 local branch 的 **upstream** 的 commit。upstream 不因此成為 filter 的成員:選取、篩選標示、hidable branch 的豁免與批次動作的對象都不變(ADR-0050)。
_Avoid_: branch selection, selected branches

**Upstream**:
git 設定裡一條 local branch 追蹤的 remote branch(`branch.<name>.remote` 與 `branch.<name>.merge`),名稱不必相同。沒有設定就是沒有,不拿同名的 remote branch 頂替。讀到的是上次 fetch 時的位置。Rebase 一節裡 `<upstream>..<tip>` 的 upstream 是 `git rebase` 的參數,也就是重放範圍的下界,不是這個意思。
_Avoid_: 對應的 remote branch, 同名遠端分支

### Ref 的兩種形

同一條分支有兩種寫法,差別只在 `remotes/` 前綴 —— 但兩種寫法的職責截然不同,混用就會出現「`origin/main` 到底是遠端分支還是撞名的本地分支」這種歧義。

**Canonical ref**:
分支在 git 裡的完整身分(`main`、`remotes/origin/main`)。`remotes/` 前綴本身就是「這是遠端分支」這件事實,不需要旁邊再放一個布林重述一次。凡是把 ref 當**輸入**傳遞 —— 元件之間、行程之間 —— 一律用這個形。
_Avoid_: branch-list format, full ref, 完整分支名

**Display ref**:
canonical ref 的呈現形 —— 剝掉 `remotes/` 前綴(`origin/main`),與畫面上的標籤一字不差。只存在於輸出端:畫面、對話框、剪貼簿。它永不回流當輸入:本地分支可以真的叫 `origin/main`,前綴一剝,身分就丟了。
_Avoid_: short name, ref label, 顯示名稱

### Pull request 的落點

**Pull request provider**:
一台 host 上跑的是哪一種 forge —— GitHub、GitLab、Bitbucket、Gitea/Forgejo,或一段自訂 URL 樣板。它是 **host 的性質,不是 repo 的、也不是 remote 的**:同一台自架主機上的所有 repo 共用一筆。「建立 pull request」據此決定要開哪個 URL;查不到就據實回報並提議設定那個 host,不猜。五個公開 host 內建,同名 host 的設定整筆取代內建那筆(ADR-0021)。
_Avoid_: PR host, git host, remote provider, PR 服務

### 側檢視的選取

本節整節為 VS Code host 專屬(TreeView 側檢視)。**桌面 host**:側檢視畫在 Tab 的頁面裡(#399),頁面畫得出任何選取,所以反白恆等於 branch filter —— 沒有下面說的不對稱,也沒有 **Direct write**;點選只是請宿主寫一個新的 filter。**Action target** 與 **Batch action** 的規則兩個宿主相同(ADR-0033)。

側檢視的選取只有一個集合,卻同時餵給兩件事:圖形要顯示什麼,以及右鍵動作要作用在誰身上。以下三個詞把「使用者選了什麼」「動作實際作用在什麼」「哪些動作能這樣作用」釘開。

**Branch selection**:
分支側檢視中被反白的 leaf 集合。folder 與 group 標題不計入 —— 它們是把 ref 依 `/` 切出來的顯示分組,在 git 裡不存在。空的選取集是使用者明確表達的「顯示全部」,不是「還沒選」。
VS Code 從 TreeView 回報的原始選取集**含** folder 與 group 標題,因此不等於 branch selection:只反白 folder 時,原始集合非空而 branch selection 是空的。兩者之間的轉換由 `branchSelectionOf` 負責;問「有沒有選到分支」一律以它的結果為準,不是原始集合的大小。
_Avoid_: 勾選, checked branches, 篩選器, selected refs

**Action target**:
某個動作實際會作用到的分支 —— **來源集合**扣掉該動作在 git 語意上不可能成立的成員(刪除扣掉 checked-out 的那個,以及別的 worktree checkout 中的分支;fast-forward 扣掉遠端分支、checked-out 的那個,以及別的 worktree checkout 中的分支)。來源有二:**branch selection**,以及清理對話框裡被勾選的 **cleanup candidate**;後者的豁免已先排除 checked-out 與別的 worktree checkout 中的分支,所以那條路的扣除恆為空。扣掉了誰一律對使用者明講,不靜默略過。只有 git 執行後才知道的失敗(未完全合併、沒有 upstream)不在扣除範圍內,那些交給 git 報錯。
_Avoid_: 選取的分支, selected branches, 有效選取

**Batch action**:
branch selection 有多個成員時,作用於整個 action target 的動作。能不能批次由 git 語意決定,不由 UI 方便與否決定 —— 只有拆得成 N 個彼此獨立、互不改變前提的操作才算。因此 delete、push、fast-forward、copy name 是 batch action;merge 與 pull 不是,序列合併第二次的基準已經被第一次改掉了。
_Avoid_: 多選動作, bulk action, 批次處理

**Batch run**:
一次 batch action 的執行過程 —— 從使用者確認、參數已定的那一刻起,經送出、結果回收、至多一輪重試(目前只有 delete 的 force 回合),到摘要收場。重試回合只涵蓋它重送的 ref,摘要一律摺疊回第一回合的完整 ref 集與原始順序。

收場有**三種**,三種都報出第一回合做了什麼,沒有一種靜默關閉:結果回收完;使用者**拒絕**重試;以及重試的詢問在被回答之前就從畫面上消失,或根本沒上得了畫面 —— 最後這種是 **abandoned run(被放棄的 run)**。會有第三種,是因為對話框只有一格,側檢視委派來的動作舉起的對話框會直接蓋掉它,而被蓋掉時「答應」與「拒絕」兩個出口都不會有人走;面板失去存放庫時由系統把詢問收掉也一樣 —— 使用者按 Escape 才算拒絕,系統收掉不算。結果落地時使用者正開著自己的對話框(不是進度框),詢問也不會蓋上去,run 當場被放棄:其他晚到的回答可以排隊等那一格,詢問不行,因為詢問不在畫面上時 run 就停在一個下一個 batch 會讀成「已結束」的狀態。abandoned run 的摘要是**欠著的**:蓋掉詢問的那個對話框留在畫面上(它通常是使用者剛提出的請求,蓋回去等於把請求弄丟),摘要等對話框那一格再次空出來才補上 —— 收掉詢問的那一次不算空出來;好幾個 run 先後被放棄時,每個 run 各欠一份摘要,依欠下的順序排隊,一格空出來補一份,不互相覆蓋;補之前面板已經改顯示另一個存放庫的,就不再補 —— 摘要沒寫是哪個存放庫,補在別的存放庫上會被讀成在講眼前這一個;圖形則在 run 結束的當下就重新整理,因為它說得出哪些分支不見了,說不出剩下的為什麼還在。

同時至多一個 batch run 在飛,再開一個會被明白拒絕、不靜默吞掉 —— **唯一的例外**是停在重試詢問上、而那個詢問已經不在畫面上的那個 run:它被讀成已經結束,新的 batch 照常開始。代價是它第一回合的結果沒有地方報,所以這只是 abandon 漏接時的最後一道防線,不是主要的收場方式。初始確認框不屬於 batch run —— 那是各動作自己的 interface。
_Avoid_: 批次流程, batch flow, retry loop

### 繞過樹的篩選寫入

本節整節為 VS Code host 專屬(TreeView 側檢視)。

側檢視寫入 branch filter 的路有兩條。一般的那條從樹出發:使用者改了反白,VS Code 回報原始 tree selection,換算成 branch selection 之後寫進 filter —— filter 跟著選取走。另一條是樹表達不出來的時候走的:先寫 filter,再回頭把樹收拾乾淨。

**Direct write**:
側檢視不經 tree selection、直接寫入 branch filter 的一次寫入 —— 寫入的一方同時負責清掉樹的反白,不讓畫面留著一個與 filter 對不上的選取。它存在是因為擴充功能設定不了 TreeView 的選取:`reveal` 一次只選得了一個,清除選取也沒有 API(`clearSelection` 是替 leaf 換 id,讓 VS Code 自己丟掉選取),所以 filter 要變成樹表達不出來的集合時,只能繞過樹寫,再把反白整個清掉(ADR-0018)。呼叫端有兩個:多選搜尋確認了零個或多個分支 —— 只勾一個、且它還在樹裡時,改用 `reveal` 選取它,走一般路徑 —— 以及「Show All」(`branches.showAll`,側檢視標題列的按鈕、命令選擇區、圖形的篩選標示都走它;blame hover 的「在 GING 圖形中定位」查出要找的 commit 正是被 branch filter 藏起來時,也經由圖形的同一個請求走它;圖形的請求帶著它顯示的存放庫,側檢視若已經換到別的存放庫,就什麼都不清,因為那不是圖形要清的 filter)。兩者走同一套步驟,寫入的集合可以是空的,「Show All」的一律是空的;多選搜尋寫完之後另外把第一個分支捲進視野,但不選取它。
它與一般路徑有三處不同。一般路徑等選取事件停下來才寫(debounce,讓連續 Ctrl/Cmd 點選只重載一次圖形),direct write 當場寫,並丟掉還在等的那次寫入。一般路徑寫入後 filter 等於 branch selection;direct write 寫入後 branch selection 是空的,filter 卻不一定 —— branch filter 那份不對稱,多半從這裡來。而清掉反白本身會讓樹送出一個空的選取事件,照一般路徑讀,那就是使用者要「顯示全部」,會把剛寫進去的 filter 蓋掉;所以 direct write 先舉起一次性的抑制(`suppressEmptySelectionOnce`),吞掉接下來的第一個空選取事件。
寫入本身當場完成:先舉起抑制、再寫 filter、最後才清反白,圖形只重載一次。留下來的只有那個抑制 —— 第一個空選取事件消耗它,非空的事件不消耗;真的換了存放庫就放棄它,因為等的那個事件已經不會來了,但把側檢視重新指向同一個存放庫不算。要不要舉起,量的是即將被清掉的 **branch selection**,不是原始 tree selection:清除只動 leaf,只反白 folder 時原始集合非空、branch selection 是空的,清除什麼都沒改、也不送事件 —— 照原始集合舉起的抑制會一直留著,吞掉使用者下一次真的「全部取消選取」(#42)。
它與兩種選取不可互換:原始 tree selection 與 branch selection 的分別見 **Branch selection**,而 direct write 是**不經過**兩者的那一次 filter 寫入。branch filter 那份不對稱裡的其他情形(開場篩選、切換存放庫後還原的選集)都不是 direct write —— 它們不是側檢視的手勢,也不碰樹的反白。程式裡規則在 `onDirectWrite`,前後的步驟順序只在 `createDirectFilterWriter` 寫一次;呼叫端自己握著一份順序,正是讓 #42 與 #43 得以發生的條件。
_Avoid_: programmatic selection, 程式設定的選取, filter override

### 圖形載入的 commit

圖形一次只讀歷史的一段,而「這一段有多長」是一個會被使用者撐大、也會被導覽悄悄彈回去的量。它決定圖形畫得出什麼,也決定搜尋找得到什麼。而導覽本身則決定圖形讀的是**誰的**歷史 —— 兩者一起答完「畫面上這些 commit 是哪來的」。

**Navigation**:
改變「哪些 commit 該在畫面上」的操作 —— 換存放庫、換分支篩選、切換遠端分支顯示、變更 commit 排序、隱藏/顯示個別 remote、從 Repository Settings 抽屜變更載入範圍,以及在 VS Code 設定裡改了一個當下存放庫沒有覆寫的 Repository Setting 預設值。共同的性質不是清掉 loaded commit window(見下,清不清由**抵達的路**決定,不由是哪一種導覽決定),而是**不得靜默落空**:圖形上的 commit 永遠屬於當下的存放庫與當下的篩選,不存在「設定改了、畫面沒跟上,而且沒有人會來收拾」這種狀態。它與 refresh 的分野正在這裡 —— refresh 問的是同一個問題,落空了自有下一次載入把答案帶回來;導覽問的是另一個問題,落空就沒有人會再問。載入進行中發生導覽時,除了 commit 排序由面板自己的選單改時出聲拒絕、什麼都不動之外,其餘都作廢在飛的載入並立刻重新請求。兩條出路的分野是**拒絕得起還是拒絕不起** —— 送出載入之前狀態已經動了的,只能作廢。第五種還多一層:它不是一次呼叫,而是 host 改寫 repo state 後送回來的一個事實,面板靠比對那些會餵進載入請求的欄位認出它(ADR-0024)。預設值那一種同樣是 host 送來的事實:host 說哪些設定動了,面板看當下的存放庫有沒有覆寫它們,決定要不要導覽(ADR-0024)。
_Avoid_: 切換, 重新載入, reload, repo switch

**Loaded commit window**:
圖形當下向後端索取的 commit 筆數上限。它只會因為明確的請求而變大 —— 按下載入更多、搜尋為了觸及匹配的 commit 而擴大,或是 blame hover 的「在 GING 圖形中定位」為了畫出那個 commit 而擴大(和搜尋一樣,依它在 `git log` 中的位置一次撐到剛好的長度)—— 只會整個彈回開場筆數而變小,不會停在中間值。縮回有兩條路:圖形頁尾那個唯一為此而設的重設入口,以及那些為了別的目的而做、順帶把視窗清掉的導覽。**分界是抵達的路,不是導覽的種類** —— 由面板自己呼叫的那些(換存放庫、換分支篩選、切換遠端分支顯示、從欄位標題選單改 commit 排序、從 Repository Settings 抽屜改載入範圍)清;由 host 改寫 repo state 後靠比對認出來的那些,以及 host 送來的 Repository Setting 預設值變更,不清。commit 排序兩條路都走得到,所以它從選單改會清、從面板外抵達不會清,這是同一個欄位的兩條路,不是矛盾。不清的理由也在路上而不在欄位上:那條路會為使用者沒動手的變更觸發(可分享的設定檔、第二個圖形面板),收掉他撐大的圖形是他無從歸因的損失 —— 預設值那一條使用者是動了手,但改的是每個沒覆寫的存放庫共用的值,不是對眼前這張圖形下的指令;而且「導覽,不縮」是這個泛化唯一安全的預設值 —— 反過來的話,以後每個被加進比較的欄位都自動繼承一個破壞性副作用(ADR-0024)。它跨面板重載保存,而面板每次重新變得可見就是一次重載,所以撐大的視窗會一路跟著使用者回來;正因如此,它一超過開場筆數,頁尾就顯示它當下的數值與一個把它縮回去的控制項,停在開場筆數時則什麼都不顯示。
_Avoid_: page, 分頁, commit 快取, maxCommits(那是實作名)

### Stash 的身分

stash 出現在兩個地方。圖形只畫得出 loaded commit window 搆得到的 stash;stash 側檢視(VS Code host 的 TreeView,以及桌面 host Tab 頁面裡的第三段側檢視,#400)列出整個堆疊,與圖形載入了什麼無關,所以不在載入範圍內的 stash 一律從側檢視找、從側檢視操作(#102)。兩邊認 stash 的規則是同一套,靠下面兩個值。

**Stash SHA**:
stash commit 的 SHA —— stash 的**身分**。git 實際作用的、拿來比對的都是它。
_Avoid_: stash 名稱(UI 的「名稱」指的是 stash selector)

**Stash selector**:
`stash@{n}` —— 看起來像名字,其實是堆疊上的位置:每一次 `git stash push` 都會把底下每一筆的編號往後推。它是使用者**同意的範圍**:對話框上寫的是它,使用者答應的也是它。它一旦不再解析到同意時看到的那個 stash SHA,動作就**拒絕**,不改去作用在那個 SHA 現在所在的位置(`StashTarget`、ADR-0029、ADR-0030)。
_Avoid_: stash index(和 git 的 index 撞名), stash number, stash ref

### Find 的位置與步進

Find 在畫面上有兩個讀數 —— 計數器與匹配列上的高亮 —— 卻只有一個位置。移動它可能當場完成,也可能要等:等一份新的 branch index、等使用者答覆確認、等一頁 commit 落地。以下三個詞把「Find 站在哪」「使用者要它去哪」「還在等的那一步」釘開。

**Find position**:
Find 當下指著的那一個匹配,身分是 commit hash;序號(計數器 `3/7` 裡的 3)只是它在匹配清單裡的讀法。計數器與高亮是**同一個** Find position 的兩種呈現,不可各自前進 —— 只動其中一個,兩個讀數就在說不同的事。目標那一列還沒載入時分兩種情形:不必確認的 step 當場記下位置,高亮暫時無處可畫,計數器先到 —— 那是同一個位置少了一種呈現,不是兩個位置;需要確認的 step 在使用者答應後只送出請求,計數器、高亮與捲動都隨那一頁一起抵達。匹配清單重建時(重繪、branch index 抵達)序號會位移,位置靠 hash 找回同一個 commit;只有那個 commit 不再匹配時,才依最近一次 Find step 的方向落到鄰近的匹配。程式裡 `findCurrent` 是序號,`FindPosition` 是 hash 加序號、能把 Find 放回原處的快照;`findSettledOn` 則是最近一次已處理過的 Find position 的 hash,只在 branch index 的回覆抵達時被拿來比對,分辨「這份回覆換了目標」與「同一份 branch index 的回覆又來了一次」,重繪時不靠它決定任何事 —— 它記的是 Find 指向哪裡,不是畫面捲到過哪裡。
_Avoid_: cursor, 游標, selected match, current match index

**Find step**:
使用者要求 Find 移到上一個或下一個匹配的一次**操作** —— 不是瀏覽,所以它會把目標捲進視野(ADR-0019)。一個 step 只有兩種結局:整個發生,或完全沒發生;不存在 step 記下了、卻沒有任何東西會來把它做完的半套。目標在 loaded commit window 之外時,step 要撐大視窗去拿那一頁(超過門檻先問使用者):它在請求送出的那一刻發生,而途中要前往的 commit 記在 `pendingFindTargetHash`,讓那一頁落地時的重建仍落在目標上,並把它捲進視野。請求送不出去(已有載入在飛)時,step 沒有發生,什麼都不記,而且要明講被拒絕(`dialogFindStepBusy`)。確認框立著時 step 也還沒發生;使用者答應之後它才發生 —— 除非這段時間裡有載入搶先開始,那時同樣明講(`dialogFindLoadBusy`)。`FindLoadOutcome` 回答的是 step **此刻**能不能記下自己:`move` 能,`hold` 不能。
_Avoid_: jump, 跳轉

**Pending Find navigation**:
落在「名字匹配的分支」上的 Find step,在新的 branch index 回來之前的樣子。分支可能在手上那份 index 抓取之後移動過,所以落點以回覆為準,不以按下的那一刻為準。在那之前它只是一個**願望**:Find position 不動、方向不記;回覆抵達時才找出那條分支現在的 commit,照 Find step 的規則決定發生或不發生,被拒絕(`hold`)或那條分支已不在回覆裡(刪掉了),就回到原本的 Find position,畫面也不動。它雖然叫 navigation,卻**不是** Navigation:它不改變哪些 commit 該在畫面上,也不作廢在飛的載入。等待期間再按步進,從這個待決的目標起算,所以連按不會被吞掉;那一按若落在沒有分支名稱匹配的 match 上,它當場就移過去,待決的這一步被它取代,回覆抵達時也不會把 Find 拉回去。換搜尋、關閉 Find、branch index 作廢,或被後一按這樣取代時,它被丟棄;使用者在 Find 的確認框按下 Yes 也一樣取代它。程式裡是 `pendingFindNavigation`(型別 `PendingFindNavigation`)。
它與 `pendingFindTargetHash` 不可互換:這個等的是 branch index,step **尚未發生**;那個等的是一頁 commit,step **已經發生**,只是目標那一列還沒畫出來。
_Avoid_: pending step, queued step

### 忙碌指示

**Busy indicator**:
Refresh 按鈕上的轉動標示 —— 圖形留在畫面上、背後正在重新載入時,告訴使用者「有載入在進行」的那個標示。它亮著,當且僅當還有至少一個 busy claim 沒有放下;它不是一個「有人設了、還沒人取消」的旗標。不是每個載入都認領它:載入更多、捲動自動載入、以及頁尾的 loaded commit window 重設入口都不認領,它們用頁尾自己的標示。
_Avoid_: loading flag, spinner, refreshing state

**Busy claim**:
一次載入對 busy indicator 的認領。載入開始時舉起(`beginBusyLoad`),並在它可能結束的**每一條**路上恰好放下一次(`endBusyLoad`)—— 包括請求被丟棄、根本沒有載入發生的那些路,請求在送出途中就拋錯的那些,以及被導覽作廢的那些。`busyLoads` 是當下還沒放下的 claim 數,indicator 只隨最後一個熄滅。來源有六:分支與 commit 整套的重新載入(refresh,以及走同一條路的開機與導覽)、branch filter 變更後的重新載入、需要翻頁的 Find step、需要翻頁的定位(blame hover 的「在 GING 圖形中定位」)、從 Repository Settings 抽屜改了一個要重載 commit 的設定(`applyRepoSettings`),以及從欄位標題選單改 commit 排序。抽屜會為好幾個欄位重載 commit,`commitOrdering` 只是其中之一,而選單改的正是這一個;兩條路重載的都是整張圖形,所以認領的方式一樣。
它是計數而不是旗標,因為這些來源會重疊 —— 一次 refresh 的分支半段出去之後、commit 半段還不存在時,第二次 refresh 就能開始。用設定 / 取消,先結束的那個會替還在跑的那個宣告閒置。舉起而沒放下,按鈕就轉到面板關掉為止;放下兩次,就帶走了別人的 claim。
_Avoid_: busy flag, loading state, refreshing

### 跨重繪的身分

重繪(`renderTable`)把整張圖形表格從資料重新畫一次 —— commit 載入帶回不同的內容(載入更多、refresh、導覽)、remote 清單改變、切換欄位都會觸發它;只有 soft 載入帶回一模一樣的 commit 時才不重繪 —— hard 載入(手動 refresh、載入更多、loaded commit window 重設、面板還原)即使 commit 相同也重繪。它不是使用者的操作,所以焦點不得帶著畫面移動(ADR-0019);唯一讓畫面跟著還原後的焦點走的例外,是頁尾的 loaded commit window 重設。重繪時移動畫面的其他來源 —— 還原先前的捲動位置、開場捲到 HEAD、重繪途中發生的 CDV opening —— 都不是由焦點帶動的。要分辨「同一份內容重繪了一次」與「換成了新內容」,靠的是身分,不是 DOM 元素。

**Row identity**:
一列**代表什麼**,而不是它是哪一個 DOM 元素。重繪會換掉每一個列物件,所以要撐過重繪的東西 —— 首先是鍵盤焦點 —— 在重繪前記下持有它的那一列的身分,重繪後用身分在新的列裡找回同一列。commit 列的身分是 commit hash(`graphRowKey`);欄位表頭列與未提交變更列各只有一列,身分就是「那一列」;Commit Details View 的檔案列是檔案路徑(`cdvFileKey`,rename 取新路徑),不用位置,因為 Tree 與 List 兩種版面排列不同,同一個檔案在兩邊的序號不一樣。身分只細到列:焦點在列內的 ref 標籤上時,重繪後回到那一列本身。找不到同一個身分時,圖形只把 tab stop 放到展開的 commit 那一列(沒有就是第一個 commit),不搶焦點;檔案清單則不還原焦點。CDV 摘要裡的連結(`.commitBodyLink`)不屬於任何一個 roving 群組,它的身分是指向的位址,加上它在指向同一位址的連結裡排第幾(同一個網址可以在訊息裡出現兩次);找不到時焦點不留在 `<body>`,改落到檔案清單的 tab stop,再不然落到展開的 commit 那一列(#251)。CDV 自己的身分(見 CDV opening)與 Find position 以 hash 記位置,都是同一個想法。
_Avoid_: row index, 列號, 第幾列

### Commit Details View

圖形同一時間至多展開一個 commit,它的內容顯示在 Commit Details View 裡。這個 view 有兩種擺法;而「把它畫出來」與「把它打開」是兩件事 —— 每一次重繪都會連它一起重繪,只有打開才會移動畫面。

**Commit Details View**:
展開一個 commit 時,顯示它的摘要與變更檔案清單的那塊區域;拿它與第二個 commit 比較時,改列出兩者之間的變更。縮寫 CDV,UI 上的名稱是「commit 詳情檢視」(zh-cn「commit 详情视图」)。同一時間至多一個;它展開的那個 commit 在程式裡是 `expandedCommit`。設定 key 沿用既有的 `detailsPanel.*`(`detailsPanel.position`、`detailsPanel.autoScroll` 等),key 不改,但行文一律稱 Commit Details View 或 CDV。
_Avoid_: details panel, commit details panel, 細節面板, 詳細資料面板

**Inline CDV**:
`detailsPanel.position` 為 `Inline`(預設值)時的 CDV —— 插在被展開那一列正下方的一列,是圖形表格的一部分、位於文件流中:它有多高,下面的 commit 就被往下推多少,高度由使用者拖曳。因為它在表格裡,重繪會連它一起換掉。
_Avoid_: expanded row

**Docked CDV**:
`detailsPanel.position` 為 `Docked to Bottom` 時的 CDV —— 固定在視窗底部,不在圖形表格裡、也不在文件流中,所以不推動任何一列。圖形的列從它底下捲過,就像從 frozen header 底下捲過:被它蓋住的那一段不算看得見 —— 方向鍵把列帶進視野時,視野的底邊是它的頂邊;Page Up/Down 只捲動,一次翻的高度也扣掉它。換掉表格不會順手帶走它,所以關閉它、或它展開的 commit 不再被載入時,都要另外把它拿掉。它佔的空間(`cdvDocked`,頁尾等高的 padding)在 docked CDV 第一次畫出來時才加上,之後保留到 CDV 被關閉為止,中途換 commit 也不拿掉:舊的 CDV 先拿掉,新的等內容到了才畫,這段期間空間照樣保留;否則頁面短了一個 CDV 高,停在頁尾的使用者會被夾上去,CDV 回來時又被推回(#256)。內容載入失敗等於關閉,空間也跟著拿掉。
_Avoid_: bottom panel, 底部面板

**CDV opening**:
CDV 變成**另一個** CDV 的那一刻 —— 從無到有、換了展開的 commit、或換了比較對象。CDV 的身分是「展開的 commit + 比較對象」(`cdvIdentity`)。身分改變就是開啟;身分沒變、中間也沒關閉過,就不是,不論重繪了幾次。展開 commit 的請求一律先關掉舊的 CDV,所以經由它抵達的都是開啟,即使展開的是同一個 commit;面板重載也一樣 —— 重新變得可見的面板第一次畫出的 CDV 是開啟。只有開啟會把 CDV 帶進視野(ADR-0019),inline 與 docked 都一樣;判斷「這個身分帶進視野過沒有」的是 `cdvBroughtIntoView`。`detailsPanel.autoScroll` 開著時置中:inline 置中的是 commit 列連同底下的 CDV,docked 置中的是 commit 列本身,範圍是凍結表頭底部到 docked CDV 頂部之間。關著時只捲到剛好看得見:inline 讓列與 CDV 都進入視野,docked 只把列從 CDV 底下帶出來(#231)。關掉它不等於不捲。Find 在「開啟 details」模式下開啟 CDV 時,若 `autoScroll` 開著,Find 不先自己置中,整段只由開啟捲一次 —— Find 置中時還不知道 CDV 會在哪裡,兩者都捲就會多跳半個 CDV 高(#256)。內容載入失敗、開啟不會發生時,Find 才補上自己的置中。
_Avoid_: reopen, 重新顯示

**CDV rebind**:
重繪之後,把仍然開著的**同一個** CDV 接回新畫出來的那一列。重繪會換掉每一列,CDV 掛著的那一列也跟著換,所以每次重繪都要依 commit hash 找回展開的 commit 的新列,再重繪 CDV —— 比較的內容還沒到手時就重新索取,但不關閉它。rebind 不是 CDV opening:不關閉、不捲動;從手上的內容重繪時,檔案清單的焦點也回到原本那個檔案(見 row identity)。有五種重繪看起來像 rebind,其實不是:hard refresh —— 它在重新載入前就先關掉 CDV,只有 soft refresh 才 rebind;面板重載後的第一次重繪 —— 那是開啟(見 CDV opening);展開的 commit 不在新的列裡 —— CDV 被關閉;比較對象不在新的列裡 —— CDV 退回只展開那個 commit,身分變了,所以是一次開啟,會捲動,這是「重繪不移動畫面」目前已知的缺口;只展開一個 commit、手上卻還沒有它的內容 —— 得重新展開,同樣是開啟。
_Avoid_: reopen, refresh CDV

### Rebase 搬走的 commit

「使用者圈出來的那一段」與「git 真的會重放的那些」不是同一組 commit,差別在 merge。前兩個詞把它們釘開,以及釘住差別漏出來的那個後果;第三個詞是範圍裡長出去的其他分支。

**Replay list**:
rebase 對話框列出的那組 commit —— **git 真的會重放的**那些,不是「範圍裡的」那些。沒有 `--rebase-merges` 的 rebase 從不重放 merge commit,所以 merge 不在清單裡,而它兩側的 commit 都在(菱形被壓成一條直線)。它是「哪些 commit 會被搬」的唯一真相來源:使用者逐筆勾選,剩下的勾選決定跑哪一個 git 指令(ADR-0023)。它讀的是已載入的 commit,所以範圍下界掉出 loaded commit window 時清單可能是短的 —— 那時它照顯示但不可勾,因為短的清單一旦可勾就會丟掉使用者沒被展示過的 commit。
_Avoid_: 範圍裡的 commit, commit range, 選取範圍, rebase 清單

**Stranded branch**:
rebase 之後仍指著**原本**那個 commit 的本地分支 —— 它底下那筆 commit 被複製了一份放到新基底上,標籤卻沒有跟著走,於是同一份改動在圖上出現兩次。git 只搬 tip 那一條分支,範圍裡其他 commit 上的本地分支一律留在原地;被壓平的 merge 讓這件事變成常態,因為側枝的標籤必定落在那種位置。對話框不另外點名它們:印出來的那行指令說會跑什麼、清單說哪些 commit 會搬,多一段文字只會重述清單(a29252e)。它們是自己 commit 數為 0 的 **子分支**,所以勾選「一併搬動子分支」時,選定的那些會跟著被搬到新副本上,不再留在原地(ADR-0038);沒勾、沒選、或被略過的,照舊留下。
_Avoid_: duplicate branch, 沒搬到的分支, 重複分支

**子分支**:
rebase 一條分支時,分岔點(`git merge-base <它> <tip>`)落在重放範圍 `<upstream>..<tip>` 之內的**其他**本地分支 —— 從 tip 長出來的、從範圍中段分出去的,以及它們的子分支(遞迴,也就是巢狀的)。指在範圍內某個 commit 上、沒有自己 commit 的分支(Stranded branch)也算,自己的 commit 數為 0。勾選「一併搬動子分支」時,選定的子分支與父分支排進同一份 todo 一起搬:各自只重放自己的 commit,接到父鏈上分岔點的新副本,`--abort` 一次全部還原(ADR-0038)。不搬的一律列為**略過**並附原因:在其他 worktree 被 checkout、分岔點在被壓平的 merge 側枝上、自己的 commit 裡有 merge commit。「父分支」指的是被 rebase 的那條,不是 upstream。
_Avoid_: 下游分支, downstream branch, dependent branch, stacked branch, 衍生分支
