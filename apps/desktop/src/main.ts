/* The desktop host's main process (#291): one window, themed after the system,
 * and a single instance that takes the command lines of later launches (#386).
 * The window's own page is the tab strip (#393). Each Tab is a view of its own
 * laid out below the strip, showing a graph on one of its repository's
 * worktrees (#506) through one webview instance with a dispatch of its own
 * over the services instances share (#388) — or, a new tab, the Welcome page
 * and what it runs of its own: its prompts, Open Folder, Initialize
 * Repository, the recent list, the recent changes (#763), and the clone it
 * started (#501). The window always has a Tab: a new tab where there would be
 * none. */

import childProcess from "node:child_process";
import path from "node:path";
import { pathToFileURL } from "node:url";

import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  nativeTheme,
  net,
  protocol,
  shell,
  Tray,
  type WebContents,
  webContents,
  WebContentsView
} from "electron";

import { getNonce } from "@ging/core/backend/utils/nonce";
import { createRepoCloneCommand } from "@ging/core/extension/repoCloneCommand";
import { createRepoGitClients } from "@ging/core/extension/repoGitClients";
import { createRepoInitCommand } from "@ging/core/extension/repoInitCommand";
import {
  identifyRepository,
  loadWorktreeActivity,
  loadWorktrees,
  storedWorktreeUnusable,
  worktreeUnusableIn
} from "@ging/core/extension/repoWorktrees";
import type { WebviewChannel } from "@ging/core/extension/webviewBridge";
import { createWorktreeRemoval } from "@ging/core/extension/worktreeRemoval";
import type { ExtensionState } from "@ging/core/extensionState";
import type { HostLogger, L10n } from "@ging/core/host/ports";
import { EDITOR_ASSETS } from "@ging/desktop/editorAssets";
import { createDesktopClipboard } from "@ging/desktop/ports/clipboard";
import { createDesktopL10n } from "@ging/desktop/ports/l10n";
import { createDesktopLogger } from "@ging/desktop/ports/logger";
import { type OsShell, openWebUrl } from "@ging/desktop/ports/opener";
import {
  createDesktopPrompts,
  type DesktopPrompts,
  type NativeDialogs,
  pickOne
} from "@ging/desktop/ports/prompts";
import type { RequestMessage } from "@ging/shared/types";
import type { ViewerMessage } from "@ging/webview/desktop/diff/protocol";
import {
  type HostPromptMessage,
  type HostPromptReply,
  isHostPromptReply
} from "@ging/webview/desktop/hostPrompt";
import {
  isSideViewRequest,
  isSideViewUiReport,
  type SideViewMessage,
  type SideViewRequest,
  type SideViewUi,
  type SideViewUiReport
} from "@ging/webview/desktop/sideViews/protocol";
import {
  isWelcomeRequest,
  type RecentChangeEntry,
  type WelcomeContent,
  type WelcomeRequest,
  type WelcomeStateMessage
} from "@ging/webview/desktop/welcome/protocol";
import {
  isWindowRequest,
  TAB_STRIP_HEIGHT,
  type WindowStateMessage
} from "@ging/webview/desktop/window/protocol";
import { getWebviewLocalizedStrings } from "@ging/webview/webviewL10n";

import { type AppCommands, createAppCommands } from "./appCommands";
import {
  type AppMenuCommands,
  appMenuTemplate,
  menuFocus,
  opensCommandPalette,
  tabSwitchStep
} from "./appMenu";
import { CHANNELS } from "./channels";
import {
  CLI_NAME,
  CLI_TARGET_DIR,
  cliInstallMessage,
  installCliCommand,
  osascriptElevate
} from "./cliInstall";
import { cliLaunchArgs, startDetached } from "./cliShim";
import { paletteCommands, runCommandPalette } from "./commandPalette";
import {
  activateIfLost,
  menuBarIconShown,
  readDockHidden,
  setDockHidden,
  writeDockHidden
} from "./dockHiding";
import { createGraphInstance, type GraphInstance, type InstanceCommands } from "./graphInstance";
import { desktopHelperLaunch, runHelper, startMainProcess } from "./helperMode";
import { handleLaterLaunches, tabTook } from "./laterLaunches";
import {
  type LaunchCommandLine,
  type LaunchRequest,
  type LaunchRuntime,
  parseForwardedLaunch,
  parseLaunchArgs
} from "./launchArgs";
import { latestMacRelease, type ReleaseProbe } from "./macRelease";
import { closeAction, createMainWindowHiding, type MainWindowHiding } from "./mainWindowHiding";
import {
  createMenuBarIcon,
  type MenuBarIcon,
  type MenuBarTray,
  readMenuBarIconOn,
  writeMenuBarIconOn
} from "./menuBarIcon";
import { buildDesktopPage, type Notice, PAGE_ASSETS, type PageContent } from "./page";
import { keepPageInPlace } from "./pageGuard";
import { createRecentChanges, openIfListed, type RecentChanges } from "./recentChanges";
import {
  createRecentRepos,
  forgetUnlessHeld,
  type RecentRepos,
  recentIdentity
} from "./recentRepos";
import { createRepoCloning, type RepoCloning } from "./repoCloning";
import {
  type AskedRepoOpen,
  createRepoOpening,
  pickFolders,
  type RepoOpening
} from "./repoOpening";
import { reposInSubfolders, type RepoToOpen, repoToOpen } from "./repoToOpen";
import {
  createScanDirectories,
  isReadableDirectory,
  type ScanDirectories,
  searchScanDirectory
} from "./scanDirectories";
import { createScanDirWatch, type ScanDirWatch } from "./scanDirWatch";
import { DESKTOP_SETTINGS_SCHEMA } from "./settings/schema";
import {
  buildSettingsPageState,
  createSettingsPageHandler,
  schemaLocale
} from "./settings/settingsPage";
import { createSettingsTab, type SettingsTabHost } from "./settingsTab";
import { tellOfSettingWrites } from "./settingWrites";
import { createSharedServices, desktopGitPath, type SharedServices } from "./sharedServices";
import {
  createSourceUpdater,
  installedCopy,
  installScript,
  readSourceBuild,
  type ScriptResult,
  scriptEnv,
  type SourceUpdater
} from "./sourceUpdate";
import { createStatisticsWindow, type StatisticsWindow } from "./statisticsWindow";
import { tabMenuTemplate } from "./tabMenu";
import { createTabsShowing } from "./tabsShowing";
import { createTabTitles } from "./tabTitles";
import {
  type AskedOpen,
  createTabTooltips,
  createTabWindow,
  isNewTab,
  isRefusal,
  isRepoTab,
  layoutTabViews,
  leaveQuestion,
  type TabPageLike,
  tabStripEntries,
  type TabWindow,
  type WorktreeRefusal
} from "./tabWindow";
import { launchTerminal, terminalLaunches } from "./terminal";
import { type Theme, themeFor } from "./theme";
import { readThemeChoice, writeThemeChoice } from "./themeChoice";
import { createUpdateController, type UpdateController, updateKind } from "./updates";
import { createWorktreeCleanupTab, type WorktreeCleanupTab } from "./worktreeCleanupTab";
import { refusedMessage } from "./worktreeRefused";
import { createWorktreeRemover } from "./worktreeRemoval";

/**
 * The page and its files are served from `ging://app/`, not `file://`: a
 * standard, secure scheme gives the page a real origin of its own — the
 * webview's storage needs one, and its content security policy can say 'self'
 * — while the main process decides exactly which files are reachable
 * (ADR-0031's 補記 of 2026-11-13).
 */
/** How long quitting waits for the gits the Tabs' disposal stopped (#450):
 *  past it the app goes anyway — a kill is best-effort (ADR-0028). */
const QUIT_WAITS_FOR_GIT_MS = 5_000;

const SCHEME = "ging";
const HOST = "app";
const PAGE_URL = `${SCHEME}://${HOST}/`;
/** The Statistics page's path (#396), in a window of its own. */
const STATISTICS_PATH = "/statistics";
/** A Tab's page's path, the Tab's id in `TAB_ID_PARAM` (#393). */
const TAB_PATH = "/tab";
const TAB_ID_PARAM = "id";
/** The files in out/, next to this bundle, that `ging://app/<file>` serves:
 *  the page's assets and its script's source map, and the editor's that a
 *  page loads for its diff viewer (#404; built without source maps). Nothing
 *  else is served. */
const SERVED_FILES = new Set<string>([
  ...Object.values(PAGE_ASSETS),
  `${PAGE_ASSETS.script}.map`,
  ...Object.values(EDITOR_ASSETS)
]);

/** Every page's: the preload, and nothing of Node's in the page. */
const WEB_PREFERENCES = {
  preload: path.join(__dirname, "preload.js"),
  contextIsolation: true,
  sandbox: true,
  nodeIntegration: false
};

function currentTheme(): Theme {
  return themeFor(nativeTheme.shouldUseDarkColors ? "dark" : "light", process.platform);
}

/** What a Tab's page may post on the webview's channel. */
type PageMessage =
  | RequestMessage
  | HostPromptReply
  | SideViewRequest
  | SideViewUiReport
  | WelcomeRequest;

/** A new tab's own (#501): what its Welcome page says, and what it runs. */
type WelcomeTab = {
  /** Say on it why a launch opened nothing. */
  setNotice(notice: Notice): void;
  /** Show it anew: the recent list, or a name in it, changed. */
  refresh(): void;
  /** Clone Repository, asked and shown in it. */
  cloning: RepoCloning;
  /** Open Folder, Initialize Repository and the recent list's entries, the
   *  repository opened in its place. */
  opening: RepoOpening;
};

/** What a Tab's view shows: a graph, a notice in its place, a new tab's
 *  Welcome page (`WelcomePage`, #501), or the settings (#397). Its page is built anew at each load of
 *  the view. */
type TabPage = TabPageLike & {
  page: () => PageContent;
  /** The webview instance answering it, when it is a graph. */
  instance: GraphInstance | null;
  /** Its prompts, asked in its page: a graph's instance's, a new tab's own. A
   *  notice's and the settings' show the command palette alone (ADR-0051). */
  prompts: DesktopPrompts;
  /** The menu's commands that need no graph, as they run here: asked in its
   *  page. None on a notice or the settings, which have no graph nor a new
   *  tab's Welcome page to ask over. */
  commands: AppCommands | null;
  /** Hand it a message its page posted. */
  deliver: (message: PageMessage) => void;
  /** Its page started loading, the first time or again (a reload): until it
   *  says it listens, nothing is sent into it. */
  pageLoading: () => void;
  /** A prompt of its is waiting for an answer. */
  asking: boolean;
};

