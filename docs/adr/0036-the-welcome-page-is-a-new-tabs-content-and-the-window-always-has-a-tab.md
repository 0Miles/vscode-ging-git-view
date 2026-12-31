---
status: accepted
---

# Welcome page 是新分頁的內容，視窗永遠至少有一個 Tab

_取代 ADR-0031 的 #393 補記中「視窗自己的頁面是分頁列加上它底下的 Welcome page」「Welcome page 裝了 host prompt 的 listener」與 `windowState` 帶 Welcome page 說明的部分、#394 / #395 補記中 `windowState` 的 `welcome` / `clone` 兩欄,以及 ADR-0031 與 ADR-0032 的 #461 補記(Welcome page 帶到 Tab 前面、分頁列的 clone 暫時項目、`focusWelcome` / `returnTo` / `restoreFocus`、`AppMenuState.cloning`),以及 ADR-0032 的 #395 補記中 clone 正在問或在跑時關掉其他會開 Tab 的入口(選單的 Open Folder、Open Recent、Initialize Repository)、第二次啟動排隊等 clone 結束(`launchesWaiting`)的部分,以及 ADR-0034「開啟資料夾走同一條路」那一條裡「沒有就開一個新的存放庫 Tab」的部分:從新分頁開啟(在新分頁裡的 Open Folder、最近使用清單、Clone、Init,或新分頁在前且空著時從選單、命令列開啟)時,新分頁原地變成那個存放庫的 Tab,不另開;那個存放庫已有 Tab 時聚焦它,並關掉這個新分頁(見下面第三、第七點)。其餘仍然成立。_

