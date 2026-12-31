import type { MenuItemConstructorOptions } from "electron";
import { describe, expect, it, type Mock, vi } from "vitest";

import {
  type AppMenuCommands,
  type AppMenuState,
  appMenuTemplate,
  GRAPH_SHORTCUT_KEYS,
  MENU_IDS,
  type MenuFocus,
  menuFocus,
  openRecentId,
  opensCommandPalette,
  tabSwitchStep
} from "@ging/desktop/appMenu";

// The application menu as data (ADR-0032): what Electron builds it from, read
// without Electron. Its entries are found by a stable id, the E2E's way in,
// and when each is enabled is the template's to say: a direct `click()` does
// not check it, so this is where it is held. Accelerators are held here too:
// Playwright cannot press one (microsoft/playwright#8004).

const l10n = { t: (key: string) => `<${key}>` };
const FOCUSES: readonly MenuFocus[] = ["graph", "notice", "welcome"];

/** Every command, each a mock of its own. */
function mockCommands(): { [K in keyof AppMenuCommands]-?: Mock<(repo?: string) => void> } {
  return {
    openSettings: vi.fn(),
    newTab: vi.fn(),
    nextTab: vi.fn(),
    previousTab: vi.fn(),
    fetch: vi.fn(),
    fetchRemote: vi.fn(),
    manageRemotes: vi.fn(),
    toggleRemoteVisibility: vi.fn(),
    viewReflog: vi.fn(),
    showStatistics: vi.fn(),
    fileHistory: vi.fn(),
    blameFile: vi.fn(),
    openTerminal: vi.fn(),
    setGitUserDetails: vi.fn(),
    managePullRequestProviders: vi.fn(),
    versionInfo: vi.fn(),
    commandPalette: vi.fn(),
    toggleSideViews: vi.fn(),
    hideApp: vi.fn(),
    installCliCommand: vi.fn(),
    checkForUpdates: vi.fn(),
    openFolder: vi.fn(),
    openRecent: vi.fn(),
    initRepository: vi.fn(),
    cloneRepository: vi.fn()
  };
}

/** The commands without the optional ones: #394's and #395's. */
function withoutOpening(): AppMenuCommands {
  const {
    openFolder: _f,
    openRecent: _r,
    initRepository: _i,
    cloneRepository: _c,
    ...today
  } = mockCommands();
  return today;
}

function template(
  commands: AppMenuCommands = withoutOpening(),
  state: AppMenuState = { focus: "graph" },
  platform: NodeJS.Platform = "linux"
) {
  return appMenuTemplate(l10n, commands, platform, state);
}

/** Every item of `items`, submenus included. */
function itemsOf(items: MenuItemConstructorOptions[]): MenuItemConstructorOptions[] {
  return items.flatMap((item) => [
    item,
    ...(Array.isArray(item.submenu) ? itemsOf(item.submenu) : [])
  ]);
}

function entry(items: MenuItemConstructorOptions[], id: string) {
  return itemsOf(items).find((item) => item.id === id);
}

/** What `items` are, one word each: an entry's id, a role, or a separator. */
function shape(items: MenuItemConstructorOptions[]) {
  return items.map((item) => item.id ?? item.role ?? item.type);
}

/**
 * The accelerators a role brings — its own, and for a role menu its entries' —
 * as Electron gives them (its `roles.ts`, Electron 45). The template never
 * sees them, so they are written out here, for each role the template uses.
 */
