/* A Tab's context menu on the tab strip, as data: what Electron builds with
 * `Menu.buildFromTemplate` and pops up over the window, kept apart from
 * Electron so vitest can read it — labels, ids and when each entry is enabled.
 * Shown natively rather than drawn in the strip's page, as the graph's menus
 * are (ADR-0007): the strip is a view `TAB_STRIP_HEIGHT` tall, and a menu
 * drawn in it would be cut off at its bottom edge (ADR-0041). */

import type { MenuItemConstructorOptions } from "electron";

import type { L10n } from "@ging/core/host/ports";

import { type TabsToClose, tabsToClose } from "./tabWindow";

/** The menu's entries, by a stable id: the E2E finds an entry by it. */
export const TAB_MENU_IDS = {
  close: "ging.tab.close",
  closeOthers: "ging.tab.closeOthers",
  closeRight: "ging.tab.closeRight",
  closeAll: "ging.tab.closeAll"
} as const;

/** What the menu's entries do, for the Tab it was opened on. */
export type TabMenuCommands = {
  close(): void;
  closeMany(which: TabsToClose): void;
};

/** Tab `id`'s context menu, the strip being `list`: an entry that would close
 *  nothing is there, disabled. */
export function tabMenuTemplate(
  l10n: Pick<L10n, "t">,
  list: readonly { id: number }[],
  id: number,
  commands: TabMenuCommands
): MenuItemConstructorOptions[] {
  const some = (which: TabsToClose) => tabsToClose(list, id, which).length > 0;
  return [
    {
      id: TAB_MENU_IDS.close,
      label: l10n.t("desktop.tabMenu.close"),
      click: () => commands.close()
    },
    {
      id: TAB_MENU_IDS.closeOthers,
      label: l10n.t("desktop.tabMenu.closeOthers"),
      enabled: some("others"),
      click: () => commands.closeMany("others")
    },
    {
      id: TAB_MENU_IDS.closeRight,
      label: l10n.t("desktop.tabMenu.closeRight"),
      enabled: some("right"),
      click: () => commands.closeMany("right")
    },
    { type: "separator" },
    {
      id: TAB_MENU_IDS.closeAll,
      label: l10n.t("desktop.tabMenu.closeAll"),
      click: () => commands.closeMany("all")
    }
  ];
}
