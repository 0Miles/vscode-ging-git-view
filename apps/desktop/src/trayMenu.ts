/* The menu of GING's icon in the macOS menu bar (#753), as data: what Electron
 * builds with `Menu.buildFromTemplate`, kept apart from Electron so vitest can
 * read it (ADR-0032). The worktrees that changed last, from the list the Home
 * page shows (recentChanges.ts), each opened by a click; then showing GING,
 * its settings and quitting it. Nothing in it is macOS's own, so a system tray
 * elsewhere could show it as it is. */

import type { MenuItemConstructorOptions } from "electron";

import type { L10n } from "@ging/core/host/ports";
import type { RecentChangeEntry } from "@ging/webview/desktop/welcome/protocol";

import { menuLabel } from "./appMenu";

/** The menu's entries, by a stable id; a worktree's is `changedWorktreeId`. */
export const TRAY_MENU_IDS = {
  changed: "ging.tray.changed",
  /** In place of the worktrees: none, or still being worked out. */
  noChanges: "ging.tray.noChanges",
  show: "ging.tray.show",
  settings: "ging.tray.settings",
  quit: "ging.tray.quit"
} as const;

/** The id of `worktree`'s entry, wherever on the list it is. */
export function changedWorktreeId(worktree: string): string {
  return `${TRAY_MENU_IDS.changed}:${worktree}`;
}

/** How many worktrees the menu lists: a glance's worth, the rest being the
 *  Home page's to show. */
const WORKTREES_LISTED = 8;

/** What of the recent changes the menu lists: the first few, in their order;
 *  null while they are still being worked out. */
export function listedInTrayMenu(
  changed: readonly RecentChangeEntry[] | null
): RecentChangeEntry[] | null {
  return changed?.slice(0, WORKTREES_LISTED) ?? null;
}

/** What the menu's entries do. Quitting is Electron's own role. */
export type TrayMenuCommands = {
  /** Open `worktree`, one of those listed. */
  openWorktree(worktree: string): void;
  /** Bring the main window forward, hidden or not. */
  show(): void;
  openSettings(): void;
};

/** What `entry` is called: its repository and branch, as the Home page's row
 *  has them, and for a linked worktree its folder, where that row has the
 *  whole path; then the mark of changes not committed. */
function entryLabel({ name, branch, path: folder, repo, dirty }: RecentChangeEntry): string {
  const linked = folder === repo ? [] : [folder.slice(folder.lastIndexOf("/") + 1)];
  return [name, branch, ...linked].join(" — ") + (dirty ? " ●" : "");
}

/** The menu listing `changed` (`listedInTrayMenu`). */
export function trayMenuTemplate(
  l10n: Pick<L10n, "t">,
  changed: readonly RecentChangeEntry[] | null,
  platform: NodeJS.Platform,
  commands: TrayMenuCommands
): MenuItemConstructorOptions[] {
  const label = (text: string) => menuLabel(text, platform);
  const worktrees = (changed ?? []).map(
    (entry): MenuItemConstructorOptions => ({
      id: changedWorktreeId(entry.path),
      label: label(entryLabel(entry)),
      toolTip: entry.dirty ? `${entry.path}\n${l10n.t("desktop.welcome.dirty")}` : entry.path,
      click: () => commands.openWorktree(entry.path)
    })
  );
  const none: MenuItemConstructorOptions = {
    id: TRAY_MENU_IDS.noChanges,
    label: label(
      l10n.t(changed === null ? "desktop.welcome.changedComputing" : "desktop.menu.noRecentChanges")
    ),
    enabled: false
  };
  return [
    ...(worktrees.length > 0 ? worktrees : [none]),
    { type: "separator" },
    {
      id: TRAY_MENU_IDS.show,
      label: label(l10n.t("desktop.menu.show")),
      click: () => commands.show()
    },
    {
      id: TRAY_MENU_IDS.settings,
      label: label(l10n.t("desktop.menu.settings")),
      click: () => commands.openSettings()
    },
    // The application menu's Quit is this role too, and so worded the same.
    { id: TRAY_MENU_IDS.quit, role: "quit" }
  ];
}
