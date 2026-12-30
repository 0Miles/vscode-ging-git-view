/* GING kept out of the macOS Dock (#754): whether the user wants it, what that
 * makes of the menu bar icon, and Electron's `app` told of it. The choice is
 * kept where the menu bar icon's is (menuBarIcon.ts, ADR-0048). As an
 * "accessory" macOS shows an app neither in the Dock nor in Cmd+Tab, nor its
 * menus — whose shortcuts still work (ADR-0049). Electron's `app` and window
 * are handed in, so vitest covers this (ADR-0032). */

import type { StateStore } from "@ging/core/host/ports";

/** Its key in the global tier: the desktop host's own, beside core's. */
const KEY = "desktopHideDock";

/** In the Dock where nothing was chosen, or what is there is not a choice. */
export function readDockHidden(store: StateStore): boolean {
  return store.get<unknown>(KEY, false) === true;
}

export function writeDockHidden(store: StateStore, hidden: boolean): PromiseLike<void> {
  return store.update(KEY, hidden);
}

/** Whether the menu bar icon is there: as the user chose, and always while
 *  GING is not in the Dock: it is then how the user gets back to it. */
export function menuBarIconShown({
  chosen,
  dockHidden
}: {
  chosen: boolean;
  dockHidden: boolean;
}): boolean {
  return chosen || dockHidden;
}

/** What of Electron's `app` this uses, macOS's alone. */
export type DockApp = {
  setActivationPolicy(policy: "accessory"): void;
  dock?: { show(): Promise<void> };
  isActive(): boolean;
  focus(options: { steal: boolean }): void;
};

/** What of Electron's `BrowserWindow` this uses. */
export type FrontWindow = {
  isDestroyed(): boolean;
  isVisible(): boolean;
  show(): void;
  focus(): void;
};

/** Take GING out of the Dock, or put it back.
 *
 *  Back by `app.dock.show()`, not by the policy "regular": that alone leaves an
 *  app in use active without the menu bar. Electron's `show` makes the Dock the
 *  active app and then this one again, for macOS to hand the menu bar over —
 *  which it does not do every time, the app being left inactive in 1 of 2 tries.
 *  So `activateIfLost` goes with it: with both, 6 of 6 (ADR-0049).
 *
 *  Out not by `app.dock.hide()`, which does nothing within a second of
 *  `app.dock.show()`. */
export function setDockHidden(
  app: Pick<DockApp, "setActivationPolicy" | "dock">,
  hidden: boolean
): void {
  if (hidden) app.setActivationPolicy("accessory");
  else void app.dock?.show();
}

/** How long after the change the app is looked at. A wait picked, enough each
 *  time it was tried (ADR-0049): how soon macOS takes the focus was not
 *  measured. */
const SETTLED_MS = 400;

/** Give `window`, the one in use as GING left the Dock or came back, the focus
 *  back if the change took it: macOS may make another app the active one. Left
 *  alone while the app is active, and once hidden, minimized or gone. */
export function activateIfLost(
  app: Pick<DockApp, "isActive" | "focus">,
  window: FrontWindow,
  later: (run: () => void) => void = (run) => void setTimeout(run, SETTLED_MS)
): void {
  later(() => {
    if (app.isActive() || window.isDestroyed() || !window.isVisible()) return;
    app.focus({ steal: true });
    window.show();
    window.focus();
  });
}
