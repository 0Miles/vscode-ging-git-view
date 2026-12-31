/* The desktop host's application menu, as data: what Electron builds with
 * `Menu.buildFromTemplate`, kept apart from Electron so vitest can read it —
 * labels, ids, accelerators and when each entry is enabled (ADR-0032). It is
 * the desktop host's entry to core's command services (#396), and the command
 * palette lists its entries (commandPalette.ts, ADR-0051). Their questions
 * come up in the host prompt overlay (#390): on the focused Tab's page — a new
 * tab's Welcome page among them (#501). */

import type { Input, MenuItemConstructorOptions } from "electron";

import type { L10n } from "@ging/core/host/ports";
import type { KeybindingConfig } from "@ging/shared/types";

/** The menu's own entries, by a stable id: the E2E finds an entry by it
 *  (`Menu.getApplicationMenu().getMenuItemById`). Every entry of GING's own
 *  has one; Electron's role menus and the separators have none. */
export const MENU_IDS = {
  /** macOS only: the app menu, Settings…, Install 'ging' Command in PATH
   *  (#710) and Hide in it. Check for Updates... is in it too on macOS. */
  appMenu: "ging.appMenu",
  installCli: "ging.installCli",
  hide: "ging.hide",
  fileMenu: "ging.fileMenu",
  /** #502's: the tab strip's + button. */
  newTab: "ging.newTab",
  /** #394's three: offered once their handlers are (`AppMenuCommands`). */
  openFolder: "ging.openFolder",
  openRecent: "ging.openRecent",
  /** #395's: offered once its handler is. */
  cloneRepository: "ging.cloneRepository",
  initRepository: "ging.initRepository",
  settings: "ging.settings",
  repositoryMenu: "ging.repositoryMenu",
  fetch: "ging.fetch",
  fetchRemote: "ging.fetchRemote",
  manageRemotes: "ging.manageRemotes",
  toggleRemoteVisibility: "ging.toggleRemoteVisibility",
  managePullRequestProviders: "ging.managePullRequestProviders",
  viewReflog: "ging.viewReflog",
  showStatistics: "ging.showStatistics",
  /** #408's: a file picked, its history shown. */
  fileHistory: "ging.fileHistory",
  /** #409's: a file picked, the working tree's copy shown blamed. */
  blameFile: "ging.blameFile",
  setGitUserDetails: "ging.setGitUserDetails",
  openTerminal: "ging.openTerminal",
  viewMenu: "ging.viewMenu",
  /** ADR-0051's: every other entry here, found by typing. */
  commandPalette: "ging.commandPalette",
  /** #459's: shows or hides every Tab's side views' column. */
  sideViews: "ging.sideViews",
  windowMenu: "ging.windowMenu",
  /** Ruling 598-1's: the Tab after the focused one, or before it (#626). */
  nextTab: "ging.nextTab",
  previousTab: "ging.previousTab",
  helpMenu: "ging.helpMenu",
  versionInfo: "ging.versionInfo",
  /** #711's: in the Help menu on Windows and Linux, where the app updates
   *  itself, and in the app menu on macOS, where it tells of a new version
   *  (ADR-0040). */
  checkForUpdates: "ging.checkForUpdates"
} as const;

/** The id of Open Recent's entry for `repo`: stable for as long as the
 *  repository is on the list, wherever on it it is. */
export function openRecentId(repo: string): string {
  return `${MENU_IDS.openRecent}:${repo}`;
}

/** `text` as a menu entry's label on `platform`: outside macOS, `&` marks the
 *  next letter as the entry's mnemonic and is not shown, so a `&` meant as one
 *  is doubled. */
export function menuLabel(text: string, platform: NodeJS.Platform): string {
  return platform === "darwin" ? text : text.replaceAll("&", "&&");
}

/**
 * What the entries do. None is handed the window the click came from — a
 * click from `MenuItem.click()` hands none — so each finds its target when it
 * runs: the focused Tab's graph, or a new tab's Welcome page where it may ask
 * without one (main.ts).
 */