/** A new tab's page (#501): the Welcome page, with what it runs of its own.
 *  Only a new tab has one (`isNewTab`). */
type WelcomePage = TabPage & { instance: null; welcome: WelcomeTab };

/** Report what a launch asked for, and what it asked to open, if anything. */
function logLaunch(request: LaunchRequest, logger: HostLogger): void {
  if (request.ignored.length > 0) {
    logger.log(`launch: ignored arguments ${JSON.stringify(request.ignored)}`);
  }
  if (request.repo !== null) logger.log(`launch: repository ${request.repo}`);
}

/** Electron's message box attached to no window: for what is said once the
 *  window has gone (#528), looked up when called as `dialogsFor`'s are. */
const windowlessDialogs: Pick<NativeDialogs, "showMessageBox"> = {
  showMessageBox: (options) => dialog.showMessageBox(options)
};

/** What the system opens things with, each looked up when called — Electron's
 *  `shell` and Node's `spawn` — so the E2E can stand in for them and start no
 *  program, browser or terminal (ADR-0032). */
const systemOs: OsShell = {
  openPath: (file) => shell.openPath(file),
  showItemInFolder: (file) => shell.showItemInFolder(file),
  openExternal: (url) => shell.openExternal(url),
  openTerminal: (cwd, title) =>
    launchTerminal(
      (command, args, options) => childProcess.spawn(command, args, options),
      terminalLaunches(process.platform, process.env, cwd, title)
    )
};

/** GING's icon in the macOS menu bar (#753), the image esbuild.js puts beside
 *  this bundle. */
function makeMenuBarTray(): MenuBarTray {
  const tray = new Tray(path.join(__dirname, "menuBarTemplate.png"));
  tray.setToolTip("GING");
  // Every click its own: two quick ones are no double click.
  tray.setIgnoreDoubleClickEvents(true);
  return {
    onClick: (listener) => {
      tray.on("click", listener);
      tray.on("right-click", listener);
    },
    // Not `setContextMenu`, whose menu would be made before it is asked for.
    popUp: (template) => tray.popUpContextMenu(Menu.buildFromTemplate(template)),
    destroy: () => tray.destroy()
  };
}

/** The version the user said Skip This Version to (ADR-0040), in the global
 *  tier of `HostStorage`: the desktop host's own key, beside core's. */
const SKIPPED_UPDATE_KEY = "desktopSkippedUpdate";

/** The network the mac app's look at the latest release goes on
 *  (macRelease.ts): Electron's `net`, through the system's proxy. `net.fetch`
 *  neither says where a redirect went nor stops at one, so the redirect is
 *  read off a `net.request` that does not follow it. */
const releaseProbe: ReleaseProbe = {
  redirectOf: (url) =>
    new Promise((resolve, reject) => {
      const request = net.request({ url, method: "HEAD", redirect: "manual" });
      request.on("redirect", (_status, _method, location) => {
        resolve(location);
        request.abort();
      });
      // HEAD: no body to read.
      request.on("response", () => resolve(null));
      request.on("error", reject);
      request.end();
    }),
  exists: async (url) => (await net.fetch(url, { method: "HEAD" })).ok
};

/** Serve the app: `pageFor` builds the page a URL of it asks for — a page of
 *  the desktop entry, or a whole document of its own — or answers null for a
 *  URL that is no page. */
function serveApp(pageFor: (url: URL) => PageContent | { document: string } | null): void {
  protocol.handle(SCHEME, (request) => {
    const url = new URL(request.url);
    if (url.host !== HOST) return new Response(null, { status: 404 });
    const content = pageFor(url);
    if (content !== null) {
      const html =
        "document" in content ? content.document : buildDesktopPage(currentTheme(), content);
      return new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } });
    }
    const file = url.pathname.slice(1);
    if (!SERVED_FILES.has(file)) return new Response(null, { status: 404 });
    return net.fetch(pathToFileURL(path.join(__dirname, file)).href);
  });
}

function createWindow(): BrowserWindow {
  const theme = currentTheme();
  return new BrowserWindow({
    width: 1200,
    height: 800,
    // Painted before the page is, so the window does not flash the wrong colour.
    backgroundColor: theme.background,
    webPreferences: WEB_PREFERENCES
  });
}

/** Every page follows the app's theme as it changes: the system's, or the one
 *  the user chose (`nativeTheme.themeSource`, #397) — each window's, and each
 *  Tab's in its view, which `repaint` paints. */
function followSystemTheme(repaint: (theme: Theme) => void): void {
  nativeTheme.on("updated", () => {
    const theme = currentTheme();
    for (const win of BrowserWindow.getAllWindows()) win.setBackgroundColor(theme.background);
    repaint(theme);
    // Every page there is: the windows' own and the Tabs' views'.
    for (const contents of webContents.getAllWebContents()) {
      if (!contents.isDestroyed()) contents.send(CHANNELS.theme, theme);
    }
  });
}

/** Hand the page in `contents` a host message; false when it is gone. */
function sendTo(contents: WebContents) {
  return (message: unknown): boolean => {
    if (contents.isDestroyed()) return false;
    contents.send(CHANNELS.hostMessage, message);
    return true;
  };
}

/** The page in `contents`, as a webview instance talks to it; `deliver` hands
 *  it what the page posted, and `post` shows it one of the instance's prompts,
 *  its side views' state (#399), or one of its diffs (#404) or files (#405),
 *  on the same channel as the graph's messages (ADR-0031). */
function channelTo(contents: WebContents, logger: HostLogger) {
  let listener: ((message: RequestMessage) => void | Promise<void>) | null = null;
  const send = sendTo(contents);
  const channel: WebviewChannel = {
    onDidReceiveMessage: (l) => {
      listener = l;
    },
    postMessage: (message) => Promise.resolve(send(message))
  };
  const post: (message: HostPromptMessage | SideViewMessage | ViewerMessage) => boolean = send;
  const deliver = (message: RequestMessage) => {
    // A handler that throws has no one else to tell: the dispatch answers what
    // it catches, and this is what it did not.
    Promise.resolve(listener?.(message)).catch((e: unknown) =>
      logger.logError(`webview: handling "${message.command}" failed: ${String(e)}`)
    );
  };
  return { channel, deliver, post };
}

/** What a path that opens no repository shows: on a new tab's Welcome page,
 *  or in a Tab in place of its graph. */
function cannotOpenNotice({ l10n }: Pick<SharedServices, "l10n">, repo: string): Notice {
  return {
    title: l10n.t("error.unableToLoadGitGraph"),
    detail: l10n.t("desktop.cannotOpenRepo", repo)
  };
}

/** Whether a prompt of `tab`'s waits for an answer: what the Worktrees view
 *  (`TabsShowing.asking`) and the remover ask of each Tab on a worktree
 *  (`tabAskingOn`, #620). */
const tabAsks = (tab: { content: { page: { asking: boolean } } }) => tab.content.page.asking;

const thisLaunch: LaunchCommandLine = { argv: process.argv, workingDirectory: process.cwd() };
const runtime: LaunchRuntime = { defaultApp: process.defaultApp === true };
/** What the `ging` command starts the app with, when this is its launch. */
const cliArgs = cliLaunchArgs(thisLaunch, runtime);

/**
 * How this process starts:
 * - The `ging` command's launch (#710): no lock, no log, no window. The app
 *   is started again, detached from the terminal, and this process exits —
 *   and with it the shim, giving the terminal back. Asked first, and only of
 *   a start whose first argument is the shim's switch, which no start of git's
 *   helpers has: those still reach `startMainProcess` below.
 * - git running one of the app's helpers, which runs and exits (ADR-0039); or
 *   the app, holding the single-instance lock or handing this launch to the
 *   one that holds it.
 */
const started =
  cliArgs === null
    ? startMainProcess({
        app,
        commandLine: thisLaunch,
        runtime,
        helperDir: __dirname,
        run: (call) => runHelper(call, process.env)
      })
    : "cli";

