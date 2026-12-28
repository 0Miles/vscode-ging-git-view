import type { MenuItemConstructorOptions } from "electron";
import { describe, expect, it } from "vitest";

import {
  changedWorktreeId,
  listedInTrayMenu,
  TRAY_MENU_IDS,
  trayMenuTemplate
} from "@ging/desktop/trayMenu";
import type { RecentChangeEntry } from "@ging/webview/desktop/welcome/protocol";

// The menu bar icon's menu (#753): the first of the recent changes, in their
// order, then showing GING, its settings and quitting it.

const l10n = { t: (key: string) => key };

const entry = (path: string, more: Partial<RecentChangeEntry> = {}): RecentChangeEntry => ({
  path,
  repo: path,
  name: path.slice(path.lastIndexOf("/") + 1),
  branch: "main",
  changedAt: 1,
  dirty: false,
  ...more
});

function menu(changed: RecentChangeEntry[] | null, platform: NodeJS.Platform = "darwin") {
  const done: string[] = [];
  const template = trayMenuTemplate(l10n, listedInTrayMenu(changed), platform, {
    openWorktree: (worktree) => done.push(`open ${worktree}`),
    show: () => done.push("show"),
    openSettings: () => done.push("settings")
  });
  const click = (id: string) =>
    (template.find((item) => item.id === id)!.click as unknown as () => void)();
  return { template, click, done };
}

/** What every menu ends with. */
const FIXED = [undefined, TRAY_MENU_IDS.show, TRAY_MENU_IDS.settings, TRAY_MENU_IDS.quit];
const ids = (template: MenuItemConstructorOptions[]) => template.map((item) => item.id);

describe("the menu bar icon's menu", () => {
  it.each([
    ["still being worked out", null, "desktop.welcome.changedComputing"],
    ["empty", [], "desktop.menu.noRecentChanges"]
  ])("says so, disabled, when the list is %s", (_when, changed, said) => {
    const { template } = menu(changed);

    expect(ids(template)).toEqual([TRAY_MENU_IDS.noChanges, ...FIXED]);
    expect(template[0]).toMatchObject({ label: said, enabled: false });
  });

  it("lists every worktree of a short list, in its order", () => {
    const { template } = menu([entry("/r/b"), entry("/r/a"), entry("/r/c")]);

    expect(ids(template)).toEqual([...["/r/b", "/r/a", "/r/c"].map(changedWorktreeId), ...FIXED]);
    expect(template.every((item) => item.enabled !== false)).toBe(true);
  });

  it("lists the first eight of a longer one", () => {
    const all = Array.from({ length: 11 }, (_, i) => entry(`/r/${i}`));
    const { template } = menu(all);

    expect(ids(template)).toEqual([
      ...all.slice(0, 8).map((one) => changedWorktreeId(one.path)),
      ...FIXED
    ]);
  });

  it("names a worktree by its repository and branch, a linked one by its folder too", () => {
    const { template } = menu([
      entry("/r/app"),
      entry("/r/app-fix", { repo: "/r/app", name: "app", branch: "fix/tabs" })
    ]);

    expect(template[0].label).toBe("app — main");
    expect(template[1].label).toBe("app — fix/tabs — app-fix");
    expect(template[1].toolTip).toBe("/r/app-fix");
  });

  it("marks changes not committed, and not what could not be told", () => {
    const { template } = menu([
      entry("/r/a", { dirty: true }),
      entry("/r/b", { dirty: null }),
      entry("/r/c")
    ]);

    expect(template.slice(0, 3).map((item) => item.label)).toEqual([
      "a — main ●",
      "b — main",
      "c — main"
    ]);
    expect(template[0].toolTip).toBe("/r/a\ndesktop.welcome.dirty");
  });

  it("keeps an & in a name shown, on every platform", () => {
    const changed = [entry("/r/a&b")];
    expect(menu(changed).template[0].label).toBe("a&b — main");
    expect(menu(changed, "win32").template[0].label).toBe("a&&b — main");
  });

  it("opens the worktree clicked, shows GING and opens its settings; Quit is Electron's", () => {
    const { template, click, done } = menu([entry("/r/a"), entry("/r/b")]);
    click(changedWorktreeId("/r/b"));
    click(TRAY_MENU_IDS.show);
    click(TRAY_MENU_IDS.settings);

    expect(done).toEqual(["open /r/b", "show", "settings"]);
    expect(template.at(-1)).toMatchObject({ role: "quit" });
  });
});
