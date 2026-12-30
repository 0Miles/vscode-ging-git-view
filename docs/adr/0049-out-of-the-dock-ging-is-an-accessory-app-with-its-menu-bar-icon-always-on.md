---
status: accepted
---

# 不在 Dock 上顯示時，GING 是 accessory app，選單列圖示一定開著

[#754](https://github.com/0Miles/vscode-ging-git-view/issues/754) 讓使用者在 macOS 上選擇不在 Dock 上顯示 GING，只從選單列圖示(GLOSSARY.md)進出。圖示本身與「關主視窗只是隱藏」見 ADR-0048。

## 決定

- **隱藏 Dock 時一定顯示選單列圖示。** 主視窗可以藏起來，Dock 與 Cmd+Tab 又都沒有 GING，沒有圖示就沒有路回去。實際要不要顯示圖示是「使用者的選擇 或 隱藏 Dock」，由 [dockHiding.ts](../../apps/desktop/src/dockHiding.ts) 的 `menuBarIconShown` 決定，關主視窗時要隱藏還是結束也看它。設定頁上圖示的開關這時停用並寫明原因。
- **不改動使用者對圖示的選擇。** 兩個設定分開存(`desktopMenuBarIcon`、`desktopHideDock`，都在 `HostStorage` 的 global 層)，GING 回到 Dock 時圖示就回到使用者原本的選擇。圖示因此消失而主視窗正藏著時，照 ADR-0048 先把視窗顯示回來。
- **用 `app.setActivationPolicy("accessory")`，Dock 一直隱藏，視窗開著時也是。** accessory app 沒有自己的選單列，但應用程式選單的快捷鍵仍然有效(見下面的實測)，所以不必在視窗顯示時切回 `regular`。
- **放回 Dock 用 `app.dock.show()`，不用 `setActivationPolicy("regular")`。** 只改 policy 的話，GING 仍是使用中的 app，卻拿不到選單列(見下面的實測)，螢幕頂端沒有它的選單。Electron 的 `dock.show()` 在 app 使用中時會先讓 Dock 成為使用中的 app，改完再換回來，為的就是避開這個問題。它單獨用並不可靠，要和下面「叫回前面」那一步一起用：兩個步驟都不能拿掉。
- **啟動時在建立視窗之前套用，設定切換時立刻套用。**
- **切換後 0.4 秒，如果 GING 不再是使用中的 app，就把剛才在用的視窗叫回前面。** 切換有時會讓 GING 失去焦點，`dock.show()` 之後也會，那時選單列也不在 GING 手上。0.4 秒是自訂的等待，在下面的實測裡都夠用，但焦點多快失去沒有量。這段時間內視窗被藏起、縮到最小或關掉就不動它。

## 實測

2026-12-30，macOS 26.7.3、Electron 45.3.1，都用測試 app，不是完整的 GING(結果全文在 #754 的留言);實際的 app 由手動驗收確認。

- 快捷鍵，用 repo 的 `appMenuTemplate`，頁面放在 `WebContentsView` 裡：輸入框的 Cmd+A / C / X / V / Z，選單的 Cmd+T、Cmd+W、Cmd+,、Cmd+O、Cmd+Q、Ctrl+PageDown，圖形的 Cmd+F / R / H / S，在 `accessory` 與 `regular` 下結果相同。啟動時就是 accessory、視窗藏起來再顯示、執行中才切過去，三種情況都一樣。
- 視窗顯示中從 `regular` 切到 `accessory`，有一次失去焦點，另一次沒有。之後呼叫 `app.focus({ steal: true })`、`show()`、`focus()` 可以拿回來。測試腳本在切換後固定等 0.4 秒才讀狀態。
- 視窗顯示中用 `setActivationPolicy("regular")` 切回來，app 仍是使用中、視窗仍有焦點，Dock 圖示也出現了，但沒有拿到選單列(`ownsMenuBar = 0`)。之後再 `app.focus({ steal: true })` 也拿不回來。
- 只用 `app.dock.show()` 切回來，2 次中 1 次拿回選單列;另一次 app 不再是使用中，視窗失去焦點。
- repo 的 `dockHiding.ts`，`setDockHidden` 加 `activateIfLost`，設定視窗在使用中，切換後 1 秒讀狀態：放回 Dock 6 次都拿回選單列，隱藏 Dock 5 次圖示都消失，設定視窗每次都仍有焦點。
- 快捷鍵的按鍵是測試 app 放進事件佇列的 `NSEvent`，不是實體鍵盤。

## 為什麼未來的讀者會困惑

- **啟動時 Dock 圖示會閃一下。** macOS 先照 `Info.plist` 把 app 放上 Dock，GING 讀到設定後才拿掉。這是已知的取捨。
- **隱藏用 `setActivationPolicy`，放回卻用 `app.dock.show()`。** `app.dock.hide()` 在 `dock.show()` 之後一秒內沒有作用，使用者很快地關掉又打開設定時，設定會說已隱藏而 Dock 圖示還在。Electron 加這個限制，是因為 macOS 在極短時間內來回切換時可能留下多個 Dock 圖示；GING 只在使用者按開關時切換，不受它保護。
- **設定頁上圖示的開關顯示為開，存的值卻可能是關。** 畫面顯示的是實際狀態，存的是使用者的選擇。

## 考慮過但否決的方案

- **在 `Info.plist` 寫 `LSUIElement`。** Dock 圖示就不會閃，但那是寫死在 app 裡的，會變成永遠隱藏，不能由設定切換。
- **視窗顯示時切回 `regular`，藏起來才 `accessory`。** 很多選單列 app 這樣做，好處是視窗開著時有選單列。實測顯示快捷鍵不需要它，而且 GING 會在每次開關視窗時進出 Dock，和設定說的「不在 Dock 上顯示」不符。
- **隱藏 Dock 時一併把圖示的設定寫成開。** 回到 Dock 時就不知道使用者原本要不要圖示。
