/* Whether GING has an icon in the macOS menu bar (#751). Kept in
 * `HostStorage`'s global tier, as the theme choice is (themeChoice.ts): the
 * settings schema is derived from the VS Code extension's manifest, which has
 * no place for a setting of the desktop host's alone.
 *
 * Nothing sets it yet: the icon, and the setting for it, are #753's. */

import type { StateStore } from "@ging/core/host/ports";

/** Its key in the global tier: the desktop host's own, beside core's. */
const KEY = "desktopMenuBarIcon";

/** Off where nothing was chosen, or what is there is not a choice. */
export function readMenuBarIconOn(store: StateStore): boolean {
  return store.get<unknown>(KEY, false) === true;
}
