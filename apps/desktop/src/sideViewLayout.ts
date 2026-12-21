/* How the side views' column sits in every Tab (#459): the width the user
 * dragged it to, and whether the View menu's Side Views shows it. The app's,
 * kept in `HostStorage`'s global tier as the theme is (themeChoice.ts): a new
 * Tab and the next launch open with it. Neither is a repository's — a width
 * per repository is nothing anyone would miss.
 *
 * Which of its views the user left open or closed is kept here too, for a
 * new Tab and the next launch; a Tab already open keeps its own as they are.
 * So is the order the user dragged the views into, which every Tab follows,
 * as it follows the width. */

import { createListeners } from "@ging/core/extension/listeners";
import type { StateStore } from "@ging/core/host/ports";
import {
  clampSideViewWidth,
  DEFAULT_SIDE_VIEW_LAYOUT,
  type SideViewLayout,
  type SideViewOpenableSection,
  type SideViewOrder,
  sideViewOrderOf,
  type SideViewSectionsOpen,
  sideViewSectionsOpenOf
} from "@ging/webview/desktop/sideViews/protocol";

/** Their keys in the global tier: the desktop host's own, beside core's. */
const WIDTH_KEY = "desktopSideViewWidth";
const SHOWN_KEY = "desktopSideViewShown";
const SECTIONS_KEY = "desktopSideViewSections";
const ORDER_KEY = "desktopSideViewOrder";

export type SideViewLayoutStore = {
  /** As kept; the defaults where nothing, or nothing usable, is. */
  get(): SideViewLayout;
  /** Keep `width`, held to the column's bounds. */
  setWidth(width: number): void;
  setShown(shown: boolean): void;
  /** The views the user left open or closed, as kept. */
  getSections(): SideViewSectionsOpen;
  /** Keep `section` open or closed. Heard by no listener: a Tab already open
   *  keeps its views as its user left them. */
  setSectionOpen(section: SideViewOpenableSection, open: boolean): void;
  /** Heard after each change that moved something: every Tab follows. */
  onDidChange(listener: (layout: SideViewLayout) => void): { dispose(): void };
  /** The views top to bottom, as kept; the default order where nothing is. */
  getOrder(): SideViewOrder;
  /** Keep the views in `order`, read as `sideViewOrderOf` reads it. */
  setOrder(order: SideViewOrder): void;
  /** Heard after each change of the order: every Tab follows. */
  onDidChangeOrder(listener: (order: SideViewOrder) => void): { dispose(): void };
};

export function createSideViewLayoutStore(store: StateStore): SideViewLayoutStore {
  const listeners = createListeners<SideViewLayout>();
  const orderListeners = createListeners<SideViewOrder>();

  const get = (): SideViewLayout => {
    const width = store.get<unknown>(WIDTH_KEY, undefined);
    const shown = store.get<unknown>(SHOWN_KEY, undefined);
    return {
      // A later version's, or a hand-edited file's, is held to what this one
      // draws.
      width:
        typeof width === "number" && Number.isFinite(width)
          ? clampSideViewWidth(width)
          : DEFAULT_SIDE_VIEW_LAYOUT.width,
      shown: typeof shown === "boolean" ? shown : DEFAULT_SIDE_VIEW_LAYOUT.shown
    };
  };

  /** Keep `field` of the layout as `value` under `key`: not written when the
   *  layout has it already (#534), as a step past the column's bound asks. */
  const write = <F extends keyof SideViewLayout>(
    key: string,
    field: F,
    value: SideViewLayout[F]
  ) => {
    const before = get();
    if (before[field] === value) return;
    void store.update(key, value);
    const after = get();
    if (after.width === before.width && after.shown === before.shown) return;
    listeners.fire(after);
  };

  const getSections = (): SideViewSectionsOpen =>
    sideViewSectionsOpenOf(store.get<unknown>(SECTIONS_KEY, undefined));

  const getOrder = (): SideViewOrder => sideViewOrderOf(store.get<unknown>(ORDER_KEY, undefined));

  return {
    get,
    getSections,
    getOrder,
    setOrder: (order) => {
      const next = sideViewOrderOf(order);
      const before = getOrder();
      if (next.every((section, i) => section === before[i])) return;
      void store.update(ORDER_KEY, next);
      orderListeners.fire(next);
    },
    onDidChangeOrder: (listener) => orderListeners.add(listener),
    setSectionOpen: (section, open) => {
      const sections = getSections();
      if (sections[section] === open) return;
      void store.update(SECTIONS_KEY, { ...sections, [section]: open });
    },
    setWidth: (width) => write(WIDTH_KEY, "width", clampSideViewWidth(width)),
    setShown: (shown) => write(SHOWN_KEY, "shown", shown),
    onDidChange: (listener) => listeners.add(listener)
  };
}
