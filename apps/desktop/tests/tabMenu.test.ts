import { describe, expect, it } from "vitest";

import { TAB_MENU_IDS, tabMenuTemplate } from "@ging/desktop/tabMenu";
import type { TabsToClose } from "@ging/desktop/tabWindow";

// A Tab's context menu on the strip: Close, Close Others, Close to the Right
// and Close All, each enabled only when it would close something, and what
// each asks of the window.

const l10n = { t: (key: string) => key };

function menu(list: { id: number }[], id: number) {
  const done: (string | TabsToClose)[] = [];
  const template = tabMenuTemplate(l10n, list, id, {
    close: () => done.push("close"),
    closeMany: (which) => done.push(which)
  });
  const entry = (menuId: string) => template.find((item) => item.id === menuId)!;
  return { template, entry, done };
}

describe("a Tab's context menu", () => {
  it("offers the four closes, Close All set apart", () => {
    const { template } = menu([{ id: 1 }, { id: 2 }], 1);

    expect(template.map((item) => item.label ?? item.type)).toEqual([
      "desktop.tabMenu.close",
      "desktop.tabMenu.closeOthers",
      "desktop.tabMenu.closeRight",
      "separator",
      "desktop.tabMenu.closeAll"
    ]);
  });

  it("asks the window for what each entry closes", () => {
    const { entry, done } = menu([{ id: 1 }, { id: 2 }, { id: 3 }], 2);
    for (const id of Object.values(TAB_MENU_IDS)) {
      (entry(id).click as () => void)();
    }

    expect(done).toEqual(["close", "others", "right", "all"]);
  });

  it("disables what would close nothing: the others of the only Tab, the right of the last", () => {
    const only = menu([{ id: 1 }], 1);
    expect(only.entry(TAB_MENU_IDS.closeOthers).enabled).toBe(false);
    expect(only.entry(TAB_MENU_IDS.closeRight).enabled).toBe(false);

    const last = menu([{ id: 1 }, { id: 2 }], 2);
    expect(last.entry(TAB_MENU_IDS.closeOthers).enabled).toBe(true);
    expect(last.entry(TAB_MENU_IDS.closeRight).enabled).toBe(false);

    const first = menu([{ id: 1 }, { id: 2 }], 1);
    expect(first.entry(TAB_MENU_IDS.closeRight).enabled).toBe(true);
  });
});