export type AppMenuCommands = {
  /** Open the settings in their Tab, or bring it forward (#397). */
  openSettings(): void;
  /** A new tab, focused: the tab strip's + button (#502). */
  newTab(): void;
  /** Focus the Tab after the focused one in the strip, or before it, round
   *  from one end to the other (ruling 598-1, #626). */
  nextTab(): void;
  previousTab(): void;
  // The focused Tab's graph: core's command services on its repository.
  fetch(): void;
  fetchRemote(): void;
  manageRemotes(): void;
  toggleRemoteVisibility(): void;
  viewReflog(): void;
  showStatistics(): void;
  /** A file of the repository picked, its history shown (#408). */
  fileHistory(): void;
  /** A file of the repository picked, shown blamed (#409). */
  blameFile(): void;
  /** The system's terminal, in the repository (`Opener.openTerminal`). */
  openTerminal(): void;
  // The app's: asked on the focused Tab's page, a new tab's included.
  setGitUserDetails(): void;
  managePullRequestProviders(): void;
  /** Answered in a system dialog, so on any page or none. */
  versionInfo(): void;
  /** The command palette, on the focused Tab's page whatever it shows. */
  commandPalette(): void;
  /** Show or hide the side views' column in every Tab (#459): the app's. */
  toggleSideViews(): void;
  /** macOS: hide the app (Electron's `hide` role, without its Cmd+H). */
  hideApp(): void;
  /** macOS: put the `ging` command on the PATH (#710), saying how it went.
   *  The installers do it on the other platforms. */
  installCliCommand(): void;
  /** Look for a new version now, saying what was found (#711, updates.ts):
   *  on macOS, telling of one to download. */
  checkForUpdates(): void;
  // #394's: each entry is in the menu once its handler is given here.
  openFolder?(): void;
  /** Open `repo`, one of `AppMenuState.recentRepos`. */
  openRecent?(repo: string): void;
  initRepository?(): void;
  /** #395's: in the menu once its handler is given here. */
  cloneRepository?(): void;
};

/** What the window shows in front, as far as the menu depends on it: the
 *  focused Tab's graph; a Tab with a notice in place of one, which has no
 *  instance to run a command and no listener to ask on; or a new tab's
 *  Welcome page (#501). */
export type MenuFocus = "graph" | "notice" | "welcome";

/** What the entries depend on. The main process builds the menu anew
 *  whenever it changes. */
export type AppMenuState = {
  focus: MenuFocus;
  /** Open Recent's entries, most recent first (#394). */
  recentRepos?: readonly string[];
  /** The side views' column is shown (#459); it is unless said otherwise. */
  sideViewsShown?: boolean;
  /** The keys the graph's shortcuts are set to now (`HostConfig.keybindings`):
   *  one the user set to CTRL/CMD + T keeps the key from New Tab (ruling
   *  588-1), and one set to CTRL/CMD + P from the command palette. Their
   *  defaults, unless said otherwise. */
  graphShortcuts?: KeybindingConfig;
};

/** `focus` for a focused Tab that shows a graph or not, or — `null` — for a
 *  new tab, which shows the Welcome page (#501). */
export function menuFocus(focused: { graph: boolean } | null): MenuFocus {
  if (focused === null) return "welcome";
  return focused.graph ? "graph" : "notice";
}

/** The graph's own keyboard shortcuts, as each defaults (`shortcuts.*`):
 *  `CmdOrCtrl` with one of these letters, Shift or not. No accelerator of the
 *  menu's may take one — an accelerator is the menu's before the page sees
 *  the key — and appMenu.test.ts holds the menu to it. */
export const GRAPH_SHORTCUT_KEYS = ["F", "R", "H", "S"] as const;

/**
 * Which way a key a page is handed switches Tabs (ruling 598-1, #626): the
 * next (1) on Ctrl+Tab or Ctrl+PageDown, the previous (-1) on Ctrl+Shift+Tab
 * or Ctrl+PageUp — Control on macOS too, not Command — and `null` for any
 * other key. Read in every Tab's page's and the strip's `before-input-event`
 * (main.ts), before the page sees the key: Ctrl+Tab is no accelerator of the
 * menu's, and the graph takes PageUp and PageDown for itself, Ctrl or not, so
 * the menu's Ctrl+PageDown and Ctrl+PageUp would not reach the menu from it.
 */