if (cliArgs !== null) {
  app.dock?.hide();
  startDetached(
    (command, args, options) => childProcess.spawn(command, args, options),
    process.execPath,
    cliArgs,
    thisLaunch.workingDirectory
  ).then(
    () => app.exit(0),
    (e: unknown) => {
      // The terminal's: the shim's stderr is still its.
      process.stderr.write(`ging: could not start GING: ${String(e)}\n`);
      app.exit(1);
    }
  );
} else if (started === "first") {
  // Only the process holding the lock writes the log: the lock's scope is the
  // user data folder the log is in (ADR-0032), so the file is this process's.
  const logger = createDesktopLogger({
    file: path.join(app.getPath("userData"), "logs", "main.log"),
    open: (file) => shell.openPath(file)
  });

  protocol.registerSchemesAsPrivileged([
    { scheme: SCHEME, privileges: { standard: true, secure: true } }
  ]);

  let shared: SharedServices | null = null;
  let win: BrowserWindow | null = null;
  /** The window hidden in place of closed, and shown again (#752). */
  let hiding: MainWindowHiding | null = null;
  /** The app is quitting: its windows close, the main one never hidden. */
  let quitting = false;
  let settingsTab: SettingsTabHost | null = null;
  let statisticsWindow: StatisticsWindow | null = null;
  /** The window's Tabs (tabWindow.ts), once the window is there. */
  let tabWindow: TabWindow<WebContentsView, TabPage, WelcomePage> | null = null;
  /** The window was there and has gone: the app is quitting, or quits once
   *  the Statistics window left open closes. Hidden (#752), it has
   *  not gone. */
  let windowGone = false;
  /** The window's page has said it listens, since it last started loading. */
  let windowListening = false;
  /** Version Information as the menu runs it on a Tab with a notice, which
   *  has no page to ask on: it asks in a system dialog alone. */
  let windowCommands: AppCommands | null = null;
  /** The Tab whose view last had the keyboard handed to it. */
  let keyboardTab: number | null = null;
  /** The recently opened list, in the order it was opened in (#394). */
  let recent: RecentRepos | null = null;
  /** The folders the user has scanned for repositories (#765). */
  let scanDirectories: ScanDirectories | null = null;
  /** Rescans them as folders come and go in them, for as long as the app
   *  runs (#766). */
  let scanDirWatch: ScanDirWatch | null = null;
  /** The worktrees of both, by when each last changed (#763). */
  let recentChanges: RecentChanges | null = null;
  /** GING's icon in the menu bar (#753), once the window is there; none off
   *  macOS. */
  let menuBarIcon: MenuBarIcon | null = null;
  /** The menu's Open Folder and Open Recent (#394), once the window is there
   *  to ask in: a new tab's own are its (`WelcomeTab.opening`). */
  let menuOpening: RepoOpening | null = null;
  /** Settles once every clone cancelled as its new tab closed, or as the
   *  window went, has ended (#395, #501). */
  let clonesEnded: Promise<unknown> = Promise.resolve();
  /** The app updating itself (#711, ADR-0040), once the app is ready. */
  let updates: UpdateController | null = null;
  /** A copy installed from a clone: its updater, once made (ADR-0043). */
  let sourceUpdater: SourceUpdater | null = null;

  const tabList = () => tabWindow?.tabs.list() ?? [];
  const focusedTab = () => tabWindow?.tabs.focused() ?? null;
  /** The Tab whose view's page is `contents`. */
  const tabOf = (contents: WebContents) =>
    tabList().find((tab) => tab.content.view.webContents === contents) ?? null;
  /** The webview instance of the focused Tab: the menu's commands run there. */
  const focusedInstance = () => focusedTab()?.content.page.instance ?? null;
  /** The focused Tab when it is an empty new tab (`TabWindow.focusedEmptyNewTab`):
   *  what a repository opened from the menu or by a launch takes the place
   *  of (#501). */
  const emptyFocusedNewTab = () => tabWindow?.focusedEmptyNewTab() ?? null;
  /** The window, while it is there to draw in. */
  const liveWindow = () => (win !== null && !win.isDestroyed() ? win : null);
  /** Before anything is asked in it, in a system dialog or in a Tab's page:
   *  the window closing hid (#752), shown. */
  const showHiddenWindow = () => hiding?.showIfHidden();
  /** Electron's dialogs attached to `owner`, the main window, looked up when
   *  called so the E2E can answer in their place (ADR-0032).
   *
   *  The window hidden is shown first (#752): a sheet on it would be seen by
   *  nobody. Not `windowlessDialogs` instead: on macOS Electron runs a message
   *  box with no window modally (`[NSAlert runModal]`), holding up the main
   *  process, and with it every git still running behind the hidden window,
   *  until it is answered. And most of what is asked is about a Tab, which the
   *  user then sees behind the question. */
  const dialogsFor = (owner: BrowserWindow): NativeDialogs => {
    const shown = () => {
      showHiddenWindow();
      return owner;
    };
    return {
      showMessageBox: (options) => dialog.showMessageBox(shown(), options),
      showSaveDialog: (options) => dialog.showSaveDialog(shown(), options),
      showOpenDialog: (options) => dialog.showOpenDialog(shown(), options)
    };
  };
  /** The strip's tooltips: a standalone worktree Tab's names a bare
   *  repository by its own folder, as git lists it (#613). */
  const tabTooltips = createTabTooltips({
    // Async: a client made on a folder gone throws, and that is a listing
    // that failed (#613).
    list: async (worktree) =>
      loadWorktrees(createRepoGitClients({ gitPath: desktopGitPath }).gitClientFor(worktree)),
    onLearned: () => postWindowState()
  });
  /** What the strip calls each repository's Tab. */
  const tabTitles = createTabTitles();
  /** Which Tab shows a worktree, as the Worktrees views mark it on every
   *  send (#516): by the folders' real paths learned off this thread, once
   *  each, never the disk as they send (#613). */
  const tabsShowing = createTabsShowing<WebContentsView, TabPage, WelcomePage>({
    window: () => tabWindow,
    // What the window's `resolve` matches spellings among, with the Tabs'.
    known: () => Object.keys(shared?.repoSource.getRepos() ?? {}),
    onLearned: () => {
      for (const tab of tabList()) tab.content.page.instance?.tabsChanged();
    }
  });

  /** The application menu's commands. Each looks up where it runs when it is
   *  clicked, not when the menu was built, and never from the window a click
   *  hands it — `MenuItem.click()` hands none (#396). The app has one window
   *  with Tabs (#393), so whichever window has the keyboard — a
   *  statistics window included — the target is that window's focused Tab, a
   *  new tab's Welcome page included (#501). The template enables only what
   *  has a target; one that is gone by the click does nothing.
   *
   *  A command whose outcome is in the window shows it first when it is hidden
   *  (#752): here, or in `TabWindow`'s `reveal` or `dialogsFor` where it goes
   *  through one. Not Statistics or Open in Terminal, which open a window of
   *  their own. */
  const menuCommands: AppMenuCommands = (() => {
    /** `run` with the window shown. */
    const inWindow = (run: () => unknown) => () => {
      hiding?.showIfHidden();
      void run();
    };
    /** `run` on the focused Tab's instance, if there is one. */
    const onGraph = (run: (commands: InstanceCommands) => unknown): (() => void) =>
      inWindow(() => {
        const commands = focusedInstance()?.commands;
        if (commands) void run(commands);
      });
    /** `run` where it can ask: the focused Tab's instance, or a new tab's
     *  Welcome page. A Tab with a notice has neither, nor the settings'. */
    const asking = (run: (commands: AppCommands) => unknown): (() => void) =>
      inWindow(() => {
        const commands = focusedTab()?.content.page.commands;
        if (commands) void run(commands);
      });
    /** `run` in an empty new tab, brought forward (#501): the one in front,
     *  or one open already, or one opened for it. `run` answering false —
     *  cancelled before anything ran — puts back the Tab it was asked from
     *  (#588). */
    const inEmptyNewTab =
      (run: (welcome: WelcomeTab) => Promise<boolean>): (() => void) =>
      () => {
        if (tabWindow === null || tabWindow.tabs.disposed()) return;
        const { tab, cancelled } = tabWindow.askInEmptyNewTab();
        void run(tab.content.page.welcome).then((ran) => {
          if (!ran) cancelled();
        });
      };
    return {
      openSettings: () => settingsTab?.open(),
      newTab: () => openNewTab(),
      nextTab: inWindow(() => switchTab(1)),
      previousTab: inWindow(() => switchTab(-1)),
      fetch: onGraph((c) => c.fetch()),
      fetchRemote: onGraph((c) => c.fetchRemote()),
      manageRemotes: onGraph((c) => c.manageRemotes()),
      toggleRemoteVisibility: onGraph((c) => c.toggleRemoteVisibility()),
      viewReflog: onGraph((c) => c.viewReflog()),
      showStatistics: () => {
        const tab = focusedTab();
        const commands = tab?.content.page.instance?.commands;
        if (!tab || !isRepoTab(tab) || !commands) return;
        const { worktree } = tab.content;
        void commands.statistics().then((figures) => {
          if (figures !== undefined) statisticsWindow?.show(figures, worktree);
        });
      },
      openTerminal: () => void focusedInstance()?.commands.openTerminal(),
      fileHistory: onGraph((c) => c.fileHistory()),
      blameFile: onGraph((c) => c.blameFile()),
      setGitUserDetails: asking((c) => c.setGitUserDetails()),
      managePullRequestProviders: asking((c) => c.managePullRequestProviders()),
      commandPalette: () => void openCommandPalette(),
      // Every Tab's page hears it through its side views (#459); the menu is
      // built anew with the box as it now is.
      toggleSideViews: inWindow(() => {
        if (shared === null) return;
        shared.sideViewLayout.setShown(!shared.sideViewLayout.get().shown);
      }),
      hideApp: () => app.hide(),
      // #710's, macOS only: the shim in the app's resources linked in
      // /usr/local/bin, said in a system dialog.
      installCliCommand: () => {
        if (shared === null) return;
        const { l10n } = shared;
        void installCliCommand({
          shim: path.join(process.resourcesPath, "bin", CLI_NAME),
          targetDir: CLI_TARGET_DIR,
          elevate: osascriptElevate((file, args, callback) =>
            childProcess.execFile(file, args, callback)
          )
        }).then((result) => {
          logger.log(`cli: install ${JSON.stringify(result)}`);
          const message = cliInstallMessage(result, l10n);
          const owner = liveWindow();
          if (message === null) return;
          void (owner === null ? windowlessDialogs : dialogsFor(owner)).showMessageBox(message);
        });
      },
      // #711's: said in system dialogs. On macOS it only tells of a new
      // version (ADR-0040).
      checkForUpdates: () => void updates?.checkNow(),
      // In a system dialog, so it needs no page: the window's will do behind
      // a notice.
      versionInfo: () => {
        const commands = focusedTab()?.content.page.commands ?? windowCommands;
        void commands?.versionInfo();
      },
      // #394's: the folder is asked in the system's own dialog, so these need
      // no page; what they open takes the place of an empty new tab in front.
      openFolder: () => void menuOpening?.openFolder(),
      openRecent: (repo) => {
        hiding?.showIfHidden();
        void menuOpening?.openRecent(repo).finally(checkRecentWhileShown);
      },
      // In an empty new tab, which asks and shows them (#501, replacing
      // #461's Welcome page brought forward over the Tabs).
      initRepository: inEmptyNewTab((welcome) => welcome.opening.initRepo()),
      cloneRepository: inEmptyNewTab((welcome) => welcome.cloning.clone())
    };
  })();

  /** The application menu, built anew for what the window shows now: which
   *  entries are enabled is the template's to say (appMenu.ts). Not before the
   *  shared services, whose language it speaks. */
  const syncMenu = () => {
    if (shared === null) return;
    Menu.setApplicationMenu(Menu.buildFromTemplate(menuTemplate(shared, shared.l10n)));
  };

  /** The menu's template for what the window shows now, in `l10n`'s words. */
  const menuTemplate = (host: SharedServices, l10n: L10n) => {
    const focused = focusedTab();
    return appMenuTemplate(l10n, menuCommands, process.platform, {
      // A new tab's Welcome page, as `null` (#501).
      focus: menuFocus(focused === null || isNewTab(focused) ? null : focused.content.page),
      // Open Recent's entries: the Welcome page's list, as it stands.
      recentRepos: recent?.list().map((entry) => entry.path) ?? [],
      sideViewsShown: host.sideViewLayout.get().shown,
      // A graph shortcut set to CTRL/CMD + T takes the key from New Tab
      // (ruling 588-1), and one set to CTRL/CMD + P from the palette.
      graphShortcuts: host.config.keybindings()
    });
  };

  /** The command palette (ADR-0051): the menu's entries as they stand now,
   *  on the focused Tab's page, which is handed the keyboard — it may have
   *  been on the strip, or in the statistics window. */
  const openCommandPalette = async () => {
    const tab = focusedTab();
    if (shared === null || tab === null || liveWindow() === null) return;
    bringKeyboardTo(tab);
    const commandsIn = (host: SharedServices, l10n: L10n) =>
      paletteCommands(menuTemplate(host, l10n), process.platform);
    await runCommandPalette({
      commands: commandsIn(shared, shared.l10n),
      english: commandsIn(shared, createDesktopL10n("en")),
      l10n: shared.l10n,
      locale: shared.locale,
      store: shared.storage.global,
      pick: (rows) => tab.content.page.prompts.pickCommand(rows)
    });
  };

  /** Bring the window forward with the keyboard in `tab`'s page. */
  const bringKeyboardTo = (tab: { id: number; content: { view: WebContentsView } }) => {
    hiding?.bringForward();
    keyboardTab = tab.id;
    const contents = tab.content.view.webContents;
    if (!contents.isDestroyed()) contents.focus();
  };

  /** What the Welcome page offers (#394): its entries, the scan directories
   *  (#765), the recent list and the recent changes (#763). */
  const welcomeContent = (): WelcomeContent | null => {
    if (shared === null || recent === null) return null;
    if (scanDirectories === null || recentChanges === null) return null;
    const { l10n } = shared;
    return {
      recent: recent.list(),
      scanDirectories: scanDirectories.list(),
      changed: recentChanges.list(),
      locale: shared.locale,
      strings: {
        // The menu's words: the same entries (#396).
        openFolder: l10n.t("desktop.menu.openFolder"),
        cloneRepo: l10n.t("desktop.menu.cloneRepository"),
        initRepo: l10n.t("desktop.menu.initRepository"),
        recent: l10n.t("desktop.welcome.recent"),
        noRecent: l10n.t("desktop.welcome.noRecent"),
        missing: l10n.t("desktop.welcome.missing"),
        forget: l10n.t("desktop.welcome.forget"),
        changed: l10n.t("desktop.welcome.changed"),
        changedComputing: l10n.t("desktop.welcome.changedComputing"),
        noChanged: l10n.t("desktop.welcome.noChanged"),
        dirty: l10n.t("desktop.welcome.dirty"),
        scanDirectories: l10n.t("desktop.welcome.scanDirectories"),
        noScanDirectories: l10n.t("desktop.welcome.noScanDirectories"),
        addScanDirectory: l10n.t("desktop.welcome.addScanDirectory"),
        removeScanDirectory: l10n.t("desktop.welcome.removeScanDirectory"),
        unreadable: l10n.t("desktop.welcome.unreadable"),
        rescan: l10n.t("desktop.welcome.rescan")
      }
    };
  };

  /** Tell the window's page the Tabs, once it listens and for as long as it
   *  is there. A Tab is marked as asking only behind another: the one in
   *  front shows its prompt itself. */
  const postWindowState = () => {
    const owner = liveWindow();
    if (!windowListening || owner === null || owner.webContents.isDestroyed()) return;
    if (shared === null) return;
    const repos = shared.repoSource.getRepos();
    const { l10n } = shared;
    const list = tabWindow?.tabs.list() ?? [];
    // A repository's Tab by its repository, and by the branch of a linked
    // worktree it shows; a standalone worktree Tab by its folder (#516). A new
    // tab says what it is (#501), and so do the settings.
    const repoTabs = list.filter(isRepoTab);
    const named = tabTitles.of(
      repoTabs.map((tab) => tab.content),
      (repo) => repos[repo]?.customName ?? undefined
    );
    const titles = new Map(repoTabs.map((tab, i) => [tab.id, named[i]]));
    const ownTitle = (tab: { settings: boolean }) =>
      l10n.t(tab.settings ? "desktop.settings.title" : "desktop.tab.newTab");
    const message: WindowStateMessage = {
      command: "windowState",
      tabs:
        tabWindow === null
          ? []
          : tabStripEntries(
              tabWindow.tabs,
              (tab) => titles.get(tab.id) ?? ownTitle(tab),
              (tab) => tab.content.page.asking,
              // Its current worktree's: what its graph shows (#506); a
              // standalone worktree Tab's names its repository too (#516).
              (tab) => (isRepoTab(tab) ? tabTooltips.tooltip(l10n, tab.content) : ownTitle(tab)),
              (tab) => isRepoTab(tab) && tab.content.standalone
            ),
      strings: {
        closeTab: l10n.t("desktop.tab.close"),
        // The menu's words: the same command (#502).
        newTab: l10n.t("desktop.menu.newTab")
      }
    };
    owner.webContents.send(CHANNELS.hostMessage, message);
  };

  /** Show every new tab's Welcome page anew: the recent list or the
   *  scan directories changed, or the recent changes were worked out. What it
   *  says of each folder is what was last found (`RecentRepos.check`,
   *  `ScanDirectories.check`, `RecentChanges.check`), never looked at here. */
  const refreshWelcomePages = () => {
    for (const tab of tabList()) if (isNewTab(tab)) tab.content.page.welcome.refresh();
  };

  /** Put the Tabs' views where `layoutTabViews` says, and the keyboard in the
   *  focused one when it has just come forward. */
  const layoutTabs = () => {
    const owner = liveWindow();
    if (owner === null) return;
    const [width, height] = owner.getContentSize();
    const focused = focusedTab();
    const shown = owner.contentView.children;
    for (const { tab, bounds, inWindow } of layoutTabViews(
      tabList(),
      focused,
      [width, height],
      TAB_STRIP_HEIGHT
    )) {
      const { view } = tab.content;
      view.setBounds(bounds);
      if (!inWindow && shown.includes(view)) owner.contentView.removeChildView(view);
      if (inWindow && !shown.includes(view)) owner.contentView.addChildView(view);
    }
    // The keyboard goes where the user's eyes do: to the Tab brought forward,
    // a new tab's Welcome page included (#501).
    if (focused !== null && focused.id !== keyboardTab) focused.content.view.webContents.focus();
    keyboardTab = focused?.id ?? null;
  };

  /** What the window shows after the Tabs changed. */
  const tabsChanged = () => {
    layoutTabs();
    postWindowState();
    syncMenu();
    checkRecentWhileShown();
    // Which worktree another Tab shows, marked in every Worktrees view (#516);
    // a Tab's spelling not learned yet, marked again once it is (#613).
    for (const tab of tabList()) tab.content.page.instance?.tabsChanged();
    void tabsShowing.learn([]);
  };

  /** Look at the recent list's folders again, at what the scan directories
   *  hold (#765) and at when the worktrees of both last changed (#763) — the
   *  latter two not again within half a minute (#764) — while a
   *  new tab in front shows them: what is found comes back through
   *  `refreshWelcomePages`. */
  const checkRecentWhileShown = () => {
    const focused = focusedTab();
    if (focused === null || !isNewTab(focused)) return;
    checkRecent();
  };

  /** The same whatever is in front: for the menu bar icon's menu (#753). */
  const checkRecent = () => {
    recent?.check();
    scanDirectories?.check();
    recentChanges?.check();
  };

  /** New Tab (#502): the strip's + button, the menu's entry and its
   *  CmdOrCtrl+T alike. An empty new tab is focused — one there is already,
   *  rather than another beside it (ruling 502-1), or else one opened after
   *  the others (`TabWindow.emptyNewTab`). */
  const openNewTab = () => {
    if (tabWindow === null || tabWindow.tabs.disposed()) return;
    tabWindow.emptyNewTab();
  };

  /** Next Tab and Previous Tab (ruling 598-1, #626): the Tab `step` along
   *  the strip from the focused one, round from one end to the other, as a
   *  click on its strip entry focuses it. */
  const switchTab = (step: 1 | -1) => {
    if (tabWindow === null || tabWindow.tabs.disposed()) return;
    tabWindow.tabs.focusBeside(step);
  };

  /** A page's key, before the page sees it: Ctrl+Tab and Ctrl+PageDown, or
   *  Ctrl+Shift+Tab and Ctrl+PageUp, switch Tabs wherever the keyboard is —
   *  in a Tab's page or on the strip (`tabSwitchStep`). Taken from the page,
   *  and from the menu, which then does not switch again. So is the command
   *  palette's second key (`opensCommandPalette`). */
  const takeAppKey = (event: Electron.Event, input: Electron.Input) => {
    if (opensCommandPalette(input, process.platform, shared?.config.keybindings())) {
      event.preventDefault();
      void openCommandPalette();
      return;
    }
    const step = tabSwitchStep(input);
    if (step === null) return;
    event.preventDefault();
    switchTab(step);
  };

  /** What `request` names, checked: a repository, a path that is none, or
   *  `null` when it names nothing. */
  const check = (request: LaunchRequest): Promise<RepoToOpen | null> =>
    request.repo === null ? Promise.resolve(null) : repoToOpen(request.repo, desktopGitPath());

  /** Open what a launch named: its repository in a Tab (#393) — an empty new
   *  tab's in front, where it stands (#501) — or a notice that it is none.
   *  The notice is said on an empty new tab in front: a later launch naming a
   *  bad path must not take the place of a graph someone is using, nor of a
   *  clone under way, so there it is said in a box over it.
   *
   *  Resolves `false` when it came to nothing because the window has gone —
   *  the app is quitting (laterLaunches.ts) — before its Tab was placed, and
   *  `true` otherwise. */
  const open = async (target: RepoToOpen | null): Promise<boolean> => {
    const owner = liveWindow();
    if (windowGone && owner === null) return false;
    if (shared === null || owner === null || tabWindow === null || target === null) return true;
    const host = shared;
    if ("unusable" in target) {
      logger.log(`launch: cannot open ${target.unusable}, not a Git repository`);
      const notice = cannotOpenNotice(host, target.unusable);
      const front = emptyFocusedNewTab();
      if (front !== null) {
        front.content.page.welcome.setNotice(notice);
      } else {
        void dialogsFor(owner).showMessageBox({
          type: "error",
          message: notice.title,
          detail: notice.detail
        });
      }
      return true;
    }
    logger.log(`launch: opening ${tabWindow.resolve(target.repo)}`);
    // Placed once git has said which repository it is: the window may go
    // meanwhile, and then the launch is still owed.
    return openAsked(tabWindow, tabWindow.ask(emptyFocusedNewTab()?.id), target.repo);
  };

  /** Show `repo`, a working tree as git spells it, in the Tab of its
   *  repository — focused, switched to it — or in a Tab of its own (#506):
   *  new tab `into`'s, where it stands, while it is one (#501). Its
   *  repository goes first in the recent list: the main worktree's path, not
   *  a linked worktree's. Named on a command line or chosen in the app alike
   *  (GLOSSARY.md's Known repository). */
  const openInTab = (repo: string, into?: number) => askOpen(into).open(repo);

  /** An open asked for now, from new tab `into` or with none, whose
   *  repository is known later (`TabWindow.ask`, #502): what it opens is
   *  shown as `openInTab` shows it. */
  const askOpen = (into?: number): AskedRepoOpen => {
    const window = tabWindow;
    if (window === null) return { open: () => {}, drop: () => {} };
    const asked = window.ask(into);
    return {
      open: (repo) => void openAsked(window, asked, repo),
      drop: () => asked.drop()
    };
  };

  /** Open `repo` as `asked`, as `openInTab` shows it: whether a Tab took it
   *  (`tabTook`). */
  const openAsked = (
    window: TabWindow<WebContentsView, TabPage, WelcomePage>,
    asked: AskedOpen<WebContentsView, TabPage>,
    repo: string
  ): Promise<boolean> =>
    tabTook(
      asked.open(window.resolve(repo)).then((tab) => {
        // Keyed by its repository, as git said it: a bare repository's
        // worktrees are one entry, a standalone worktree Tab's too (#608).
        recent?.opened(tab.content.repository, tab.content.repositoryKey ?? undefined);
        // Open Recent's order changed after the Tabs' did, which rebuilt the menu.
        syncMenu();
      }),
      window.tabs,
      (e: unknown) => logger.logError(`tabs: opening ${repo} failed: ${String(e)}`)
    );

  /** Take `repo` off the recent list — unless a Tab is on it, once the
   *  Tabs being opened or brought back are (#607). */
  const forgetRecent = (repo: string) => {
    if (recent === null) return;
    const held = tabWindow?.holds ?? (async () => false);
    void forgetUnlessHeld(recent, repo, held, logger).catch((e: unknown) =>
      logger.logError(`recent: forgetting ${repo} failed: ${String(e)}`)
    );
  };

  /** Close Tab `id` as the user asked: a busy one once the user says so, as
   *  a switch asks (#589). The last one closed, a new tab takes its place
   *  (tabs.ts). */
  const closeTab = (id: number) => {
    tabWindow
      ?.close(id)
      .catch((e: unknown) => logger.logError(`tabs: closing a Tab failed: ${String(e)}`));
  };

  /** Tab `id`'s context menu, over the window: Close, Close Others, Close to
   *  the Right, Close All — each Tab closed as its x closes it. */
  const showTabMenu = (id: number) => {
    const owner = liveWindow();
    const window = tabWindow;
    if (owner === null || window === null || shared === null) return;
    if (!window.tabs.list().some((tab) => tab.id === id)) return;
    const template = tabMenuTemplate(shared.l10n, window.tabs.list(), id, {
      close: () => closeTab(id),
      closeMany: (which) => {
        window
          .closeMany(id, which)
          .catch((e: unknown) => logger.logError(`tabs: closing Tabs failed: ${String(e)}`));
      }
    });
    Menu.buildFromTemplate(template).popup({ window: owner });
  };

  /** What the window's own page posted: the strip's requests. */
  const fromWindowPage = (message: unknown) => {
    if (!isWindowRequest(message)) {
      logger.log(`window: "${String((message as { command?: unknown })?.command)}" is not its`);
      return;
    }
    switch (message.command) {
      case "windowReady":
        windowListening = true;
        postWindowState();
        break;
      case "focusTab":
        tabWindow?.tabs.focus(message.id);
        break;
      case "closeTab":
        closeTab(message.id);
        break;
      case "tabMenu":
        showTabMenu(message.id);
        break;
      case "moveTab":
        tabWindow?.tabs.move(message.id, message.index);
        break;
      case "newTab":
        openNewTab();
        break;
    }
  };

  /** The window is going, or the app: every Tab is done with, without a word
   *  to the window's page, which is going too. Not closed one by one: the
   *  Tabs as they stand are what the next session opens. */
  const disposeWindow = () => {
    windowListening = false;
    win = null;
    windowGone = true;
    // A new tab's clone is sent a kill with it, and what it made removed:
    // quitting waits for it (`clonesEnded`).
    tabWindow?.tabs.disposeAll();
    recent?.dispose();
    scanDirectories?.dispose();
    scanDirWatch?.dispose();
    recentChanges?.dispose();
    menuBarIcon?.dispose();
  };

  const launch = parseLaunchArgs(thisLaunch, runtime);
  logLaunch(launch, logger);
  // Asked of git while Electron gets ready, not after.
  const launchTarget = check(launch);
  /** The log is written out and closed: the app is about to exit. */
  let logClosed = false;
  /** The launches after this one (laterLaunches.ts): opened in the window,
   *  or, once the app is quitting, started again when it has gone (#539). */
  const laterLaunches = handleLaterLaunches({
    app,
    runtime,
    thisLaunch,
    logger,
    open: (data) => {
      const request = parseForwardedLaunch(data, runtime);
      if (request === null) {
        logger.log("launch: a later launch forwarded nothing readable");
      } else {
        logLaunch(request, logger);
      }
      hiding?.bringForward();
      // In a Tab of its own, or the one it is open in, brought forward. A
      // clone under way is in a new tab of its own, which this covers
      // nothing of (#501).
      return (request === null ? Promise.resolve(null) : check(request)).then(open);
    },
    activated: () => hiding?.showIfHidden()
  });
  ipcMain.on(
    CHANNELS.webviewMessage,
    (event, message: RequestMessage | HostPromptReply | SideViewRequest | SideViewUiReport) => {
      if (win !== null && event.sender === win.webContents) {
        fromWindowPage(message);
        return;
      }
      tabOf(event.sender)?.content.page.deliver(message);
    }
  );

  app.on("window-all-closed", () => app.quit());
  // Before the windows are closed, which `will-quit` comes after: a quit is
  // never turned into hiding the main window (#752).
  app.on("before-quit", () => {
    quitting = true;
  });
  // The log and the state file are written out before the process goes, and
  // every clone cancelled has removed what it made (#395): quitting waits once
  // for all three, then goes on — and starts again for what launched meanwhile.
  app.on("will-quit", (event) => {
    if (logClosed) return;
    event.preventDefault();
    laterLaunches.quitBegan();
    // No more checks; a version downloaded installs as the app quits
    // (electron-updater's own `quit` handler), said in the log first.
    updates?.dispose();
    sourceUpdater?.quitting();
    disposeWindow();
    void clonesEnded
      .then(async () => {
        // The gits the Tabs' disposal stopped, gone with all they started
        // (#450): on Windows each kill is a `taskkill` of its own, which the
        // app exiting at once cuts short, leaving git on the network.
        await shared?.stoppingGits.ended(QUIT_WAITS_FOR_GIT_MS);
        // After the clones: their askpass routes are the shared server's.
        shared?.dispose();
        // The Tabs as they stand, the recent list's order: the next session's.
        await shared?.storage.flush();
        return logger.close();
      })
      .finally(() => {
        logClosed = true;
        laterLaunches.quitEnded();
        app.quit();
      });
  });
  void app.whenReady().then(async () => {
    // After ready: the locale is not known before it. Before the window, whose
    // first paint is in the theme the user left the app in.
    // Installed from a clone (scripts/desktop-install.js): it updates from
    // there, running the script on the bun that built it (ADR-0043).
    const source = app.isPackaged ? readSourceBuild(app.getAppPath()) : null;
    const host = createSharedServices({
      userDataPath: app.getPath("userData"),
      locale: app.getLocale(),
      helperDir: __dirname,
      helperLaunch: desktopHelperLaunch(thisLaunch, runtime),
      logger,
      clipboard: createDesktopClipboard(clipboard),
      os: systemOs,
      hostVersions: [
        {
          name: "GING",
          // A copy from a clone names its commit: main moves between releases.
          version:
            source === null
              ? app.getVersion()
              : `${app.getVersion()} (${source.commit.slice(0, 7)})`
        },
        { name: "Electron", version: process.versions.electron },
        { name: "Chromium", version: process.versions.chrome }
      ]
    });
    shared = host;
    // Made here, not run: it first looks a minute after the window is there.
    updates = createUpdateController({
      kind: updateKind({
        platform: process.platform,
        packaged: app.isPackaged,
        env: process.env,
        execPath: process.execPath,
        fromSource: source !== null
      }),
      // Loaded only for a copy that updates itself, at its first check: a
      // helper start (ADR-0039) or another copy never loads it.
      createUpdater: async (kind) => {
        if (kind === "source" && source !== null) {
          const script = installScript(source);
          const env = () => scriptEnv(source, process.env, host.gitPath(), path.delimiter);
          const made = createSourceUpdater({
            source,
            version: app.getVersion(),
            target: installedCopy(process.platform, process.execPath),
            pid: process.pid,
            run: (args) =>
              new Promise<ScriptResult>((resolve) => {
                childProcess.execFile(
                  source.runtime,
                  [script, ...args],
                  {
                    cwd: source.checkout,
                    env: env(),
                    maxBuffer: 64 * 1024 * 1024,
                    windowsHide: true
                  },
                  (error, stdout, stderr) => {
                    const code =
                      error === null ? 0 : typeof error.code === "number" ? error.code : 1;
                    resolve({ code, stdout, stderr: stderr || (error?.message ?? "") });
                  }
                );
              }),
            startDetached: (args) =>
              new Promise<void>((resolve, reject) => {
                const child = childProcess.spawn(source.runtime, [script, ...args], {
                  cwd: source.checkout,
                  env: env(),
                  detached: true,
                  stdio: "ignore",
                  windowsHide: true
                });
                child.once("error", reject);
                child.once("spawn", () => {
                  child.unref();
                  resolve();
                });
              }),
            quit: () => app.quit(),
            log: (message) => logger.log(message)
          });
          sourceUpdater = made;
          return made;
        }
        const { AppImageUpdater, NsisUpdater } = await import("electron-updater");
        return kind === "nsis" ? new NsisUpdater() : new AppImageUpdater();
      },
      // The packaged mac app's: it reads the latest release through `net`,
      // the system's proxy as electron-updater's, and tells of it.
      latestRelease: () => latestMacRelease(releaseProbe, process.arch),
      openDownload: (url) => openWebUrl(host.os, logger, url),
      skipped: {
        get: () => {
          const kept = host.storage.global.get<unknown>(SKIPPED_UPDATE_KEY, null);
          return typeof kept === "string" ? kept : null;
        },
        set: (version) => host.storage.global.update(SKIPPED_UPDATE_KEY, version)
      },
      currentVersion: app.getVersion(),
      // Looked up when shown, as `dialogsFor`'s are (ADR-0032): over the
      // window while it is there.
      dialogs: () => {
        const window = liveWindow();
        return window === null ? windowlessDialogs : dialogsFor(window);
      },
      l10n: host.l10n,
      logger
    });
    /** Where every link out of a page of the app goes: the browser, when it is
     *  a web address (`openWebUrl`), and nowhere else (#391). */
    const linksOut = { openExternalUrl: (url: string) => openWebUrl(host.os, logger, url) };
    nativeTheme.themeSource = readThemeChoice(host.storage.global);
    const mac = process.platform === "darwin";
    // Before the window too: GING is in the Dock only until here (ADR-0049).
    const startsOutOfDock = mac && readDockHidden(host.storage.global);
    if (startsOutOfDock) setDockHidden(app, true);

    /** Whether the menu bar icon is there, on macOS: chosen, or needed with
     *  GING not in the Dock (#754). */
    const iconShown = () =>
      menuBarIconShown({
        chosen: readMenuBarIconOn(host.storage.global),
        dockHidden: readDockHidden(host.storage.global)
      });
    /** Put the icon in the menu bar or take it out, as it now is to be. */
    const syncMenuBarIcon = () => {
      const on = iconShown();
      menuBarIcon?.set(on);
      if (on || hiding?.isHidden() !== true) return;
      // The window is only ever hidden with the icon there to bring it back.
      hiding.showIfHidden();
    };

    const handleSettings = createSettingsPageHandler({
      config: host.config,
      settings: host.settings,
      l10n: host.l10n,
      logger,
      setTheme: (choice) => {
        nativeTheme.themeSource = choice;
        void writeThemeChoice(host.storage.global, choice);
      },
      macos: mac
        ? {
            setMenuBarIcon: (on) => {
              void writeMenuBarIconOn(host.storage.global, on);
              syncMenuBarIcon();
            },
            setHideDock: (on) => {
              void writeDockHidden(host.storage.global, on);
              // The icon first: GING is never out of the Dock without it.
              syncMenuBarIcon();
              const inUse = BrowserWindow.getFocusedWindow();
              setDockHidden(app, on);
              if (inUse !== null) activateIfLost(app, inUse);
            }
          }
        : null
    });
    const settingsHost = createSettingsTab({
      openTab: () => {
        if (tabWindow === null || tabWindow.tabs.disposed()) return;
        tabWindow.openSettings();
      },
      handle: handleSettings,
      logger,
      // Only ever a key the app has: the one Show Setting names.
      valueOf: (key) => host.settings.get(key)
    });
    settingsTab = settingsHost;
    // Every write, whoever made it, reaches the settings' Tab and each
    // graph instance (#446), for as long as the app runs, as its settings do.
    tellOfSettingWrites({
      settings: host.settings,
      settingsTab: settingsHost,
      instances: () =>
        tabList().flatMap((tab) => (tab.content.page.instance ? [tab.content.page.instance] : []))
    });
    // And to the menu: a graph shortcut set to CTRL/CMD + T, or set to another
    // key again, takes New Tab's accelerator or gives it back (ruling 588-1).
    host.settings.onDidUpdate(() => syncMenu());
    statisticsWindow = createStatisticsWindow({
      url: `${PAGE_URL}${STATISTICS_PATH.slice(1)}`,
      lang: app.getLocale(),
      createWindow,
      l10n: host.l10n,
      opener: linksOut
    });
    // Its Settings… entry (CmdOrCtrl+,) opens the Tab above.
    syncMenu();
    const settingsPage = (): PageContent => ({
      settings: {
        state: buildSettingsPageState({
          schema: DESKTOP_SETTINGS_SCHEMA,
          settings: host.settings,
          locale: schemaLocale(app.getLocale()),
          l10n: host.l10n,
          theme: readThemeChoice(host.storage.global),
          macos: mac
            ? {
                menuBarIcon: readMenuBarIconOn(host.storage.global),
                hideDock: readDockHidden(host.storage.global)
              }
            : null
        }),
        nonce: getNonce()
      }
    });

    serveApp((url) => {
      if (url.pathname === "/") return { window: true };
      if (url.pathname === STATISTICS_PATH) {
        const document = statisticsWindow?.document(currentTheme()) ?? null;
        return document === null ? null : { document };
      }
      if (url.pathname === TAB_PATH) {
        const id = Number(url.searchParams.get(TAB_ID_PARAM));
        return (
          tabList()
            .find((tab) => tab.id === id)
            ?.content.page.page() ?? { notice: null }
        );
      }
      return null;
    });
    followSystemTheme((theme) => {
      for (const tab of tabList()) tab.content.view.setBackgroundColor(theme.background);
    });
    // The View menu's Side Views ticked as the column is: the menu's own
    // toggle, and a graph's Open Source Control View, which shows it (#403).
    // Not built anew for a width dragged.
    let sideViewsShown = host.sideViewLayout.get().shown;
    host.sideViewLayout.onDidChange(({ shown }) => {
      if (shown === sideViewsShown) return;
      sideViewsShown = shown;
      syncMenu();
    });
    // A Tab's title is its repository's custom name, when it has one; and the
    // recent list is the known set (#394).
    host.repoSource.onDidChangeRepos(() => {
      // A repository known now under another spelling (#613).
      void tabsShowing.learn([]);
      postWindowState();
      refreshWelcomePages();
      syncMenu();
      checkRecentWhileShown();
    });

    const owner = createWindow();
    // The window's own page — the Tab strip — stays put as every page of the
    // app does.
    keepPageInPlace(owner.webContents, linksOut);
    owner.webContents.on("before-input-event", takeAppKey);
    win = owner;
    if (startsOutOfDock) activateIfLost(app, owner);
    const ownHiding = createMainWindowHiding(owner, () =>
      closeAction({
        platform: process.platform,
        menuBarIconOn: iconShown(),
        quitting
      })
    );
    hiding = ownHiding;
    updates.start();
    /** Prompts whose questions nobody sees: the window's page listens for
     *  none. What runs with them asks only in system dialogs. */
    const dialogsOnly = () =>
      createDesktopPrompts({
        dialogs: dialogsFor(owner),
        l10n: host.l10n,
        logger,
        page: { post: sendTo(owner.webContents) },
        showWindow: showHiddenWindow
      });
    /** The prompts of a page in `view` that asks nothing of its own, a
     *  notice's or the settings': the command palette is shown by them. */
    const paletteOnly = (view: WebContentsView) =>
      createDesktopPrompts({
        dialogs: dialogsFor(owner),
        l10n: host.l10n,
        logger,
        page: { post: sendTo(view.webContents) },
        showWindow: showHiddenWindow
      });
    /** The commands that need no graph, asked in the page whose `prompts`
     *  these are, with no repository: Set Git User Details offers every
     *  repository alone. */
    const commandsWithoutRepo = (prompts: DesktopPrompts) =>
      createAppCommands(host, {
        prompts,
        currentRepo: () => null,
        gitClientFor: createRepoGitClients({ gitPath: host.gitPath }).gitClientFor,
        revealSetting: (key) => settingsTab?.reveal(key)
      });
    // Only Version Information, which asks in a system dialog, runs here.
    windowCommands = commandsWithoutRepo(dialogsOnly());

    // Removing a worktree (#510): one at a time in the window, asked in the
    // Tab that asked, its Tabs letting go of the worktree first.
    const worktreeRemover = createWorktreeRemover<WebContentsView, TabPage, WelcomePage>({
      window: () => tabWindow,
      removal: createWorktreeRemoval({
        l10n: host.l10n,
        gitClientFor: createRepoGitClients({ gitPath: host.gitPath }).gitClientFor,
        logger
      }),
      promptsOf: (tab) => tab.content.page.prompts,
      asking: tabAsks,
      refresh: (tab) => tab.content.page.instance?.refresh(),
      reveal: (folder) => host.os.showItemInFolder(path.normalize(folder)),
      l10n: host.l10n,
      logger
    });

    /** Open Folder, Open Recent and Initialize Repository, asked with
     *  `prompts`, each open asked as `ask` asks it: a new tab's own
     *  (`WelcomeTab.opening`) and the menu's alike. Open Folder on a folder in
     *  no repository offers to make one there: a failed `git init` is said in
     *  a box over the window (`Prompts.showError` is a system dialog either
     *  way). */
    const repoOpening = (prompts: DesktopPrompts, ask: () => AskedRepoOpen): RepoOpening => {
      const repoInit = createRepoInitCommand({
        prompts,
        l10n: host.l10n,
        gitClientFor: createRepoGitClients({ gitPath: host.gitPath }).gitClientFor
      });
      return createRepoOpening({
        dialogs: dialogsFor(owner),
        l10n: host.l10n,
        logger,
        check: (folder) => repoToOpen(folder, desktopGitPath()),
        subRepos: (folder) => reposInSubfolders(folder, desktopGitPath()),
        openBehind: (repo) => {
          const window = tabWindow;
          if (window === null || window.tabs.disposed()) return;
          void openAsked(window, window.ask(undefined, { background: true }), repo);
        },
        initRepo: (folder) => repoInit.initRepo(folder),
        ask,
        resolve: (repo) => tabWindow?.resolve(repo) ?? repo
      });
    };

    /** How the user left the side views in each Tab's view, as its page last
     *  said: what the Tab's next page opens with — the next worktree's, when
     *  it switches (ADR-0034). Gone with the view; not kept across sessions. */
    const sideViewUis = new WeakMap<WebContentsView, SideViewUi>();

    /** The worktree cleanup dialog of each Tab, by its view (#759): kept
     *  across the pages the view shows, since the batch it runs may switch
     *  the Tab to its main worktree. */
    const cleanups = new WeakMap<WebContentsView, WorktreeCleanupTab>();
    const cleanupOf = (view: WebContentsView): WorktreeCleanupTab => {
      const made = cleanups.get(view);
      if (made !== undefined) return made;
      const { gitClientFor } = createRepoGitClients({ gitPath: host.gitPath });
      const cleanup = createWorktreeCleanupTab({
        cleanup: host.worktreeCleanup,
        list: (at) => loadWorktrees(gitClientFor(at)),
        tabs: {
          asking: (worktree) => tabsShowing.asking(worktree, tabAsks),
          shownElsewhere: (worktree) =>
            tabsShowing.shownElsewhere(worktree, (tab) => tab.content.view === view)
        },
        removeMany: async (rows, list, options) => {
          const tab = tabOf(view.webContents);
          return tab === null ? null : worktreeRemover.removeMany(tab.id, rows, list, options);
        },
        reveal: (folder) => host.os.showItemInFolder(path.normalize(folder)),
        l10n: host.l10n,
        logger,
        nowMs: () => Date.now()
      });
      cleanups.set(view, cleanup);
      return cleanup;
    };

    /** A graph on `repo` in `view`, its Current repository kept in `state`;
     *  a standalone worktree Tab's when `standalone` (#516). */
    const graphPage = (
      view: WebContentsView,
      repo: string,
      state: ExtensionState,
      standalone: boolean
    ): TabPage => {
      /** Switch the Tab whose view this is to `worktree` (#506): after the
       *  request that asked has been answered, since it disposes of this
       *  page. Settles on whether the Tab switched, or on why it refused
       *  the worktree (#610); why it did not otherwise is said in the log
       *  (`TabSwitch`). */
      const switchWorktree = (worktree: string): Promise<"switched" | "kept" | WorktreeRefusal> => {
        const tab = tabOf(view.webContents);
        const window = tabWindow;
        if (tab === null || window === null) return Promise.resolve("kept");
        return new Promise((resolve) => {
          setTimeout(() => {
            window.switchWorktree(tab.id, window.resolve(worktree)).then(
              (result) => {
                if (result === "switched" || isRefusal(result)) {
                  resolve(result);
                  return;
                }
                logger.log(`tabs: not switched to ${worktree}: ${result}`);
                resolve("kept");
              },
              (e: unknown) => {
                logger.logError(`tabs: switching to ${worktree} failed: ${String(e)}`);
                resolve("kept");
              }
            );
          }, 0);
        });
      };
      const { channel, deliver, post } = channelTo(view.webContents, logger);
      // Asked in this Tab's page: a prompt git raises for it comes back here
      // through its askpass route, whichever Tab is in front (#393).
      const prompts = createDesktopPrompts({
        dialogs: dialogsFor(owner),
        l10n: host.l10n,
        logger,
        page: { post },
        showWindow: showHiddenWindow,
        onAsking: (asking) => {
          page.asking = asking;
          postWindowState();
          // A worktree whose Tab waits for an answer cannot be removed (#510).
          for (const tab of tabList()) tab.content.page.instance?.tabsChanged();
        }
      });
      /** Open `worktree` in a standalone worktree Tab of the repository this
       *  view's Tab is on (#516), or bring the Tab showing it forward — this
       *  Tab a standalone one too (ruling 592-1); refused, by why, as the
       *  Tab's switch refuses it (#610). */
      const openInNewTab = async (worktree: string): Promise<WorktreeRefusal | null> => {
        const tab = tabOf(view.webContents);
        const window = tabWindow;
        if (tab === null || !isRepoTab(tab) || window === null) return null;
        try {
          const opened = await window.openStandalone(
            window.resolve(worktree),
            tab.content.repository
          );
          return isRefusal(opened) ? opened : null;
        } catch (e: unknown) {
          logger.logError(`tabs: opening ${worktree} in a Tab of its own failed: ${String(e)}`);
          return null;
        }
      };
      /** Whether a Tab other than this view's shows `worktree` (#516): by
       *  spellings learned off this thread, never the disk (#613). */
      const shownElsewhere = (worktree: string): boolean =>
        tabsShowing.shownElsewhere(worktree, (tab) => tab.content.view === view);
      const instance = createGraphInstance(host, {
        repo,
        // None in a standalone worktree Tab, which shows its own alone (#516).
        tabWorktrees: standalone
          ? null
          : {
              switchTo: switchWorktree,
              shownElsewhere,
              // Removed from the Tab whose view this is (#510).
              remove: async (worktree, listed, signal) => {
                const tab = tabOf(view.webContents);
                if (tab !== null) await worktreeRemover.remove(tab.id, worktree, listed, signal);
              },
              // As the remover asks it (#620), by spellings learned off this
              // thread: asked of every row the view sends (#613).
              asking: (worktree) => tabsShowing.asking(worktree, tabAsks),
              listed: (entries) => {
                void tabsShowing.learn(entries.map((entry) => entry.path));
                // The branch the Tab is titled by, a checkout there since too.
                if (tabTitles.listed(repo, entries)) postWindowState();
              },
              cleanup: cleanupOf(view)
            },
        // In front, its own Tab kept: a standalone worktree Tab's added
        // worktree too (ruling 592-1).
        openInNewTab,
        channel,
        prompts,
        postSideView: post,
        extensionState: state,
        revealSetting: (key) => settingsTab?.reveal(key),
        postDiff: post,
        // The application menu's File History… (#408) and Blame File…
        // (#409): a file of the Tab's repository, in the system's dialog
        // (`NativeDialogs`, ADR-0032).
        pickFile: async (root, purpose) => {
          const [title, buttonLabel] =
            purpose === "blame"
              ? [host.l10n.t("desktop.blame.pickTitle"), host.l10n.t("desktop.blame.pickButton")]
              : [
                  host.l10n.t("desktop.fileHistory.pickTitle"),
                  host.l10n.t("desktop.fileHistory.pickButton")
                ];
          return pickOne(dialogsFor(owner), {
            title,
            buttonLabel,
            // The system's spelling of the folder, not the repository's `/` one.
            defaultPath: path.normalize(root),
            properties: ["openFile"]
          });
        }
      });
      const strings = getWebviewLocalizedStrings((key) => host.l10n.t(key));
      const page: TabPage = {
        graph: true,
        page: () => ({
          graph: {
            viewState: instance.pageViewState(),
            l10n: strings,
            nonce: getNonce(),
            // The column opens as the app last left it (#459).
            sideViewLayout: host.sideViewLayout.get(),
            // Its views open as the user last left them.
            sideViewSections: host.sideViewLayout.getSections(),
            // In the order the user last dragged them into.
            sideViewOrder: host.sideViewLayout.getOrder(),
            // And what of them is expanded and scrolled, as the user left it
            // in this Tab.
            sideViewUi: sideViewUis.get(view)
          }
        }),
        instance,
        prompts,
        commands: instance.commands,
        // The page's replies to the prompts, and its side views' requests
        // (#399), are not the graph's requests: the dispatch never sees them
        // (ADR-0031). Nor is what only a new tab's page asks (#501).
        deliver: (message) => {
          if (isHostPromptReply(message)) prompts.receive(message);
          else if (isWelcomeRequest(message)) {
            logger.log(`webview: "${message.command}" reached a page with a graph`);
          } else if (isSideViewUiReport(message)) {
            // The Tab's, not the instance's: kept across the pages its view
            // shows. One the last page said late, after the switch, is its
            // word all the same.
            sideViewUis.set(view, message.ui);
          } else if (isSideViewRequest(message)) {
            // As `deliver` does for the graph's: what throws has no one else
            // to tell.
            instance
              .sideView(message)
              .catch((e: unknown) =>
                logger.logError(`side views: handling "${message.command}" failed: ${String(e)}`)
              );
          } else deliver(message);
        },
        pageLoading: () => {
          // The graph it brings has yet to pick its repository.
          instance.pageLoading();
          prompts.pageLoading();
        },
        asking: false,
        // A git out on the network, or a prompt of its waiting (#506).
        busy: () => instance.busy() || page.asking,
        dispose: () => {
          try {
            instance.dispose();
          } finally {
            prompts.dispose();
          }
        }
      };
      return page;
    };

    /** A new tab's page in `view` (#501): the Welcome page, with what it runs
     *  of its own — its questions, the menu's commands that need no
     *  repository, Open Folder, Initialize Repository, the recent list, and
     *  Clone Repository, whose progress and credentials are asked here
     *  whichever Tab is in front, the strip marking this one asking (#461).
     *  What is opened from it takes this new tab's place. */
    const welcomePage = (view: WebContentsView): WelcomePage => {
      const send = sendTo(view.webContents);
      /** The page has said it listens, since it last started loading. */
      let listening = false;
      /** Why it shows no repository: a launch named a path that is none. */
      let notice: Notice | null = null;
      /** The recent changes it was sent last: all it may open (#763). */
      let sentChanges: RecentChangeEntry[] | null = null;
      const prompts = createDesktopPrompts({
        dialogs: dialogsFor(owner),
        l10n: host.l10n,
        logger,
        page: { post: send },
        showWindow: showHiddenWindow,
        onAsking: (asking) => {
          page.asking = asking;
          postWindowState();
        }
      });
      /** Open `repo` in this new tab's place — or, open in a Tab already,
       *  focus that one and close this (tabWindow.ts). */
      const openHere = (repo: string) => openInTab(repo, tabOf(view.webContents)?.id);
      /** Its Open Folder, Initialize Repository and recent list: asked from
       *  this new tab, what they open known later. */
      const opening = repoOpening(prompts, () => askOpen(tabOf(view.webContents)?.id));
      /** Show what it says now, once it listens. */
      const show = () => {
        const welcome = welcomeContent();
        if (!listening || welcome === null) return;
        const message: WelcomeStateMessage = {
          command: "welcomeState",
          notice,
          welcome,
          clone: cloning.panel()
        };
        sentChanges = welcome.changed;
        send(message);
      };
      const cloning = createRepoCloning({
        prompts,
        dialogs: dialogsFor(owner),
        // Credentials it could not take out once its new tab or the window
        // has gone are said all the same (#528): quitting waits for it.
        windowlessDialogs,
        l10n: host.l10n,
        logger,
        // A failed clone is said in a box over the window, as a failed init is.
        command: createRepoCloneCommand({
          prompts,
          l10n: host.l10n,
          gitPath: desktopGitPath
        }),
        // The credentials its git asks for, and ssh's choices (a host key to
        // trust), are asked here too.
        askpassRoute: () =>
          host.askpass.route({
            input: (options) => prompts.input(options),
            choose: (message, options) => prompts.choose(message, options)
          }),
        openRepo: openHere,
        onChange: show
      });
      const fromPage = (message: WelcomeRequest) => {
        switch (message.command) {
          case "welcomeReady":
            listening = true;
            show();
            checkRecentWhileShown();
            break;
          case "openFolder":
            void opening.openFolder();
            break;
          case "initRepo":
            void opening.initRepo();
            break;
          case "cloneRepo":
            void cloning.clone();
            break;
          case "cancelClone":
            cloning.cancel();
            break;
          case "openRecent":
            // Whether it opened or not, the list looks at its folders again.
            void opening.openRecent(message.path).finally(checkRecentWhileShown);
            break;
          case "forgetRecent":
            forgetRecent(message.path);
            break;
          case "openChangedWorktree":
            openIfListed(sentChanges, message.path, (entry) => openHere(entry.path), logger);
            break;
          case "addScanDirectory":
            void pickFolders(dialogsFor(owner), host.l10n.t("desktop.folderDialog.scan")).then(
              (folders) => scanDirectories?.add(folders)
            );
            break;
          case "removeScanDirectory":
            scanDirectories?.remove(message.path);
            break;
          case "rescan":
            recent?.check();
            void scanDirectories?.rescan();
            recentChanges?.check(true);
            break;
        }
      };
      const page: WelcomePage = {
        graph: false,
        page: () => ({ welcome: true }),
        instance: null,
        prompts,
        commands: commandsWithoutRepo(prompts),
        deliver: (message) => {
          if (isHostPromptReply(message)) prompts.receive(message);
          else if (isWelcomeRequest(message)) fromPage(message);
          else logger.log(`webview: "${String(message?.command)}" reached a new tab's page`);
        },
        pageLoading: () => {
          listening = false;
          prompts.pageLoading();
        },
        asking: false,
        welcome: {
          setNotice: (said) => {
            notice = said;
            show();
          },
          refresh: show,
          cloning,
          opening
        },
        // A clone asked for or running, or a question of its waiting.
        busy: () => cloning.busy() || page.asking,
        dispose: () => {
          try {
            // Its git is sent a kill, and what it made removed.
            clonesEnded = Promise.all([clonesEnded, cloning.dispose()]);
          } finally {
            prompts.dispose();
          }
        }
      };
      return page;
    };

    tabWindow = createTabWindow<WebContentsView, TabPage, WelcomePage>({
      tabStates: host.tabStates,
      repoSource: host.repoSource,
      logger,
      // Asked over the window, before a busy Tab is switched to another
      // worktree (#506) or closed (#589): what is under way there stops — a
      // new tab's clone cancelled, and the folder it made deleted.
      confirmLeave: async (tab, worktree) => {
        const clone =
          worktree === null && isNewTab(tab)
            ? tab.content.page.welcome.cloning.cloneRunning()
            : null;
        const { response } = await dialogsFor(owner).showMessageBox({
          type: "warning",
          ...leaveQuestion(host.l10n, worktree, clone),
          defaultId: 1,
          cancelId: 1
        });
        return response === 0;
      },
      // Its common dir, by which a Tab is its repository's (#506).
      identify: async (worktree) => {
        const identity = await identifyRepository(worktree, desktopGitPath());
        return identity === null ? null : { key: identity.key, main: identity.main };
      },
      // Whether a worktree is one of a Tab's repository's to show now (#610).
      unusable: (worktree, repository) =>
        worktreeUnusableIn(worktree, repository, desktopGitPath()),
      // Whether a stored worktree is one to show when the Tabs come back (#607).
      storedWorktreeUnusable: (entry, repository) =>
        storedWorktreeUnusable(entry, repository, desktopGitPath()),
      makeView: () => {
        const view = new WebContentsView({ webPreferences: WEB_PREFERENCES });
        view.setBackgroundColor(currentTheme().background);
        keepPageInPlace(view.webContents, linksOut);
        view.webContents.on("before-input-event", takeAppKey);
        // The page starting to load, the first time or again (a reload).
        // Tied to the load, not to building the HTML, which a second fetch
        // of it would repeat.
        view.webContents.on("did-start-navigation", (details) => {
          if (!details.isMainFrame || details.isSameDocument) return;
          tabOf(view.webContents)?.content.page.pageLoading();
        });
        return view;
      },
      graphPage,
      // In place of a graph, why there is none. It answers the command palette
      // alone; whatever else it posts is said in the log.
      noticePage: (persisted, view) => {
        const notice = cannotOpenNotice(host, persisted);
        const prompts = paletteOnly(view);
        return {
          graph: false,
          page: () => ({ notice }),
          instance: null,
          prompts,
          commands: null,
          deliver: (message) => {
            if (isHostPromptReply(message)) prompts.receive(message);
            else logger.log(`webview: "${String(message?.command)}" reached a page with no graph`);
          },
          pageLoading: () => prompts.pageLoading(),
          asking: false,
          busy: () => false,
          dispose: () => prompts.dispose()
        };
      },
      welcomePage,
      settingsPage: (view) => {
        const settings = settingsHost.page(sendTo(view.webContents));
        const prompts = paletteOnly(view);
        return {
          graph: false,
          page: settingsPage,
          instance: null,
          prompts,
          commands: null,
          deliver: (message) => {
            if (isHostPromptReply(message)) prompts.receive(message);
            else settings.deliver(message);
          },
          pageLoading: () => {
            settings.pageLoading();
            prompts.pageLoading();
          },
          asking: false,
          busy: () => false,
          dispose: () => {
            settings.dispose();
            prompts.dispose();
          }
        };
      },
      load: (view, id) =>
        void view.webContents.loadURL(`${PAGE_URL}${TAB_PATH.slice(1)}?${TAB_ID_PARAM}=${id}`),
      disposeView: (view) => {
        cleanups.get(view)?.dispose();
        const window = liveWindow();
        if (window !== null && window.contentView.children.includes(view)) {
          window.contentView.removeChildView(view);
        }
        if (!view.webContents.isDestroyed()) view.webContents.close();
      },
      // New Tab, the settings, or the menu's Clone or Init, asked in any of the
      // app's windows — the statistics window's too — brings this one
      // forward, the keyboard in the Tab asked for: off the strip's + button
      // when it was in front already, which moved nothing (#588).
      reveal: (tab) => {
        if (liveWindow() !== null) bringKeyboardTo(tab);
      },
      onChange: tabsChanged
    });

    recent = createRecentRepos({
      store: host.storage.workspace,
      repoSource: host.repoSource,
      // A linked worktree an earlier version listed stands for its repository
      // (#506): its main worktree as the Tabs and the known set spell it
      // (#608).
      identify: (folder) =>
        recentIdentity(folder, desktopGitPath(), (repo) => tabWindow?.resolve(repo) ?? repo),
      // A folder found otherwise than the list said, or the list otherwise
      // ordered: every new tab's Welcome page and Open Recent's menu say so,
      // and the one in front looks at the worktrees there are now (#763).
      onChange: () => {
        refreshWelcomePages();
        syncMenu();
        checkRecentWhileShown();
      }
    });
    const scans = createScanDirectories({
      store: host.storage.global,
      isReadable: isReadableDirectory,
      search: (directory, onRead) => searchScanDirectory(directory, desktopGitPath(), onRead),
      // The new tab in front works out what is new among them; with none
      // there, it is had ready for the next one, but for when it changed
      // (#766).
      onChange: () => {
        watchScanDirectories();
        refreshWelcomePages();
        checkRecentWhileShown();
        recentChanges?.findNew();
      },
      onScanned: (directory) => scanDirWatch?.saw(directory, scanOf(directory))
    });
    scanDirectories = scans;
    /** Watch the scan directories there are now. */
    const watchScanDirectories = () =>
      scanDirWatch?.watch(scans.list().map((directory) => directory.path));
    recentChanges = createRecentChanges({
      recent,
      scanned: scanDirectories,
      identify: (folder) => identifyRepository(folder, desktopGitPath()),
      activity: (worktree) => loadWorktreeActivity(worktree, desktopGitPath()),
      nameOf: (repo) => host.repoSource.getRepos()[repo]?.customName || path.posix.basename(repo),
      logger,
      onChange: refreshWelcomePages
    });
    const scanOf = (directory: string) => ({
      repos: scans.repos(directory),
      read: scans.foldersRead(directory)
    });
    scanDirWatch = createScanDirWatch({
      scanned: async (directory) => {
        await scans.scanOnce(directory);
        return scanOf(directory);
      },
      rescan: async (directory) => {
        await scans.rescan(directory);
        return scanOf(directory);
      },
      logger
    });
    watchScanDirectories();
    // The menu's Open Folder and Open Recent: what they open takes the place
    // of an empty new tab in front (#501) — the one in front when the command
    // is clicked, not once its folder is checked: one the user opens
    // meanwhile is theirs (#502). Asked with no page: in system dialogs.
    menuOpening = repoOpening(dialogsOnly(), () => askOpen(emptyFocusedNewTab()?.id));

    /** Open `worktree`, one of `repository`'s, as the menu bar icon's menu
     *  lists both: in the Tab showing it, or else a linked worktree in a
     *  standalone worktree Tab of its own and the main one in its repository's
     *  Tab — an empty new tab in front becoming that Tab. */
    const openListed = async (worktree: string, repository: string): Promise<void> => {
      const window = tabWindow;
      if (window === null || window.tabs.disposed()) return;
      const into = emptyFocusedNewTab()?.id;
      try {
        const [shown, of] = [window.resolve(worktree), window.resolve(repository)];
        const tab = await window.openListed(shown, of, { into });
        if (isRefusal(tab)) {
          await dialogsFor(owner).showMessageBox({
            type: "error",
            message: refusedMessage(host.l10n, worktree, tab, "open")
          });
          return;
        }
        // Known from now on, and first on the recent list, as any repository
        // opened is (`openAsked`): a scan may have found it.
        host.repoSource.addRepo(tab.content.repository);
        recent?.opened(tab.content.repository, tab.content.repositoryKey ?? undefined);
        syncMenu();
      } catch (e: unknown) {
        logger.logError(`tabs: opening ${worktree} failed: ${String(e)}`);
      }
    };

    if (mac) {
      /** Make GING the active app: a click on its icon leaves the app the user
       *  was in active, and a window shown behind that one's. */
      const activate = () => app.focus({ steal: true });
      menuBarIcon = createMenuBarIcon({
        makeTray: makeMenuBarTray,
        l10n: host.l10n,
        platform: process.platform,
        changed: () => recentChanges?.list() ?? null,
        check: checkRecent,
        commands: {
          openWorktree: ({ path: worktree, repo }) => {
            activate();
            hiding?.bringForward();
            void openListed(worktree, repo);
          },
          show: () => {
            activate();
            hiding?.bringForward();
          },
          openSettings: () => {
            activate();
            settingsTab?.open();
          }
        },
        logger
      });
    }

    // The window's page starting to load, the first time or again (a reload):
    // until it says it listens, nothing is sent into it.
    owner.webContents.on("did-start-navigation", (details) => {
      if (!details.isMainFrame || details.isSameDocument) return;
      windowListening = false;
    });
    // The Tabs' views take the window's size: they are not the window's page,
    // which the window sizes itself.
    owner.on("resize", layoutTabs);
    owner.on("maximize", layoutTabs);
    owner.on("unmaximize", layoutTabs);
    owner.on("close", (event) => ownHiding.onClose(event));
    owner.on("closed", disposeWindow);
    void owner.loadURL(PAGE_URL);
    // What a launch names is opened once the Tabs are back: its repository
    // may be one of theirs, and a path that is none is said in a box over
    // them. With none back, an empty new tab is in front: the repository
    // takes its place, or the notice is said on it (#501).
    await tabWindow
      .restore()
      .catch((e: unknown) => logger.logError(`tabs: restoring failed: ${String(e)}`));
    // After the Tabs, whose gits come before those of the icon's list.
    menuBarIcon?.set(iconShown());
    void open(await launchTarget);
  });
} else if (started === "later") {
  // Another GING holds the lock and has been handed `thisLaunch`.
  app.quit();
}
