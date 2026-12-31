---
status: accepted
---

# webview 一個宿主一個入口,桌面版專屬的畫面與訊息只從桌面入口進來

webview 原本只有一個入口 `packages/webview/src/main.ts`,而且它是載入就執行的腳本:模組一被求值,就讀 `viewState` 與 `vscode.getState()`、建出圖形、在 `window` 與 `document` 掛上 listener。別的入口 import 它,就等於當場在 import 的那一行啟動了圖形,沒辦法先做自己的事,也沒辦法只拿其中一部分。

#384 把它拆成三個檔案:

- **[gitGraphView.ts](../../packages/webview/src/gitGraphView.ts)**:原本 `main.ts` 的全部內容(用 `git mv` 搬,保留歷史)。import 它不會碰頁面;所有碰頁面的事 —— 武裝 error reporter、找 `#contextMenu` / `#dialog`、建 `GitGraphView`、掛 listener —— 都收進 `startGitGraphView()`,順序與原本載入時一樣。
- **[main.ts](../../packages/webview/src/main.ts)**:VS Code 入口,`apps/vscode/esbuild.js` 打成 `out/web.min.js` 的那一支。內容只剩 import 加上呼叫 `startGitGraphView()`,所以載入就執行、行為不變。拆分前的 116 支 webview 測試檔一行都沒改,其中驅動圖形的那些照舊用 side-effect import 載入 `@ging/webview/main`。
- **[desktop/main.ts](../../packages/webview/src/desktop/main.ts)**:桌面入口,只有 `apps/desktop`(#386)會打包。今天它只做兩件事:在 `<html>` 寫上 `data-ging-entry="ging-desktop-entry"`(標記字串),然後啟動同一個圖形。標記是寫進頁面的,不只是宣告,所以 tree-shaking 拿不掉它。

[webviewEntries.test.ts](../../apps/vscode/tests/backend/webviewEntries.test.ts) 用 production 的 esbuild 選項把兩個入口一起打包,守兩件事。一是邊界本身:從 metafile 讀出每個 bundle 吃進了哪些模組,VS Code 的 bundle 不得有任何 `src/desktop/` 底下的檔案,不管那個檔案帶不帶標記。二是標記:VS Code 的 bundle 裡找不到,桌面的找得到。兩件事都有桌面那一側當對照組 —— 沒有它,讀法壞掉或標記在兩邊都被 tree-shake 掉,VS Code 那一側也會綠。

## 為什麼未來的讀者會困惑

- **桌面版專屬的程式碼靠「入口」分開,不靠 runtime 的宿主旗標。** 看起來 `if (viewState.host === "desktop")` 比較省事。但 esbuild 不知道旗標在 runtime 的值,兩個分支都會打進同一個 bundle:VS Code 的 `.vsix` 會帶著 host prompt overlay、側檢視、working tree、diff viewer 的全部程式碼(以及之後的 Monaco)出貨,而那些程式碼在 VS Code 裡一次都不會跑。分界改由 import 圖決定:`desktop/` 底下的東西只從 `desktop/main.ts` 被 import,VS Code 入口碰不到,上面那支測試守住這件事。旗標也不是 ADR-0027 意義下的宿主能力 —— 它問的是「我是誰」,不是「宿主能不能做某件事」,而後者才是 port 的單位。
- **`gitGraphView.ts` 的模組範圍裡還是有一堆 `let`,而且狀態是整個模組共用一份。** 這不是要讓圖形能在同一頁建兩個。只把「載入時的副作用」搬進 `startGitGraphView()`,宣告與函式都留在原地,是 11000 行的檔案裡改動最小、行為最確定不變的切法;`startGitGraphView()` 的註解寫明一頁只能呼叫一次。把整個檔案包進一個函式也做得到,但每一行都要多縮排一層,`git blame` 從此全部指向這一個 commit,換到的只是「可以呼叫兩次」,而現在沒有任何人要呼叫兩次。
- **import `gitGraphView.ts` 仍然會呼叫 `acquireVsCodeApi()`。** 那一次是在 `./utils/vscode` 被求值時發生的,不在 `startGitGraphView()` 裡。改成延後取用,得動到每一個用 `vscode` 的地方,而桌面版本來就要在 bundle 載入前由 preload 提供 `acquireVsCodeApi`(#386 的範圍寫明了),兩個宿主都滿足這個前提。所以「import 不碰頁面」的保證不包括它,`gitGraphView.ts` 的檔頭註解寫明了這個例外。
- **`HostPromptMessage`(#390)不在 `ResponseMessage` 裡,可是它跟圖形的訊息走同一個 `message` 事件。** `applyResponseMessage` 的 `default` 用 `never` 做窮舉檢查:型別一加進 `ResponseMessage`,VS Code 入口就得替它寫一個分支才編得過,而那個分支要 import 的東西就進了 VS Code 的 bundle。所以桌面專屬的訊息由桌面入口自己的 listener 處理,型別也宣告在 `desktop/` 底下。兩個 listener 都會聽到每一則訊息,這之所以安全,是因為 dispatch 在 runtime 對沒有分支的 command 什麼都不做、也不回報錯誤 —— 這個性質由 [desktopEntry.test.ts](../../packages/webview/tests/desktopEntry.test.ts) 釘住。反過來,桌面的 listener 也必須略過不是它的訊息。
- **Monaco 不由 `packages/webview` import,連依賴都不列。** `packages/webview` 只定義 editor 與 diff viewer 的**工廠介面**,`apps/desktop` 實作(那裡才 import Monaco)後注入桌面入口。只要 `packages/webview` 的 `package.json` 列了 Monaco,VS Code 入口就解析得到它,「Monaco 不進 `.vsix`」就只剩 review 在守;不列的話,照 ADR-0026 的邊界,VS Code 入口一 import 就是 TS2307。介面的形狀與注入點現在**不**先寫:依 ADR-0027「先有呼叫端」,它們隨第一個呼叫端 #404 一起長出來,而 #404 要像本票一樣,確認 Monaco 的標記字串不在 VS Code 的 bundle 裡。
- **桌面外殼的版面骨架在這裡劃好,但沒有任何區域的程式碼。** 區域由各自的票填:側檢視(#399)與 working tree(#403)誰先合併,都不替另一個決定位置、寬度或捲動方式。骨架如下:
  - **圖形區**:頁面本身。圖形量的是 `window` 的捲動(`scrollY`、`innerHeight`、`document.body.offsetHeight` 的接近底部門檻)、frozen header 與 docked Commit Details View 都是 `position: fixed`,所以圖形繼續擁有文件的捲動,不搬進一個會捲動的容器。
  - **側檢視區**(#399):左側、與視窗等高的 `position: fixed` 直欄。它擁有 `body` 的 `padding-left`,用來讓出圖形區的寬度。
  - **working tree 區**(#403):右側、與視窗等高的 `position: fixed` 直欄。它擁有 `body` 的 `padding-right`。
  - **host prompt overlay**(#390):最上層,蓋在 `#dialog`(z-index 401)之上,不取代也不關閉它。
  - diff viewer(#404)不另佔一欄,開在圖形區之上;怎麼開由 #404 決定,但不得改變上面兩欄的位置。
  - 每個區域的元素(連同 id)與樣式由填它的那一張票建立;這裡定的只有哪一側、誰擁有哪一邊的 padding、誰在最上層,其餘依「先有呼叫端」留給那張票。樣式放在只有桌面會載入的樣式表,不放進 `media/main.css` —— 那一份會被複製進 `.vsix`。

## 考慮過但否決的方案

- **runtime 的宿主旗標**(`viewState` 帶一個 host 欄位,或探測 `acquireVsCodeApi` 的來源)。兩個分支都進同一個 bundle,見上。
- **把 `HostPromptMessage` 加進 `ResponseMessage`,VS Code 入口寫一個什麼都不做的分支。** 分支本身很小,但它讓「VS Code 入口認得桌面的訊息」變成協定的一部分;之後每一種桌面專屬的訊息都會照抄一次,而只要有一個分支順手 import 了桌面的模組,桌面程式碼就進了 VS Code 的 bundle,typecheck 不會攔。
- **Monaco 列為 `packages/webview` 的依賴,再用動態 `import()` 延後載入。** VS Code 的 bundle 是 `iife` 單檔,esbuild 不會為它切 chunk,動態 import 的東西一樣被打進去;就算切得出來,依賴也已經對 VS Code 入口可見,見上。
- **趁這次把 `main.ts` 拆成很多個依功能分的模組。** 桌面入口今天需要的只是「可以 import、由自己決定何時啟動」;依功能拆是另一件事,牽動 11000 行之間的互相引用,也會讓這次「VS Code 入口行為不變」的驗收失去焦點。真的需要只拿其中一塊時,再照那個呼叫端拆。
- **圖形搬進一個會捲動的容器,外殼用 CSS grid 排三欄。** 版面最乾淨,但圖形讀的是 `window` 的捲動與尺寸,要全部改成讀容器,改的是兩個宿主共用的程式碼,VS Code 的行為也跟著冒險。用 fixed 直欄加 `body` 的 padding,圖形一行都不用改。

## 後果

- **桌面專屬的畫面、訊息型別與 listener 放在 `packages/webview/src/desktop/` 底下,只從 `desktop/main.ts` 被 import。** VS Code 入口與 `gitGraphView.ts` 都不得 import `desktop/` 底下的東西。`webviewEntries.test.ts` 會在任何 `desktop/` 底下的模組、或標記字串進到 VS Code 的 bundle 時失敗。它看的是 `desktop/` 這個資料夾,所以不在那裡面的大塊依賴(例如 `apps/desktop` 注入的 Monaco,#404)要在同一支測試裡補上自己的檢查。
- **`gitGraphView.ts` 必須維持「import 不碰頁面」。** 新的全域 listener 或任何讀 `viewState`、`l10n`、DOM 的模組層級初始化,一律放進 `startGitGraphView()`。
- **桌面入口今天沒有自己的 listener,也沒有 `HostPromptMessage` 型別。** 它們由 #390 帶著第一個呼叫端加進 `desktop/`。屆時要讓 `HostPromptMessage` 的 command 名稱與 `ResponseMessage` 的不重疊成為型別檢查(例如兩者 `command` 的交集必須是 `never`):共用一個 `message` 事件,command 撞名時圖形的 dispatch 會把桌面的訊息當成自己的。
- **docked Commit Details View 與 `#scrollShadow` 今天橫跨整個視窗寬度(`left: 0; right: 0` / `width: 100%`)。** 側檢視或 working tree 的直欄一出現,它們會疊到直欄上。兩張票各管自己那一側:#399 把它們的左緣讓出側檢視的寬度,#403 把右緣讓出 working tree 的寬度,誰先合併都只動自己那一邊,而且改的是桌面樣式表,不是 `main.css`。

## 補記(2026-11-13,#386)

**桌面入口的頁面從 `ging://app/` 提供,不用 `file://` 或 data URL。** `apps/desktop` 的 main process 把 `ging` 註冊成 standard、secure 的 scheme,`ging://app/` 回答它當場組好的頁面(主題寫在 `<html>` 與 `<body>` 上),其餘路徑只放行打包產物裡的頁面資產(`out/web.js`、它的 source map、`out/main.css`),其他一律 404。

- **要一個真正的 origin。** data URL 的 origin 是 opaque,`localStorage` 這類 storage 用不了,而 #291 打算讓桌面版的 `setState` 落在那裡;`file://` 的 origin 也不屬於這個 app,是所有本機檔案共用的。自訂的 standard scheme 讓頁面有自己的 `ging://app` origin,CSP 也能照 VS Code 那份的意思寫成 `'self'`,不必列出路徑。
- **main process 決定哪些檔案拿得到。** `file://` 會讓頁面能讀整個檔案系統上它猜得到路徑的東西;這裡只有白名單上的幾個檔名,路徑由 main process 自己接到 `out/`。白名單由 `page.ts` 的 `PAGE_ASSETS` 推導,頁面要多載一個檔案,就在那裡加。

## 補記(2026-11-13,#388)

**頁面是哪一種，由宿主寫在 `<html>` 的 `data-ging-page` 上(`graph` 或 `notice`),桌面入口照它決定要不要啟動圖形。** 桌面版沒有 repo 可顯示時 —— 沒帶參數,或 `--repo` 指的不是 Git 存放庫 —— 給的是一頁 `notice`(後者附上說明),它照樣載入桌面入口，因為之後的 Welcome page(#394)也從這裡進來。種類由宿主明說，不由入口從「少了 `viewState`」去推:推出來的版本會把「宿主忘了寫 `viewState` 的圖形頁」當成說明頁，安靜地什麼都不顯示。所以 `graph` 頁上沒有 `viewState`,入口會送出 `reportError`(ADR-0016),而不是空白。

`--repo` 指的不是 Git 存放庫時，說明頁只取代**沒有圖形**的頁面。視窗裡已經開著圖形時 —— 例如第二次啟動經 single-instance 轉來一個無效的路徑 —— 圖形留著，同一段說明改成蓋在上面的錯誤對話框(經過 `NativeDialogs`,見 ADR-0032):一個打錯的路徑，不應該關掉使用者正在用的圖形。判斷寫在 `desktop/` 底下,VS Code 入口不讀這個屬性;[desktopEntryNoGraph.test.ts](../../packages/webview/tests/desktopEntryNoGraph.test.ts) 釘住兩種頁面的行為。

宿主給 webview 的訊息由 preload 以 `window.postMessage` 送進頁面,形狀與 VS Code 的一樣,圖形的 `message` listener 不必知道是哪個宿主。`viewState` 與 `l10n` 跟 VS Code 一樣寫成兩段帶 nonce 的 inline script,CSP 只放行那個 nonce。

## 補記(2026-11-17,#390)

**host prompt overlay 是一個 modal 的 `<dialog>`,放在 top layer,而且是 `<html>` 的子元素,不是 `<body>` 的。**[hostPromptOverlay.ts](../../packages/webview/src/desktop/hostPromptOverlay.ts) 在第一個 prompt 到達時才把它建進頁面。

- **不放在 `<body>` 裡。** `#dialog` 開著時,圖形的 `setBackgroundInert` 會把 `<body>` 的每個子元素標成 `inert`,之後才加進來的也會被 `lateBackgroundObserver` 補標。overlay 若在 `<body>` 裡,askpass 正好在進度框開著時問帳密,問題就畫出來了卻答不了。改 `markInert` 讓它認得 overlay 也做得到,但那是兩個宿主共用的 `gitGraphView.ts` 認得一個桌面專屬的元素,正是這份 ADR 要避免的。`<html>` 底下多一個 `<body>` 以外的元素不合 HTML 的內容模型,但瀏覽器照常繪製,`showModal()` 也照常把它放進 top layer。
- **用 `showModal()`,不自己寫 z-index 與 focus trap。** top layer 本來就在 `#dialog`(z-index 401)之上;modal 讓頁面其餘部分在它開著時全部 inert,`#dialog` 也包括在內,所以不必另寫一套 focus trap。它不碰 `#dialog` 的內容與 class:進度框照常留著,batch run 的 retry offer 不會被寫掉,`showDialog` 的 abandon 判斷也就不會觸發。最後一個 prompt 回答後,焦點回到開啟前持有它的元素;那個元素在 overlay 開著時被圖形換掉了的話,`#dialog` 還開著就回到 `#dialog`。
- **鍵盤事件停在 overlay。** 圖形的 `documentKeydown` 在 `#dialog` 開著時,會把 Enter 當成按下 `#dialogAction`、把 Tab 拉回 `#dialog`;`documentKeyup` 在 Escape 放開時關掉 `#dialog`。overlay 在自己身上 `stopPropagation` 這幾種事件,`document` 上的 listener 就聽不到。Escape 在 keyup 才關掉 prompt,keydown 時 `preventDefault`:瀏覽器內建的「Escape 關閉 modal」發生在 keydown,若讓它關,接下來的 keyup 會落在已經回到 `#dialog` 的焦點上,把 `#dialog` 一起關掉。[hostPrompt.spec.ts](../../e2e/webview/hostPrompt.spec.ts) 在進度框與 retry offer 上各驗一次;拿掉 keydown 或 keyup 的 `stopPropagation`,它就會紅。
- **一次一個,先來先問(FIFO)。** 佇列在頁面上;宿主想問就送,不等上一個回答。兩個 prompt 之間 overlay 不關,焦點不會在兩題之間跳回 `#dialog`。
- **樣式由桌面 bundle 寫進頁面**([hostPromptStyles.ts](../../packages/webview/src/desktop/hostPromptStyles.ts)),不另設一個樣式表檔。「後果」說樣式放在只有桌面會載入的樣式表;一個由桌面入口自己插入的 `<style>` 同樣只有桌面會載入,而且不必替 `PAGE_ASSETS`、`esbuild.js` 與 harness 各加一個檔案。CSP 的 `style-src` 本來就有 `'unsafe-inline'`。overlay 不在 `<body>` 裡,繼承不到 `body` 的字型與顏色,所以樣式自己寫明。

**協定:宿主送 `HostPromptMessage`,頁面回 `HostPromptReply`,型別都在 [hostPrompt.ts](../../packages/webview/src/desktop/hostPrompt.ts)。**

- **`hostPrompt`** 帶一個 id、prompt 本身(pick 的列只有 label、description、picked、warning,沒有 value),以及 OK / Cancel 按鈕的文字。按鈕文字由宿主隨每個 prompt 送來,不放進 `webviewL10n`:overlay 因此不依賴圖形頁的 `l10n` 全域,`webviewL10n` 也不會為了桌面多帶兩個 VS Code 用不到的字串。
- **頁面回答的是索引,不是 value。** value 是任意的 `T`(例如 Manage Remotes 的 `ConfiguredRemote | null`),不一定能過 IPC,也不該交給頁面;宿主保留 value,依索引對回去。pick 回一個索引、pickMany 回索引陣列、choose 回動作的索引、input 回字串;`null` 是取消。
- **`hostPromptReady`**:頁面每次載入、裝好 listener 之後送一次。宿主在那之前把 prompt 留著不送。頁面重新載入時,還沒回答的 prompt 在新頁面說它準備好之後重送,不當成取消:git 可能正卡在一個帳密提示上,重新整理不該讓那次 push 失敗。實例被處置時,未回答的一律回答取消。
- **頁面的回覆不進 dispatch。** main process 在交給實例的 dispatch 之前,先用 `isHostPromptReply` 把回覆分給那個實例的 `Prompts`。「後果」要求的型別檢查是 `COMMANDS_STAY_APART`:`HostPromptMessage` 與 `ResponseMessage`、`HostPromptReply` 與 `RequestMessage` 的 command 交集必須是 `never`,否則編譯失敗。
- **只在 `graph` 頁裝 listener。** prompt 是 webview 實例在問,而 notice 頁背後沒有實例。之後的 Welcome page(#394)要問時,由它照這個協定接上。

## 補記(2026-11-17,#397)

**設定頁是桌面入口的第三種頁面(`data-ging-page="settings"`),開在自己的視窗裡,從 `ging://app/settings` 提供。** 頁面帶一段帶 nonce 的 inline script,給 bundle `settingsPage` 這個全域:每個設定一列(由 `schema.generated.json` 依 app 的語系轉出,值是當下讀到的)、主題的選擇、頁面自己的字串。(2026-12-31:「開在自己的視窗裡，從 `ging://app/settings` 提供」由 ADR-0036 的補記取代：設定頁是一個 Tab。下文的「設定視窗」就是設定分頁。)控制項由 webview 依 schema 的型別決定(布林、enum、數字、字串,清單與物件用 JSON 文字框),沒有任何一列是手刻的。每一列的 id 就是設定的全名,#387 把 `` `#key#` `` 轉成的 `#key` 連結因此直接落在那一列上。

- **設定頁的訊息型別在 [desktop/settings/protocol.ts](../../packages/webview/src/desktop/settings/protocol.ts),不在 `RequestMessage` / `ResponseMessage`。** 頁面送出 `settingsPageReady`、`updateSetting`、`setTheme`;宿主送 `settingUpdated`(當下的值,以及沒存成時的原因,存成了就是 `null`)與 `revealSetting`。(2026-12-04,#524 改寫)**頁面每次載入、裝好 `message` listener 之後送一次 `settingsPageReady`;宿主在那之前送出的會丟掉,所以把要送的留著,等它來了才送**(每個設定只送一次、送當下的值)。**宿主只對沒存成的 `updateSetting` 回 `settingUpdated`**(帶著原因,值是留下來的舊值,頁面退回它);存成的寫入不回覆,而是和其他寫入者的寫入一樣,經 `Settings.onDidUpdate` 推一次 `settingUpdated`(ADR-0027 的 #446 補記),所以頁面自己的寫入不會收到兩次。「後果」第三條要求的「command 不得與 `ResponseMessage` 重疊」寫成了型別檢查(`SETTINGS_COMMANDS_DO_NOT_OVERLAP`,檢查的是宿主送的全部訊息 `SettingsHostMessage`)。設定頁不啟動圖形,所以頁面上只有一個 listener;它仍然略過不是 `settingUpdated` 或 `revealSetting` 的訊息。main process 依送出訊息的 `webContents` 分流:設定視窗的訊息不會進到任何 graph instance 的 dispatch。
- **設定頁的樣式由它自己的模組在啟動時插進一個 `<style>`,不放進 `media/main.css`,也不另開一個樣式表檔。** 「後果」只要求不放進會進 `.vsix` 的 `main.css`。另開檔案就得多一條 esbuild 複製、多一個 `PAGE_ASSETS` 白名單項目、harness 也要跟著搬;樣式跟著模組走,就只在桌面的 bundle 裡,CSP 的 `style-src 'unsafe-inline'` 本來就放行。等桌面專屬的樣式多到需要共用(側檢視 #399、working tree #403),再由那張票決定是否抽成檔案。
- **設定頁裡往外的連結(描述裡的 `https://`)用 `target="_blank"`,由設定視窗的 `setWindowOpenHandler` 交給 `Opener.openExternalUrl`;其他任何會換掉頁面的導覽都擋掉。** 頁面畫成外部連結的條件與視窗放行的條件是同一個 `isWebUrl`([webUrl.ts](../../packages/shared/src/webUrl.ts)),放在兩邊都能 import 的 `@ging/shared`。 在 #391 之前,`Opener` 是只寫 log 的過渡版,所以點下去暫時只會留一行 log。
- **入口是 #390 那份選單 template 的「設定…」(`ging.settings`,`CmdOrCtrl+,`),放在照 `fileMenu` role 寫出來的 File 選單裡([appMenu.ts](../../apps/desktop/src/appMenu.ts))。** 它不看有沒有圖形,一律可按。#396 長出完整選單時,這一項(連同 id 與 accelerator)要保留;要搬位置(例如 macOS 慣例的 app 選單)由那張票決定。
- **設定頁不裝 host prompt 的 listener(#390)。** 設定頁背後沒有 webview 實例,沒有誰會問;寫入失敗的原因直接顯示在那一列。
- **主題手動切換交給 Electron 的 `nativeTheme.themeSource`(`system` / `dark` / `light`),選擇存在 `HostStorage` 的 global 層,key 是 `desktopTheme`。** 啟動時在建立第一個視窗之前套用,所以第一次繪製就是對的顏色。設 `themeSource` 會讓 `shouldUseDarkColors` 改變並發出 `updated`,原本「跟著系統換主題」的那條路(#386)就把新主題推給每個視窗,圖形頁與設定頁一起換,不需要第二條推送路線。

## 補記(2026-11-17,#393)

**桌面版的視窗有兩層頁面：視窗自己的頁面(`data-ging-page="window"`,`ging://app/`)是分頁列加上它底下的 Welcome page;每個 Tab 是一個 `WebContentsView`,載入自己的圖形頁(`ging://app/tab?id=N`),由 main process 排在分頁列下方。**(2026-12-11,#640:「視窗自己的頁面是分頁列加上它底下的 Welcome page」由 ADR-0036 取代:視窗自己的頁面只剩分頁列,Welcome page 是每個新分頁自己的 view 的內容。)

- **一個 Tab 一份文件，不是一頁裡放好幾個圖形。** 上面「為什麼未來的讀者會困惑」第二條寫明 `gitGraphView.ts` 的狀態整個模組共用一份，`startGitGraphView()` 一頁只能呼叫一次。所以每個 Tab 要有自己的 webContents;用 `WebContentsView` 而不是 `<iframe>` 或 `<webview>`,是因為每個 Tab 因此有自己的 renderer,一個大 repo 的圖形不會卡住其他 Tab,reload 與 `did-start-navigation` 也照舊以 webContents 為單位(#388 的處理不必改)。
- **分頁列由 webview 畫，高度是固定的 `TAB_STRIP_HEIGHT`(35px),宣告在 [desktop/window/protocol.ts](../../packages/webview/src/desktop/window/protocol.ts)。** main process 依同一個常數擺 Tab 的 view,不量頁面。[windowPage.spec.ts](../../e2e/webview/windowPage.spec.ts) 驗分頁列真的是這個高度、Tab 橫排、名稱過長時截斷而不把關閉鈕擠出去。
- **協定:宿主送 `windowState`(整份分頁清單與 Welcome page 的說明),頁面回 `windowReady`、`focusTab`、`closeTab`。** 型別在 `desktop/window/protocol.ts`,`WINDOW_COMMANDS_STAY_APART` 檢查它們不與 `ResponseMessage` / `RequestMessage` 撞名。點分頁只是「請求」,分頁列等宿主送來新的 state 才改變。`windowReady` 與 `hostPromptReady` 同理：頁面每次載入都送一次，宿主在那之前不送。(2026-12-11,#640:`windowState` 帶 Welcome page 說明的部分由 ADR-0036 取代:`windowState` 只帶分頁清單與字串,說明由新分頁的 `welcomeState` 帶。)
- **Welcome page 裝了 host prompt 的 listener。** 「補記(#390)」說「之後的 Welcome page 要問時，由它照這個協定接上」;沒有 Tab 時，選單的命令(#396)與 #394 的開啟流程就問在這裡。有 Tab 時，Tab 的 view 蓋住 Welcome page,所以宿主只在沒有 Tab 時用它。(#461 起改為「沒有聚焦的 Tab 時」,見文末 #461 補記。)(2026-12-11,#640:這一條由 ADR-0036 取代:host prompt 的 listener 裝在每個新分頁的頁面上,不在視窗的頁面上。)
- **`notice` 頁仍在,但只給 Tab 用:** 重啟時路徑已經不在的 Tab,在原位置顯示「無法開啟」,直到使用者關掉它(GLOSSARY 的 Current repository:字串留著不刪)。啟動參數指錯路徑而沒有任何 Tab 時，說明改由 `windowState` 的 `notice` 畫在 Welcome page 上，不再換掉整頁。(2026-12-11,#640:「由 `windowState` 的 `notice` 畫」由 ADR-0036 取代:說明由新分頁的 `welcomeState` 的 `notice` 帶。)
- **分頁列的樣式由 `windowPage.ts` 插進一個 `<style>`,** 理由同「補記(#397)」的設定頁;只用 `theme.ts` 已經提供的 `--vscode-*` 變數(`apps/desktop/tests/theme.test.ts` 守住)。
- **「這個 Tab 在等回答」的標記只畫在後面的 Tab 上。** 前景 Tab 的 prompt 就在畫面上，不需要再提醒;背景 Tab 的 prompt 畫在看不見的頁面裡，分頁列是使用者唯一看得到它的地方。標記不會把那個 Tab 拉到前面：搶走使用者正在用的 Tab 比晚一點回答更糟。(例外:clone 的 askpass 會把 Welcome page 帶到前面,見 #461 補記。)(2026-12-11,#640:這個例外由 ADR-0036 取代:clone 的帳密問在發起它的新分頁裡,那個新分頁照這一條帶標記,不把誰帶到前面。)
- **Tab 的頁面不會被導覽走。** Tab 的 view 若被導覽到 `?id=M`,會畫出 Tab M 的圖形，訊息卻仍送到自己的實例。所以每個 Tab 的 webContents 擋掉 `will-navigate`、`window.open` 一律不開新視窗(網址交給 `Opener.openExternalUrl`),寫在 [pageGuard.ts](../../apps/desktop/src/pageGuard.ts) 的 `keepPageInPlace`,與設定視窗(「補記(#397)」)的規則相同;main process 自己的 `loadURL` 與重新載入不受影響。

## 補記(2026-11-17,#403)

**working tree 區由 working tree 面板填上:圖形頁上一個 `<aside id="workingTree">`,寬 `WORKING_TREE_WIDTH`(320px)、與視窗等高的 `position: fixed` 右側直欄。** 它在 [workingTreePanel.ts](../../packages/webview/src/desktop/workingTree/workingTreePanel.ts),只從桌面入口的 `graph` 頁啟動。(2026-12-21:右側直欄由 ADR-0042 取代，面板改為側檢視欄的「變更」區段 `#changesView`;下面「`workingTreeOpen`」與「預設關著」兩條隨之失效。)

- **開著時 `body` 帶 `workingTreeOpen`,`padding-right` 讓出它的寬度。** 上面「後果」最後一條要 #403 處理的 docked Commit Details View 與 `#scrollShadow`,連同同樣 fixed 在右上角的 find widget,都在這個 class 底下讓出右緣。樣式照「補記(#397)」的做法由模組自己插進一個 `<style>`,只用 `theme.ts` 已經提供的 `--vscode-*` 變數。版面由 [workingTree.spec.ts](../../e2e/webview/workingTree.spec.ts)(webview E2E)驗:直欄貼右、等高,圖形、控制列與 find widget 的右緣都在它左邊,關掉後寬度還給圖形。
- **預設關著,開關記在頁面的 `localStorage`(`ging.workingTree.open`)。** 這只是每位使用者的便利:讀寫失敗就當成關著。打開它的入口是圖形自己的 Open Source Control View(uncommitted changes 那一列的選單),也就是 `openScmView` hook(ADR-0027 的同日補記);宿主送 `workingTreeShow`,面板打開並讀一次 status。`GraphInstance.showWorkingTree()` 送的是同一則訊息,留給應用程式選單(#396)接。
- **協定:頁面送 `workingTreeLoad`、`workingTreeStage`、`workingTreeUnstage`、`workingTreeCommit`;宿主對每一個都回一則 `workingTreeStatus`,帶著做完之後讀到的 status、失敗的原因,以及面板的字串。** 型別在 [protocol.ts](../../packages/webview/src/desktop/workingTree/protocol.ts),`WORKING_TREE_COMMANDS_STAY_APART` 檢查它們不與 `RequestMessage` / `ResponseMessage` 撞名。字串跟著每個回答來,理由同「補記(#390)」的按鈕文字:面板因此不依賴 `webviewL10n`,VS Code 的 bundle 也不帶這些字串。
- **面板畫的永遠是宿主回答的 status,不是它自己以為的結果。** 一個請求在外面時,所有按鈕停用;圖形被告知 `refresh`(檔案監看看到變更,或任何一次改動 repo 之後)時面板重讀一次,剛好有請求在外面就等它回來再讀。
- **面板的鍵盤事件停在面板。** 圖形的 `documentKeydown` 會把方向鍵、Enter、Space 拿去移動列;面板在自己身上 `stopPropagation`,所以焦點在面板裡時圖形的快捷鍵不作用。訊息框裡按 Ctrl+Enter(macOS 是 ⌘Enter,placeholder 由宿主依平台寫明)commit。
- **鍵盤到得了每個按鈕,重繪後也留在原處。** 每一列的按鈕平常淡出(`opacity: 0`),滑鼠移上或焦點在那一列時才顯示;不用 `visibility: hidden`,那會讓按鈕連 Tab 都到不了。請求在外時按鈕標 `aria-disabled`,不用 `disabled`:後者會把焦點從剛按下的按鈕上拿走。面板每次收到回答都整個重繪,重繪前記下焦點在哪個按鈕、哪個檔案,重繪後放回同一個;那個檔案已經離開這一組(例如剛被 stage),就放到接替它位置的那一列,再不然是那一組的「全部」按鈕。
- **一組最多畫 500 列,其餘只寫「還有 N 個檔案」。** 沒被 ignore 的建置輸出可能有上千個未追蹤檔;Stage All 仍點名全部,不只畫出來的那些。
- **點檔案列還沒有作用。** `startWorkingTreePanel({ showDiff })` 是留給 diff viewer(#404)的接縫:給了 `showDiff(file, area)`,檔案列才可以點、可以聚焦;#406 的 hunk stage 也從那裡進來。

## 補記(2026-11-17,#396)

**Show Statistics 的統計頁不是桌面入口的一種頁面，而是兩個宿主共用的一份完整 HTML 文件**([statisticsMarkup.ts](../../packages/webview/src/statisticsMarkup.ts)),桌面版從 `ging://app/statistics` 提供，開在自己的視窗裡([statisticsWindow.ts](../../apps/desktop/src/statisticsWindow.ts))。

- **為什麼不做成 `data-ging-page` 的第四種。** 統計頁沒有腳本、沒有互動，VS Code 也是把同一份 HTML 直接塞進一個 `enableScripts: false` 的 webview panel。做成入口的一種頁面，就得讓 bundle 為一頁只有 CSS 的東西啟動、再把畫面搬進 `desktop/`;直接共用文件，兩個宿主畫的是同一份東西，VS Code 的輸出不變(只是產生它的函式從 `apps/vscode` 搬到 `packages/webview`,字串改由呼叫端傳入的 `t` 取得)。
- **它在 `packages/webview`,不在 `desktop/` 底下,** 因為 VS Code 也用它;它只是產生字串的函式，不 import 任何會碰頁面的東西。圖形的資料型別由 core 的 `Statistics` 依形狀對上(`StatisticsFigures`),`packages/webview` 照 ADR-0026 不依賴 core。
- **主題。** VS Code 自己注入 `--vscode-*`;桌面版在提供頁面時把當下主題的變數寫在 `<html>` 的 `style` 上(與其他頁面相同),之後的主題切換照舊由 preload 套上。它用到的 `--vscode-charts-blue` 因此加進了 `theme.ts`(值取自 VS Code 色彩登錄的 `editorInfo.foreground`),`apps/desktop/tests/theme.test.ts` 掃 `packages/webview` 時會守住它。
- **頁面不會被導覽走、也不開新視窗**(`keepPageInPlace`,同 #393 的 Tab)。`serveApp` 因此多了一種回答:除了組成入口頁面的 `PageContent`,也可以是整份文件(`{ document }`);沒有統計資料時 `ging://app/statistics` 是 404。

## 補記(2026-11-17,#394)

**Welcome page 有了內容：開啟資料夾、初始化存放庫兩個入口，以及最近使用清單。仍是視窗自己的頁面畫，協定照「補記(#393)」的形狀長出來。**

- **`windowState` 多一欄 `welcome`**(入口的文字與最近使用清單,[desktop/window/protocol.ts](../../packages/webview/src/desktop/window/protocol.ts) 的 `WelcomeContent`)。有 Tab 時是 `null`:Tab 的 view 蓋住 Welcome page,而清單的每一列都要看一次磁碟(`missing`),沒人看的時候不算。(#461 起改為「沒有聚焦的 Tab 時」,見文末 #461 補記。)(2026-12-11,#640:`windowState` 的 `welcome` 這一欄由 ADR-0036 取代:入口與最近使用清單由每個新分頁的 `welcomeState` 帶。)
- **頁面多四種請求:`openFolder`、`initRepo`、`openRecent`、`forgetRecent`**,後兩者帶清單上那一列的 `path`。和點分頁一樣只是「請求」:選資料夾、檢查、開成 Tab 都是宿主的事，頁面等新的 `windowState`。`WINDOW_COMMANDS_STAY_APART` 照舊檢查它們不與 `RequestMessage` 撞名。
- **啟動參數指錯路徑的說明(`notice`)畫在入口與清單之上**,同一個 `.welcomeBody` 裡：說明之後，使用者馬上能從同一頁改開別的資料夾。
- **clone 的入口不在這裡。** 票面把它列為 Welcome page 的入口之一，但 clone 本身是 #395;沒有功能的按鈕不先放，由 #395 連同它的流程一起加進 `welcomeHtml`。
- 樣式仍由 `windowPage.ts` 插進同一個 `<style>`,只用 `theme.ts` 已提供的 `--vscode-*` 變數(`apps/desktop/tests/theme.test.ts` 守住)。版面由 [windowPage.spec.ts](../../e2e/webview/windowPage.spec.ts) 驗：每一列一行、過長的路徑截斷而不把「移除」鈕擠出去、找不到的資料夾標出來。

## 補記(2026-11-17,#399)

**側檢視區已經填上:`<aside id="sideViews">`,由桌面入口在圖形頁啟動圖形之後建立,插在 `<body>` 的第一個位置。**它照上面骨架的約定:視窗左緣、與視窗等高、`position: fixed`,寬度是 `--ging-side-view-width`(260px,[styles.ts](../../packages/webview/src/desktop/sideViews/styles.ts) 的 `SIDE_VIEW_WIDTH`);`body.gingSideViews` 擁有 `padding-left`。「後果」最後一條要 #399 做的那一半也做了:docked Commit Details View 與 `#scrollShadow.active` 的左緣讓出欄寬,右緣不動,留給 #403。

- (2026-12-21:ADR-0042 拿掉右側直欄，這一條不再適用。)**「誰先合併都只動自己那一邊」在 `#scrollShadow` 上守不住,所以兩欄都在時多一條規則。**#403 用 `width: calc(100% - 欄寬)` 讓出右邊;左緣一移,同一個寬度會讓它伸進 working tree 的欄位裡。側檢視的樣式因此在兩個 class 都在時(`body.gingSideViews.workingTreeOpen`)改用左右兩緣定位,右緣讀 #403 的 `WORKING_TREE_WIDTH`。docked CDV 用的是 `left` / `right`,兩邊本來就各管各的。[sideViews.spec.ts](../../e2e/webview/sideViews.spec.ts) 在兩欄都在時驗兩者都落在兩欄之間。

- **樣式由側檢視模組在啟動時插進一個 `<style>`**,理由同 #397、#393 的補記;只用 `theme.ts` 已經提供的 `--vscode-*` 變數。[sideViews.spec.ts](../../e2e/webview/sideViews.spec.ts) 在真的瀏覽器裡驗欄位的位置與尺寸、`body` 的 padding、frozen header 從欄位右緣開始、捲動時欄位不動,以及 docked CDV 與 scroll shadow 的左緣。
- **元素在 `<body>` 裡,所以圖形的 `#dialog` 開著時它跟著被標成 `inert`。**這是要的:圖形的對話框是 modal,側檢視不該在它背後還能按。host prompt overlay 仍在它之上(#390 的補記)。
- **協定:宿主送 `sideViewState`(兩個檢視的整份內容、選單的可見度設定、檢視自己的字串),頁面回 `sideViewReady`、`sideViewRefresh`、`sideViewToggle`、`sideViewSetFilter`、`sideViewNoTargets`、`sideViewAddRemote`、`sideViewManagePullRequestProviders`、`sideViewRemote`。**型別在 [desktop/sideViews/protocol.ts](../../packages/webview/src/desktop/sideViews/protocol.ts),`SIDE_VIEW_COMMANDS_STAY_APART` 檢查它們不與 `ResponseMessage` / `RequestMessage` 撞名。`sideViewReady` 與 `hostPromptReady` 同理:頁面每次載入都送一次,宿主在那之前不送。main process 在交給 dispatch 之前用 `isSideViewRequest` 把它們分給該實例的側檢視,dispatch 聽不到。
- **分支動作的字串是圖形的(頁面的 `l10n`),批次動作與檢視自己的字串由宿主隨 state 送來。**同一個動作在圖內選單與側檢視叫同一個名字;批次動作圖形沒有選單,`webviewL10n` 不為桌面多帶 VS Code 用不到的字串。
- **`gitGraphView.ts` 多了一個回傳值,沒有 import 任何 `desktop/` 底下的東西。**`startGitGraphView()` 回傳 `GraphInPage`,側檢視經由它直接呼叫圖形(ADR-0033)。VS Code 入口忽略它。

## 補記(2026-11-17,#395)

**Welcome page 多了「Clone Repository...」入口(#394 留給本票的那一個),以及 clone 進行中時蓋在 Welcome page 上的進度面板。協定照「補記(#393)」的形狀長出來。**

- **`windowState` 多一欄 `clone`**([desktop/window/protocol.ts](../../packages/webview/src/desktop/window/protocol.ts) 的 `ClonePanel`):標題(不含帳密的 URL)、目的地、git 自己的進度行(還沒開口前與取消中是宿主的字)、百分比(不知道時 `null`,畫成來回跑的條)、是否取消中、取消鈕的字。沒有 clone 時是 `null`。和 `welcome` 不同,有 Tab 時也照送:clone 期間若有 Tab 開了,面板仍在 Welcome page 上,關掉 Tab 就看得到。(#461 起不必關 Tab:點分頁列上的 clone 項目就帶回來,見 #461 補記。)(2026-12-11,#640:`windowState` 的 `clone` 這一欄由 ADR-0036 取代:clone 屬於發起它的新分頁,面板由那個新分頁的 `welcomeState` 帶。)
- **頁面多兩種請求:`cloneRepo`、`cancelClone`。** 一樣只是請求;`WINDOW_COMMANDS_STAY_APART` 照舊檢查撞名。
- **面板只建一次,之後就地改字,不重畫。** 其他部分每次 `windowState` 都整個重畫(`innerHTML`),但 clone 的進度一秒會來好幾次(宿主最多每 100ms 送一次),重畫會在使用者按下取消、還沒放開時把按鈕換掉,那次點擊就落空了。所以面板是 `#welcome` 旁邊的一個元素,不在 `#welcome` 裡。
- **面板開著時 `#welcome` 是 `inert`。** 一次一個 clone,而且面板底下的入口不該被點到。面板出現時焦點移到取消鈕。askpass 問帳密時,host prompt overlay(top layer 的 modal)蓋在面板之上,與圖形頁上蓋在進度框之上是同一回事(「補記(#390)」)。
- 樣式照舊由 `windowPage.ts` 插進同一個 `<style>`,只用 `theme.ts` 已有的 `--vscode-*` 變數。[windowPage.spec.ts](../../e2e/webview/windowPage.spec.ts) 驗面板蓋滿 Welcome page、長 URL 不超出視窗、進度條的寬度跟著百分比、取消鈕送出 `cancelClone`。

## 補記(2026-11-17,#410)

**working tree 面板處理衝突:衝突檔那一列有「以 merge tool 開啟」與「標記為已解決」兩顆鈕,進行中的 merge、rebase、cherry-pick、revert 在清單上方列出名稱,旁邊是 Continue 與 Abort。** git 的部分見 ADR-0027 與 ADR-0030 的同日補記。

- **協定多四種請求:`workingTreeMergeTool`(一個 `path`)、`workingTreeResolve`(`paths`)、`workingTreeContinue`、`workingTreeAbort`**,照舊每一個都回一則 `workingTreeStatus`,`WORKING_TREE_COMMANDS_STAY_APART` 照舊檢查撞名。`WorkingTreeStatus` 多一個選填的 `operation`(core 的 `detectOperation`,沒有進行中的操作時不出現)。
- **`workingTreeMergeTool` 立刻回答當下的 status,不等工具關掉。** 工具開多久由使用者決定,而面板在請求出去時停用所有按鈕;等它的話,整個面板會停在那裡好幾分鐘。工具關掉之後的 `runRepoMutation` 會讓圖形 refresh,面板照「補記(#403)」的規則跟著重讀,結果就畫出來了。
- **`workingTreeResolve` 在檔案裡還有衝突標記時,先由宿主用 host prompt 問(`Prompts.choose`)。** 問題畫在 host prompt overlay 裡,不是面板自己的確認列:圖形衝突橫幅的 Mark Resolved 也問同一句,兩邊走同一個 `ConflictCommands.confirmResolve`,問法就只有一種。問題開著時面板的請求還在外面,按鈕照舊停用。
- **Continue 在還有衝突檔時停用(`aria-disabled`),理由同 core 的 `continueOperation`:它會拒絕,說還有衝突。** Abort 不另外確認,和圖形的衝突橫幅一樣。兩者與橫幅並存:橫幅是兩個宿主共用的圖形的一部分,面板是桌面版自己的原始檔控制檢視,拿掉任何一邊都會改到另一邊的行為。
- **字串照「補記(#403)」跟著每個回答來。** 「標記為已解決」、Continue、Abort 與操作名稱沿用橫幅的 `conflict.*` key,同一個動作在同一頁上只有一種說法;新的只有 `desktop.workingTree.openMergeTool` 與 `desktop.workingTree.inProgress`。兩顆列上的鈕照舊平常淡出、焦點或滑鼠在那一列時才顯示;版面由 [workingTree.spec.ts](../../e2e/webview/workingTree.spec.ts) 驗:長檔名截斷,兩顆鈕與操作列的按鈕都留在面板裡。

## 補記(2026-11-17,#407)

**working tree 面板長出 Amend 與 Sign off 兩個勾選框;amend 已推送的 commit 前要問,問在圖形自己的 `#dialog`,不是 host prompt overlay。** 圖形頁要問使用者的事用 webview 自己的對話框(ADR-0027),面板與圖形同一頁,所以它也是。

- **`gitGraphView.ts` 多一個 export:`askInGraphDialog(html, actionName, confirmed)`。** 它走 `raiseAnswerDialog`:使用者自己的對話框開著時排隊等它關,不寫掉它;其餘情況立刻出現。桌面入口把它交給面板(`startWorkingTreePanel({ confirm })`),面板不 import `gitGraphView.ts`,jsdom 測試注入假的。VS Code 入口不呼叫它,行為不變;這是共用檔案為桌面入口開的接縫,不是讓圖形認得桌面的元素。對話框開著時面板跟 `<body>` 的其他子元素一樣是 `inert`;關掉後焦點回到 commit 鈕(它有固定的 `id`,面板重繪換掉元素也找得回來)。[workingTree.spec.ts](../../e2e/webview/workingTree.spec.ts) 驗這一段。
- **擋在 core,不只擋在畫面。** core 的 commit 在 amend 而 HEAD 已在任何 remote-tracking branch 上(`for-each-ref --contains=HEAD refs/remotes/`,略過 symref)時拒絕,回答 `refused: { kind: "pushed", head, remoteBranches }`;面板問完、使用者說要,才帶 `rewritePushed: head` 重送同一個請求。同意綁在問的那個 commit 上:問題可能排在別的對話框後面,HEAD 在那之前移動了,core 就以新的 HEAD 再拒絕一次,面板再問。照 force push 的慣例:沒有設定項,不記住,每次都問。
- **協定只多選填的欄位。** `workingTreeCommit` 的 `amend`、`signOff` 只在為 true 時帶,`rewritePushed` 只在使用者同意過時帶,#403 的請求形狀不變;`workingTreeStatus` 多 `amend`(HEAD 的訊息,或不能 amend 的原因:unborn、merge、rebase、cherry-pick、revert)與選填的 `refused`。字串照舊跟著回答來。`amend` 由同一次讀取組成:進行中的 operation 取自 status 的 `operation`(#410),不另外偵測一次,再加上 HEAD 的訊息。
- **拒絕不算改動。** 拒絕的理由(不能 amend、已推送、git 不知道 committer 是誰)在 `runRepoMutation` 之外先查(`refuseCommit`),所以被拒的 commit 不靜音 watcher、不重新整理圖形;服務接著呼叫 `commitChanges` 時告訴它已經查過("checked"),不查第二次。單獨呼叫 `commitChanges` 的人仍由它自己查。
- **勾選框只在頁面存活期間記得。** Sign off 是對某個專案的聲明(DCO),記在 `localStorage` 會變成每個 repo 都簽;要記住得先讓頁面知道自己是哪個 repo。Amend 成功後取消勾選;勾 Amend 時訊息框是空的才填入 HEAD 的訊息,取消勾選時內容仍是那段原文才清空。

## 補記(2026-11-17,#404)

**editor 與 diff viewer 的工廠介面長在 [editors.ts](../../packages/webview/src/desktop/editors.ts):`EditorFactory` 只有 `createDiffViewer(container, options)`,回傳的 `DiffViewer` 有 `setLayout`、`setTheme`、`focus`、`dispose`。`apps/desktop` 用 Monaco 實作,經由 `startDesktopEntry({ editors })` 交給桌面入口。** 上面「為什麼未來的讀者會困惑」說介面的形狀與注入點隨第一個呼叫端 #404 長出來,這就是它。

- **`desktop/main.ts` 不再是載入就啟動的腳本。** import 它只會在 `<html>` 寫上標記;要啟動頁面上的東西,得呼叫它匯出的 `startDesktopEntry`。只有這樣,注入的東西才能在啟動之前交到它手上 —— 讓 app 的入口先 import 一個「登記」模組、再 import `desktop/main.ts`,能動,但順序只靠 import 的排列守著。真正被打包的入口改成 [apps/desktop/src/web/page.ts](../../apps/desktop/src/web/page.ts)(`out/web.js`),它只做一件事:用 app 的 editors 呼叫 `startDesktopEntry`。harness(`scripts/webview-harness.js`)打包的也是它;webview 的單元測試用 `tests/startDesktop.ts` 代替它,交出一組什麼都不做的 editors。標記仍在 import 時寫上,所以 `webviewEntries.test.ts` 原本的兩項檢查不變。
- **Monaco 不在 `out/web.js` 裡,是另一個 bundle(`out/monaco.js`,加上它的 `monaco.css`、`codicon.ttf` 與 `editor.worker.js`),在 Tab 的頁面第一次要顯示 diff 時才載入**([lazyEditors.ts](../../apps/desktop/src/web/lazyEditors.ts))。Monaco 壓縮後仍有三 MB 多;放進 `web.js`,每個 Tab 的頁面、視窗自己的頁面、設定頁每次載入都要 parse 它,而多數頁面從不顯示 diff。兩個 bundle 只共用一個全域:`monaco.js` 求值時把工廠放在 `gingEditors` 上(`EDITOR_GLOBAL`,[editorAssets.ts](../../apps/desktop/src/editorAssets.ts))。檔名的單一來源是 `EDITOR_ASSETS`,main process 據此放行 `ging://app/` 的檔案,`esbuild.js` 照同一組名字輸出。載入失敗時下一個 diff 會重新嘗試,不會讓整頁從此沒有 diff viewer。
- **離線、無 CDN、無 AMD loader。** Monaco 的 ESM build 由 esbuild 整包打進 `monaco.js`,只拿唯讀 diff 需要的部分:diff editor、Find、複製與右鍵選單、所有語言的 Monarch 著色(`languages/definitions/register.all`)。不拿 TypeScript / CSS / HTML / JSON 的語言服務 —— 它們各自要一個 worker,而且服務的是編輯。codicon 字型的 CSS 只有 `editor.main` 會 import,套件的 `exports` 又把每個子路徑都對到 `esm/vs/*.js`,所以 `esbuild.js` 用一個 plugin 把 `monaco-editor/esm/…` 解析成套件裡的那個檔案。worker 經 `MonacoEnvironment.getWorker` 指向 app 自己的 `editor.worker.js`。`monaco.js` 與 worker 在每一種建置裡都壓縮、不帶 source map:幾乎全是 Monaco 自己的程式碼,沒有人在這裡除錯它,而不壓縮時大一倍多,在慢的機器(包括負載高的 CI)上,頁面的第一個 diff 就多等好幾秒。
- **diff editor 的 gutter menu 關掉(`renderGutterMenu: false`),這是繞過 Monaco 0.57.0 上游的 bug,不是設計。** `DiffEditorGutter` 的 hunk toolbar 以計時器重讀 menu 的 action,dispose 時沒有取消那個計時器;計時器在 editor dispose 之後觸發,就往頁面丟出 `AbstractContextKeyService has been disposed`(堆疊停在 `MenuService.getActions` → `contextMatchesRules`)。E2E 在負載下大約六次出現一次;關掉之後 gutter 根本不建立,在 CPU 降速四倍下連跑十二次都沒有再出現。唯讀的 diff 本來就沒有 hunk 動作可放。**#406 要用 gutter 放 hunk stage 之前,必須先在當時的 Monaco 版本重驗這個 bug 是否還在**(同樣的 E2E 在降速下連跑),還在就得自己在 dispose 前清掉 gutter,或不用它。面板也一律先把焦點移出 editor,再 dispose 它。
- **CSP:只有 graph 頁多了 `font-src 'self'` 與 `worker-src 'self'`**([page.ts](../../apps/desktop/src/page.ts))。`monaco.js` 與 `monaco.css` 本來就在 `script-src 'self'`、`style-src 'self'` 之內;Monaco 自己插入的 `<style>` 靠的是原有的 `'unsafe-inline'`。`worker-src` 沒寫時會退回 `script-src`,所以它在今天是多餘的;寫明是讓「這一頁會開 worker」成為看得見的決定。其他頁面沒有 diff viewer,兩項都不加。
- **協定:宿主送 `showDiff`([desktop/diff/protocol.ts](../../packages/webview/src/desktop/diff/protocol.ts)),頁面不回任何東西。** 訊息帶標題、左右兩邊的路徑與文字(main process 已依 `defaultFileEncoding` 解好碼)、要捲到的行(從 1 數),以及 diff viewer 自己按鈕的字。字跟著訊息來,理由同 #390 的 host prompt:不讓 `webviewL10n` 為桌面多帶 VS Code 用不到的字串。`DIFF_COMMANDS_STAY_APART` 檢查它不與 `ResponseMessage` 撞名。只有 graph 頁裝這個 listener。
- **diff viewer 的位置:蓋在圖形區之上的 `position: fixed` 面板,`z-index: 350`。** 在圖形的浮動層(300)之上、`#dialog` 的 backing(400)之下:diff 開著時圖形若跳出自己的對話框(例如背景重新整理失敗),那個對話框仍看得到、按得到。面板放在 `<body>` 裡,所以 `#dialog` 開著時它跟圖形一起變成 inert,這是對的。上面「版面骨架」說 diff viewer 不得改變兩欄的位置:面板的左右緣讀 `--ging-side-view-width` 與 `--ging-working-tree-width`(沒有就是 0),**直欄打開時要在 `<html>` 或 `<body>` 上設自己的那個變數**,diff viewer 就只蓋住圖形區。#403 的 working tree 直欄在合併時補上了(`body.workingTreeOpen` 設 `--ging-working-tree-width`,E2E 驗 diff viewer 的右緣正好是直欄的左緣);#399 的側檢視(graph 頁上一律在)在 `:root` 設 `--ging-side-view-width`,E2E 驗 diff viewer 的左緣正好是它的右緣。
- **鍵盤留在面板裡。** 面板在自己身上 `stopPropagation` 所有 keydown 與 keyup:圖形的快捷鍵聽在 `document` 上,diff 裡按的方向鍵不該移動圖形的選取。Escape 在 keyup 才關,理由同 #390 的 overlay:keydown 就關的話,焦點回到 CDV 的檔案列,接著的 keyup 會讓圖形的 `documentKeyup` 把 CDV 關掉。Monaco 自己吃掉的 Escape(關 Find)不會關掉面板:Monaco 處理的 keydown 不會冒泡到面板,面板只在自己看到 keydown 時才在 keyup 關。關掉後焦點回到開啟前的元素。
- **面板在 editor 做好之前標 `aria-busy="true"`。** 頁面的第一個 diff 要先載入 `monaco.js`,parse 它的那幾秒頁面整個卡住;E2E 等 `aria-busy` 消失才讀畫面(見 ADR-0032 的同日補記),輔助技術也知道面板還在準備。關掉、或被下一個 diff 取代時一併清掉。被取代或已關掉的 diff,它的 editor 若做不出來,失敗就吞掉:沒有人在等那個 diff,不該經由 `reportError` 變成一個錯誤框。
- **沒有文字可比時,面板顯示宿主給的一行說明,不建 editor。** `ShowDiffMessage.notShown`:任一側是 binary(照 git 的判斷,前 8000 bytes 裡有 NUL),或超過 5 MiB(`FILE_TEXT_LIMIT`),宿主就不送任何一側的內容,只送這一行。兩側整份經 IPC 送進頁面,再交給 Monaco,大檔與 binary 都不該走這條路。
- **side-by-side 與 inline 由面板的按鈕切換,選擇存在頁面自己的 `localStorage`(`ging.diffViewer.layout`)。** 這是使用者的便利設定,不是要跨裝置或要讓 main process 讀到的狀態;讀寫都包在 try/catch 裡,讀不到就用 side-by-side。Monaco 的 `useInlineViewWhenSpaceIsLimited` 關掉:視窗窄時它會自己切成 inline,按鈕上的選擇就不再是畫面上的樣子。
- **`webviewEntries.test.ts` 補上 Monaco 的檢查(「後果」第一條要求的那一項)。** Monaco 不在 `src/desktop/` 底下,所以用名字找:VS Code 的 bundle 不得吃進任何 `monaco-editor/` 底下的模組,文字裡也不得有 Monaco diff editor 的 class 名稱 `monaco-diff-editor`。對照組是用 `apps/desktop/esbuild.js` 匯出的 `editorsBuild` 實際打包的 `monaco.js`,同樣的讀法在那裡找得到兩者。同一支測試也用 `pageBuild` 打包 app 真正出貨的 `src/web/page.ts`(`out/web.js`),斷言 Monaco 不在裡面 —— 「Monaco 不在 `web.js`、第一個 diff 才載入」是上面的設計,只看 `desktop/main.ts` 守不住它。
- **`apps/desktop` 的 typecheck 拆成兩份。** `src/web/page.ts` 會 import 圖形,而圖形靠 webview 的全域宣告(`viewState`、`l10n`、`GG`…)。那些宣告只在 [tsconfig.web.json](../../apps/desktop/tsconfig.web.json) 裡,main process 的程式碼看不到它們;主 `tsconfig.json` 排除 `page.ts`。

## 補記(2026-11-18,#408)

**檔案歷史面板:`<section id="fileHistory">`,圖形區左緣(側檢視右邊)一條寬 `FILE_HISTORY_WIDTH`(340px)、與視窗等高的 `position: fixed` 直欄,蓋在圖形上,與 diff viewer 同層(`z-index: 350`)。** 它在 [fileHistoryPanel.ts](../../packages/webview/src/desktop/fileHistory/fileHistoryPanel.ts),只從桌面入口的 `graph` 頁啟動。

- **它是圖形區之上的浮層,不是第三欄。** 上面「版面骨架」只有左右兩欄,而且 working tree 擁有右側。檔案歷史是「看一陣子就關掉」的工具,讓它擁有 `body` 的 padding,每次開關都會讓整張圖形重排;所以它像 diff viewer 一樣蓋在圖形區上,不動任何 padding。開著時 `body` 帶 `fileHistoryOpen`,在 `--ging-file-history-width` 寫上自己的寬度,diff viewer 的左緣改成 `calc(--ging-side-view-width + --ging-file-history-width)`([diffPanelStyles.ts](../../packages/webview/src/desktop/diff/diffPanelStyles.ts) 唯一的改動):點一筆 entry 打開的 diff 開在清單右邊,清單留在畫面上,可以一筆一筆往下看。兩欄的位置都沒有變,符合骨架對 diff viewer 的約束。[fileHistory.spec.ts](../../e2e/webview/fileHistory.spec.ts)(webview E2E)驗直欄的位置與尺寸、長字串截斷、以及 diff viewer 的左緣在面板開關前後的位置。
- **入口之一是 CDV 檔案列的右鍵選單,經由 `GraphInPage.addCdvFileMenuItems` 接進來。** CDV 的選單在兩個宿主共用的 `gitGraphView.ts` 裡,桌面版要在那裡多一項,只能由共用檔案開一個接縫;它和 #399 的 `GraphInPage`、#407 的 `askInGraphDialog` 是同一種:共用檔案只多一個「頁面上的其他東西可以在選單尾端加項目」的掛點,不 import 任何 `desktop/` 的東西,也不認得檔案歷史。VS Code 入口不呼叫它,選單與原本一模一樣([cdvFileMenuItemsVscode.test.ts](../../packages/webview/tests/cdvFileMenuItemsVscode.test.ts) 守住:最後一項仍是 Copy File Path,沒有多出的分隔線)。項目前面加一條分隔線。stash 的 untracked 檔(`origin: "untracked"`)不提供:它的內容在 stash 的第三個 parent,不在任何一條歷史裡。未提交變更那一列(`*`)的檔案從 HEAD 讀。
- **選單項目的字要在任何歷史之前就有,所以多一次握手:頁面載入後送 `fileHistoryReady`,宿主回 `fileHistoryStrings`。** 其他字照「補記(#390)」跟著每個 `fileHistory` 回答來,`webviewL10n` 不為桌面多帶字串。字還沒到時選單不出現這一項,而不是出現一個沒有字的項目。
- **協定:頁面送 `fileHistoryReady`、`fileHistoryOpen`(遞增的 `request`、`path`、`start`)、`fileHistoryMore`(`request`)、`fileHistoryClose`、`fileHistoryDiff`(一筆 entry 的 hash、change、path、oldPath、submodule);宿主送 `fileHistoryStrings` 與 `fileHistory`(回答哪個 `request`、是不是第一頁 `first`、一頁 entries、還有沒有 `more`、`error`、字)。** 型別在 [protocol.ts](../../packages/webview/src/desktop/fileHistory/protocol.ts),`FILE_HISTORY_COMMANDS_STAY_APART` 檢查兩個方向都不與 `RequestMessage` / `ResponseMessage` 撞名;graph instance 在 channel 上用 `isFileHistoryRequest` 攔下,dispatch 聽不到。
  - **先開 A 再開 B,A 的 git 比較慢時,面板停在 B。** 第一頁只有在它回答的是面板最後送出的 `fileHistoryOpen` 時才顯示;應用程式選單的 File History… 由宿主自己開,`request` 是 null,它取代面板之前問過的每一個,所以之後才到的舊回答一律丟掉。宿主那一側也一樣:開新的就殺掉舊的 git,舊的那頁不送(ADR-0027 的同日補記)。兩道各自成立。
  - 之後的頁只有在它屬於畫面上那個歷史(`request` 相同)、面板正在等它、而且沒有新的歷史正在開時才接在後面。頁數與「還有沒有」由宿主說,頁面不數。面板關掉時送 `fileHistoryClose`,宿主殺掉那個 git。
- **鍵盤留在面板裡,Escape 在 keyup 才關**,理由同 diff viewer 與 host prompt overlay:圖形的快捷鍵聽在 `document`,keydown 就關的話接著的 keyup 會讓圖形關掉 CDV。清單是 `role="listbox"`,一個 tab stop,方向鍵 / Home / End 移動,Enter / Space / 點擊開 diff;關掉後焦點回到開啟前的元素。打開 diff 時焦點交給 diff viewer(它自己會 focus editor),diff 關掉後回到那一筆。submodule 的 entry 標 `aria-disabled`,不開 diff,改在第三行寫出 gitlink 在哪兩個 commit 之間移動。
- **日期照圖形的 `dates.customFormat`(`viewState.dateCustomFormat`)寫**,由桌面入口把格式化函式交給面板;面板本身不讀 `viewState`,jsdom 測試([desktopFileHistory.test.ts](../../packages/webview/tests/desktopFileHistory.test.ts))注入假的。
- **樣式由模組自己插進一個 `<style>`**,理由同 #397、#403 的補記;只用 `theme.ts` 已提供的 `--vscode-*` 變數(`apps/desktop/tests/theme.test.ts` 守住)。
- **working tree 面板的檔案列這次不放入口。** 那裡列的都是改過的檔案,應用程式選單的 File History… 選得到任何一個;而同時進行的 #406 正在改那一列的按鈕與點擊(hunk stage、面板 → diff),兩邊同時動同一列容易互相蓋掉。要加時,由那一列送一則 `fileHistoryOpen`(`start: null`)就好,協定不必改。

## 補記(2026-11-18,#405)

**某版本的檔案以唯讀方式開在 diff viewer 的同一個面板(`#diffViewer`)裡,不另做一個面板。** 同一時間圖形上只該蓋著一個檢視;鍵盤留在面板、Escape 在 keyup 才關、焦點回到開啟前的元素、`aria-busy`、被下一個取代、建立失敗時的處置,#404 都已經寫在那裡,另做一個面板就是把它們複製一份。檔案取代 diff、diff 取代檔案,與一個 diff 取代另一個相同。

- **工廠多一個 `createFileViewer(container, { document, theme })`,回傳的 `FileViewer` 只有 `setTheme`、`focus`、`dispose`**([editors.ts](../../packages/webview/src/desktop/editors.ts))。#404 的檔頭已預告本票在旁邊加自己的 maker。Monaco 那一側([monacoEditors.ts](../../apps/desktop/src/web/monacoEditors.ts))是 `monaco.editor.create` 加 `readOnly: true`,model 的 URI 帶檔案的路徑(scheme `ging-file`),Monaco 照副檔名決定語言著色,與 diff 的兩個 model 同一招。載入沿用 `lazyEditors.ts`:同一個 `monaco.js`,頁面第一次要 diff 或檔案時才載入,只載入一次。blame(#409)在 `FileViewer` 上長出 gutter 的註記,依「先有呼叫端」不先寫。
- **協定:宿主送 `showFile`(`ShowFileMessage`,[desktop/diff/protocol.ts](../../packages/webview/src/desktop/diff/protocol.ts)),不是讓 `showDiff` 帶一個空的一側。** 帶標題、一份 `DiffDocument`、`notShown`,以及它自己的字(`close`、`cannotShow`;沒有版面切換,所以沒有那兩個按鈕的字)。`FILE_COMMANDS_STAY_APART` 檢查它不與 `ResponseMessage` 撞名;宿主那一側的 `postDiff` 收兩者的聯集 `ViewerMessage`。
- **顯示檔案時,面板的 side-by-side / inline 按鈕整組隱藏(`hidden`),關閉鈕的字是「Close File」。** 記住的 diff 版面不受影響,下一個 diff 照舊用它。

## 補記(2026-11-18,#479)

**working tree 面板的訊息框不再隨重繪離開頁面。** 上面 #403 補記說「面板每次收到回答都整個重繪」;訊息框原本是重繪後再 prepend 回去,移出頁面的那一刻它就失去焦點(連同進行中的 IME 組字),而 `refocus` 認不得沒有 `data-action` 的訊息框,焦點落到清單的第一個按鈕。使用者打字時剛好來一則回答(例如檔案監看觸發的重讀),之後打的字就不進訊息框。

- 面板建立時就建好固定的骨架(commit 區在第一次繪製前隱藏):標題、commit 區(訊息框加上每次重寫的那一段)、清單區。每次重繪只寫骨架裡那幾段的 `innerHTML`,訊息框從頭到尾留在原處,焦點、游標與選取範圍都不受影響。那幾段的外層是 `display: contents`,版面與原本面板的子元素相同。
- 重繪後只有「被拿走的」焦點才放回去:焦點仍在面板裡(訊息框)就不動它。按鈕與檔案列的焦點規則不變。

## 補記(2026-11-18,#460、#406)

**working tree 面板的檔案列打開 diff viewer(#460),hunk 在 diff viewer 裡一個一個 stage / unstage(#406)。** 「補記(#403)」最後一條留下的接縫 `startWorkingTreePanel({ showDiff })` 由桌面入口接上;git 的部分見 ADR-0027 的同日補記。

- **哪些列打得開。** staged 與 unstaged 兩組的檔案列可以點、可以 Tab 到,Enter 或 Space 也打開(按在列上的按鈕不算,那是按鈕自己的)。衝突檔不打開:它在 #410 是交給 merge tool 的,一邊是 index 的哪一個 stage 也說不清;submodule 不打開:沒有文字可比。面板送 `workingTreeShowDiff { path, oldPath?, area }`,這是 `WorkingTreeRequest` 的一種,但**不回答 `workingTreeStatus`**:宿主的回答是一則 `showDiff`。graph instance 在交給面板服務之前就把它分出來。
- **兩側照 VS Code 原始檔控制檢視的 diff。** unstaged 是 index(`:0`)↔ working tree 的檔案,標題「`<路徑>` (Working Tree)」;staged 是 HEAD ↔ index,標題「`<路徑>` (Index)」。HEAD 先由 core 解成 hash(diff viewer 只跑 hash,「補記(#404)」);還沒有 commit 的 branch 上左邊是空的,為此 `DiffSource` 多了 `{ empty: <路徑> }`。staged rename 的左邊讀 HEAD 的舊路徑,標題寫「舊 → 新」。未追蹤檔左邊是空的(index 沒有它)。
- **hunk 的協定。** `ShowDiffMessage` 多兩個選填欄位:`hunks`(檔案、area、`token`、每個 hunk 在兩側的行範圍、按鈕的字 Stage Hunk / Unstage Hunk)與 `said`(蓋在 diff 上方的一行字,`role="status"`:為什麼沒有 hunk 可按,或上一個 hunk 怎麼了)。頁面送 `diffHunk { path, area, token, hunk }`;`DIFF_COMMANDS_STAY_APART` 多檢查它不與 `RequestMessage` 撞名。宿主不另外回答,而是把同一個檔案的 diff 重新顯示一次,捲到剛才那個 hunk 的位置。頁面在送出後標 `aria-busy`,在新的 diff 到之前不再送第二個:第二次點的是一個已經不存在的 diff 上的 hunk。CDV 的 diff(`Opener` 的兩個)沒有 `hunks`,所以沒有按鈕。
- **按鈕不放在 Monaco 的 gutter menu。** 「補記(#404)」說 #406 要用 gutter 前得先重驗 Monaco 0.57.0 的 bug;這裡不用它,`renderGutterMenu` 照舊關著。理由不只是那個 bug:gutter menu 的 hunk 是 Monaco 自己算的 diff,邊界與 git 的不同,而 patch 只能用 git 切出來的 hunk 做。所以每個 git hunk 在 modified 那一側的第一行上方佔一列 view zone(diff editor 會在另一側補同樣高的空白,兩邊照舊對齊;inline 時只顯示 modified 那一側),按鈕是 overlay widget,在 view zone 每次畫出來時(`onDomNodeTop`)移到它的位置 —— 直接放在 view zone 裡的按鈕點不到,editor 的行畫在 view zone 上面,把點擊吃掉了(E2E 實測)。按鈕的字都一樣,所以各自的 accessible name 帶上行範圍(「Stage Hunk:第 25 到 30 行」,`hunks.name` 由頁面填)。鍵盤:overlay widget 不在 editor 的 Tab 順序裡,所以同一個動作放在兩側 editor 的右鍵選單(Shift+F10),只在游標落在某個 hunk 的行上時列出(各自的 context key,`precondition`),作用在那個 hunk;original 那一側依 hunk 在左邊的行判斷。這條路寫在 diff viewer 的 `aria-describedby`(一段不顯示的說明,`hunks.keyboard`),進入面板時就讀出來;editor 的 `ariaLabel` 也設成同一句,但 Monaco 只在 screen reader 模式開著時才用它,所以不能只靠它。工廠介面因此只多了 `DiffViewerOptions.hunks`(`HunkActions`),`DiffViewer` 本身沒有長。
- **套用後的重新顯示只蓋在原來那個 diff 上。** `diffHunk` 帶著頁面當時那個 diff 的編號(`asked`),宿主的回答 `showDiff` 帶回 `answers`;那段時間裡使用者若打開了別的 diff(例如 CDV 的)或關掉了 viewer,頁面就丟掉這則回答,不把它蓋上去。
- **hunk 只放在畫得對的地方。** 宿主在讀兩側文字之前與之後各讀一次 hunk,兩次的 `token` 相同才送(檔案在讀的中間變了,就說「讀取期間檔案有變動」);文字裡有不在 `\r\n` 裡的 `\r` 時不送 —— editor 把它當成換行,git 不會,hunk 就會畫在錯的行上。binary 與過大的檔案本來就沒有 editor,也沒有 hunk。
- **樣式**(`.diffViewerSaid`、`.diffViewerHunk`)照舊在 [diffPanelStyles.ts](../../packages/webview/src/desktop/diff/diffPanelStyles.ts),只用 `theme.ts` 有的變數;overlay widget 的 DOM 由 `apps/desktop` 的 Monaco 實作建立,但 class 的樣式在這裡,所以 `theme.test.ts` 守得到。

## 補記(2026-11-18,#409)

**blame 畫在唯讀檢視(#405)的 Monaco editor 裡:每一行前面一段註記,滑到註記上有 hover,點註記到圖形裡的那個 commit。** 面板的 Blame 切換鈕決定要不要顯示。

- **`FileViewer` 長出 `setBlame`,`FileViewerOptions` 多一個 `blame`:使用者對註記做的事(`hover` 回答一個等宿主寫好的 Markdown、`click`、`link`),以及 editor 自己的 Find in Graph 的字**([editors.ts](../../packages/webview/src/desktop/editors.ts)),照「先有呼叫端」這次才加。註記的 class(`BLAME_ANNOTATION_CLASS`,Monaco 畫、面板的樣式上色)在那裡;hover 連結的命令 id(`BLAME_LINKS`,宿主寫進 Markdown、Monaco 執行)屬於協定,在 `blameProtocol.ts`。
- **註記是 Monaco 的 injected text:空範圍的 decoration 的 `before`,加 `showIfCollapsed: true`**([monacoBlame.ts](../../apps/desktop/src/web/monacoBlame.ts))。沒有 `showIfCollapsed`,Monaco 不畫空範圍的 decoration,連它的 injected text 一起不見(實測,inlay hint 也是這樣設的)。injected text 跟著行捲動,不屬於檔案的文字(複製不會帶到),游標跳過它(`InjectedTextCursorStops.None`)。同一個 commit 連續的幾行只在第一行寫,其餘留白,每行的註記同寬(最多 50 欄,東亞全形字算兩欄,超過的截掉加「…」),程式碼才排在同一欄。不用 gutter 的 `lineNumbers` 或 glyph margin:前者寬度以字數算、靠右對齊,後者只放得下圖示。
- **hover 由 hover provider(`monaco.languages.registerHoverProvider`,公開 API)寫,decoration 沒有 `hoverMessage`。** provider 等宿主寫好的完整 Markdown 才回答,等待期間 Monaco 自己說「Loading…」;宿主沒寫(被下一個 hover 取代、查詢被停掉)或 Monaco 已不要它時回答 null,頁面不記下那一行,下次再問 —— 所以 hover 不會停在少了訊息與 hunk 的樣子。provider 是全頁、按語言註冊的(註冊一次,語言 `*`),依 model 找到那個檢視,並確認 model 仍是 editor 的;Monaco 只給它位置,所以要不要回答由 [blameHoverRule.ts](../../apps/desktop/src/web/blameHoverRule.ts) 判斷:指標在那一行的註記上(`onMouseMove` 看目標元素是不是註記)就回答;位置就是游標、而指標沒有停在那個字上,是鍵盤的 Show Hover(Ctrl+K Ctrl+I),回答游標那一行;指標在程式碼上不回答,那是語言自己的 hover。早先「decoration 的 `hoverMessage` 先放註記文字、宿主寫好再換」的做法撤掉了:Monaco 0.57 的 content hover 不聽 decoration 的變化,已經顯示的 hover 不會重算,要靠私有 API 補。Monaco 原本沒有載入 hover,`monacoEditors.ts` 多 import 了 `hoverContribution`(diff 也因此有 hover,今天沒有任何東西在 diff 上掛 hover)。連結是 `command:` URI:Markdown 標 `isTrusted: { enabledCommands: BLAME_LINKS }`,命令用 `monaco.editor.registerCommand` 註冊一次,交給最後做出來的那個檢視。
- **點註記:先請宿主定位 commit,再關掉面板**,圖形就在面板底下;hover 裡的「在 GING 圖形中定位」也一樣。鍵盤的走法是 editor 右鍵選單(Shift+F10)的 Find Commit in Graph(`ging.blame.findInGraph`,只在顯示 blame 時可用),對游標那一行做同一件事,與 #406 的 Stage Hunk 同一種入口。「開啟這一行的變更」打開的是 diff,照 #405 補記的規則取代面板裡的檔案。複製 hash 不跳對話框(桌面版的 `showInformation` 是系統的 modal),宿主回一則 `fileBlameSaid`,面板在切換鈕旁邊的 `role="status"` 說三秒。
- **協定在 [desktop/diff/blameProtocol.ts](../../packages/webview/src/desktop/diff/blameProtocol.ts):宿主在 `ShowFileMessage.blame` 給出編號(沒有文字、或 index 的檔案就沒有這個欄位);頁面送 `fileBlameOpen`、`fileBlameClose`、`fileBlameHoverOf`、`fileBlameRun`,宿主送 `fileBlame`、`fileBlameHover`、`fileBlameSaid`。** `FILE_BLAME_COMMANDS_STAY_APART` 檢查兩個方向都不與圖形的協定撞名;graph instance 在 channel 上用 `isFileBlameRequest` 攔下,dispatch 聽不到。不是頁面最後拿到的那個編號的回答一律丟掉。
- **切換鈕在面板標題列,狀態存在頁面自己的 `localStorage`(`ging.fileViewer.blame`)**,與 diff 版面同一種便利設定;開著時,之後打開的每個檔案都直接 blame。宿主說要直接顯示的(選單的 Blame File…)把它打開並記住。blame 進行中切換鈕旁邊寫「Blaming...」,失敗寫一行原因;面板本身的 `aria-busy` 不受它影響,所以等 editor 的 E2E 不必等 blame。面板關掉、換成別的檔案或 diff、按掉切換鈕時送 `fileBlameClose`,宿主殺掉 git。
- **樣式寫在 [diffPanelStyles.ts](../../packages/webview/src/desktop/diff/diffPanelStyles.ts),只用 `theme.ts` 已提供的 `--vscode-*` 變數**(`--vscode-descriptionForeground`,`apps/desktop/tests/theme.test.ts` 守住)。
- **Monaco 仍不在 VS Code 的 bundle、也不在 `out/web.js` 裡**:`blameProtocol.ts`、`fileBlame.ts` 在 `src/desktop/` 底下,只從桌面入口被 import;Monaco 那一側的 `monacoBlame.ts` 在 `apps/desktop/src/web/`,只進 `monaco.js`。`webviewEntries.test.ts` 原本的檢查照舊。

## 補記(2026-11-19,#461)

(2026-12-11,#640:這個補記由 ADR-0036 取代,只剩「分頁列也就地改」那一條的分頁列部分仍然成立。Welcome page 是新分頁的內容,不再帶到 Tab 前面;分頁列沒有 clone 的暫時項目與 `showClone`;clone 的帳密問在發起它的新分頁裡。下面各條在該處標明。)

**Welcome page 在「沒有聚焦的 Tab」時顯示,不再只是「沒有 Tab」時。** clone 期間它被帶到開著的 Tab 前面(Tab 的 view 全部移出視窗,分頁列沒有 Tab 標成 focused),規則記在 ADR-0032 的 #461 補記;這裡只記頁面與協定。(2026-12-11,#640:由 ADR-0036 取代。)

- **`welcome` 與 `notice` 以「沒有聚焦的 Tab」判斷**,取代「補記(#393)」與「補記(#394)」裡「有 Tab 時是 `null`」的說法。(2026-12-11,#640:由 ADR-0036 取代:`windowState` 不再帶 `welcome` 與 `notice`。)
- **頁面多一種請求:`showClone`。** 有 Tab 時,clone 進行中分頁列最後多一個暫時項目(`.cloneTab`:`ClonePanel.title`,下緣是進度條,沒有關閉鈕);點它或按 Enter / 空白鍵送 `showClone`,宿主把 Welcome page 帶回前面。沒有 Tab 時分頁列整條藏著,不畫它。仍只是請求,`WINDOW_COMMANDS_STAY_APART` 照舊檢查撞名。(2026-12-11,#640:由 ADR-0036 取代:沒有暫時項目,也沒有 `showClone`;clone 在新分頁裡,聚焦那個新分頁就看得到。)
- **分頁列也就地改，不再整列重畫。** clone 的進度最多每 100ms 送一次 `windowState`,「補記(#395)」說其他部分整個重畫(`innerHTML`),但分頁列重畫會在按下、還沒放開時把 Tab、關閉鈕或暫時項目換掉，那次點擊就落空。所以分頁列的每個項目留著，只改 class、屬性、標題與進度條寬度，順序不對才移動，不在了才拿掉。Welcome page 的內容仍整個重畫:clone 期間它在面板底下，是 `inert`。(2026-12-11,#640:暫時項目與 Welcome page 的部分由 ADR-0036 取代;分頁列的項目就地改仍然成立。)
- **「補記(#393)」的「不把 Tab 拉到前面」多一個例外。** clone 的 askpass 收到請求時，宿主把 Welcome page 帶到前面再問:那是 clone 自己的帳密，只能問在 Welcome page,不帶回來 git 就卡在沒人看得到的提示上。Tab 自己的 prompt 照舊只畫標記。(2026-12-11,#640:這個例外由 ADR-0036 取代:clone 的帳密問在發起它的新分頁裡,照「補記(#393)」只畫標記。)
