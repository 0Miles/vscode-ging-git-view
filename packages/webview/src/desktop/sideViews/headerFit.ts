/* A side view's heading on one line, however narrow the column: its title
 * keeps its words and the buttons that no longer fit beside it go, from the
 * last, into the heading's "…" menu — the view's own More Actions where it
 * has one, a "…" of the fitting's own where it has none. Only when "…" alone
 * does not fit does the title give way, cut short with an ellipsis. */

import { escapeHtml } from "@ging/webview/utils/html";

/** A button the fitting adds, on a heading with no "…" of its own. */
const OWN_MORE = "data-overflow-more";

/** The heading's buttons, "…" aside, in order. */
const actionButtons = (actions: HTMLElement) =>
  Array.from(actions.querySelectorAll<HTMLButtonElement>(":scope > button")).filter(
    (button) => button.dataset.action !== "more"
  );

/** The heading's "…" button: its own, or the fitting's. */
const moreButton = (actions: HTMLElement) =>
  actions.querySelector<HTMLButtonElement>(':scope > button[data-action="more"]');

/**
 * Fit `header`'s buttons beside its title: those that do not fit hidden, "…"
 * shown for them. Called after each draw of the heading and as it is resized;
 * a heading with no width (collapsed, out of the page) is left as it is.
 */
export function fitSideViewHeader(header: HTMLElement, moreLabel: string, moreIcon: string): void {
  const actions = header.querySelector<HTMLElement>(".sideViewActions");
  const title = header.querySelector<HTMLElement>(".sideViewTitle");
  const text = header.querySelector<HTMLElement>(".sideViewTitleText");
  if (actions === null || title === null || text === null) return;
  const buttons = actionButtons(actions);
  let more = moreButton(actions);
  const own = more?.hasAttribute(OWN_MORE) ?? false;
  for (const button of buttons) button.hidden = false;
  if (more !== null && own) more.hidden = true;
  if (header.clientWidth === 0 || actions.offsetWidth === 0) return;

  const style = getComputedStyle(header);
  const room = header.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
  // The title as wide as its words: the chevron, then all of the text.
  const titleWants =
    text.getBoundingClientRect().left - title.getBoundingClientRect().left + text.scrollWidth;
  const gap = parseFloat(getComputedStyle(actions).columnGap) || 0;
  const widths = buttons.map((button) => button.offsetWidth);
  const moreWidth = more?.offsetWidth || widths[0] || 0;
  /** The bar's width with the first `shown` buttons and, if `withMore`, "…". */
  const barWidth = (shown: number, withMore: boolean) => {
    const count = shown + (withMore ? 1 : 0);
    const sum = widths.slice(0, shown).reduce((a, b) => a + b, 0) + (withMore ? moreWidth : 0);
    return count === 0 ? 0 : sum + gap * (count - 1);
  };
  const fits = (shown: number, withMore: boolean) => titleWants + barWidth(shown, withMore) <= room;

  // A declared "…" is always there; the fitting's only when something is in it.
  if (fits(buttons.length, more !== null && !own)) return;
  let shown = buttons.length - 1;
  while (shown > 0 && !fits(shown, true)) shown--;
  const hidden = buttons.slice(shown);
  const hadKeyboard = hidden.some((button) => button === document.activeElement);
  for (const button of hidden) button.hidden = true;
  if (more === null) {
    more = document.createElement("button");
    more.type = "button";
    more.dataset.action = "more";
    more.setAttribute(OWN_MORE, "");
    more.title = moreLabel;
    more.setAttribute("aria-label", moreLabel);
    more.innerHTML = moreIcon;
    actions.appendChild(more);
  }
  more.hidden = false;
  // A button the keyboard was on, now in the menu: the keyboard to "…".
  if (hadKeyboard) more.focus();
}

/**
 * The buttons `actions` hides for want of room, as items of its "…" menu, in
 * their order: each does what a click on it does. A divider follows them
 * when the view's own items come after.
 */
export function overflowedItems(actions: HTMLElement, more: boolean): ContextMenuElement[] {
  const items: ContextMenuElement[] = actionButtons(actions)
    .filter((button) => button.hidden)
    .map((button) => ({
      // The label as the button's tooltip has it: the host's words.
      title: escapeHtml(button.getAttribute("aria-label") ?? ""),
      disabled: button.disabled || button.getAttribute("aria-disabled") === "true",
      // The button's own click, hidden as it is: what its heading's handler does.
      onClick: () => button.click()
    }));
  if (items.length > 0 && more) items.push(null);
  return items;
}

/**
 * Keep `header` fitted as the page lays it out anew: whenever it, or its
 * bar (shown as its view opens), changes size. `fit` is the caller's call of
 * `fitSideViewHeader`, in its words. Fitted on the next frame, not in the
 * observer's callback: a fitting resizes the bar it observes, which inside
 * the callback would be a loop the browser reports as an error.
 */
export function watchSideViewHeader(header: HTMLElement, fit: () => void): void {
  if (typeof ResizeObserver === "undefined") return;
  let owed = false;
  const observer = new ResizeObserver(() => {
    if (owed) return;
    owed = true;
    requestAnimationFrame(() => {
      owed = false;
      fit();
    });
  });
  observer.observe(header);
  const actions = header.querySelector(".sideViewActions");
  if (actions !== null) observer.observe(actions);
}