function roleAccelerators(role: string, platform: NodeJS.Platform): string[] {
  const mac = platform === "darwin";
  const own: Record<string, string[]> = {
    undo: ["CommandOrControl+Z"],
    redo: [platform === "win32" ? "Control+Y" : "Shift+CommandOrControl+Z"],
    cut: ["CommandOrControl+X"],
    copy: ["CommandOrControl+C"],
    paste: ["CommandOrControl+V"],
    pasteAndMatchStyle: ["Shift+CommandOrControl+V"],
    selectAll: ["CommandOrControl+A"],
    minimize: ["CommandOrControl+M"],
    close: ["CommandOrControl+W"],
    quit: platform === "win32" ? [] : ["CommandOrControl+Q"],
    toggleDevTools: [mac ? "Alt+Command+I" : "Ctrl+Shift+I"],
    resetZoom: ["CommandOrControl+0"],
    zoomIn: ["CommandOrControl+Plus"],
    zoomOut: ["CommandOrControl+-"],
    togglefullscreen: [mac ? "Control+Command+F" : "F11"],
    hide: ["Command+H"],
    hideOthers: ["Command+Alt+H"],
    reload: ["CommandOrControl+R"],
    forceReload: ["Shift+CommandOrControl+R"]
  };
  const menus: Record<string, string[]> = {
    editMenu: [
      "undo",
      "redo",
      "cut",
      "copy",
      "paste",
      ...(mac ? ["pasteAndMatchStyle"] : []),
      "selectAll"
    ],
    // Not used: here so that using one again is caught.
    viewMenu: [
      "reload",
      "forceReload",
      "toggleDevTools",
      "resetZoom",
      "zoomIn",
      "zoomOut",
      "togglefullscreen"
    ],
    appMenu: ["hide", "hideOthers", "quit"],
    // Not used either, since Next Tab and Previous Tab (ruling 598-1).
    windowMenu: ["minimize", ...(mac ? [] : ["close"])]
  };
  return (menus[role] ?? [role]).flatMap((name) => own[name] ?? []);
}

/** Whether `accelerator` is a graph shortcut's default — Control or Command
 *  with F, R, H or S, Shift or not, as the graph reads either — but not with
 *  Alt, which hands the page another key (and is AltGr on Windows). */
function takesGraphShortcut(accelerator: string): boolean {
  const parts = accelerator.split("+");
  const key = parts.at(-1)!.toUpperCase();
  const modifiers = parts.slice(0, -1).map((m) => m.toLowerCase());
  const ctrlOrCmd = modifiers.some((m) =>
    ["cmdorctrl", "commandorcontrol", "cmd", "command", "ctrl", "control"].includes(m)
  );
  const alt = modifiers.some((m) => ["alt", "option", "altgr"].includes(m));
  return ctrlOrCmd && !alt && (GRAPH_SHORTCUT_KEYS as readonly string[]).includes(key);
}

/** Click `item` as `MenuItem.click()` does from the E2E: no window, no event. */
function click(item: MenuItemConstructorOptions | undefined) {
  (item?.click as ((...args: unknown[]) => void) | undefined)?.(undefined, undefined, undefined);
}

/** The P key going down with `held`, as a page is handed it. */
const press = (held: Partial<Record<"control" | "meta" | "alt" | "shift", boolean>>) => ({
  type: "keyDown" as const,
  key: "P",
  control: false,
  meta: false,
  alt: false,
  shift: false,
  ...held
});

/**
 * Each entry of GING's own: its id, its label's key, the command it runs, its
 * accelerator, and the focuses it is enabled in.
 */
