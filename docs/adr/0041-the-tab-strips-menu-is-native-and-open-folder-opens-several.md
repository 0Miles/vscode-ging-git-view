---
status: accepted
---

# 分頁列的右鍵選單用原生選單,Open Folder 一次可以開好幾個存放庫

桌面版的分頁列加了三件事:Tab 的右鍵選單(關閉、關閉其他、關閉右側、全部關閉)、拖曳排序,以及 Open Folder 一次選好幾個資料夾,選到的資料夾不是存放庫而它下一層的子資料夾是時,問使用者要不要開那些存放庫。

- **右鍵選單由 main process 以 Electron 的 `Menu.popup` 彈出**,不在分頁列的頁面裡畫。選單的內容是 [tabMenu.ts](../../apps/desktop/src/tabMenu.ts) 的 `tabMenuTemplate`(與 [appMenu.ts](../../apps/desktop/src/appMenu.ts) 一樣是資料，讓 vitest 讀得到);頁面只送 `tabMenu`(哪個 Tab)。會什麼都關不掉的項目照樣列出、停用。
- **一次關好幾個 Tab 走與 × 相同的路。** [tabWindow.ts](../../apps/desktop/src/tabWindow.ts) 的 `closeMany` 照分頁列的順序逐一呼叫 `close`:忙碌的 Tab 一個一個問(ADR-0036 的 #589 補記),使用者留下的留著，其餘照關。關閉其他一律、關閉右側在前景 Tab 會被關掉時，先把右鍵點的 Tab 帶到前面，與瀏覽器一致。全部關閉最後由 `Tabs.ensureOne` 補一個新分頁。
- **拖曳排序在頁面裡進行，放開時才告訴 host**(`moveTab`,以拿掉自己之後的位置計)。拖曳期間 host 送來的分頁列狀態先擱著，免得游標下的那一格被放回原位;有移動就等 host 依新順序再送一次，沒有移動就畫擱著的那份。順序經 `Tabs.move` 的 `onChange` 存進 `openTabs`,下次啟動照新順序還原。
- **Open Folder 的對話框允許多選。** 每個資料夾照原本的規則各問各的(不能開的說明原因、不是存放庫的提議 Initialize),最後一起開：第一個照原本的 `AskedRepoOpen` 開(從新分頁開啟時就是那個新分頁原地變成它),其餘以 `background` 開在後面(`TabWindow.ask` 多了 `background` 選項)。同一個存放庫只開一次。
- **不是存放庫的資料夾，先看下一層有沒有存放庫**([repoToOpen.ts](../../apps/desktop/src/repoToOpen.ts) 的 `reposInSubfolders`):只看有 `.git` 的子資料夾，再問 git 它是不是自己 working tree 的頂端，所以一堆普通子資料夾不必跑 git。有就列出名稱(最多 15 個，其餘說還有幾個)問要不要全部開啟;拒絕就什麼都不開，也不再提議 Initialize。沒有才照舊提議 Initialize。bare 存放庫與 `.git` 資料夾不看子資料夾。

## 為什麼未來的讀者會困惑

- **ADR-0007 說右鍵選單自己畫，這裡卻用原生選單。** ADR-0007 講的是圖形的選單：它們要圖示、要打勾、要執行期算出的可見性，而 VS Code 的原生選單給不了。分頁列不同：它是一個只有 `TAB_STRIP_HEIGHT`(35px)高的 `WebContentsView`,畫在裡面的選單會在它的下緣被切掉;四個關閉項目也不需要圖示或打勾。要在頁面裡畫，就得另開一個疊在所有 Tab 上方的 view 來放選單，換來的只是外觀一致。
- **只看下一層。** 這是使用者的要求：常見的情況是一個放了好幾個存放庫的工作資料夾;遞迴往下找會碰到 `node_modules`、vendored 的子存放庫，開出一大堆不想要的 Tab。

## 考慮過但否決的方案

- **讓使用者在對話框裡勾選要開哪些子資料夾的存放庫。** 系統的 message box 沒有清單可勾;要勾選就得在頁面裡做一個對話框，而選單的 Open Folder 沒有頁面可以畫。先做全部開或不開，之後真的需要再加。
- **多個存放庫都開在前面(最後一個在前景)。** 每開一個就切一次前景，分頁列與圖形閃好幾次;第一個在前、其餘在後面，與從側檢視「在新分頁開啟 worktree」以 `background` 開的做法一致。