export function tabSwitchStep(
  input: Pick<Input, "type" | "key" | "control" | "meta" | "alt" | "shift">
): 1 | -1 | null {
  if (input.type !== "keyDown" || !input.control || input.meta || input.alt) return null;
  if (input.key === "Tab") return input.shift ? -1 : 1;
  if (input.shift) return null;
  if (input.key === "PageDown") return 1;
  if (input.key === "PageUp") return -1;
  return null;
}

/** Whether the user set one of the graph's shortcuts to CTRL/CMD + `letter`:
 *  the key is the page's then, and no accelerator of the menu's — which would
 *  take it before the page sees it (ruling 588-1). */
const graphHasKey = (shortcuts: KeybindingConfig | undefined, letter: string): boolean =>
  Object.values(shortcuts ?? {}).includes(letter);

/**
 * Whether a key a page is handed opens the command palette: Ctrl+Shift+P, or
 * Cmd+Shift+P on macOS, VS Code's other key for it. Read where `tabSwitchStep`
 * is, since a menu entry has one accelerator and this one's is CmdOrCtrl+P.
 * The graph reads its shortcuts with Shift or without, so one set to P keeps
 * this key too.
 */
export function opensCommandPalette(
  input: Pick<Input, "type" | "key" | "control" | "meta" | "alt" | "shift">,
  platform: NodeJS.Platform,
  graphShortcuts?: KeybindingConfig
): boolean {
  const mac = platform === "darwin";
  return (
    input.type === "keyDown" &&
    input.key.toLowerCase() === "p" &&
    input.shift &&
    !input.alt &&
    input.meta === mac &&
    input.control === !mac &&
    !graphHasKey(graphShortcuts, "p")
  );
}

/**
 * The menu for `platform` in `state`: GING's menus, and beside them Electron's
 * Edit menu — the one a window without a menu of its own would have had. The
 * macOS app menu and the View menu are Electron's roles spelled out, each
 * without what took a graph shortcut: Hide's Cmd+H (scrollToHead's Cmd+H),
 * Reload and Force Reload (refresh's CmdOrCtrl+R), and on macOS Toggle Full
 * Screen's Control+Command+F (Find's). So is the Window menu, with Next Tab
 * and Previous Tab in it (ruling 598-1). Which entry is enabled is said here,
 * never changed on a built menu:
 *
 * - The Repository menu's graph entries only while a graph is in front: they
 *   run on its repository.
 * - Set Git User Details and Manage Pull Request Providers ask, and need a
 *   page that listens: a graph's or the Welcome page's, not a notice's.
 * - Next Tab and Previous Tab always, on Ctrl+PageDown and Ctrl+PageUp —
 *   Control on macOS too. Their other keys, Ctrl+Tab and Ctrl+Shift+Tab, are
 *   the pages' to hand on (`tabSwitchStep`).
 * - Settings… and Version Information always, and New Tab (#502), the
 *   strip's + button. New Tab is on CmdOrCtrl+T unless the user set one of
 *   the graph's shortcuts to it (`graphShortcuts`): the key is the page's
 *   then, and New Tab is still the + button and this entry (ruling 588-1).
 * - Command Palette… always (ADR-0051): every Tab's page listens for it. On
 *   CmdOrCtrl+P by New Tab's rule for its key.
 * - Clone Repository… and #394's entries always, whatever is in front: a
 *   clone runs in a new tab of its own (#501), its progress and credential
 *   prompts there, and opening a repository covers nothing of it. Open
 *   Recent only with a repository to list.
 *
 * Settings… is in the app menu on macOS, as the platform has it, and in the
 * File menu elsewhere. So is Install 'ging' Command in PATH (#710), on macOS
 * only: elsewhere the installer puts the command there. Check for Updates...
 * (#711, ADR-0040) is in the Help menu on Windows and Linux, and in the app
 * menu on macOS under About, as the platform has it; always offered, whether
 * this copy updates itself, tells of a new version or neither, which the
 * command says.
 */
