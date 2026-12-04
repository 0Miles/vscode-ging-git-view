import { expect, test } from "@playwright/test";

import { ENTRIES, harnessPage } from "./harness";

// The harness's graph page carries the markup both hosts send (#442), so the
// elements the hand-copied page once lacked are there to drive. That the page
// is buildDesktopPage's, its body buildWebviewMarkup's verbatim, is held by
// apps/desktop/tests/harnessPages.test.ts (#525).
const SENT_BY_THE_HOSTS = [
  "#repoDropdown",
  '#repoDropdownList[role="listbox"][tabindex="-1"]',
  '#repoSettingsBtn[role="button"]',
  '#repoSettingsDrawer[role="dialog"]',
  '#commitTable[tabindex="-1"]',
  '#footer[tabindex="-1"]',
  "#findInput[placeholder]",
  '#dialog[tabindex="-1"]'
];

for (const entry of ENTRIES) {
  test(`the ${entry} harness page has the elements the hosts send`, async ({ page }) => {
    await page.goto(harnessPage(entry));

    await Promise.all(
      SENT_BY_THE_HOSTS.map((selector) => expect(page.locator(selector), selector).toHaveCount(1))
    );
    // The branch sits beside the repository dropdown, not inside its title.
    await expect(page.locator("#repoTitleBranch")).toHaveCount(1);
    await expect(page.locator("#repoTitle #repoTitleBranch")).toHaveCount(0);
    expect(await page.locator("#commitTable tr.commit").count()).toBeGreaterThan(0);
  });
}

for (const entry of ENTRIES) {
  test(`the ${entry} harness page writes what it adds at run time in English (#525)`, async ({
    page
  }) => {
    await page.goto(harnessPage(entry));

    // Written by the webview once it runs, from `l10n`, not by the markup.
    await page.locator("#repoSettingsBtn").click();
    await expect(page.locator("#repoSettingsDrawer .repoSettingsHeader")).toHaveText(
      "Repository Settings"
    );
    // The desktop host's dark theme (Dark Modern), on <html> where VS Code puts it.
    expect(
      await page.evaluate(() =>
        globalThis.document.documentElement.style.getPropertyValue("--vscode-editor-background")
      )
    ).toBe("#1f1f1f");
  });
}