const ENTRIES: readonly {
  id: string;
  label: string;
  command: keyof AppMenuCommands;
  accelerator?: string;
  enabledIn: readonly MenuFocus[];
}[] = [
  {
    id: MENU_IDS.settings,
    label: "desktop.menu.settings",
    command: "openSettings",
    accelerator: "CmdOrCtrl+,",
    enabledIn: FOCUSES
  },
  // #502's: the strip's + button, whatever is in front.
  {
    id: MENU_IDS.newTab,
    label: "desktop.menu.newTab",
    command: "newTab",
    accelerator: "CmdOrCtrl+T",
    enabledIn: FOCUSES
  },
  // Ruling 598-1's, whatever is in front: Control on macOS too, not Command.
  // Ctrl+Tab and Ctrl+Shift+Tab are the pages' (`tabSwitchStep`).
  {
    id: MENU_IDS.nextTab,
    label: "desktop.menu.nextTab",
    command: "nextTab",
    accelerator: "Ctrl+PageDown",
    enabledIn: FOCUSES
  },
  {
    id: MENU_IDS.previousTab,
    label: "desktop.menu.previousTab",
    command: "previousTab",
    accelerator: "Ctrl+PageUp",
    enabledIn: FOCUSES
  },
  { id: MENU_IDS.fetch, label: "desktop.menu.fetch", command: "fetch", enabledIn: ["graph"] },
  {
    id: MENU_IDS.fetchRemote,
    label: "desktop.menu.fetchRemote",
    command: "fetchRemote",
    enabledIn: ["graph"]
  },
  {
    id: MENU_IDS.manageRemotes,
    label: "desktop.menu.manageRemotes",
    command: "manageRemotes",
    enabledIn: ["graph"]
  },
  {
    id: MENU_IDS.toggleRemoteVisibility,
    label: "desktop.menu.toggleRemoteVisibility",
    command: "toggleRemoteVisibility",
    enabledIn: ["graph"]
  },
  {
    id: MENU_IDS.managePullRequestProviders,
    label: "desktop.menu.managePullRequestProviders",
    command: "managePullRequestProviders",
    enabledIn: ["graph", "welcome"]
  },
  {
    id: MENU_IDS.viewReflog,
    label: "desktop.menu.viewReflog",
    command: "viewReflog",
    enabledIn: ["graph"]
  },
  {
    id: MENU_IDS.showStatistics,
    label: "desktop.menu.showStatistics",
    command: "showStatistics",
    enabledIn: ["graph"]
  },
  {
    id: MENU_IDS.fileHistory,
    label: "desktop.menu.fileHistory",
    command: "fileHistory",
    enabledIn: ["graph"]
  },
  {
    id: MENU_IDS.blameFile,
    label: "desktop.menu.blameFile",
    command: "blameFile",
    enabledIn: ["graph"]
  },
  {
    id: MENU_IDS.setGitUserDetails,
    label: "desktop.menu.setGitUserDetails",
    command: "setGitUserDetails",
    enabledIn: ["graph", "welcome"]
  },
  {
    id: MENU_IDS.openTerminal,
    label: "desktop.menu.openTerminal",
    command: "openTerminal",
    enabledIn: ["graph"]
  },
  {
    id: MENU_IDS.versionInfo,
    label: "desktop.menu.versionInfo",
    command: "versionInfo",
    enabledIn: FOCUSES
  },
  // ADR-0051's: every Tab's page listens for it.
  {
    id: MENU_IDS.commandPalette,
    label: "desktop.menu.commandPalette",
    command: "commandPalette",
    accelerator: "CmdOrCtrl+P",
    enabledIn: FOCUSES
  },
  // #459's: the app's, so with or without a Tab.
  {
    id: MENU_IDS.sideViews,
    label: "desktop.menu.sideViews",
    command: "toggleSideViews",
    enabledIn: FOCUSES
  },
  // #394's, once their handlers are given.
  {
    id: MENU_IDS.openFolder,
    label: "desktop.menu.openFolder",
    command: "openFolder",
    accelerator: "CmdOrCtrl+O",
    enabledIn: FOCUSES
  },
  {
    id: MENU_IDS.initRepository,
    label: "desktop.menu.initRepository",
    command: "initRepository",
    enabledIn: FOCUSES
  },
  // #395's, asked and shown on the Welcome page, which is brought forward
  // over a Tab for it (#461): whatever is in front.
  {
    id: MENU_IDS.cloneRepository,
    label: "desktop.menu.cloneRepository",
    command: "cloneRepository",
    enabledIn: FOCUSES
  }
];

