/* The desktop window's own page (#393): the tab strip along the top. Each
 * Tab's page is a view of its own the host lays out below the strip — a new
 * tab's (#501) the Welcome page (welcome/welcomePage.ts) — so this page shows
 * only the strip. A new tab is on it as any Tab is, told apart by its class,
 * and marked as asking when the clone it started waits for an answer. */

import { postToHost } from "@ging/webview/desktop/postToHost";
import { svgIcons } from "@ging/webview/utils/icons";

import {
  isWindowStateMessage,
  TAB_STRIP_HEIGHT,
  type TabStripEntry,
  type WindowRequest,
  type WindowStateMessage
} from "./protocol";

/** Only the desktop bundle carries these, so they live here rather than in
 *  `media/main.css`, which ships in the extension too (ADR-0031). The strip is
 *  `TAB_STRIP_HEIGHT` tall whatever it holds: the host lays the Tabs' views
 *  out by that number, not by measuring the page. Too many Tabs to fit, it
 *  scrolls along but draws no scrollbar, which would take its height from the
 *  Tabs (#500): the wheel moves it, and the Tab in front is kept in view
 *  (`startWindowPage`). Nor does the page keep the document scrollbar
 *  `main.css` holds open on `<html>` for the graph: this page never scrolls,
 *  and it would stand beside the strip. */
const STYLES = `
html { overflow: hidden; }
body.windowPage { margin: 0; padding: 0; overflow: hidden; }
#tabStrip {
  position: fixed; top: 0; left: 0; right: 0; height: ${TAB_STRIP_HEIGHT}px; box-sizing: border-box;
  display: flex; align-items: stretch; overflow-x: auto; overflow-y: hidden; scrollbar-width: none;
  background: var(--vscode-editorWidget-background); border-bottom: 1px solid var(--vscode-panel-border);
  user-select: none;
}
#tabStrip[hidden] { display: none; }
.tab {
  display: flex; align-items: center; gap: 6px; max-width: 220px; min-width: 80px; padding: 0 6px 0 12px;
  border-right: 1px solid var(--vscode-panel-border); color: var(--vscode-descriptionForeground);
  cursor: pointer; box-sizing: border-box; flex: 0 0 auto;
}
.tab:hover { background: var(--vscode-toolbar-hoverBackground); }
.tab.focused { background: var(--vscode-editor-background); color: var(--vscode-foreground); box-shadow: inset 0 2px 0 var(--vscode-focusBorder); }
.tab:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: -1px; }
.tabTitle { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1 1 auto; }
.tabIcon { display: flex; align-items: center; flex: 0 0 auto; }
.tabIcon svg { fill: currentColor; width: 14px; height: 14px; }
.tabAsking { width: 8px; height: 8px; border-radius: 50%; background: var(--vscode-editorWarning-foreground); flex: 0 0 auto; }
.tabClose {
  display: flex; align-items: center; justify-content: center; width: 20px; height: 20px; padding: 0;
  border: 0; border-radius: 4px; background: transparent; color: inherit; cursor: pointer; flex: 0 0 auto;
}
.tabClose svg { fill: currentColor; width: 12px; height: 12px; }
.tabClose:hover { background: var(--vscode-toolbar-hoverBackground); }
#tabStrip { z-index: 1; }
`;

const post: (message: WindowRequest) => void = postToHost;

/** A strip entry's element, made from `html` once. */
function elementOf(html: string): HTMLElement {
  const template = document.createElement("template");
  template.innerHTML = html;
  return template.content.firstElementChild as HTMLElement;
}

/** Mark a strip entry as the one in front, or not. */
function setFront(entry: HTMLElement, front: boolean): void {
  entry.classList.toggle("focused", front);
  entry.tabIndex = front ? 0 : -1;
  entry.setAttribute("aria-selected", String(front));
}

/** Tab `tab`'s strip entry, `existing` changed in place or made anew. */
function tabEntry(existing: HTMLElement | undefined, tab: TabStripEntry, closeTab: string) {
  const entry =
    existing ??
    elementOf(
      `<div class="tab" role="tab" data-tab-id="${tab.id}"><span class="tabTitle"></span><button class="tabClose" type="button" tabindex="-1">${svgIcons.close}</button></div>`
    );
  setFront(entry, tab.focused);
  entry.classList.toggle("newTab", tab.newTab);
  entry.title = tab.tooltip;
  entry.querySelector(".tabTitle")!.textContent = tab.title;
  // A standalone worktree Tab, told apart from a repository's (#516).
  const icon = entry.querySelector(".tabIcon");
  if (tab.standalone && icon === null) {
    entry.prepend(elementOf(`<span class="tabIcon">${svgIcons.worktree}</span>`));
  }
  if (!tab.standalone) icon?.remove();
  const close = entry.querySelector(".tabClose")!;
  close.setAttribute("title", closeTab);
  close.setAttribute("aria-label", closeTab);
  const asking = entry.querySelector(".tabAsking");
  if (tab.asking && asking === null) entry.prepend(elementOf('<span class="tabAsking"></span>'));
  if (!tab.asking) asking?.remove();
  return entry;
}

