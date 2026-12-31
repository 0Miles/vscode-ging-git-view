/* The command palette (ADR-0051), as data: the application menu's own entries,
 * found by typing. Read off the menu's template rather than listed again, so
 * an entry added to the menu is in the palette too, enabled by the same rule.
 * It behaves as VS Code's does: named "Menu: Entry", the ones run lately
 * first, the rest by name, and what cannot run now left out. */

import type { MenuItemConstructorOptions } from "electron";

import type { L10n, StateStore } from "@ging/core/host/ports";
import type { HostPromptItem } from "@ging/webview/desktop/hostPrompt";

import { MENU_IDS } from "./appMenu";

export type PaletteCommand = {
  /** The menu entry's. */
  id: string;
  /** Its menus' labels and its own: "Repository: View Reflog". */
  label: string;
  /** The keys that run it, as `platform` writes them. */
  keybinding?: string;
  run(): void;
};

const MAC_KEYS: Record<string, string> = {
  CmdOrCtrl: "⌘",
  Ctrl: "⌃",
  Shift: "⇧",
  Alt: "⌥"
};

/** An accelerator of the menu's as `platform` writes it: ⌘T, or Ctrl+T. */
export function keybindingLabel(accelerator: string, platform: NodeJS.Platform): string {
  const keys = accelerator.split("+");
  return platform === "darwin"
    ? keys.map((key) => MAC_KEYS[key] ?? key).join("")
    : keys.map((key) => (key === "CmdOrCtrl" ? "Ctrl" : key)).join("+");
}

/**
 * The commands of `template` (`appMenuTemplate`) that can run now, in the
 * menu's order. Not the palette itself, nor Electron's roles, which have no
 * command of GING's: copying, zooming and quitting are the menu's alone.
 */
export function paletteCommands(
  template: readonly MenuItemConstructorOptions[],
  platform: NodeJS.Platform
): PaletteCommand[] {
  const under = (
    items: readonly MenuItemConstructorOptions[],
    menus: readonly string[]
  ): PaletteCommand[] =>
    items.flatMap((item) => {
      const { id, label, click, submenu, accelerator, enabled = true } = item;
      if (id === undefined || label === undefined || !enabled) return [];
      if (id === MENU_IDS.commandPalette) return [];
      // `menuLabel` doubled it for the menu bar.
      const text = platform === "darwin" ? label : label.replaceAll("&&", "&");
      const path = [...menus, text];
      if (Array.isArray(submenu)) return under(submenu, path);
      if (click === undefined) return [];
      return [
        {
          id,
          label: path.join(": "),
          ...(typeof accelerator === "string" && {
            keybinding: keybindingLabel(accelerator, platform)
          }),
          // The template's clicks take nothing (appMenu.ts).
          run: () => (click as () => void)()
        }
      ];
    });
  return under(template, []);
}

/** Its key in the global tier: the desktop host's own, beside core's. */
const KEY = "desktopRecentCommands";
/** How many are remembered: VS Code's `workbench.commandPalette.history`. */
export const RECENT_COMMANDS_MAX = 50;

/** The ids of the commands run from the palette, the latest first. */
export function readRecentCommands(store: StateStore): string[] {
  const kept = store.get<unknown>(KEY, []);
  return Array.isArray(kept) ? kept.filter((id): id is string => typeof id === "string") : [];
}

export function noteRecentCommand(store: StateStore, id: string): void {
  const others = readRecentCommands(store).filter((other) => other !== id);
  void store.update(KEY, [id, ...others].slice(0, RECENT_COMMANDS_MAX));
}

type CommandPaletteDeps = {
  /** What can run now, in the app's language. */
  commands: readonly PaletteCommand[];
  /** The same in English, by which a command is found and shown as well where
   *  the app speaks another language. */
  english: readonly PaletteCommand[];
  l10n: L10n;
  locale: string;
  store: StateStore;
  /** Show the rows; the index of the one chosen (`DesktopPrompts`). */
  pick(rows: readonly HostPromptItem[]): Promise<number | undefined>;
};

/** Open the palette and run the command chosen, if one is. */
export async function runCommandPalette({
  commands,
  english,
  l10n,
  locale,
  store,
  pick
}: CommandPaletteDeps): Promise<void> {
  const recentIds = readRecentCommands(store);
  const recent = recentIds.flatMap((id) => commands.find((command) => command.id === id) ?? []);
  const others = commands
    .filter((command) => !recent.includes(command))
    .toSorted((a, b) => a.label.localeCompare(b.label, locale));
  const englishNames = new Map(english.map(({ id, label }) => [id, label]));
  const listed = [...recent, ...others];

  /** The group the row at `index` starts: none is named while there is one. */
  const groupAt = (index: number): string | undefined => {
    if (recent.length === 0) return undefined;
    if (index === 0) return l10n.t("desktop.palette.recentlyUsed");
    return index === recent.length ? l10n.t("desktop.palette.otherCommands") : undefined;
  };
  const chosen = await pick(
    listed.map(({ id, label, keybinding }, index) => {
      const englishName = englishNames.get(id);
      const group = groupAt(index);
      return {
        label,
        ...(englishName !== undefined && englishName !== label && { detail: englishName }),
        ...(keybinding !== undefined && { keybinding }),
        ...(group !== undefined && { separatorAbove: group })
      };
    })
  );
  if (chosen === undefined) return;
  const command = listed[chosen];
  noteRecentCommand(store, command.id);
  command.run();
}
