import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { fitSideViewHeader, overflowedItems } from "@ging/webview/desktop/sideViews/headerFit";

// A side view's heading kept on one line (headerFit.ts): the buttons with no
// room beside the title go, from the last, into "…". jsdom lays nothing out,
// so each heading is given the widths a page would: a 16px chevron and 2px
// gap before the title's words, 22px buttons 2px apart, no padding.

const TITLE_WORDS = 40;
const BUTTON = 22;

/** A heading `width` wide, with `actions` (and "…" if `more`) as its buttons. */
function heading(width: number, actions: string[], more = false): HTMLElement {
  // As sideViews.ts's sectionHtml draws a heading.
  document.body.innerHTML =
    '<div class="sideViewHeader"><button type="button" class="sideViewTitle"><svg></svg><span class="sideViewTitleText"></span></button><span class="sideViewActions"></span></div>';
  const header = document.querySelector<HTMLElement>(".sideViewHeader")!;
  header.querySelector(".sideViewTitleText")!.textContent = "Changes";
  const bar = header.querySelector<HTMLElement>(".sideViewActions")!;
  bar.style.columnGap = "2px";
  bar.innerHTML = [...actions, ...(more ? ["more"] : [])]
    .map(
      (action) => `<button type="button" data-action="${action}" aria-label="<${action}>"></button>`
    )
    .join("");
  Object.defineProperty(header, "clientWidth", { configurable: true, value: width });
  Object.defineProperty(bar, "offsetWidth", { configurable: true, value: 100 });
  const title = header.querySelector<HTMLElement>(".sideViewTitle")!;
  const text = header.querySelector<HTMLElement>(".sideViewTitleText")!;
  title.getBoundingClientRect = () => ({ left: 0 }) as DOMRect;
  text.getBoundingClientRect = () => ({ left: 18 }) as DOMRect;
  Object.defineProperty(text, "scrollWidth", { configurable: true, value: TITLE_WORDS });
  // Every button, the fitting's own "…" too, as wide as the next.
  Object.defineProperty(HTMLButtonElement.prototype, "offsetWidth", {
    configurable: true,
    get: () => BUTTON
  });
  return header;
}

const shown = (header: HTMLElement) =>
  Array.from(header.querySelectorAll<HTMLButtonElement>(".sideViewActions button"))
    .filter((button) => !button.hidden)
    .map((button) => button.dataset.action);

const fit = (header: HTMLElement) => fitSideViewHeader(header, "More Actions…", "<svg></svg>");

describe("a side view's heading, fitted to its width", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });
  afterAll(() => {
    delete (HTMLButtonElement.prototype as { offsetWidth?: number }).offsetWidth;
  });

  it("shows every button, and no '…' of its own, where they all fit", () => {
    // 58 for the title, 3 × 22 + 2 × 2 = 70 for the buttons.
    const header = heading(128, ["a", "b", "c"]);
    fit(header);
    expect(shown(header)).toEqual(["a", "b", "c"]);
  });

  it("puts the last buttons into a '…' of its own where they do not", () => {
    // 58 for the title leaves 46: one button and "…", 2px apart.
    const header = heading(104, ["a", "b", "c"]);
    fit(header);
    expect(shown(header)).toEqual(["a", "more"]);
    const more = header.querySelector<HTMLElement>('[data-action="more"]')!;
    expect(more.getAttribute("aria-label")).toBe("More Actions…");
  });

  it("keeps a view's own '…' and moves into it what does not fit beside it", () => {
    // Two buttons and "…" are 70: 58 + 70 > 120, so one goes.
    const header = heading(120, ["a", "b"], true);
    fit(header);
    expect(shown(header)).toEqual(["a", "more"]);
  });

  it("keeps only '…' where not even one button fits, the title cut short past that", () => {
    const header = heading(60, ["a", "b"]);
    fit(header);
    expect(shown(header)).toEqual(["more"]);
  });

  it("gives the buttons back as the heading widens", () => {
    const header = heading(100, ["a", "b", "c"]);
    fit(header);
    Object.defineProperty(header, "clientWidth", { configurable: true, value: 200 });
    fit(header);
    expect(shown(header)).toEqual(["a", "b", "c"]);
  });

  it("leaves a heading with no width as it is: every button there", () => {
    const header = heading(0, ["a", "b", "c"]);
    fit(header);
    expect(shown(header)).toEqual(["a", "b", "c"]);
  });

  it("lists the hidden buttons in '…', each doing what its click does", () => {
    const header = heading(104, ["a", "b", "c"]);
    fit(header);
    const bar = header.querySelector<HTMLElement>(".sideViewActions")!;
    const clicked = vi.fn();
    bar.addEventListener("click", (e) => clicked((e.target as HTMLElement).dataset.action));
    header.querySelector<HTMLButtonElement>('[data-action="c"]')!.disabled = true;

    const items = overflowedItems(bar, true);
    expect(items.map((item) => item && { title: item.title, disabled: item.disabled })).toEqual([
      { title: "&lt;b&gt;", disabled: false },
      { title: "&lt;c&gt;", disabled: true },
      null
    ]);
    items[0]!.onClick();
    expect(clicked).toHaveBeenCalledWith("b");
  });
});
