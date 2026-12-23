---
status: accepted
---

# 掃描目錄找到的存放庫只列進最近變更，不加入已知存放庫

[#760](https://github.com/0Miles/vscode-ging-git-view/issues/760) 的最近變更清單原本只有最近使用清單上的存放庫：在 app 外 clone 的、還沒開過的都看不到。[#765](https://github.com/0Miles/vscode-ging-git-view/issues/765) 讓使用者在 Home 頁指定根目錄(如 `~/code`),底下的存放庫與它們的 worktree 也列進來。這種根目錄叫**掃描目錄**,只有桌面 host 有。Home 頁的版面見 ADR-0046,最近使用清單記什麼見 ADR-0034。

## 決定

- **掃描結果是獨立的來源。** 最近變更的存放庫 = 最近使用清單 ∪ 掃描結果，由 [recentChanges.ts](../../apps/desktop/src/recentChanges.ts) 合併，以 `identifyRepository` 的 `key`(common dir)認出同一個存放庫，最近使用清單的名稱與路徑優先;同一個 worktree 只列一次。
- **不加入已知存放庫。** 掃描不呼叫 `addRepo`,Open Recent 選單、最近使用清單與圖形的 per-repo 狀態都不受影響。從清單點開一個 worktree,走的是既有的開啟流程(ADR-0034、ADR-0036),那時存放庫才加入。
- **清單存在 `HostStorage` 的 global 層，結果只在記憶體。** [scanDirectories.ts](../../apps/desktop/src/scanDirectories.ts) 的 key 是 `desktopScanDirectories`,只存路徑。它不是設定:沒有設定頁的項目，在 Home 頁左欄增刪。每個目錄上次找到什麼只有一份快取，重啟後重掃。
- **用 core 的 `searchDirectoryForRepos`,深度固定為 2。** 不把已知存放庫交給它略過：最近使用清單最多 20 筆，已知但不在清單上的存放庫要靠掃描列出來。
- **掃描目錄在另一個存放庫的 working tree 裡時，只列它底下的存放庫。** 例如家目錄本身是放 dotfiles 的存放庫，使用者加入 `~/code`:外層那個不列。掃描目錄自己有 `.git` 時，它就是要列的存放庫。
- **對掃描來的存放庫執行 git 時，不執行它帶來的程式，也不抓取。** 掃描、`identifyRepository` 與活動時間都會對從沒開過的存放庫執行 git,而解壓縮或複製來的資料夾可能帶著別人的 `.git`。git 的文件(git(1) 的 SECURITY)明說在這種目錄裡執行 git 不安全，所以不逐一列出有問題的設定，而是由 [untrustedGit.ts](../../packages/core/src/backend/untrustedGit.ts) 把每一類途徑對這些命令一律關掉：
  - hook:`core.hooksPath` 指向不可能有 hook 的地方，git 2.54 起設定檔也能指定 hook,`core.hooksPath` 管不到：這些命令不抓取、不寫 index,沒有觸發它的時機，2.55 起再用 `hook.<event>.enabled` 關掉。
  - 抓取:partial clone 缺少的物件不補抓，不論來源是 remote 或 bundle(`GIT_NO_LAZY_FETCH`;不認得它的 git(早於 2.45)由空的 `fetch.bundleURI` 與 `GIT_ALLOW_PROTOCOL` 擋住)。因此也不執行 ssh、proxy、remote helper 與 credential helper。
  - `core.fsmonitor` 與 pager 關掉。
  - git 不在存放庫裡啟動，用 `-C` 指過去:Windows 會先在啟動的資料夾找 `git`,存放庫裡的 `git.exe` 會被當成 git。
  - 只有 `git status` 會用到的兩類由 [worktreeActivity.ts](../../packages/core/src/backend/queries/worktreeActivity.ts) 處理:`filter.<name>.clean` / `process` 若來自存放庫(local、worktree、被它們 include 的檔案),改成使用者自己的同名設定，沒有就是空的，使用者全域或系統設定的 filter(如 git-lfs)照常執行;不看 submodule 裡面(`--ignore-submodules=dirty`),因為每個 submodule 有自己的設定。

  這些只用在掃描與最近變更，開啟存放庫之後的命令不變。新增會對掃描來的存放庫執行的 git 命令時，要經過 `untrusted`,並確認 `GIT_TRACE` 沒有列出子行程([untrustedRepository.test.ts](../../apps/desktop/tests/untrustedRepository.test.ts))。沒有關掉的是 git 直接讀檔:設定檔的 include 或 `objects/info/alternates` 可以指向網路磁碟上的路徑，那不會執行程式。

  代價是「有未提交的變更」有時和使用者自己跑 `git status` 不同，開啟過的存放庫也一樣:只有 submodule 裡面有變更時，主存放庫不標記(submodule 停在別的 commit 仍會標記，即使設了 `submodule.<name>.ignore`);只在存放庫裡設定的 filter(如 `git lfs install --local`)不執行，時間戳變了而內容沒變的檔案會被當成已修改。讀不出 filter 設定、filter 名稱含 `=`(`-c` 帶不了)、需要 partial clone 缺少的物件，或 git 早於 2.26(沒有 `config --show-scope`)時不標記，活動時間只看 HEAD。

- **更新採混合做法：低頻率的淺層監看，加上顯示時掃描。** Home 頁顯示時重掃，30 秒內不重複，和活動時間共用同一個間隔;主區標題列的「重新掃描」不受這個間隔限制。app 執行期間的背景監看([#766](https://github.com/0Miles/vscode-ging-git-view/issues/766),[scanDirWatch.ts](../../apps/desktop/src/scanDirWatch.ts))只看掃描目錄與它的直接子資料夾，不遞迴。三者都經過 `check` / `rescan`,寫同一份快取，所以剛背景掃過的目錄 30 秒內也不因顯示而重掃。
- **背景監看只問「有沒有資料夾來了或走了」。** 每個資料夾一個非遞迴的 `fs.watch`,掃描找到的存放庫不監看，檔案的事件忽略。第一個事件之後 60 秒重掃那一個掃描目錄，期間的其他事件併入同一次。啟動時與加入目錄時也各掃一次，沒開過 Home 頁也有結果。
- **先掃描，掃描有回應之後才看資料夾、開監看。** 磁碟沒有回應時，每一次讀取都佔住主行程共用的四條執行緒之一;監看自己不先看，佔住的就只有掃描那幾條。掃描會交出它讀了哪些資料夾、在每個裡面看到哪些資料夾、各是哪一個(`ScanDirectories.foldersRead`):監看的就是這些，路徑照掃描的寫法(`資料夾 + "/" + 名稱`;`path.posix.join` 會把網路共用 `//server/share` 變成另一個地方);監看開起來之後再讀一次，和掃描看到的不同就再重掃一次。已經在監看的資料夾不重讀，它的變化一律由事件得知。
- **每次掃描有了回答，監看的就是那次掃描讀到的資料夾，不多也不少，不論之前監看什麼。** Home 頁要的掃描也算(`ScanDirWatch.saw`)。監看不一定會收到通知：上層資料夾改名後在原處重建、連結改指別處、磁碟離線又回來，各平台不同。所以掃描連同每個資料夾是哪一個一起記下：監看已經開在那一個上的就不動，也不再讀它；沒有監看的打開；開在另一個上的關掉重開；沒讀到的關掉。監看不因此另外重掃，除非打開後讀到的和掃描看到的不同。沒有通知、也沒有任何掃描時，要等下次顯示才發現。
- **Windows 上只監看掃描目錄本身。** Windows 不讓人改名一個「裡面有資料夾被開著」的資料夾，而監看會開著它:每個子資料夾都監看，使用者就不能改掃描目錄的名稱。子資料夾改成每 20 秒讀一次裡面有哪些資料夾，和上次掃描看到的不同，就在 60 秒後重掃，所以在 Windows 上要 60 到 80 秒。讀完就關，不留著 handle。全部掃描目錄合起來一次只讀一個資料夾，沒有回應時不再讀別的，直到它回應。比的是名稱與那是哪一個資料夾(core 的 `folderIdentity`:裝置、inode 與建立時間，掃描時一併記下),所以普通資料夾被同名的存放庫取代也會發現，而內容有變、仍是同一個的資料夾不會引起重掃。監看仍開著掃描目錄，所以改不了它**上層**資料夾的名稱;掃描目錄自己改名時 Windows 沒有事件，等下次顯示才發現。
- **不監看的目錄每 5 分鐘重掃。** 改用輪詢時寫一行 log、關掉那個掃描目錄的所有監看。分兩種：
  - 讀不到：目錄不在、不能讀，或沒有回應(掃描 2 分鐘、Windows 上讀子資料夾 15 秒)。任何一次掃描又讀到它，就恢復監看，也寫一行 log;Windows 上那次讀取還沒結束時例外，因為它結束之前不讀別的子資料夾，只有輪詢找得到。掃描目錄自己就是存放庫時也這樣輪詢，但不寫 log,等到它不再是存放庫。
  - 監看不了：任何一個資料夾的監看開不起來或中途出錯(權限、網路磁碟、inotify 名額用完),或 15 秒內沒有全部打開。輪詢到它被移除或 app 結束。
- **背景找到的存放庫先列出來，時間等 Home 頁顯示時才算。** 背景只跑掃描與 `git worktree list`(`RecentChanges.findNew`),不跑 `git status`,掃描結果以外只看不再找到的那幾個資料夾還在不在;新分頁一打開就有那一列，排在最後，算出活動時間後才移到它的位置。已經有時間的列不變。
- **掃描不再找到的資料夾，確定不在了才從清單消失。** 掃描找不到它，不表示它被刪除：上層資料夾做了 `git init`、移除了較深的掃描目錄、或刪掉了通往它的連結，都會讓掃描略過它，而使用者開啟過的存放庫還在原處。所以 `findNew` 先看那個資料夾在不在：不在，就從清單拿掉，最近使用清單上的、另一個 worktree 還在的也一樣，列在它裡面的 worktree(如 `app/.worktrees/x`)也一起;還在，或沒有回應，就不動。一次只看一個，而且只看剛才有回應的掃描目錄裡的。5 秒的限制過後才來的回答也算數：掃描目錄晚了才說自己不在，它裡面的存放庫那時才看、才拿掉。再次找到時放回清單，原本在它裡面的則各看一次，還在才放回。
- **讀不到的目錄只標示，不移除。** 目錄不存在、沒有權限或 5 秒內沒有回應，左欄標示「無法讀取」,它找到過的存放庫從清單消失，其他目錄照常掃描。沒有回應的那次讀取結束之前，不對同一個目錄開始第二次。

## 為什麼未來的讀者會困惑

- **同樣叫掃描，VS Code host 的工作區搜尋會加入已知存放庫，這裡不會。** 已知存放庫在 VS Code host 是存放庫選單的內容;在桌面 host 是「使用者開啟過的」,Open Recent 與最近使用清單由它而來。掃描 `~/code` 可能一次找到上百個從沒開過的存放庫，加進去這兩份清單就失去意義，移除掃描目錄時也分不出哪些該跟著移除。
- **移除掃描目錄後，有些存放庫還在清單上。** 它們也在最近使用清單上，或在另一個掃描目錄底下。
- **Windows 上不靠子資料夾的 `change` 事件。** 子資料夾裡多了東西時，掃描目錄的監看理應收到子資料夾的 `change`,但 CI 的 Windows 上有時等不到。
- **在掃描深度的最後一層，clone 進原本就有的空資料夾不會引起重掃。** 例如 `~/code/group/app` 早就在，是空的：它還是同一個資料夾，而它裡面不監看。等下次顯示才發現。
- **不比對修改時間。** 辨認資料夾用的建立時間只看同或不同，不比先後。磁碟的時間和 app 的時間不是同一個時鐘。曾以「資料夾的修改時間晚於掃描開始」判斷，CI 的 Windows 上就多出沒有人要的重掃(推測是檔案時間比 `Date.now()` 稍晚)。
- **60 秒從第一個事件算起，不因後來的事件延後。** 一般的 debounce 每次都重新計時，有工具不斷在目錄裡增刪資料夾時就永遠不重掃。
- **監看不了的目錄，之後掃描讀得到也不再試著監看。** 輪詢本身就會找到一樣的結果;反覆重試多半一樣失敗，只會每 5 分鐘多一行 log。
- **`repoSearchDepth` 仍不在桌面的設定裡。** 它決定的是工作區搜尋的深度;掃描目錄的深度是常數，要讓使用者調整時再另外決定。

## 考慮過但否決的方案

- **只做「導入 repo」(一次性手動加入)。** 看不到之後在 app 外 clone 的存放庫或新增的 worktree,而那正是最近變更清單要回答的;它也只是掃描目錄的子集：加一個掃描目錄、掃一次。
- **遞迴監看掃描目錄。** Linux 上每個目錄佔一個 inotify watch,`~/code` 底下的 `node_modules` 就能用完名額;網路磁碟上的監看不可靠。要知道的只是存放庫的出現與消失，淺層就夠。
- **只在顯示時掃描。** 沒開 Home 頁時找不到新的存放庫，打開時第一眼是舊結果。
- **只以 worktree 的路徑去重。** 同一個存放庫可能經由 symlink、或從它的 linked worktree 被找到，而且從不同的 worktree 問，git 列出的 worktree 不一定相同(`git init --separate-git-dir`);只比路徑會讓它的 worktree 分屬兩個名稱。
