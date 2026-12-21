---
status: accepted
---

# working tree 面板是側檢視欄的「變更」檢視

桌面版的 **working tree panel** 原本是圖形右側一條預設關著的直欄(ADR-0031 的 #403 補記):寬 320px,開關記在 `localStorage`,只有圖形的 Open Source Control View 打得開它。使用者大多不知道它在那裡。VS Code 的習慣是：原始檔控制側邊欄最上面就是「變更」(Changes)檢視 —— commit 訊息框、Commit 鈕、已暫存的變更、變更 —— 擴充功能的 Branches、Remotes、Stash 檢視排在它下面;GING 的 VS Code 版正是把這三個檢視放進 `scm` 容器，接在「變更」底下。

**桌面版照這個排法：面板改成側檢視欄(ADR-0033)的第一個區段 `#changesView`,標題是「變更」,下面才是分支、遠端、Stash、Worktrees。** 右側直欄拿掉。

- **區段由側檢視做，內容由面板填。** [sideViews.ts](../../packages/webview/src/desktop/sideViews/sideViews.ts) 的 `startSideViews` 在欄位最上面做出 `changesView`(預設展開)並把它交回去;桌面入口把它交給 `startWorkingTreePanel(view, options)`([workingTreePanel.ts](../../packages/webview/src/desktop/workingTree/workingTreePanel.ts))。面板負責區段裡的一切：標題文字、標題列的 Commit(✓)與重新整理按鈕、標題的展開 / 折疊、內文。側檢視只管它在欄裡的位置與份量(`#changesView.open` 依內容長高，最多佔欄的一半，其餘留給下面的檢視)。
- **只在看得到時讀 status。** 區段展開、欄位顯示時才算「看得到」:啟動時看得到就讀一次;`refresh` 時看得到才讀;折疊後再展開、或欄位從隱藏變顯示(面板也聽 `sideViewLayout`)時再讀。區段的展開狀態與其他側檢視一樣記在 app 的全域設定(#744 的 `sideViewSectionOpen`,區段名 `changes`):使用者用標題的 chevron 折疊或展開、或 Open Source Control View 把折疊的它打開時，面板告訴宿主;新 Tab 與下次啟動照最後的狀態，沒有記錄時預設展開。已經開著的 Tab 不跟著變。`ging.workingTree.open` 不再使用。
- **Open Source Control View 打開它。** 宿主的 `openScmView` 先 `sideViewLayout.setShown(true)`(欄位被 View 選單藏起來時顯示回來，每個 Tab 一起，選單的勾選跟著更新),再送 `workingTreeShow`;面板展開區段、重讀一次 status,畫好之後把焦點給訊息框 —— VS Code 打開原始檔控制時焦點也在輸入框。
- **群組照 VS Code 的資源群組畫。** 合併衝突、已暫存的變更、變更各有一列標題：左邊的箭頭折疊它，右邊是檔案數，「全部暫存」/「全部取消暫存」在滑鼠或焦點到那一列時才出現。折疊狀態只留在這一頁。
- **清單或樹狀，照 VS Code 的切換。** 標題列第一顆鈕在清單與樹狀之間切換(圖示與提示是「另一種」),選擇記在頁面的 `localStorage`(`ging.changes.viewMode`),讀寫失敗就當成清單。樹狀時資料夾在前、檔案在後，各依名稱排;只裝一個資料夾、沒有檔案的資料夾跟它合成一列(`a/b`),與 VS Code 的 compact folders 相同。資料夾可以點、Enter、Space 或左右鍵展開折疊，折疊狀態只留在這一頁。
- **滑鼠或焦點到哪一列，那一列的按鈕才出現，與 VS Code 相同。** 未暫存的檔案：開啟檔案、捨棄變更、暫存;已暫存的檔案：開啟檔案、取消暫存;衝突檔照舊(#410、#411)。刪除了的檔案不給開啟檔案。群組標題：未暫存有捨棄所有變更與全部暫存，已暫存有全部取消暫存。樹狀的資料夾列給它底下每一個檔案同樣的動作(暫存、取消暫存、捨棄)。列上的圖示用 CSS mask 畫(`img-src data:` 已允許),不是每列一個內嵌 SVG:五百列各三顆鈕，每次重繪多解析上千個元素。
- **捨棄變更先問，問在圖形的對話框裡(`askInGraphDialog`),與 amend 已推送的 HEAD 相同。** 一個已追蹤的檔案問「捨棄」,一個未追蹤的檔案問「刪除」(找不回來),好幾個檔案說幾個、其中幾個未追蹤會被刪。沒有對話框可問時(jsdom 測試不給 `confirm`)不提供捨棄。協定多 `workingTreeDiscard { paths }`;core 的 `discardFiles`([workingTree.ts](../../packages/core/src/backend/actions/workingTree.ts))把已追蹤的檔案照 index 放回(`checkout -- <paths>`,所以已暫存的部分留著),未追蹤的刪掉(`clean -f`,每次最多 100 個路徑：它不吃 `--pathspec-from-file`);未追蹤與否由 `ls-files --others --exclude-standard` 判斷，不信頁面說的;衝突檔一律不動，與其他整檔動作相同。
- **開啟檔案走宿主的 `Opener.openFile`,與圖形 CDV 的 Open File 相同規則。** 協定多 `workingTreeOpenFile { path }`,宿主開檔後回當下的 status;開不了時原因放在 `error`,畫在面板裡。
- **標題叫「變更」,與未暫存群組同名。** VS Code 自己就是這樣(Changes 檢視裡的 Changes 群組);`desktop.workingTree.title` 改成 Changes / 變更 / 更改,`close` 字串拿掉，換成重新整理(沿用 `desktop.sideView.refresh`)。
- **圖形不再讓出右緣。** `body.workingTreeOpen`、`--ging-working-tree-width`、find widget 與 docked Commit Details View 的右側讓位都拿掉;diff viewer 的右緣回到視窗右緣。

## 補記(2026-12-21)

**遠端移到最後，檢視可以拖曳排序。** 預設順序改成變更、分支、Stash、Worktrees、遠端 —— 遠端是最少用到的一個;VS Code 版的 `scm` 容器同樣把 Remotes 排到 Stash 之後。使用者可以像 VS Code 那樣按住檢視的標題拖到別的位置(標題列的按鈕不算),或在標題上按 Alt+↑ / Alt+↓ 移一格;放開的位置以一條線標出，拖曳結束的那一下 click 不會折疊或展開檢視。「變更」也能拖：上面那段說它在最上面，指的是預設。

- **順序是 app 的，和欄寬一樣。** 頁面送 `sideViewSectionOrder { order }`,宿主記在全域設定的 `desktopSideViewOrder`([sideViewLayout.ts](../../apps/desktop/src/sideViewLayout.ts)),再以 `sideViewOrder` 告訴每個 Tab —— 和展開狀態不同，已經開著的 Tab 也跟著換，因為順序屬於版面，不屬於使用者在那一頁看到哪裡。新頁面以 `sideViewOrder` global 開在那個順序。
- **讀的時候寬鬆。** 認得的檢視照記下的順序、各一次，沒記到的接在後面、照預設順序(`sideViewOrderOf`);日後多一個檢視，舊的記錄照樣能用。
- **搬的是 DOM,不是 CSS `order`。** 這樣 Tab 鍵與螢幕閱讀器的順序和畫面一致;搬動時各檢視的捲動位置與鍵盤焦點留著([sectionOrder.ts](../../packages/webview/src/desktop/sideViews/sectionOrder.ts))。藏起來的檢視(獨立 worktree 分頁沒有 Worktrees)不算落點，留在原處。

## 為什麼未來的讀者會困惑

- **ADR-0031 寫的是右側直欄、預設關著。** 那是 #403 當時的版面;這份 ADR 取代那兩條。ADR-0031 其餘關於協定、字串跟著回答來、鍵盤事件停在面板、對話框開著時 `inert` 的規則照舊。`inert` 現在落在整個側檢視欄(`#sideViews` 是 `<body>` 的子元素),面板跟著一起。
- **欄位隱藏時，面板也看不到。** 面板沒有自己的開關，跟著側檢視欄走。要看到它就得顯示側檢視(View 選單，或 Open Source Control View 自動顯示)。

## 考慮過但否決的方案

- **保留右側直欄，只把預設改成開著。** 圖形兩側各被吃掉一欄，寬度不夠的視窗裡圖形剩下太少;而且與 VS Code 的位置不同，使用者在兩個 host 之間要記兩種排法。
- **做一個 VS Code 那樣的 activity bar,在「原始檔控制」與其他側邊欄之間切換。** 桌面版的側邊欄只有一種內容(都是 Git 的檢視),多一層切換只是多一次點擊。
- **捨棄已暫存的變更。** VS Code 的「已暫存的變更」群組沒有捨棄，只有取消暫存;照做。要丟掉已暫存的內容，先取消暫存再捨棄。
- **捨棄時不問、改成可以復原(像 VS Code 早期把檔案丟進資源回收筒)。** git 沒有地方放被捨棄的內容;自己存一份就得管它何時清掉。問一次是 VS Code 現在的做法。
- **給它自己的鍵盤快捷鍵(VS Code 的 Ctrl+Shift+G)。** View 選單的 Side Views 為了不跟圖形搶鍵而沒有快捷鍵(#459),這裡照同一個理由先不加。
