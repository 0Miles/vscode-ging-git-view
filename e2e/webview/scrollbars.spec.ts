import { expect, type Page, test } from "@playwright/test";

import { DESKTOP_SCROLLBAR, DRAWS_SCROLLBARS, harnessPage, pageErrors } from "./harness";

// The scrollbars of the desktop entry's pages (#500) in a real browser: thin,
// on a transparent track, the slider in the theme's colours, as VS Code draws
// a webview's; and the VS Code entry's page left to VS Code's own. The side
// views' and the working tree panel's are measured in their own specs.

let errors: string[];

test.beforeEach(({ page }) => {
  errors = pageErrors(page);
});

test.afterEach(() => {
  expect(errors).toEqual([]);
});

/** The colour drawn at (`x`, `y`) on `page`, as `#rrggbb`: a one-pixel
 *  screenshot, read back on a page of its own. */
async function pixelAt(page: Page, x: number, y: number): Promise<string> {
  const png = await page.screenshot({ clip: { x, y, width: 1, height: 1 } });
  const reader = await page.context().newPage();
  try {
    return await reader.evaluate(async (base64) => {
      const blob = await (await fetch(`data:image/png;base64,${base64}`)).blob();
      const context = new globalThis.OffscreenCanvas(1, 1).getContext("2d")!;
      context.drawImage(await globalThis.createImageBitmap(blob), 0, 0);
      const [r, g, b] = context.getImageData(0, 0, 1, 1).data;
      return `#${[r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
    }, png.toString("base64"));
  } finally {
    await reader.close();
  }
}

/** How wide the document's scrollbar is down the page's side. */
function documentScrollbar(page: Page): Promise<number> {
  return page.evaluate(
    () => globalThis.innerWidth - globalThis.document.documentElement.clientWidth
  );
}

test(
  "the graph page scrolls on a thin scrollbar, its slider in the theme's colours",
  DRAWS_SCROLLBARS,
  async ({ page }) => {
    await page.goto(harnessPage("desktop"));
    await expect(page.locator("#commitTable tr.commit")).toHaveCount(3);
    // A graph taller than the window, and colours no default could be mistaken
    // for: the slider's three, and behind the track the page's own.
    await page.evaluate(() => {
      const root = globalThis.document.documentElement.style;
      root.setProperty("--vscode-scrollbarSlider-background", "#ff0000");
      root.setProperty("--vscode-scrollbarSlider-hoverBackground", "#00ff00");
      root.setProperty("--vscode-scrollbarSlider-activeBackground", "#0000ff");
      root.setProperty("background", "#123456");
      globalThis.document.body.style.minHeight = "3000px";
    });

    expect(await documentScrollbar(page)).toBe(DESKTOP_SCROLLBAR);

    // The slider stands at the top of the scrollbar; the track runs below it.
    const x = page.viewportSize()!.width - DESKTOP_SCROLLBAR / 2;
    const bottom = page.viewportSize()!.height - 20;
    expect(await pixelAt(page, x, 40)).toBe("#ff0000");
    expect(await pixelAt(page, x, bottom)).toBe("#123456");

    await page.mouse.move(x, 40);
    await expect.poll(() => pixelAt(page, x, 40)).toBe("#00ff00");
    await page.mouse.down();
    await expect.poll(() => pixelAt(page, x, 40)).toBe("#0000ff");
    await page.mouse.up();
  }
);

test(
  "the VS Code entry's page keeps the browser's own scrollbar, for VS Code to style",
  DRAWS_SCROLLBARS,
  async ({ page }) => {
    // What this browser draws for a page that styles no scrollbar.
    await page.setContent('<html style="overflow-y: scroll"><body></body></html>');
    const browsers = await documentScrollbar(page);
    expect(browsers).not.toBe(DESKTOP_SCROLLBAR);

    await page.goto(harnessPage("vscode"));
    await expect(page.locator("#commitTable tr.commit")).toHaveCount(3);
    expect(await documentScrollbar(page)).toBe(browsers);
  }
);