export function appMenuTemplate(
  l10n: L10n,
  commands: AppMenuCommands,
  platform: NodeJS.Platform,
  { focus, recentRepos = [], sideViewsShown = true, graphShortcuts }: AppMenuState
): MenuItemConstructorOptions[] {
  const mac = platform === "darwin";
  const hasGraph = focus === "graph";
  const canAsk = focus !== "notice";
  const label = (text: string) => menuLabel(text, platform);
  const item = (
    id: string,
    labelKey: string,
    click: () => void,
    extra: MenuItemConstructorOptions = {}
  ): MenuItemConstructorOptions => ({
    id,
    label: label(l10n.t(labelKey)),
    click: () => click(),
    ...extra
  });
  const onGraph = (id: string, labelKey: string, click: () => void) =>
    item(id, labelKey, click, { enabled: hasGraph });
  const separator = { type: "separator" } as const;
  const settings = item(MENU_IDS.settings, "desktop.menu.settings", commands.openSettings, {
    accelerator: "CmdOrCtrl+,"
  });
  const checkForUpdates = item(
    MENU_IDS.checkForUpdates,
    "desktop.menu.checkForUpdates",
    commands.checkForUpdates
  );

  const { openFolder, openRecent, initRepository, cloneRepository } = commands;
  const opening: MenuItemConstructorOptions[] = [
    ...(openFolder
      ? [
          item(MENU_IDS.openFolder, "desktop.menu.openFolder", openFolder, {
            accelerator: "CmdOrCtrl+O"
          })
        ]
      : []),
    ...(openRecent
      ? [
          {
            id: MENU_IDS.openRecent,
            label: label(l10n.t("desktop.menu.openRecent")),
            enabled: recentRepos.length > 0,
            submenu: recentRepos.map((repo) => ({
              id: openRecentId(repo),
              label: label(repo),
              click: () => openRecent(repo)
            }))
          }
        ]
      : []),
    ...(cloneRepository
      ? [item(MENU_IDS.cloneRepository, "desktop.menu.cloneRepository", cloneRepository)]
      : []),
    ...(initRepository
      ? [item(MENU_IDS.initRepository, "desktop.menu.initRepository", initRepository)]
      : [])
  ];
  // A separator between each group there is. New Tab first, as a browser's
  // File menu has it (#502).
  const fileGroups: MenuItemConstructorOptions[][] = [
    [
      item(
        MENU_IDS.newTab,
        "desktop.menu.newTab",
        commands.newTab,
        graphHasKey(graphShortcuts, "t") ? {} : { accelerator: "CmdOrCtrl+T" }
      )
    ],
    opening,
    mac ? [] : [settings],
    // Electron's `fileMenu` role: Close Window on macOS, Quit elsewhere.
    [{ role: mac ? ("close" as const) : ("quit" as const) }]
  ].filter((group) => group.length > 0);

  return [
    // Electron's `appMenu` role, with Settings… and a Hide that leaves Cmd+H
    // to the graph.
    ...(mac
      ? [
          {
            id: MENU_IDS.appMenu,
            label: "GING",
            submenu: [
              { role: "about" },
              checkForUpdates,
              separator,
              settings,
              item(MENU_IDS.installCli, "desktop.menu.installCli", commands.installCliCommand),
              separator,
              { role: "services" },
              separator,
              item(MENU_IDS.hide, "desktop.menu.hide", commands.hideApp),
              { role: "hideOthers" },
              { role: "unhide" },
              separator,
              { role: "quit" }
            ]
          } satisfies MenuItemConstructorOptions
        ]
      : []),
    {
      id: MENU_IDS.fileMenu,
      label: label(l10n.t("desktop.menu.file")),
      submenu: fileGroups.flatMap((group, i) =>
        i === 0 ? group : [separator as MenuItemConstructorOptions].concat(group)
      )
    },
    { role: "editMenu" },
    {
      id: MENU_IDS.repositoryMenu,
      label: label(l10n.t("desktop.menu.repository")),
      submenu: [
        onGraph(MENU_IDS.fetch, "desktop.menu.fetch", commands.fetch),
        onGraph(MENU_IDS.fetchRemote, "desktop.menu.fetchRemote", commands.fetchRemote),
        separator,
        onGraph(MENU_IDS.manageRemotes, "desktop.menu.manageRemotes", commands.manageRemotes),
        onGraph(
          MENU_IDS.toggleRemoteVisibility,
          "desktop.menu.toggleRemoteVisibility",
          commands.toggleRemoteVisibility
        ),
        item(
          MENU_IDS.managePullRequestProviders,
          "desktop.menu.managePullRequestProviders",
          commands.managePullRequestProviders,
          { enabled: canAsk }
        ),
        separator,
        onGraph(MENU_IDS.viewReflog, "desktop.menu.viewReflog", commands.viewReflog),
        onGraph(MENU_IDS.showStatistics, "desktop.menu.showStatistics", commands.showStatistics),
        onGraph(MENU_IDS.fileHistory, "desktop.menu.fileHistory", commands.fileHistory),
        onGraph(MENU_IDS.blameFile, "desktop.menu.blameFile", commands.blameFile),
        separator,
        item(
          MENU_IDS.setGitUserDetails,
          "desktop.menu.setGitUserDetails",
          commands.setGitUserDetails,
          { enabled: canAsk }
        ),
        onGraph(MENU_IDS.openTerminal, "desktop.menu.openTerminal", commands.openTerminal)
      ]
    },
    // Electron's `viewMenu` role without Reload and Force Reload: the graph's
    // own refresh is CmdOrCtrl+R, and reloading a page is not refreshing it.
    {
      id: MENU_IDS.viewMenu,
      label: label(l10n.t("desktop.menu.view")),
      submenu: [
        // First, as in VS Code's View menu.
        item(
          MENU_IDS.commandPalette,
          "desktop.menu.commandPalette",
          commands.commandPalette,
          graphHasKey(graphShortcuts, "p") ? {} : { accelerator: "CmdOrCtrl+P" }
        ),
        separator,
        // The side views' column in every Tab (#459): the app's, as the
        // layout it remembers is. Always offered — with no Tab, the Tab
        // opened next follows it. No accelerator: a key of its own would be
        // one fewer for the graph.
        item(MENU_IDS.sideViews, "desktop.menu.sideViews", commands.toggleSideViews, {
          type: "checkbox",
          checked: sideViewsShown
        }),
        separator,
        { role: "toggleDevTools" },
        separator,
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        // Not on macOS, whose Control+Command+F is the graph's Find too (the
        // graph reads Control as well as Command): macOS puts its own Enter
        // Full Screen in the menus.
        ...(mac ? [] : [separator, { role: "togglefullscreen" } as const])
      ]
    },
    // Electron's `windowMenu` role spelled out, Next Tab and Previous Tab
    // added (ruling 598-1): an item has one accelerator, so the menu's are
    // Ctrl+PageDown and Ctrl+PageUp.
    {
      id: MENU_IDS.windowMenu,
      label: label(l10n.t("desktop.menu.window")),
      // The Window menu macOS knows as one, with its list of windows.
      ...(mac && { role: "window" as const }),
      submenu: [
        { role: "minimize" },
        { role: "zoom" },
        separator,
        item(MENU_IDS.nextTab, "desktop.menu.nextTab", commands.nextTab, {
          accelerator: "Ctrl+PageDown"
        }),
        item(MENU_IDS.previousTab, "desktop.menu.previousTab", commands.previousTab, {
          accelerator: "Ctrl+PageUp"
        }),
        separator,
        mac ? { role: "front" } : { role: "close" }
      ]
    },
    {
      id: MENU_IDS.helpMenu,
      label: label(l10n.t("desktop.menu.help")),
      // The Help menu macOS knows as one, with its search field.
      ...(mac && { role: "help" as const }),
      submenu: [
        item(MENU_IDS.versionInfo, "desktop.menu.versionInfo", commands.versionInfo),
        ...(mac ? [] : [separator, checkForUpdates])
      ]
    }
  ];
}
