/* The desktop window's own page (#393): the tab strip along the top — the
 * Tabs, then a + button for a new tab (#502). Each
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
 *  out by that number, not by measuring the page. Too many Tabs to fit, their
 *  list scrolls along but draws no scrollbar, which would take its height
 *  from the Tabs (#500): the wheel moves it, and the Tab in front is kept in
 *  view (`startWindowPage`). The + button stands after the list, not in it
 *  (#502): right after the last Tab while they fit, and at the strip's right
 *  end once they do not — the list giving up its width, never the button,
 *  which no scrolling takes away. Nor does the page keep the document scrollbar
 *  `main.css` holds open on `<html>` for the graph: this page never scrolls,
 *  and it would stand beside the strip. */
const STYLES = `
html { overflow: hidden; }
body.windowPage { margin: 0; padding: 0; overflow: hidden; }
#tabStrip {
  position: fixed; top: 0; left: 0; right: 0; height: ${TAB_STRIP_HEIGHT}px; box-sizing: border-box;
  display: flex; align-items: stretch; overflow: hidden;
  background: var(--vscode-editorWidget-background); border-bottom: 1px solid var(--vscode-panel-border);
  user-select: none;
}
#tabStrip[hidden] { display: none; }
#tabList {
  position: relative; display: flex; align-items: stretch; flex: 0 1 auto; min-width: 0;
  overflow-x: auto; overflow-y: hidden; scrollbar-width: none;
}
.newTabButton {
  display: flex; align-items: center; justify-content: center; align-self: center; flex: 0 0 auto;
  width: 28px; height: 26px; margin: 0 4px; padding: 0; border: 0; border-radius: 4px;
  background: transparent; color: var(--vscode-descriptionForeground); cursor: pointer;
}
.newTabButton svg { fill: currentColor; width: 16px; height: 16px; }
.newTabButton:hover { background: var(--vscode-toolbar-hoverBackground); color: var(--vscode-foreground); }
.newTabButton:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: -1px; }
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
#tabList.draggingTab, #tabList.draggingTab .tab { cursor: grabbing; }
/* While a Tab is dragged the others slide aside to show where it would go, and
   only it answers the pointer; let go, they slide into place. */
#tabList.draggingTab .tab { transition: transform 150ms ease; }
#tabList.draggingTab .tab:hover:not(.dragging) { background: transparent; }
#tabList.draggingTab .tab.focused:hover:not(.dragging) { background: var(--vscode-editor-background); }
.tab.settling { transition: transform 150ms ease; }
/* The dragged Tab, lifted above the others: it follows the pointer at once. */
#tabList.draggingTab .tab.dragging {
  position: relative; z-index: 2; transition: none;
  background: var(--vscode-editor-background); color: var(--vscode-foreground);
  box-shadow: inset 0 2px 0 var(--vscode-focusBorder), 0 0 10px 2px var(--vscode-widget-shadow, rgba(0, 0, 0, 0.36));
  outline: 1px solid var(--vscode-focusBorder); outline-offset: -1px;
}
@media (prefers-reduced-motion: reduce) {
  #tabList.draggingTab .tab, .tab.settling { transition: none; }
}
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
  entry.classList.toggle("settings", tab.settings);
  // A standalone worktree Tab, told apart from a repository's (#516), and the
  // settings': what a Tab is of these it stays, so its icon is drawn once.
  const icon = entry.querySelector(".tabIcon");
  const wanted = tab.settings ? svgIcons.settings : tab.standalone ? svgIcons.worktree : null;
  if (wanted === null) icon?.remove();
  else if (icon === null) entry.prepend(elementOf(`<span class="tabIcon">${wanted}</span>`));
  const close = entry.querySelector(".tabClose")!;
  close.setAttribute("title", closeTab);
  close.setAttribute("aria-label", closeTab);
  const asking = entry.querySelector(".tabAsking");
  if (tab.asking && asking === null) entry.prepend(elementOf('<span class="tabAsking"></span>'));
  if (!tab.asking) asking?.remove();
  return entry;
}

/** Draw the strip's entries for `state` in place, in its tab list: an entry
 *  is never drawn anew while it stays, since the strip comes again whenever a
 *  Tab's asking changes, and the entry being pressed must be the one still
 *  there when the press ends. */
function renderStrip(strip: HTMLElement, state: WindowStateMessage): void {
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

/** Move the strip's tab list along just far enough to show `entry` whole
 *  (#500). */
function scrollIntoStrip(strip: HTMLElement, entry: HTMLElement): void {
  // The list is the entries' offset parent (it is positioned), and their
  // offsets do not count its scrolling.
  const left = entry.offsetLeft;
  const right = left + entry.offsetWidth;
  if (left < strip.scrollLeft) strip.scrollLeft = left;
  else if (right > strip.scrollLeft + strip.clientWidth)
    strip.scrollLeft = right - strip.clientWidth;
}

/** Keep the strip's entry in front in view (#500): shown whenever another
 *  comes to the front or it moves along the strip by a Tab opened or closed
 *  before it, and whenever it is pushed right — by a Tab before it grown
 *  wider — or grows or shrinks itself, or the strip's width changes, the
 *  window narrowed or zoomed (#626). Not on every drawing nor every resize:
 *  the strip comes again whenever a Tab's title or asking changes, and the
 *  user may have wheeled it elsewhere, where it stays while none of these
 *  change — a Tab before it grown narrower, which only moves it left, among
 *  them. */
function frontKeeper(strip: HTMLElement): () => void {
  let shown: {
    entry: HTMLElement;
    index: number;
    left: number;
    width: number;
    stripWidth: number;
  } | null = null;
  return () => {
    const entry = strip.querySelector<HTMLElement>(".tab.focused");
    if (entry === null) {
      shown = null;
      return;
    }
    // Offsets do not count the list's scrolling: the user's wheeling moves
    // none of these.
    const now = {
      entry,
      index: Array.prototype.indexOf.call(strip.children, entry),
      left: entry.offsetLeft,
      width: entry.offsetWidth,
      stripWidth: strip.clientWidth
    };
    const moved =
      shown === null ||
      now.entry !== shown.entry ||
      now.index !== shown.index ||
      now.left > shown.left ||
      now.width !== shown.width ||
      now.stripWidth !== shown.stripWidth;
    shown = now;
    if (moved) scrollIntoStrip(strip, entry);
  };
}

/** How far, in pixels, the wheel's `event` turned along `deltaY` (#626): its
 *  `deltaMode` says what one of its units is — a pixel, a line of `list`, or
 *  a page, the width of the Tabs in view (Windows' "One screen at a time"). */
function wheelPixels(event: WheelEvent, list: HTMLElement): number {
  if (event.deltaMode === WheelEvent.DOM_DELTA_PAGE) return event.deltaY * list.clientWidth;
  if (event.deltaMode !== WheelEvent.DOM_DELTA_LINE) return event.deltaY;
  const style = getComputedStyle(list);
  // "normal" is no length: a line is then about 1.2 of the font's size.
  const line = parseFloat(style.lineHeight);
  return event.deltaY * (Number.isFinite(line) ? line : parseFloat(style.fontSize) * 1.2);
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

/** How far, in pixels, a press on a Tab's entry moves along the strip before
 *  it is a drag rather than a click. */
const DRAG_THRESHOLD = 5;
/** How close to either end of the tab list, in pixels, a dragged Tab scrolls
 *  the list along, and how far it scrolls each frame at most — the closer to
 *  the end, the faster. */
const DRAG_EDGE = 32;
const DRAG_SCROLL_MAX = 14;
/** How long, in milliseconds, entries take to slide into place when a drag
 *  ends; matches the `.tab.settling` transition. */
const SETTLE_MS = 150;

/** The Tabs' entries in `list`, in the order they stand. */
function entriesOf(list: HTMLElement): HTMLElement[] {
  return Array.from(list.querySelectorAll<HTMLElement>(".tab[data-tab-id]"));
}

/** Where, counted with the dragged entry taken out, entry `from` of `slots`
 *  goes, dragged so it spans `left` to `right`: past every entry before it
 *  whose middle its left edge has crossed, or every entry after it whose
 *  middle its right edge has. Edges, not its middle, so it passes the first
 *  entry and the last even when wider than they are, held within the list.
 *  `slots` are the entries' spans along the list as they stood when the drag
 *  began. */
function dropSlot(
  slots: readonly { left: number; width: number }[],
  from: number,
  left: number,
  right: number
): number {
  let to = from;
  slots.forEach((slot, index) => {
    const middle = slot.left + slot.width / 2;
    if (index < from && left < middle) to--;
    else if (index > from && right > middle) to++;
  });
  return to;
}

/** What dragging Tabs along the strip needs of the page. */
type Dragging = {
  /** Whether a drag is under way: the host's state waits until it ends, so
   *  the entries under the pointer are not put back meanwhile. */
  active(): boolean;
  /** Whether the click that ends a press was the end of a drag, not a click. */
  swallowClick(): boolean;
};

/** A drag under way: the entries as they stood when it began, and where the
 *  dragged one would go now. Positions are along the list's content, its
 *  scrolling counted in, so they hold as the list scrolls. */
type Drag = {
  entries: HTMLElement[];
  slots: { left: number; width: number }[];
  from: number;
  to: number;
  /** Where along the dragged entry the pointer took hold of it. */
  grip: number;
  /** The pointer's latest place across the window. */
  clientX: number;
  /** The frame that scrolls the list along next, while the pointer is near
   *  one of its ends. */
  frame: number | null;
};

/**
 * Let the user drag a Tab's entry along `list` to move it, as far as they
 * like in one press: the entry follows the pointer, lifted above the others,
 * and the others slide aside to show where it would go; the list scrolls
 * along while the pointer is near either end. On release the host is asked
 * to move the Tab (`moveTab`) — the strip as the host then sends it is the
 * order that holds. Escape, or the pointer taken away, calls the drag off.
 * A press that moves less than `DRAG_THRESHOLD` is a click, as before; one on
 * a Tab's close button never drags. `settled` is told whenever a drag ends.
 *
 * The pointer is held by the list, never by the entry: moving an element
 * along the document lets go of a pointer it holds, which ended a drag after
 * its first step.
 */
function startDragging(list: HTMLElement, settled: (moved: boolean) => void): Dragging {
  /** The press on a Tab's entry that may become a drag: where it began, and
   *  how far along the entry, as drawn then, the pointer took hold. */
  let pressed: {
    entry: HTMLElement;
    id: number;
    x: number;
    grip: number;
    pointer: number;
  } | null = null;
  let drag: Drag | null = null;
  let endedDrag = false;

  /** `clientX` along the list's content. */
  const along = (clientX: number) => clientX - list.getBoundingClientRect().left + list.scrollLeft;

  /** Put the dragged entry under the pointer and the others where they make
   *  room for it. */
  const follow = (d: Drag) => {
    const dragged = d.slots[d.from];
    const last = d.slots[d.slots.length - 1];
    const end = last.left + last.width;
    const left = Math.min(Math.max(along(d.clientX) - d.grip, 0), end - dragged.width);
    d.to = dropSlot(d.slots, d.from, left, left + dragged.width);
    d.entries.forEach((entry, index) => {
      let shift = 0;
      if (index === d.from) shift = left - dragged.left;
      else if (index < d.from && index >= d.to) shift = dragged.width;
      else if (index > d.from && index <= d.to) shift = -dragged.width;
      entry.style.transform = shift === 0 ? "" : `translateX(${shift}px)`;
    });
  };

  /** How far to scroll the list this frame: toward the end the pointer is
   *  near, the faster the nearer. */
  const edgeSpeed = (clientX: number) => {
    const box = list.getBoundingClientRect();
    if (clientX < box.left + DRAG_EDGE)
      return -DRAG_SCROLL_MAX * Math.min(1, (box.left + DRAG_EDGE - clientX) / DRAG_EDGE);
    if (clientX > box.right - DRAG_EDGE)
      return DRAG_SCROLL_MAX * Math.min(1, (clientX - (box.right - DRAG_EDGE)) / DRAG_EDGE);
    return 0;
  };

  const autoScroll = (d: Drag) => {
    if (d.frame !== null || typeof requestAnimationFrame !== "function") return;
    const step = () => {
      d.frame = null;
      if (drag !== d) return;
      const speed = edgeSpeed(d.clientX);
      if (speed === 0) return;
      const before = list.scrollLeft;
      list.scrollLeft += speed;
      if (list.scrollLeft === before) return;
      follow(d);
      d.frame = requestAnimationFrame(step);
    };
    d.frame = requestAnimationFrame(step);
  };

  /** Slide `entries` from where they are seen now to where `place` puts them
   *  in the list, their drag shifts taken off. */
  const settle = (entries: HTMLElement[], place: () => void) => {
    const seen = entries.map((entry) => entry.getBoundingClientRect().left);
    entries.forEach((entry) => {
      entry.style.transform = "";
    });
    place();
    entries.forEach((entry, index) => {
      const offset = seen[index] - entry.getBoundingClientRect().left;
      if (offset === 0) return;
      entry.classList.remove("settling");
      entry.style.transform = `translateX(${offset}px)`;
      // Drawn where it was seen before it slides from there.
      void entry.offsetWidth;
      entry.classList.add("settling");
      entry.style.transform = "";
      setTimeout(() => entry.classList.remove("settling"), SETTLE_MS);
    });
  };

  const end = (drop: boolean) => {
    const press = pressed;
    const d = drag;
    pressed = null;
    drag = null;
    if (press === null || d === null) return;
    endedDrag = true;
    if (d.frame !== null) cancelAnimationFrame(d.frame);
    window.removeEventListener("keydown", onKey, true);
    press.entry.classList.remove("dragging");
    list.classList.remove("draggingTab");
    try {
      list.releasePointerCapture?.(press.pointer);
    } catch {
      // Released already: the pointer went away.
    }
    const moved = drop && d.to !== d.from;
    settle(d.entries, () => {
      if (!moved) return;
      const others = d.entries.filter((entry) => entry !== press.entry);
      list.insertBefore(press.entry, others[d.to] ?? null);
    });
    if (moved) post({ command: "moveTab", id: press.id, index: d.to });
    settled(moved);
  };

  const onKey = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    end(false);
  };

  const begin = (entry: HTMLElement, pointer: number, grip: number, clientX: number) => {
    const entries = entriesOf(list);
    // Still sliding from the last drag: measured where they come to rest.
    entries.forEach((each) => each.classList.remove("settling"));
    const listLeft = list.getBoundingClientRect().left - list.scrollLeft;
    const slots = entries.map((each) => {
      const box = each.getBoundingClientRect();
      return { left: box.left - listLeft, width: box.width };
    });
    const from = entries.indexOf(entry);
    drag = {
      entries,
      slots,
      from,
      to: from,
      grip,
      clientX,
      frame: null
    };
    entry.classList.add("dragging");
    list.classList.add("draggingTab");
    window.addEventListener("keydown", onKey, true);
    try {
      list.setPointerCapture?.(pointer);
    } catch {
      // No such pointer any more: the drag still follows the list's moves.
    }
  };

  list.addEventListener("pointerdown", (event) => {
    endedDrag = false;
    if (drag !== null || event.button !== 0 || !(event.target instanceof Element)) return;
    if (event.target.closest(".tabClose") !== null) return;
    const entry = event.target.closest<HTMLElement>(".tab[data-tab-id]");
    if (entry === null) return;
    pressed = {
      entry,
      id: Number(entry.dataset.tabId),
      x: event.clientX,
      // As drawn, still sliding from a drag just ended among them: the entry
      // stays under the pointer where it was taken hold of.
      grip: event.clientX - entry.getBoundingClientRect().left,
      pointer: event.pointerId
    };
  });
  list.addEventListener("pointermove", (event) => {
    if (pressed === null) return;
    // Released where the list did not hear it: the press is over.
    if ((event.buttons & 1) === 0) {
      if (drag === null) pressed = null;
      else end(true);
      return;
    }
    if (drag === null) {
      if (Math.abs(event.clientX - pressed.x) < DRAG_THRESHOLD) return;
      begin(pressed.entry, pressed.pointer, pressed.grip, event.clientX);
    }
    const d = drag!;
    d.clientX = event.clientX;
    follow(d);
    autoScroll(d);
  });
  list.addEventListener("pointerup", () => end(true));
  list.addEventListener("pointercancel", () => end(false));
  list.addEventListener("lostpointercapture", () => end(true));
  return {
    active: () => drag !== null,
    swallowClick: () => {
      const swallow = endedDrag;
      endedDrag = false;
      return swallow;
    }
  };
}

/** The strip's parts: the strip, its list of Tabs, and its + button (#502). */
type StripParts = { strip: HTMLElement; list: HTMLElement; newTab: HTMLButtonElement };

/** The tab list and the + button, made once in `strip`. */
function createStripParts(strip: HTMLElement): StripParts {
  const list = document.createElement("div");
  list.id = "tabList";
  list.setAttribute("role", "tablist");
  const newTab = elementOf(
    `<button class="newTabButton" type="button">${svgIcons.add}</button>`
  ) as HTMLButtonElement;
  strip.replaceChildren(list, newTab);
  return { strip, list, newTab };
}

/** Draw `state`: the strip, hidden when there is no Tab — its Tabs in the
 *  list, and its + button named in the host's words (#502). */
function render({ strip, list, newTab }: StripParts, state: WindowStateMessage): void {
  strip.hidden = state.tabs.length === 0;
  renderStrip(list, state);
  newTab.title = state.strings.newTab;
  newTab.setAttribute("aria-label", state.strings.newTab);
}

/**
 * Start the window's page in `strip`: draw what the host sends, and tell it
 * which Tab was clicked or closed, or that + was (#502). A click only asks;
 * the strip changes when the host says it has.
 */
export function startWindowPage(strip: HTMLElement): void {
  const style = document.createElement("style");
  style.textContent = STYLES;
  document.head.appendChild(style);
  document.body.classList.add("windowPage");
  const parts = createStripParts(strip);
  const { list } = parts;

  const keepFrontShown = frontKeeper(list);
  /** The host's latest state while a drag held it back. */
  let heldState: WindowStateMessage | null = null;
  const draw = (state: WindowStateMessage) => {
    render(parts, state);
    keepFrontShown();
    watchSizes();
  };
  const dragging = startDragging(list, (moved) => {
    const held = heldState;
    heldState = null;
    // Moved, the host sends the strip anew, the move in it: what was held
    // back is older than that.
    if (!moved && held !== null) draw(held);
  });

  parts.newTab.addEventListener("click", () => post({ command: "newTab" }));
  list.addEventListener("click", (event) => {
    if (dragging.swallowClick()) return;
    const request = entryRequest(event.target);
    if (request === null) return;
    const closing = event.target instanceof Element && event.target.closest(".tabClose") !== null;
    post(
      closing && request.command === "focusTab" ? { command: "closeTab", id: request.id } : request
    );
  });
  // The wheel turned as most mice only turn, anywhere on the strip, moves
  // the Tabs along: with no scrollbar (#500), they have no other handle. A
  // sideways turn, from a trackpad or a tilting wheel, the browser moves the
  // list by itself.
  strip.addEventListener(
    "wheel",
    (event) => {
      if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
      event.preventDefault();
      list.scrollLeft += wheelPixels(event, list);
    },
    { passive: false }
  );
  // The strip narrowed or widened, or a Tab: the window resized or zoomed, a
  // Tab's name grown (#626). Watched afresh after each drawing, so a Tab
  // taken out is no longer held.
  const resizes = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(keepFrontShown);
  const watchSizes = () => {
    if (resizes === null) return;
    resizes.disconnect();
    resizes.observe(list);
    list.querySelectorAll(".tab").forEach((entry) => resizes.observe(entry));
  };
  // A middle click closes a Tab, as in a browser's tab strip.
  list.addEventListener("auxclick", (event) => {
    const id = tabIdOf(event.target);
    if (id !== null && event.button === 1) post({ command: "closeTab", id });
  });
  // The Tab's menu, shown by the host: Close, Close Others, Close to the
  // Right, Close All.
  list.addEventListener("contextmenu", (event) => {
    const id = tabIdOf(event.target);
    if (id === null) return;
    event.preventDefault();
    post({ command: "tabMenu", id });
  });
  list.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    const request = entryRequest(event.target);
    if (request === null) return;
    event.preventDefault();
    post(request);
  });
  window.addEventListener("message", (event: MessageEvent) => {
    if (!isWindowStateMessage(event.data)) return;
    if (dragging.active()) {
      heldState = event.data;
      return;
    }
    draw(event.data);
  });
  post({ command: "windowReady" });
}
