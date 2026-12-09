/* What the side views' trees share (#399, #400): finding a row, drawing one
 * anew without losing the keyboard, and the keys a browser's tree takes. */

/** The row of `body` keyed `key`. Compared, not put in a selector: a key holds
 *  a branch name or a path, which may hold anything a selector would read as
 *  syntax. */
export const rowKeyed = (body: HTMLElement, key: string | null): HTMLElement | null =>
  key === null
    ? null
    : (Array.from(body.querySelectorAll<HTMLElement>("[data-key]")).find(
        (row) => row.dataset.key === key
      ) ?? null);

export const rowOf = (target: EventTarget | null) =>
  target instanceof Element ? target.closest<HTMLElement>(".sideViewRow") : null;

/** A menu raised from the keyboard: no pointer, so the graph's menu hangs it
 *  off the row, as it does its own (`menuAnchorPoint`). */
export const keyboardMenuEvent = () => new Event("contextmenu");

/** Whether `e` asks for a row's menu from the keyboard. */
export const isMenuKey = (e: KeyboardEvent) =>
  e.key === "ContextMenu" || (e.shiftKey && e.key === "F10");

/** Draw, keeping the keyboard where it was when it was in the tree. */
export function redrawTree(body: HTMLElement, html: string, focused: string | null): void {
  const hadFocus = body.contains(document.activeElement);
  body.innerHTML = html;
  if (!hadFocus || focused === null) return;
  (rowKeyed(body, focused) ?? body.querySelector<HTMLElement>('[role="treeitem"]'))?.focus({
    preventScroll: true
  });
}

/** Put `body`'s one tab stop on `row`: the row Tab comes back to, and the
 *  keys go on from (#627). */
export function moveTabStop(body: HTMLElement, row: HTMLElement): void {
  body.querySelectorAll<HTMLElement>('.sideViewRow[tabindex="0"]').forEach((stop) => {
    if (stop !== row) stop.tabIndex = -1;
  });
  row.tabIndex = 0;
}

/** Keys a browser's tree takes, and what they do here. */
const TREE_KEYS = new Set([
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Home",
  "End",
  "Enter",
  " ",
  "ContextMenu"
]);

/** Whether `e` is one of the keys a tree takes. */
export const isTreeKey = (e: KeyboardEvent) => TREE_KEYS.has(e.key) || isMenuKey(e);

/** A treeitem's place among its siblings (#535): a screen reader's "3 of
 *  12", which the rows in the page cannot tell where not all are drawn. */
export const treePosition = (index: number, siblings: number): string =>
  `aria-posinset="${index + 1}" aria-setsize="${siblings}"`;

/** A tree's rows as the keys move between them, drawn or not. */
export type TreeRows = {
  /** The row the keyboard is on, by index; -1 when the keyboard is not on
   *  one of this tree's. */
  current(): number;
  count(): number;
  /** Put the keyboard on the row at `index`, scrolled to where it shows. */
  focus(index: number): void;
  /** Every other tree key, on the row at `index`; whether it took it. */
  onRow(index: number, e: KeyboardEvent): boolean;
};

/**
 * A tree's keys, on the tree: they are not the graph's to move its rows by.
 * Up, Down, Home and End move the keyboard between `rows`; Up on the first
 * and Down on the last keep it where it is, scrolled back to if it was
 * scrolled away (#534). Every other tree key is `rows.onRow`'s.
 */
export function treeKeysOver(body: HTMLElement, rows: TreeRows): void {
  body.addEventListener("keydown", (e) => {
    if (!isTreeKey(e)) return;
    const at = rows.current();
    if (at === -1) return;
    const last = rows.count() - 1;
    const next =
      e.key === "ArrowUp"
        ? Math.max(0, at - 1)
        : e.key === "ArrowDown"
          ? Math.min(last, at + 1)
          : e.key === "Home"
            ? 0
            : e.key === "End"
              ? last
              : null;
    if (next === null) {
      if (!rows.onRow(at, e)) return;
    } else {
      rows.focus(next);
    }
    e.preventDefault();
    e.stopPropagation();
  });
}

/**
 * The keys of a tree whose rows are all in the page (`treeKeysOver`): the
 * keyboard moves between them, `moved` told where to; every other tree key
 * is `onRow`'s, which says whether it took it.
 */
export function treeKeys(
  body: HTMLElement,
  onRow: (row: HTMLElement, e: KeyboardEvent) => boolean,
  moved: (next: HTMLElement) => void
): void {
  const all = () => Array.from(body.querySelectorAll<HTMLElement>(".sideViewRow"));
  treeKeysOver(body, {
    current: () => {
      const row = rowOf(document.activeElement);
      return row === null || !body.contains(row) ? -1 : all().indexOf(row);
    },
    count: () => all().length,
    focus: (index) => {
      const next = all()[index];
      moveTabStop(body, next);
      next.focus();
      if (typeof next.scrollIntoView === "function") next.scrollIntoView({ block: "nearest" });
      moved(next);
    },
    onRow: (index, e) => onRow(all()[index], e)
  });
}