_(2026-12-23,#762:Welcome page 的版面 —— 說明、入口、最近使用清單由上而下排成置中的一欄 —— 由 ADR-0046 取代：改成置左、兩欄，文件改稱 Home 頁，程式識別名稱不變。下文的「Welcome page」就是 Home 頁;其餘仍然成立。)_

桌面版原本的 Welcome page 畫在視窗自己的頁面上，分頁列底下:沒有 Tab 時看得到它,clone 期間把所有 Tab 的 view 移出視窗來露出它(#461)。它不是 Tab,所以同一時間只有一個，在它裡面 clone 時其他事都得等，而「有 Tab 但沒有聚焦」成了 `Tabs` 要特別記住的狀態。[#501](https://github.com/0Miles/vscode-ging-git-view/issues/501) 把它改成瀏覽器那樣的**新分頁**(GLOSSARY.md 的 **新分頁**、**Tab**、**Home 頁**):

- **新分頁是 Tab。** [tabs.ts](../../apps/desktop/src/tabs.ts) 的 `Tab.repo` 可以是 `null`,那就是新分頁;`openNew()` 開一個並聚焦，`find` 永遠找不到它(它不是任何存放庫),`focused()` 只在一個 Tab 都沒有時(視窗正在關)回 `null`。`focusWelcome` / `returnTo` / `restoreFocus` 拿掉了：沒有「有 Tab 但沒聚焦」這回事。
- **每個新分頁有自己的 view。** 它和存放庫 Tab 一樣是一個 `WebContentsView`,載入 `ging://app/tab?id=N`,頁面是 `data-ging-page="welcome"`(`<main id="welcome">`,版面見 ADR-0046),由桌面入口的 [welcomePage.ts](../../packages/webview/src/desktop/welcome/welcomePage.ts) 畫，協定在 [desktop/welcome/protocol.ts](../../packages/webview/src/desktop/welcome/protocol.ts):宿主送 `welcomeState`(說明、入口與最近使用清單、這個新分頁的 clone),頁面回 `welcomeReady`、`openFolder`、`initRepo`、`cloneRepo`、`cancelClone`、`openRecent`、`forgetRecent`;`WELCOME_COMMANDS_STAY_APART` 檢查它們不撞名。每個新分頁在 main process 有自己的 `Prompts`、命令、開啟與 clone 流程，以及自己的 askpass 路由，所以 host prompt 的 listener 裝在新分頁的頁面上，不在視窗的頁面上。視窗自己的頁面只剩分頁列,`windowState` 只帶分頁清單與字串，分頁列上的新分頁有 `newTab` 標記(class `newTab`)。
- **在新分頁裡開啟 X,新分頁原地變成 X 的 Tab。** [tabWindow.ts](../../apps/desktop/src/tabWindow.ts) 的 `openRepo(worktree, { into })`:X 沒開在別的 Tab,新分頁 `rekey` 成 X 的存放庫，換掉 Welcome page、在**同一個 view** 載入圖形頁，位置與 id 不變;X 已經開在另一個 Tab(含獨立 worktree 分頁),聚焦那個 Tab、關掉這個新分頁。Open Folder、最近使用清單、Clone、Init 都走這條路。(2026-12-23,#763:Home 頁的最近變更清單也是，清單的來源見 ADR-0047。)
- **視窗永遠至少有一個 Tab。** 啟動時沒有要還原、也沒有要開的存放庫，關掉最後一個存放庫 Tab,關掉唯一的新分頁 —— 三種情況之後分頁列上恰好一個新分頁且被聚焦。`Tabs.close` 關掉最後一個 Tab 時自己開一個(同一次 `onChange`),`TabWindow.restore` 沒還原出任何 Tab 時開一個。分頁列因此不再有「整條藏起來」的時候。
- **新分頁不存、不還原。** 跨工作階段保存的分頁清單只有存放庫 Tab(含獨立 worktree 分頁);新分頁在前面時，存成 active 的是 `null`,還原時不指定聚焦哪一個(照還原的順序，最後開出的那一個在前面)。沒有可還原的，照上一條補一個。
- **clone 屬於發起它的新分頁。** 進度畫在它上面，帳密提示問在它的 view 裡;切到別的 Tab,clone 在背景繼續。提示等待回應時，分頁列上的它照 #393 補記的規則帶 `.tabAsking`,聚焦它就看到提示 —— 不再把誰帶到前面。有其他 Tab 開著時也能從新分頁 clone(#461 要的事)。好幾個新分頁可以各自 clone,所以選單的 Clone 不再因為「有 clone 在跑」而 disabled。關掉新分頁就取消它的 clone;clone 完成時，它原地變成那個存放庫的 Tab。
- **選單在存放庫 Tab 聚焦時的 Clone、Init**(#501 的裁定 1):已經有空的新分頁(沒在 clone)就聚焦它，在其中進行;沒有就開一個新分頁。使用者在 URL 或資料夾那一步取消，新分頁留著。選單的 Open Folder、Open Recent 與命令列 / 第二次啟動的開啟照舊直接開(或聚焦)存放庫 Tab;只有新分頁聚焦且空著時，就開在那個新分頁裡。`launchesWaiting`(clone 時排隊的開啟)跟著拿掉：開啟不再需要等 Welcome page 空出來。
- **新分頁的標題是 l10n 的 `desktop.tab.newTab`**:New Tab / 新分頁 / 新标签页(#501 的裁定 3)。

## 維護者的四項決定(#501)

1. X 已開在另一個 Tab 時，聚焦那個 Tab 並關掉這個新分頁(Tab 數減一),不讓同一個存放庫出現兩次，也不留下一個空的新分頁。
2. 關掉唯一的新分頁後補一個新的(不是關掉視窗):視窗永遠至少有一個 Tab。
3. 新分頁不存、不還原。
4. 每個新分頁各有自己的 view,不是共用一個 Welcome page 換內容。

## 補記(2026-12-09,#588)

**新分頁、Ctrl/Cmd+T 與 clone 的焦點落點。上面「使用者在 URL 或資料夾那一步取消，新分頁留著」從此不成立，見第三點;其餘仍然成立。**

- **New Tab 一定把使用者帶到那個新分頁。** [tabWindow.ts](../../apps/desktop/src/tabWindow.ts) 的 `emptyNewTab` 交出新分頁後一律呼叫 `TabWindowDeps.reveal`,main 用它把主視窗帶到前面(最小化就先還原)、把鍵盤交給那個分頁的 view。原本只靠 `Tabs.focus` 觸發的重新排版：前景已經是空的新分頁時焦點沒變，鍵盤停在分頁列的 + 按鈕;在設定或統計視窗按 Ctrl/Cmd+T(選單套用到每個視窗)或用選單的 Clone、Init,新分頁開在後方的主視窗裡卻看不到。
- **Ctrl/Cmd+T 讓給使用者的圖形快捷鍵(裁決 588-1)。** find、refresh、scrollToHead、scrollToStash 任一設成 `CTRL/CMD + T` 時,[appMenu.ts](../../apps/desktop/src/appMenu.ts) 的 File > New Tab 不掛 accelerator(`AppMenuState.graphShortcuts`),按鍵交給頁面;+ 按鈕與選單項照樣開新分頁。設定一寫入，選單就重建，改回別的鍵 accelerator 就回來。否決的另一個選項是只在設定頁提示衝突：使用者的設定仍會靜默失效。
- **選單的 Clone、Init 在問的那一步取消，回到原本的 Tab。** main 改用 `TabWindow.askInEmptyNewTab`:`RepoCloning.clone` 在 URL、帳密問題或資料夾那一步被取消時回 `false`,`RepoOpening.initRepo` 沒選資料夾時回 `false`,這時 `cancelled()` 把發起時在前面的 Tab 帶回前面，新分頁若是為這次開的就關掉(原本就在的留著)。發起時前面就是那個新分頁、使用者中途換到別的 Tab、新分頁裡有事在進行或有存放庫要開進來、原本的 Tab 已關掉，都不動。clone 已經跑起來才失敗或取消，留在新分頁上(錯誤說在那裡)。
- **背景新分頁的 clone 完成時不搶焦點。** `ask(into)` 記下 `into` 是不是當時不在前面的新分頁;是的話，開出來的存放庫 Tab(原地變成的、已經存在的、或新分頁忙碌時另開的)都留在後面，除非 git 回答之前使用者自己點回那個新分頁。從前景新分頁發起的開啟照 #502 的規則不變。

## 補記(2026-12-09,#589)

**關閉忙碌的 Tab 先詢問。上面「關掉新分頁就取消它的 clone」從此改成「問過、答應了才取消」,依維護者裁決(#589);其餘仍然成立。**

- **關閉與切換走同一個確認規則。** 分頁列上的 × 與中鍵關閉不再直接呼叫 `Tabs.close`,改走 [tabWindow.ts](../../apps/desktop/src/tabWindow.ts) 的 `TabWindow.close`:Tab 忙碌(`TabPageLike.busy`:git 在網路上、提示框在等回答、新分頁的 clone 在問或在跑或在收尾)時先問 `TabWindowDeps.confirmLeave(tab, null)`,和切換 worktree 時的 `confirmLeave(tab, worktree)` 是同一個判斷(`mayLeave`)。使用者拒絕就留著;問的期間 Tab 已被關掉就什麼都不做;問的期間它換了頁面(clone 完成、新分頁原地變成存放庫 Tab),就對新頁面重新套用同一規則。同一個 Tab 的詢問還開著時，再按一次關閉不會疊第二個對話框。程式內部的關閉(新分頁開到已存在的 Tab 後關掉、移除 worktree 時關掉獨立 worktree 分頁、選單 Clone / Init 取消時關掉為它開的新分頁)照舊直接關：它們只關閒置的分頁，或已經另外問過。
- **clone 中的新分頁問的是「取消 clone 並刪除資料夾？」。** 問題文字由 `leaveQuestion` 決定：切換用原本的 `desktop.worktree.busy*`;關閉一般忙碌 Tab 用同一句訊息配「關閉它會中止它」;新分頁有 clone 在跑(`RepoCloning.cloneRunning`)時改問 `desktop.clone.closeMessage`,按鈕是「取消複製並關閉分頁」與「繼續複製」—— 不用「取消」,免得讀成取消 clone。預設與 Esc 都是留著。
- **既有 Tab 路徑的競態。** 從新分頁開啟的存放庫已有 Tab 時,`openAsked` 原本在 `await show(existing)`(可能在等 `confirmLeave`)之前就判定新分頁閒置，之後照樣關掉它;現在關之前再看一次，那段時間裡開始 clone 或提問的新分頁留著。
- **clone 收尾期間顯示忙碌。** `RepoCloning` 的 `finishing` 改成記著收尾中的 clone(URL 與資料夾),只在 clone 真的做出存放庫後設定，並在一個 `finally` 裡清掉，所以 core 的 `cloneRepo` reject 時 `busy()` 不會永遠為真。收尾期間(移除 remote URL 中的帳密)`panel()` 仍回傳面板，階段是 `desktop.clone.finishing`、進度不定、取消鈕停用(`ClonePanel.cancelling`),Welcome 頁因此照 #528 的要求顯示忙碌，不會顯示成閒置卻靜默忽略 Clone。

## 補記(2026-12-09,#590)

**新分頁與「視窗永遠有 Tab」各只剩一個來源。其餘仍然成立。**

- **是不是新分頁，只看 `Tab.repo`。** [tabWindow.ts](../../apps/desktop/src/tabWindow.ts) 的 `isRepoTab` / `isNewTab` 看 `repo` 是不是 `null`;`TabContent` 不再帶 `newTab` 旗標，新分頁的內容只有 view 與 Welcome 頁(`NewTabContent`)。main 的 Welcome 頁是自己的型別(`WelcomePage`,`TabWindow` 的第三個型別參數),存放庫 Tab 的頁面沒有 `welcome: null`。
- **「空的新分頁」一條規則。** 沒有事在進行、也沒有存放庫要開進來(#502):`emptyNewTab`、`askInEmptyNewTab` 的 `cancelled()` 與 main 從選單或啟動開啟時找的 `TabWindow.focusedEmptyNewTab` 都用它。main 原本自己的版本不看「有存放庫要開進來」。
- **視窗永遠有 Tab 只在 [tabs.ts](../../apps/desktop/src/tabs.ts) 維持。** `Tabs.ensureOne` 在一個 Tab 都沒有、視窗還在時開一個新分頁;`close` 與 `TabWindow.restore` 都經過它，restore 中途丟例外也一樣(在 `finally` 裡),不再留下空視窗。
- **開到一個問的期間被關掉的 Tab。** `openRepo` 要切換的 Tab 在 `confirmLeave` 期間被關掉時，照當下的 Tab 重新決定(通常是另開一個 Tab),不再回傳已關閉的 Tab。

## 補記(2026-12-31)

**設定頁也是 Tab,不再開自己的視窗。取代 ADR-0031 的 #397 補記中「開在自己的視窗裡，從 `ging://app/settings` 提供」的部分。「`Tab.repo` 是 `null` 就是新分頁」從此不成立，見第一點;其餘仍然成立。**

- **`Tab.settings` 標出設定分頁。** 它的 `repo` 也是 `null`,所以 `isNewTab` 是 `repo` 為 `null` 而且不是設定分頁;`isRepoTab` 不變，只看存放庫 Tab 的地方(保存、`find`、worktree 的切換與移除)因此不必改。它不會被「空的新分頁」規則選中，存放庫不會開在它裡面。
- **至多一個。** `Tabs.openSettings` 已有設定分頁就聚焦它，沒有就在最後面開一個。它不跨工作階段保存。關掉它和關掉其他 Tab 一樣，見下一點;它是最後一個時補一個新分頁。
- **關掉前景的 Tab,回到它之前在前面的那一個**,不論兩者是哪一種 Tab、在分頁列的什麼位置。原本是聚焦右邊、沒有才左邊的那一個，從設定分頁或臨時開的分頁離開時會落到不相干的存放庫。[tabs.ts](../../apps/desktop/src/tabs.ts) 因此記著 Tab 在前面的先後;從沒到過前面的(在背景開的)排在最後，先開的先。先後不跨工作階段保存：還原的 Tab 以還原的順序算，存成 active 的最後。
- **頁面和其他 Tab 一樣從 `ging://app/tab?id=N` 載入**,`data-ging-page="settings"`。「顯示設定」不再用 `?setting=` 帶那一列，一律等頁面送出 `settingsPageReady` 後送 `revealSetting`([settingsTab.ts](../../apps/desktop/src/settingsTab.ts))。
- **設定分頁在前面時，選單的圖形命令沒有對象**,和顯示「無法開啟」的 Tab 相同(`menuFocus` 是 `notice`)。

## 為什麼未來的讀者會困惑

- **ADR-0031 與 ADR-0032 的 #461 補記說 clone 時把 Welcome page 帶到前面，這裡卻沒有這回事。** #461 要的是「有 Tab 時也能 clone」,當時 Welcome page 不是 Tab,只能把它疊到所有 Tab 前面;現在 clone 在新分頁裡進行，新分頁本身就是可以聚焦的 Tab,不需要另一套「帶到前面、記住原本的 Tab、再帶回去」的狀態。
- **新分頁是 `Tab`,但很多地方只看存放庫 Tab。** `find`、worktree 的切換與移除、分頁清單的保存、選單的 `menuFocus`(新分頁算 `welcome`)都只看 `repo` 不是 `null` 的 Tab(`isRepoTab`)。把新分頁做成另一種 Tab 而不是 Tab 之外的東西，是為了讓聚焦、關閉、排序、分頁列這些共用的事只有一份。
- **新分頁變成存放庫 Tab 時 view 不換。** 換一個新 view 位置與 id 都要另外搬，分頁列上看得到閃一下;同一個 view 換頁面只是一次導覽,`did-start-navigation` 本來就讓舊頁面的 listener 失效(#388)。

## 考慮過但否決的方案

- **保留一個共用的 Welcome page,新分頁只是指向它的分頁列項目。** 兩個新分頁會看到同一份內容、同一個 clone,票面要求同時開兩個時各自獨立(決定 4)。
- **關掉最後一個 Tab 就關視窗。** 桌面版只有一個視窗，關掉它等於結束 app;維護者選擇補一個新分頁(決定 2)。
- **把新分頁也存下來。** 新分頁沒有狀態可還原，還原出來只是多一個空的 Tab;沒有存放庫可還原時本來就會補一個(決定 3)。
