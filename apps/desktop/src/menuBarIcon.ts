/* GING's icon in the macOS menu bar (#751): whether the user wants it, and the
 * icon itself, there for as long as they do (#753). The choice is kept in
 * `HostStorage`'s global tier, as the theme choice is (themeChoice.ts): the
 * settings schema is derived from the VS Code extension's manifest, which has
 * no place for a setting of the desktop host's alone (ADR-0048). With GING not in the Dock the icon is
 * there whatever was chosen (`menuBarIconShown`, dockHiding.ts). Electron's
 * `Tray` is handed in, so vitest covers this (ADR-0032). */

import type { MenuItemConstructorOptions } from "electron";

import type { HostLogger, L10n, StateStore } from "@ging/core/host/ports";
import type { RecentChangeEntry } from "@ging/webview/desktop/welcome/protocol";

import { openIfListed } from "./recentChanges";
import { listedInTrayMenu, type TrayMenuCommands, trayMenuTemplate } from "./trayMenu";

/** What the icon's menu does: as the menu's own entries, a worktree as the
 *  list has it. */
export type MenuBarIconCommands = Omit<TrayMenuCommands, "openWorktree"> & {
  openWorktree(entry: RecentChangeEntry): void;
};

/** Its key in the global tier: the desktop host's own, beside core's. */
const KEY = "desktopMenuBarIcon";

/** What the user chose: off where nothing was, or what is there is not a
 *  choice. */
export function readMenuBarIconOn(store: StateStore): boolean {
  return store.get<unknown>(KEY, false) === true;
}

export function writeMenuBarIconOn(store: StateStore, on: boolean): PromiseLike<void> {
  return store.update(KEY, on);
}

/** The icon while it is in the menu bar: what of Electron's `Tray` this uses,
 *  a menu being handed to it as its template. */
export type MenuBarTray = {
  /** Clicked, with either button. */
  onClick(listener: () => void): void;
  popUp(template: MenuItemConstructorOptions[]): void;
  destroy(): void;
};

export type MenuBarIcon = {
  /** Put the icon in the menu bar, or take it out; nothing when it is so
   *  already, or once disposed. */
  set(on: boolean): void;
  /** Take it out for good: the window has gone, or the app is quitting, and
   *  nothing on its menu could be done. */
  dispose(): void;
};

export function createMenuBarIcon({
  makeTray,
  l10n,
  platform,
  changed,
  check,
  commands,
  logger
}: {
  makeTray: () => MenuBarTray;
  l10n: Pick<L10n, "t">;
  platform: NodeJS.Platform;
  /** The recent changes as last worked out (`RecentChanges.list`). */
  changed: () => RecentChangeEntry[] | null;
  /** Work them out again, unless that was just done, holding nobody up. */
  check: () => void;
  commands: MenuBarIconCommands;
  logger: Pick<HostLogger, "log">;
}): MenuBarIcon {
  let tray: MenuBarTray | null = null;
  let disposed = false;
  /** What the menu listed when it last opened: all it may open. */
  let listed: RecentChangeEntry[] | null;

  // Built as it opens, from what is known by then, and not kept on the icon:
  // working the list out takes git, which a menu cannot wait for. What the
  // check finds is there the next time it opens.
  const popUp = (shown: MenuBarTray) => {
    listed = listedInTrayMenu(changed());
    check();
    shown.popUp(
      trayMenuTemplate(l10n, listed, platform, {
        ...commands,
        openWorktree: (worktree) => openIfListed(listed, worktree, commands.openWorktree, logger)
      })
    );
  };

  const takeOut = () => {
    tray?.destroy();
    tray = null;
  };

  return {
    set: (on) => {
      if (disposed || on === (tray !== null)) return;
      if (!on) {
        takeOut();
        return;
      }
      const made = makeTray();
      tray = made;
      made.onClick(() => popUp(made));
      // Had ready for the first time it opens.
      check();
    },
    dispose: () => {
      disposed = true;
      takeOut();
    }
  };
}