describe("the application menu", () => {
  describe.each(ENTRIES)("$id", ({ id, label, command, accelerator, enabledIn }) => {
    it("runs its command, labelled in the app's language, with no window handed to it", () => {
      const commands = mockCommands();
      const item = entry(template(commands), id);

      expect(item?.label).toBe(`<${label}>`);
      click(item);
      expect(commands[command]).toHaveBeenCalledTimes(1);
      // Its target is looked up by the command, not taken from the click.
      expect(commands[command]).toHaveBeenCalledWith();
    });

    it(`has ${accelerator ?? "no"} accelerator`, () => {
      expect(entry(template(mockCommands()), id)?.accelerator).toBe(accelerator);
    });

    it.each(FOCUSES)("is enabled with focus %s as its rule says", (focus) => {
      const item = entry(template(mockCommands(), { focus }), id);
      // Enabled is Electron's default: `undefined` is enabled.
      expect(item?.enabled ?? true).toBe(enabledIn.includes(focus));
    });
  });

  it("offers #394's and #395's entries only once their handlers are given", () => {
    const items = template(withoutOpening());

    for (const id of [
      MENU_IDS.openFolder,
      MENU_IDS.openRecent,
      MENU_IDS.cloneRepository,
      MENU_IDS.initRepository
    ]) {
      expect(entry(items, id)).toBeUndefined();
    }
  });

  // A clone runs in a new tab of its own (#501): opening a repository, or
  // starting another clone, covers nothing of it.
  it.each([
    MENU_IDS.cloneRepository,
    MENU_IDS.openFolder,
    MENU_IDS.openRecent,
    MENU_IDS.initRepository
  ])("enables %s whatever is in front", (id) => {
    for (const focus of FOCUSES) {
      expect(
        entry(template(mockCommands(), { focus, recentRepos: ["/r"] }), id)?.enabled ?? true
      ).toBe(true);
    }
  });

  it("lists Open Recent's repositories, each by an id of its own, and opens the one clicked", () => {
    const commands = mockCommands();
    const recent = ["/work/a", "/work/b"];
    const items = template(commands, { focus: "welcome", recentRepos: recent });

    const submenu = entry(items, MENU_IDS.openRecent)?.submenu as MenuItemConstructorOptions[];
    expect(submenu.map((item) => [item.id, item.label])).toEqual([
      [openRecentId("/work/a"), "/work/a"],
      [openRecentId("/work/b"), "/work/b"]
    ]);
    click(entry(items, openRecentId("/work/b")));
    expect(commands.openRecent).toHaveBeenCalledWith("/work/b");
    // Nothing to open: there, but not offered.
    expect(entry(template(commands, { focus: "graph" }), MENU_IDS.openRecent)?.enabled).toBe(false);
  });

  it("keeps Electron's Edit menu, and spells the others out with ids of GING's", () => {
    const menus = (platform: NodeJS.Platform) =>
      template(withoutOpening(), { focus: "graph" }, platform).map((item) => item.id ?? item.role);

    expect(menus("win32")).toEqual([
      MENU_IDS.fileMenu,
      "editMenu",
      MENU_IDS.repositoryMenu,
      MENU_IDS.viewMenu,
      MENU_IDS.windowMenu,
      MENU_IDS.helpMenu
    ]);
    expect(menus("darwin")).toEqual([
      MENU_IDS.appMenu,
      MENU_IDS.fileMenu,
      "editMenu",
      MENU_IDS.repositoryMenu,
      MENU_IDS.viewMenu,
      MENU_IDS.windowMenu,
      MENU_IDS.helpMenu
    ]);
  });

  it("spells the Window menu out as Electron's role has it, with Next Tab and Previous Tab (ruling 598-1)", () => {
    const window = (platform: NodeJS.Platform) =>
      entry(template(withoutOpening(), { focus: "graph" }, platform), MENU_IDS.windowMenu);

    expect(window("win32")?.label).toBe("<desktop.menu.window>");
    expect(shape(window("win32")?.submenu as MenuItemConstructorOptions[])).toEqual([
      "minimize",
      "zoom",
      "separator",
      MENU_IDS.nextTab,
      MENU_IDS.previousTab,
      "separator",
      "close"
    ]);
    expect(shape(window("darwin")?.submenu as MenuItemConstructorOptions[])).toEqual([
      "minimize",
      "zoom",
      "separator",
      MENU_IDS.nextTab,
      MENU_IDS.previousTab,
      "separator",
      "front"
    ]);
    // The Window menu macOS knows as one, with its list of windows.
    expect(window("darwin")?.role).toBe("window");
    expect(window("win32")?.role).toBeUndefined();
  });

  describe("the keys a page hands on to switch Tabs (ruling 598-1)", () => {
    const key = (
      name: string,
      modifiers: Partial<Record<"control" | "meta" | "alt" | "shift", boolean>> = {}
    ) =>
      tabSwitchStep({
        type: "keyDown",
        key: name,
        control: false,
        meta: false,
        alt: false,
        shift: false,
        ...modifiers
      });

    it("are Ctrl+Tab and Ctrl+PageDown to the next Tab, Ctrl+Shift+Tab and Ctrl+PageUp to the previous", () => {
      expect(key("Tab", { control: true })).toBe(1);
      expect(key("PageDown", { control: true })).toBe(1);
      expect(key("Tab", { control: true, shift: true })).toBe(-1);
      expect(key("PageUp", { control: true })).toBe(-1);
    });

    it("are Control on macOS too: Command, Alt, or no Control at all is not them", () => {
      expect(key("Tab", { meta: true })).toBeNull();
      expect(key("Tab", { control: true, meta: true })).toBeNull();
      expect(key("PageDown", { control: true, alt: true })).toBeNull();
      expect(key("Tab")).toBeNull();
      expect(key("PageDown")).toBeNull();
      expect(key("PageDown", { control: true, shift: true })).toBeNull();
      expect(key("t", { control: true })).toBeNull();
    });

    it("switch on the key going down, not on its coming up", () => {
      expect(
        tabSwitchStep({
          type: "keyUp",
          key: "Tab",
          control: true,
          meta: false,
          alt: false,
          shift: false
        })
      ).toBeNull();
    });
  });

  it("puts Settings… and a Hide of GING's own in the macOS app menu, and Help where macOS looks for it", () => {
    const commands = mockCommands();
    const items = template(commands, { focus: "notice" }, "darwin");
    const appMenu = entry(items, MENU_IDS.appMenu)?.submenu as MenuItemConstructorOptions[];

    expect(shape(appMenu)).toEqual([
      "about",
      MENU_IDS.checkForUpdates,
      "separator",
      MENU_IDS.settings,
      MENU_IDS.installCli,
      "separator",
      "services",
      "separator",
      MENU_IDS.hide,
      "hideOthers",
      "unhide",
      "separator",
      "quit"
    ]);
    const hide = entry(items, MENU_IDS.hide);
    expect(hide?.label).toBe("<desktop.menu.hide>");
    // Not the `hide` role, whose Cmd+H is scrollToHead's.
    expect(hide?.accelerator).toBeUndefined();
    click(hide);
    expect(commands.hideApp).toHaveBeenCalledWith();
    expect(entry(items, MENU_IDS.helpMenu)?.role).toBe("help");
    expect(entry(template(commands), MENU_IDS.helpMenu)?.role).toBeUndefined();
    expect(entry(template(commands), MENU_IDS.appMenu)).toBeUndefined();
  });

  // #710's: the installers put the command on the PATH elsewhere.
  it("offers Install 'ging' Command in PATH on macOS only, whatever is in front", () => {
    for (const focus of FOCUSES) {
      const commands = mockCommands();
      const install = entry(template(commands, { focus }, "darwin"), MENU_IDS.installCli);
      expect(install?.label).toBe("<desktop.menu.installCli>");
      expect(install?.enabled).toBeUndefined();
      expect(install?.accelerator).toBeUndefined();
      click(install);
      expect(commands.installCliCommand).toHaveBeenCalledWith();
    }
    for (const platform of ["linux", "win32"] as const) {
      expect(
        entry(template(mockCommands(), { focus: "graph" }, platform), MENU_IDS.installCli)
      ).toBeUndefined();
    }
  });

  // #711's: the app updates itself on Windows and Linux, and tells of a new
  // version on macOS (ADR-0040).
  it("offers Check for Updates... in the Help menu on Windows and Linux, in the app menu on macOS", () => {
    for (const platform of ["win32", "linux"] as const) {
      for (const focus of FOCUSES) {
        const commands = mockCommands();
        const items = template(commands, { focus }, platform);
        const help = entry(items, MENU_IDS.helpMenu);
        expect(shape(help?.submenu as MenuItemConstructorOptions[])).toEqual([
          MENU_IDS.versionInfo,
          "separator",
          MENU_IDS.checkForUpdates
        ]);
        const check = entry(items, MENU_IDS.checkForUpdates);
        expect(check?.label).toBe("<desktop.menu.checkForUpdates>");
        expect(check?.enabled).toBeUndefined();
        expect(check?.accelerator).toBeUndefined();
        click(check);
        expect(commands.checkForUpdates).toHaveBeenCalledTimes(1);
        expect(commands.checkForUpdates).toHaveBeenCalledWith();
      }
    }
    for (const focus of FOCUSES) {
      const commands = mockCommands();
      const mac = template(commands, { focus }, "darwin");
      expect(shape(entry(mac, MENU_IDS.helpMenu)?.submenu as MenuItemConstructorOptions[])).toEqual(
        [MENU_IDS.versionInfo]
      );
      const appMenu = entry(mac, MENU_IDS.appMenu)?.submenu as MenuItemConstructorOptions[];
      expect(shape(appMenu).slice(0, 2)).toEqual(["about", MENU_IDS.checkForUpdates]);
      const check = entry(mac, MENU_IDS.checkForUpdates);
      expect(check?.label).toBe("<desktop.menu.checkForUpdates>");
      expect(check?.enabled).toBeUndefined();
      expect(check?.accelerator).toBeUndefined();
      click(check);
      expect(commands.checkForUpdates).toHaveBeenCalledWith();
    }
  });

  it("spells the View menu out without Reload, which would take the graph's refresh", () => {
    const view = (platform: NodeJS.Platform) =>
      shape(
        entry(template(withoutOpening(), { focus: "graph" }, platform), MENU_IDS.viewMenu)
          ?.submenu as MenuItemConstructorOptions[]
      );

    expect(view("win32")).toEqual([
      MENU_IDS.commandPalette,
      "separator",
      MENU_IDS.sideViews,
      "separator",
      "toggleDevTools",
      "separator",
      "resetZoom",
      "zoomIn",
      "zoomOut",
      "separator",
      "togglefullscreen"
    ]);
    expect(view("darwin")).toEqual([
      MENU_IDS.commandPalette,
      "separator",
      MENU_IDS.sideViews,
      "separator",
      "toggleDevTools",
      "separator",
      "resetZoom",
      "zoomIn",
      "zoomOut"
    ]);
  });

  it("checks Side Views while the side views' column is shown, which it is unless said otherwise", () => {
    const sideViews = (state: Partial<AppMenuState>) =>
      entry(template(mockCommands(), { focus: "graph", ...state }), MENU_IDS.sideViews);

    expect(sideViews({})).toMatchObject({ type: "checkbox", checked: true });
    expect(sideViews({ sideViewsShown: true })?.checked).toBe(true);
    expect(sideViews({ sideViewsShown: false })?.checked).toBe(false);
  });

  it.each(["win32", "linux", "darwin"] as const)(
    "takes none of the graph's default shortcuts on %s, its own accelerators or its roles'",
    (platform) => {
      const items = itemsOf(template(mockCommands(), { focus: "graph" }, platform));
      const accelerators = items.flatMap((item) =>
        (typeof item.accelerator === "string" ? [item.accelerator] : []).concat(
          item.role === undefined ? [] : roleAccelerators(item.role, platform)
        )
      );

      expect(accelerators.length).toBeGreaterThan(0);
      expect(accelerators.filter(takesGraphShortcut)).toEqual([]);
    }
  );

  it.each(["find", "refresh", "scrollToHead", "scrollToStash"] as const)(
    "leaves CmdOrCtrl+T to the graph while its %s shortcut is set to CTRL/CMD + T, New Tab still there (ruling 588-1)",
    (shortcut) => {
      const commands = mockCommands();
      const defaults = { find: "f", refresh: "r", scrollToHead: "h", scrollToStash: "s" };
      const item = entry(
        template(commands, { focus: "graph", graphShortcuts: { ...defaults, [shortcut]: "t" } }),
        MENU_IDS.newTab
      );

      expect(item?.accelerator).toBeUndefined();
      click(item);
      expect(commands.newTab).toHaveBeenCalledTimes(1);
      // Set to another key, or unassigned, the accelerator is New Tab's again.
      for (const key of ["g", null]) {
        const again = template(commands, {
          focus: "graph",
          graphShortcuts: { ...defaults, [shortcut]: key }
        });
        expect(entry(again, MENU_IDS.newTab)?.accelerator).toBe("CmdOrCtrl+T");
      }
    }
  );

  describe("the command palette's keys (ADR-0051)", () => {
    const defaults = { find: "f", refresh: "r", scrollToHead: "h", scrollToStash: "s" };
    it("are Shift with the platform's own modifier, besides the menu's accelerator", () => {
      const ctrlShift = press({ control: true, shift: true });
      const cmdShift = press({ meta: true, shift: true });
      for (const platform of ["win32", "linux"] as const) {
        expect(opensCommandPalette(ctrlShift, platform, defaults)).toBe(true);
        expect(opensCommandPalette(cmdShift, platform, defaults)).toBe(false);
      }
      expect(opensCommandPalette(cmdShift, "darwin", defaults)).toBe(true);
      expect(opensCommandPalette(ctrlShift, "darwin", defaults)).toBe(false);
    });

    it("are no other key, nor that one coming up", () => {
      const ctrlShift = press({ control: true, shift: true });
      expect(opensCommandPalette(press({ control: true }), "linux")).toBe(false);
      expect(opensCommandPalette({ ...ctrlShift, alt: true }, "linux")).toBe(false);
      expect(opensCommandPalette({ ...ctrlShift, key: "O" }, "linux")).toBe(false);
      expect(opensCommandPalette({ ...ctrlShift, type: "keyUp" }, "linux")).toBe(false);
    });

    it("are the graph's while one of its shortcuts is set to P, the entry still there", () => {
      const graphShortcuts = { ...defaults, find: "p" };
      const commands = mockCommands();
      const item = entry(
        template(commands, { focus: "graph", graphShortcuts }),
        MENU_IDS.commandPalette
      );

      expect(item?.accelerator).toBeUndefined();
      click(item);
      expect(commands.commandPalette).toHaveBeenCalledTimes(1);
      expect(
        opensCommandPalette(press({ control: true, shift: true }), "linux", graphShortcuts)
      ).toBe(false);
    });
  });

  it("doubles a label's & outside macOS, where a single one marks a mnemonic", () => {
    const amp = {
      t: (key: string) => (key === "desktop.menu.setGitUserDetails" ? "Name & Email" : key)
    };
    const label = (platform: NodeJS.Platform, id: string) =>
      entry(
        appMenuTemplate(amp, mockCommands(), platform, { focus: "graph", recentRepos: ["/R&D"] }),
        id
      )?.label;

    expect(label("win32", MENU_IDS.setGitUserDetails)).toBe("Name && Email");
    expect(label("linux", openRecentId("/R&D"))).toBe("/R&&D");
    expect(label("darwin", MENU_IDS.setGitUserDetails)).toBe("Name & Email");
    expect(label("darwin", openRecentId("/R&D"))).toBe("/R&D");
  });

  it("spells the File menu out as Electron's role has it, GING's entries above Close or Quit", () => {
    const file = (commands: AppMenuCommands, platform: NodeJS.Platform) =>
      entry(template(commands, { focus: "graph" }, platform), MENU_IDS.fileMenu)
        ?.submenu as MenuItemConstructorOptions[];

    // New Tab first, as a browser's File menu has it (#502).
    expect(shape(file(withoutOpening(), "win32"))).toEqual([
      MENU_IDS.newTab,
      "separator",
      MENU_IDS.settings,
      "separator",
      "quit"
    ]);
    expect(shape(file(mockCommands(), "win32"))).toEqual([
      MENU_IDS.newTab,
      "separator",
      MENU_IDS.openFolder,
      MENU_IDS.openRecent,
      MENU_IDS.cloneRepository,
      MENU_IDS.initRepository,
      "separator",
      MENU_IDS.settings,
      "separator",
      "quit"
    ]);
    // Settings… is in the app menu there.
    expect(shape(file(withoutOpening(), "darwin"))).toEqual([
      MENU_IDS.newTab,
      "separator",
      "close"
    ]);
    expect(shape(file(mockCommands(), "darwin"))).toEqual([
      MENU_IDS.newTab,
      "separator",
      MENU_IDS.openFolder,
      MENU_IDS.openRecent,
      MENU_IDS.cloneRepository,
      MENU_IDS.initRepository,
      "separator",
      "close"
    ]);
  });

  it("gives every entry of its own an id no other entry has", () => {
    const seen = new Set<string>();
    for (const platform of ["linux", "darwin"] as const) {
      const items = itemsOf(
        template(mockCommands(), { focus: "graph", recentRepos: ["/r"] }, platform)
      );
      // GING's own: a label of its, with or without a role (macOS's Help).
      const ours = items.filter((item) => item.label !== undefined);
      const ids = ours.map((item) => item.id);

      expect(ids.every((id) => id !== undefined)).toBe(true);
      expect(new Set(ids).size).toBe(ids.length);
      ids.forEach((id) => seen.add(id!));
    }
    expect([...seen]).toEqual(expect.arrayContaining(Object.values(MENU_IDS)));
  });

  it("takes its focus from the focused Tab: its graph, its notice, or a new tab's Welcome page", () => {
    expect(menuFocus({ graph: true })).toBe("graph");
    expect(menuFocus({ graph: false })).toBe("notice");
    expect(menuFocus(null)).toBe("welcome");
  });
});
