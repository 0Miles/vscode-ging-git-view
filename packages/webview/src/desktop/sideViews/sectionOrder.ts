/* The column's views dragged into another order, as VS Code's views are
 * dragged by their headings within a side bar. A heading pressed and moved
 * past a few pixels is a drag: a line shows where the view will go, and
 * letting go puts it there. Alt+Up / Alt+Down on a heading moves its view a
 * step, for the keyboard. The order is the app's (`SideViewOrder`): each move
 * is told the host, which keeps it and tells every Tab.
 *
 * The views are moved in the page, not drawn in another order by CSS, so the
 * keyboard's Tab order and a screen reader's follow what shows. */

import {
  isSideViewOpenableSection,
  type SideViewOpenableSection,
  type SideViewOrder
} from "./protocol";

/** How far, in CSS pixels, a pressed heading moves before it is a drag rather
 *  than a click. */
export const SECTION_DRAG_THRESHOLD = 4;

export type SectionOrder = {
  /** Lay the views out in `order`, as the host said it: nothing moves when
   *  they are so already. */
  apply(order: SideViewOrder): void;
};

/** The column's sections, top to bottom, each named by `data-section`. */
const sectionsOf = (aside: HTMLElement): HTMLElement[] =>
  Array.from(aside.children).filter(
    (child): child is HTMLElement =>
      child instanceof HTMLElement && isSideViewOpenableSection(child.dataset.section)
  );

const nameOf = (section: HTMLElement) => section.dataset.section as SideViewOpenableSection;

/** A click stopped before it reaches anything. */
const swallow = (click: Event) => {
  click.stopPropagation();
  click.preventDefault();
};

const sameOrder = (a: readonly HTMLElement[], b: readonly HTMLElement[]) =>
  a.length === b.length && a.every((section, i) => section === b[i]);

/** Let the user drag the sections of `aside` into another order; `moved` hears
 *  each order the user leaves them in. */
export function startSectionOrder(
  aside: HTMLElement,
  moved: (order: SideViewOrder) => void
): SectionOrder {
  /**
   * Put the sections in `wanted`'s order, moving only those out of place. A
   * view's tree keeps where it was scrolled, and the keyboard stays where it
   * was: a node taken out of the page and put back loses both.
   */
  const place = (wanted: readonly HTMLElement[]) => {
    const now = sectionsOf(aside);
    if (sameOrder(now, wanted)) return;
    const focused = document.activeElement;
    const scrolls = wanted.flatMap((section) =>
      Array.from(section.querySelectorAll<HTMLElement>(".sideViewBody")).map(
        (body) => [body, body.scrollTop] as const
      )
    );
    for (const [i, section] of wanted.entries()) {
      const at = sectionsOf(aside)[i];
      if (at !== section) aside.insertBefore(section, at ?? null);
    }
    for (const [body, top] of scrolls) {
      if (body.scrollTop !== top) body.scrollTop = top;
    }
    if (
      focused instanceof HTMLElement &&
      aside.contains(focused) &&
      document.activeElement !== focused
    ) {
      focused.focus({ preventScroll: true });
    }
  };

  /** Move `section` so, tell it, and say so. */
  const move = (wanted: readonly HTMLElement[]) => {
    if (sameOrder(sectionsOf(aside), wanted)) return;
    place(wanted);
    moved(wanted.map(nameOf));
  };

  /** The sections with `section` put where it would land at `index` of the
   *  shown ones other than it — a hidden one keeps its place among them. */
  const orderWith = (section: HTMLElement, index: number): HTMLElement[] => {
    const all = sectionsOf(aside).filter((s) => s !== section);
    const others = all.filter((s) => !s.hidden);
    if (others.length === 0) return sectionsOf(aside);
    const at = index < others.length ? all.indexOf(others[index]) : all.indexOf(others.at(-1)!) + 1;
    all.splice(at, 0, section);
    return all;
  };

  // --- Dragged by the heading ----------------------------------------------

  const clearMarks = () => {
    for (const section of sectionsOf(aside)) {
      section.classList.remove("sideViewDropBefore", "sideViewDropAfter");
    }
  };

  aside.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || !(e.target instanceof Element)) return;
    const header = e.target.closest(".sideViewHeader");
    // The heading's buttons are pressed, not dragged.
    if (header === null || e.target.closest(".sideViewActions") !== null) return;
    const section = header.parentElement;
    if (!(section instanceof HTMLElement) || !sectionsOf(aside).includes(section)) return;
    const startY = e.clientY;
    let dragging = false;
    let landing: HTMLElement[] | null = null;

    /** Where the section lands with the pointer at `y`: among the shown
     *  sections other than it, before the first whose middle is under `y`. */
    const land = (y: number) => {
      const others = sectionsOf(aside).filter((s) => s !== section && !s.hidden);
      const index = others.filter((s) => {
        const box = s.getBoundingClientRect();
        return box.top + box.height / 2 < y;
      }).length;
      landing = orderWith(section, index);
      clearMarks();
      if (sameOrder(landing, sectionsOf(aside))) return;
      if (index < others.length) others[index].classList.add("sideViewDropBefore");
      else others.at(-1)?.classList.add("sideViewDropAfter");
    };

    const ends = ["pointerup", "pointercancel"] as const;
    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return;
      // A move with no button held is a release the page never heard (#534).
      if (ev.buttons === 0) {
        end(ev);
        return;
      }
      if (!dragging) {
        if (Math.abs(ev.clientY - startY) < SECTION_DRAG_THRESHOLD) return;
        dragging = true;
        section.classList.add("sideViewDragged");
        document.body.classList.add("sideViewReordering");
      }
      ev.preventDefault();
      land(ev.clientY);
    };
    const end = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return;
      window.removeEventListener("pointermove", onMove);
      for (const type of ends) window.removeEventListener(type, end);
      if (!dragging) return;
      section.classList.remove("sideViewDragged");
      document.body.classList.remove("sideViewReordering");
      clearMarks();
      // Cancelled, it goes nowhere, and no click follows.
      if (ev.type === "pointercancel") return;
      // The click a drag ends in is not the heading's: the view stays open or
      // closed as it was.
      window.addEventListener("click", swallow, { capture: true, once: true });
      setTimeout(() => window.removeEventListener("click", swallow, { capture: true }), 0);
      if (landing !== null) move(landing);
    };
    window.addEventListener("pointermove", onMove);
    for (const type of ends) window.addEventListener(type, end);
  });

  // --- Moved by the keyboard -----------------------------------------------

  aside.addEventListener("keydown", (e) => {
    if (!e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
    if (!(e.target instanceof Element) || e.target.closest(".sideViewTitle") === null) return;
    const section = e.target.closest(".sideViewHeader")?.parentElement;
    if (!(section instanceof HTMLElement) || !sectionsOf(aside).includes(section)) return;
    // Not the graph's, nor the page's scroll.
    e.preventDefault();
    e.stopPropagation();
    const shown = sectionsOf(aside).filter((s) => !s.hidden);
    const at = shown.indexOf(section) + (e.key === "ArrowUp" ? -1 : 1);
    if (at < 0 || at >= shown.length) return;
    move(orderWith(section, at));
  });

  return {
    apply: (order) => {
      const byName = new Map(sectionsOf(aside).map((s) => [nameOf(s), s]));
      const wanted = order.flatMap((name) => byName.get(name) ?? []);
      // An order that leaves out a section here is not this page's to follow.
      if (wanted.length !== byName.size) return;
      place(wanted);
    }
  };
}
