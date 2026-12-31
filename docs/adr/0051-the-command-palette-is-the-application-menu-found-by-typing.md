---
status: accepted
---

# 桌面版的指令選單就是應用程式選單，用打字來找

桌面版按 `Ctrl/Cmd+P` 開啟指令選單，操作方式比照 VS Code。它列出的命令直接從應用程式選單的 template([appMenu.ts](../../apps/desktop/src/appMenu.ts))讀出，沒有另一份清單。這取代 ADR-0032 補記(#396)裡「不做 command palette」的決定;選單仍是命令的完整入口，指令選單是同一批命令的第二種找法。

VS Code host 不受影響:VS Code 有自己的 command palette。

## 為什麼未來的讀者會困惑

- **`Ctrl/Cmd+P` 在 VS Code 是找檔案，打 `>` 才是命令。** GING 沒有開檔案的需求，所以直接列命令。習慣先打 `>` 的人也能用:開頭的 `>` 會略過。`Ctrl/Cmd+Shift+P` 開的是同一個。
- **`Ctrl/Cmd+Shift+P` 不在選單上。** 選單項目只能有一個 accelerator，所以它和 `Ctrl+Tab` 一樣在 `before-input-event` 讀(`opensCommandPalette`)。
- **說明頁與設定頁也會聽 host prompt。** 它們沒有實例、不問任何問題，但指令選單要在每個 Tab 都能開。

## 規則

- **現在不能執行的命令不列出。** 判斷就是 template 的 `enabled`。Electron 的 role(複製、縮放、結束)不列。
- **最近執行過的排最前面，其餘依名稱排序。** 紀錄存在 global tier，最多 50 筆，與 VS Code 的預設相同。
- **比對照 VS Code 的命令過濾。** 連續的片段，或依序的字首(`nt` 找到 New Tab),不分大小寫。介面不是英文時，第二行顯示英文名稱，也能用它找。
- **按 Esc、點外面或頁面失去鍵盤焦點都會關閉。** 其他 host prompt 只能用 Esc 或 Cancel 關閉，因為 git 可能正在等答案。
- **已經有問題在問時不開。** 排在密碼框後面才跳出來的選單，不是使用者當下要的。它自己也不算問題:Tab 不會標成等待回答，也不會因此擋住關閉。
- **使用者把圖形快捷鍵設成 P 時，按鍵歸圖形。** 與 New Tab 的 `Ctrl/Cmd+T` 同一條規則(ruling 588-1)。

## 考慮過但否決的方案

**另外維護一份命令清單。** 可以放進選單沒有的動作，但兩份清單會各自漂移，新增命令時很容易漏掉一邊。

**沿用既有的 `pick`。** 少一種 prompt，但過濾規則、快捷鍵標示與關閉方式都不同，會變成一組只有它在用的選項。

## 後果

- 只存在於圖形頁面的動作(重新整理、Find、捲到 HEAD)不在選單上，因此也不在指令選單裡。要加入時，先放進應用程式選單。
