---
status: accepted
---

# 新分頁的頁面是置左、兩欄的 Home 頁，程式識別名稱仍是 `welcome*`

_取代 ADR-0036 中 Welcome page 的版面：啟動時沒開成的說明、三個入口、最近使用清單由上而下排成置中的一欄。ADR-0036 的其餘部分(新分頁是 Tab、每個新分頁有自己的 view、原地變成存放庫 Tab、clone 屬於發起它的新分頁等)仍然成立。_

[#760](https://github.com/0Miles/vscode-ging-git-view/issues/760) 要在新分頁上放依活動時間排序的最近變更清單，之後還有掃描目錄。原本置中、最寬 640px 的一欄放不下：清單會把入口與最近使用清單擠到捲軸底下，每列要顯示的存放庫、分支、路徑、時間也不夠寬。[#762](https://github.com/0Miles/vscode-ging-git-view/issues/762) 先只搬版面，不改行為。

## 決定

- **兩欄、置左、填滿寬度。** [welcomePage.ts](../../packages/webview/src/desktop/welcome/welcomePage.ts) 的左欄(`.welcomeSide`,固定 300px)放「用來開啟的東西」:Open Folder、Clone、Init 縱向排列，下面是最近使用清單。主區(`.welcomeMain`)佔其餘寬度，目前是空的，留給 #760 的最近變更清單。
- **啟動時沒開成的說明是主區頂端的橫幅**(`.welcomeNotice`)。它說的是這一次啟動的結果，不是入口之一。
- **兩欄各自捲動。** 最近使用清單再長也不會帶走主區。兩欄的元素只建立一次，每次 `welcomeState` 只換裡面的內容：捲動位置在欄上，整頁重畫會讓使用者每 Forget 一筆就回到頂端。
- **視窗窄於 600px 時，左欄疊到主區上方，整頁一起捲動。** 任何寬度都不出現水平捲軸：最近使用清單的一列放不下時先縮路徑、再縮名稱，橫幅裡的長路徑換行。
- **clone 面板不變。** `#clonePanel` 仍覆蓋整頁，clone 期間兩欄都在 `inert` 的 `#welcome` 裡。
- **文件改稱 Home 頁，程式識別名稱不改。** `welcome*`(檔案、函式、CSS class、協定的 `welcomeState` / `welcomeReady`、`WelcomeStateMessage` 等型別)與 `data-ging-page="welcome"` 照舊。之後的文件寫 Home 頁;既有 ADR 與註解裡的 Welcome page 指的是同一個頁面。

## 為什麼未來的讀者會困惑

- **文件說 Home 頁，程式裡卻只找得到 `welcome`。** 改名會動到宿主、頁面、harness、測試與每一份提到它的 ADR,行為完全不變，換來的只是一致的名字;而且兩邊的協定要同時改。這個落差記在這裡，不另外處理。
- **窄視窗時，說明在左欄底下，不在頁面最上面。** 它屬於主區，主區整個排在左欄後面;DOM 順序與鍵盤順序因此在兩種寬度下相同。

## 考慮過但否決的方案

- **維持置中的一欄，把最近變更清單接在下面。** 清單與最近使用清單會搶同一條捲軸，寬度也不夠。
- **把說明留在兩欄之上，橫跨整頁。** 沒有說明時那一列是空的，有說明時兩欄都要往下移;放在主區頂端，左欄的位置不受影響。
- **連程式識別名稱一起改成 `home*`。** 理由見上。