/** Draw the strip's entries for `state` in place: an entry is never drawn
 *  anew while it stays, since the strip comes again whenever a Tab's asking
 *  changes, and the entry being pressed must be the one still there when the
 *  press ends. */
function renderStrip(strip: HTMLElement, state: WindowStateMessage): void {
  strip.hidden = state.tabs.length === 0;
  const byId = new Map<string, HTMLElement>();
  strip.querySelectorAll<HTMLElement>(".tab[data-tab-id]").forEach((entry) => {
    byId.set(entry.dataset.tabId!, entry);
  });
  const entries = state.tabs.map((tab) =>
    tabEntry(byId.get(String(tab.id)), tab, state.strings.closeTab)
  );
  // Moved only where out of place, and what is no longer there taken out.
  entries.forEach((entry, index) => {
    if (strip.children[index] !== entry) strip.insertBefore(entry, strip.children[index] ?? null);
  });
  while (strip.children.length > entries.length) strip.lastElementChild!.remove();
}

/** Move the strip along just far enough to show `entry` whole (#500). */
function scrollIntoStrip(strip: HTMLElement, entry: HTMLElement): void {
  // The strip is the entries' offset parent (it is fixed), and their offsets
  // do not count its scrolling.
  const left = entry.offsetLeft;
  const right = left + entry.offsetWidth;
  if (left < strip.scrollLeft) strip.scrollLeft = left;
  else if (right > strip.scrollLeft + strip.clientWidth)
    strip.scrollLeft = right - strip.clientWidth;
}

/** Keep the strip's entry in front in view (#500): shown whenever another
 *  comes to the front or it moves along the strip, by a Tab opened or closed
 *  before it. Not on every drawing — the strip comes again whenever a Tab's
 *  title or asking changes, and the user may have wheeled it elsewhere. */
function frontKeeper(strip: HTMLElement): () => void {
  let shown: { entry: HTMLElement; index: number } | null = null;
  return () => {
    const entry = strip.querySelector<HTMLElement>(".tab.focused");
    const index = entry === null ? -1 : Array.prototype.indexOf.call(strip.children, entry);
    if (entry === shown?.entry && index === shown.index) return;
    shown = entry === null ? null : { entry, index };
    if (entry !== null) scrollIntoStrip(strip, entry);
  };
}

/** The Tab whose strip entry `target` is in, by id. */
function tabIdOf(target: EventTarget | null): number | null {
  const tab = target instanceof Element ? target.closest<HTMLElement>(".tab[data-tab-id]") : null;
  return tab === null ? null : Number(tab.dataset.tabId);
}

/** What pressing the strip's entry `target` is in asks for: its Tab. */
function entryRequest(target: EventTarget | null): WindowRequest | null {
  const id = tabIdOf(target);
  return id === null ? null : { command: "focusTab", id };
}

/**
 * Start the window's page in `strip`: draw what the host sends, and tell it
 * which Tab was clicked or closed. A click on a Tab only asks for it; the
 * strip changes when the host says it has.
 */
export function startWindowPage(strip: HTMLElement): void {
  const style = document.createElement("style");
  style.textContent = STYLES;
  document.head.appendChild(style);
  document.body.classList.add("windowPage");
  strip.setAttribute("role", "tablist");

  strip.addEventListener("click", (event) => {
    const request = entryRequest(event.target);
    if (request === null) return;
    const closing = event.target instanceof Element && event.target.closest(".tabClose") !== null;
    post(
      closing && request.command === "focusTab" ? { command: "closeTab", id: request.id } : request
    );
  });
  // The wheel turned as most mice only turn moves the strip along: with no
  // scrollbar (#500), it has no other handle. A sideways turn, from a
  // trackpad or a tilting wheel, the browser moves it by itself.
  strip.addEventListener(
    "wheel",
    (event) => {
      if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
      event.preventDefault();
      strip.scrollLeft += event.deltaY;
    },
    { passive: false }
  );
  const keepFrontShown = frontKeeper(strip);
  // A middle click closes a Tab, as in a browser's tab strip.
  strip.addEventListener("auxclick", (event) => {
    const id = tabIdOf(event.target);
    if (id !== null && event.button === 1) post({ command: "closeTab", id });
  });
  strip.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    const request = entryRequest(event.target);
    if (request === null) return;
    event.preventDefault();
    post(request);
  });
  window.addEventListener("message", (event: MessageEvent) => {
    if (!isWindowStateMessage(event.data)) return;
    renderStrip(strip, event.data);
    keepFrontShown();
  });
  post({ command: "windowReady" });
}
