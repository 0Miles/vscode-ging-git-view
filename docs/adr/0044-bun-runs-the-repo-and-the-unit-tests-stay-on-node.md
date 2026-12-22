---
status: accepted
---

# bun 管理套件並執行 repo 的腳本與工具；單元測試留在 Node

這個 repo 原本是 pnpm workspace,腳本與工具跑在 Node 上。維護者 2026-12-22 決定改用 bun:套件管理換成 bun,腳本與工具也直接跑在 bun 上;實測後只有單元測試留在 Node(維護者裁決)。擴充本身跑在 VS Code 的 extension host,桌面版跑在 Electron,這兩個 runtime 都不受影響。

## 決定

- **套件管理。** workspace 與 catalog 寫在根 `package.json` 的 `workspaces`(取代 `pnpm-workspace.yaml`);lockfile 是 `bun.lock`(由 `bun install` 從 `pnpm-lock.yaml` 轉來，第三方版本完全相同);`packageManager` 是 `bun@1.4.4`。`trustedDependencies` 只有 `esbuild`,與原本的 `onlyBuiltDependencies` 相同:Electron 的二進位檔照舊由 CI 另外下載(`bun run --filter @ging/desktop electron:install`)。
- **不 hoist。** `bunfig.toml` 設 `[install] linker = "isolated"`,每個套件只看得到自己列的依賴，與 pnpm 的 layout 相同;ADR-0026 的「沒列依賴就解析不到」靠的就是它。
- **腳本與工具跑在 bun 上。** `bunfig.toml` 設 `[run] bun = true`:`bun run` 執行的腳本裡，shebang 是 node 的工具(tsc、electron-builder、Playwright、vscode-test)都跑在 bun 上，`node` 也指向 bun。根目錄的腳本以 `bun` 執行 `scripts/*.js`。bun 只讀執行時所在資料夾的 `bunfig.toml`,所以一律從根目錄執行(`docs/agents/commands.md`);從根目錄 `bun run --filter` 進到套件裡的腳本會繼承這個設定。
- **單元測試留在 Node。** `bun run test` / `bun run vitest` 經 `scripts/vitest-on-node.js` 在 PATH 上找真正的 Node(略過 bun 自己的 `node`),在 Node 上跑 vitest,並把 bun 的路徑以 `GING_BUN` 交給要以 bun 執行腳本的測試。Node 的版本照 `.nvmrc`,`engines.node` 保留。理由見下一節。
- **安裝時檢查 bun 的版本。** `scripts/check-bun.js`(原 `check-node.js`)是根目錄的 `preinstall`,`engines.bun` 不符、或不是用 bun 執行時停下並說明。
- **CI。** 各 workflow 以 `oven-sh/setup-bun`(版本取自 `packageManager`)取代 `pnpm/action-setup`;只有跑單元測試的 job(`checks`、`windows-tests`、`release.yml`、`publish-manual.yml`)還裝 Node。打包 `.vsix` 改成 `bun run vsix`;上架 Marketplace 的 `vsce publish --oidc` 留在 Node 22 上(那兩個 job 本來就為了測試裝了 Node),Trusted Publishing 的 token 交換沒有在 bun 上驗證過。

## 與 Node 不同、遷移時處理掉的地方

- **單元測試**:在 bun 上有 6 個測試失敗，都是 runtime 的差異，不是產品的 bug:`Intl` 的 ICU 資料(zh-TW 的相對時間 bun 是「2週前」,Node / Electron 是「2 週前」);遞迴 `fs.watch` 的事件次數;bun 沒有 `process.getActiveResourcesInfo()`。產品跑在 Node 上，測試要看到 Node 的行為，所以留在 Node。
- **electron-builder 的圖示轉換**:它以 `process.execPath` 執行自己的 icon tool(wasm-vips),在 bun 上卡住不結束。所以 `apps/desktop/build-resources` 放了由 `icon.png` 產生的 `icon.icns` 與 `icon.ico`,electron-builder 先取它們，不再轉換;Linux 直接用 png。`icon.png` 改了要在 Node 上重新產生(`electron-builder.yml` 寫了指令)。
- **vsce 的 `vscode:prepublish`**:vsce 一律用 npm 執行它，只有 bun 的機器沒有 npm。改為 `apps/vscode` 的 `vsix` 腳本先建置，再執行 `vsce package`。
- **`fs.copyFileSync`**:bun 在 macOS 上以 clonefile 複製，目的檔保留來源的修改時間。`scripts/webview-harness.js` 改為讀出再寫入，webview E2E 要求每個檔案都是這次執行寫的(#603)。
- **`http` 不能 listen Windows 的 named pipe**:bun 上得到 ENOENT(`net` 可以)。只影響安裝包 smoke 模擬的 askpass server(`apps/desktop/smoke/installedApp.js`),改為 HTTP server 開在 loopback port,由 `net` server 在 named pipe 上轉送;產品的 askpass server 跑在 Electron / VS Code 的 Node 上，不受影響。
- **從 clone 安裝(ADR-0043)**:腳本跑在 bun 上,app 裡記下的是 bun 的路徑。
- **擴充的 bundle**:`debug` 的選用 peer `supports-color` 由 pnpm 解析為 8.1.1、bun 解析為 10.2.2,`out/extension.js` 因此不同。debug 只用它判斷終端機的顏色;沒有固定版本。

## 考慮過的其他做法

- **只把套件管理換成 bun,腳本仍跑在 Node**:維護者要求直接以 bun 為 runtime。
- **單元測試也跑在 bun 上，改寫那 6 個測試**:測試就不再看到產品實際 runtime 的行為，抓不到 Node 上才有的差異(維護者選了留在 Node)。
- **electron-builder 跑在 Node 上**:打包(含從 clone 安裝)就又需要 Node;改為放入產生好的圖示，只有換圖示時需要 Node。

## 驗證

- 在 macOS 上:`bun install`(含 `preinstall` 擋下版本不符的 bun)、typecheck、lint、format、l10n、ADR 檢查;單元測試在 Node 上全數通過;擴充與桌面版建置;electron-builder 在 bun 上打包(簽章有效、兩個 fuse 關閉);`bun run vsix`;webview E2E 在 bun 上的 Playwright 全數通過;從乾淨的 clone 以 bun 安裝桌面版。
- 沒有在本機跑：桌面 Electron E2E 與 `test:ext`(會搶視窗焦點，交給 CI)、Windows 與 Linux、DMG / NSIS / AppImage / .deb 等安裝包 target、`vsce publish`。這些要靠 CI 與下一次 release 驗證。
