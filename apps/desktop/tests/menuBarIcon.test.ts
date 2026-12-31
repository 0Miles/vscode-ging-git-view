import type { MenuItemConstructorOptions } from "electron";
import { describe, expect, it } from "vitest";

import {
  createMenuBarIcon,
  readMenuBarIconOn,
  writeMenuBarIconOn
} from "@ging/desktop/menuBarIcon";
import { changedWorktreeId, TRAY_MENU_IDS } from "@ging/desktop/trayMenu";
import type { RecentChangeEntry } from "@ging/webview/desktop/welcome/protocol";

import { fakeStorage } from "@ging/core/tests/helpers";

// Whether the macOS menu bar icon is on (#751), kept in HostStorage's global
// tier; and the icon itself, there while it is on (#753).

describe("whether the menu bar icon is on", () => {
  it("is off until it is turned on", () => {
    expect(readMenuBarIconOn(fakeStorage().open().global)).toBe(false);
  });

  it("is on once kept as on, in a later session too", async () => {
    const storage = fakeStorage();
    await writeMenuBarIconOn(storage.open().global, true);
    expect(readMenuBarIconOn(storage.open().global)).toBe(true);
    await writeMenuBarIconOn(storage.open().global, false);
    expect(readMenuBarIconOn(storage.open().global)).toBe(false);
  });

  it("is off for something that is not a choice", async () => {
    const store = fakeStorage().open().global;
    await store.update("desktopMenuBarIcon", "yes");
    expect(readMenuBarIconOn(store)).toBe(false);
  });
});

const entry = (path: string): RecentChangeEntry => ({
  path,
  repo: path,
  name: path,
  branch: "main",
  changedAt: 1,
  dirty: false
});

function subject() {
  /** What happened, in order. */
  const calls: string[] = [];
  const menus: MenuItemConstructorOptions[][] = [];
  let changed: RecentChangeEntry[] | null = null;
  let click: (() => void) | null = null;
  const icon = createMenuBarIcon({
    makeTray: () => {
      calls.push("made");
      return {
        onClick: (listener) => {
          click = listener;
        },
        popUp: (template) => {
          calls.push("menu");
          menus.push(template);
        },
        destroy: () => calls.push("destroyed")
      };
    },
    l10n: { t: (key) => key },
    platform: "darwin",
    changed: () => changed,
    check: () => calls.push("check"),
    commands: {
      openWorktree: ({ path, repo }) => calls.push(`open ${path} of ${repo}`),
      show: () => calls.push("show"),
      openSettings: () => calls.push("settings")
    },
    logger: { log: () => {} }
  });
  return {
    icon,
    calls,
    /** Click the icon with `list` worked out: the menu that comes up. */
    open: (list: RecentChangeEntry[] | null) => {
      changed = list;
      click?.();
      const template = menus.at(-1)!;
      return {
        ids: template.map((item) => item.id),
        choose: (id: string) =>
          (template.find((item) => item.id === id)!.click as unknown as () => void)()
      };
    }
  };
}

describe("the menu bar icon", () => {
  it("is in the menu bar while it is on, once, its list being worked out as it comes", () => {
    const { icon, calls } = subject();
    icon.set(false);
    expect(calls).toEqual([]);
    icon.set(true);
    icon.set(true);
    expect(calls).toEqual(["made", "check"]);
    icon.set(false);
    icon.set(false);
    icon.set(true);
    expect(calls).toEqual(["made", "check", "destroyed", "made", "check"]);
  });

  it("opens its menu on what is known at each click, and has it worked out again", () => {
    const { icon, calls, open } = subject();
    icon.set(true);
    calls.length = 0;

    expect(open(null).ids).toContain(TRAY_MENU_IDS.noChanges);
    expect(open([entry("/r/a")]).ids).toContain(changedWorktreeId("/r/a"));
    expect(calls).toEqual(["check", "menu", "check", "menu"]);
  });

  it("opens a worktree chosen from it, and none that its last menu did not list", () => {
    const { icon, calls, open } = subject();
    icon.set(true);
    const earlier = open([entry("/r/a"), entry("/r/b")]);
    const later = open([entry("/r/b")]);
    calls.length = 0;

    earlier.choose(changedWorktreeId("/r/a"));
    expect(calls).toEqual([]);
    later.choose(changedWorktreeId("/r/b"));
    expect(calls).toEqual(["open /r/b of /r/b"]);
  });

  it("goes for good once disposed", () => {
    const { icon, calls } = subject();
    icon.set(true);
    icon.dispose();
    icon.set(true);
    expect(calls).toEqual(["made", "check", "destroyed"]);
  });
});
