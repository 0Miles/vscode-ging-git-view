import type { SimpleGit } from "simple-git";

import { pickBootRepo } from "@ging/core/backend/utils/repoPath";
import type { WebviewChannel } from "@ging/core/extension/webviewBridge";
import type {
  HostPorts,
  HostStorage,
  PickItem,
  RunRepoMutation,
  StateStore
} from "@ging/core/host/ports";
import { DEFAULT_CONTEXT_MENU_ACTIONS_VISIBILITY } from "@ging/shared/backend/utils/contextMenuVisibility";
import type { GitRepoSet, RequestMessage, ResponseMessage } from "@ging/shared/types";

// Fakes of what a host hands the core: its ports, and the channel to the
// graph's webview.

/** The rows of a pick as the user sees them: everything but their values. */
const shown = (items: readonly PickItem<unknown>[]) =>
  items.map(({ value: _value, ...row }) => row);

/** What the user answers one question with; see `fakePorts`' `replies`. */
export type PromptReply = string | string[] | undefined;

/**
 * Git for any repo, recording each command in `calls` as
 * `["git", repo, ...argv]`. `remotes` (name to URL) is what `git remote`
 * lists, and `stdout` what a raw command prints, by its whole argv joined with
 * spaces or else by its subcommand alone; every other command succeeds
 * silently. Once `failure` is set, every command rejects with it.
 */
export function fakeGit(calls: unknown[][]) {
  const state = {
    remotes: { origin: "https://example.com/origin.git" } as Record<string, string>,
    stdout: {} as Record<string, string>,
    failure: undefined as string | undefined
  };
  const run = (repo: string | null, argv: string[]) => {
    calls.push(["git", repo, ...argv]);
    if (state.failure !== undefined) throw new Error(state.failure);
  };
  /** `null` is the client bound to no repository. */
  const clientFor = (repo: string | null) =>
    ({
      getRemotes: async (verbose?: boolean) => {
        run(repo, ["remote", ...(verbose ? ["-v"] : [])]);
        return Object.entries(state.remotes).map(([name, url]) => ({
          name,
          refs: { fetch: url, push: url }
        }));
      },
      raw: async (argv: string[]) => {
        run(repo, argv);
        return state.stdout[argv.join(" ")] ?? state.stdout[argv[0] ?? ""] ?? "";
      }
    }) as unknown as SimpleGit;
  return { clientFor, state };
}

/** A `runRepoMutation` that marks in `calls` where the hook begins and where
 *  it has finished, so a log shows what ran inside it. */
export function recordingRunRepoMutation(calls: unknown[][]): RunRepoMutation {
  return async (repo, work) => {
    calls.push(["runRepoMutation", repo]);
    try {
      await work();
    } finally {
      calls.push(["runRepoMutation done", repo]);
    }
  };
}

/** A webview channel a test drives: `receive` delivers a request the way the
 *  webview sends one, and `posted` collects what was sent back. */
export function fakeWebview() {
  let listener!: (msg: RequestMessage) => void | Promise<void>;
  const posted: ResponseMessage[] = [];
  const webview: WebviewChannel = {
    onDidReceiveMessage: (l) => {
      listener = l;
    },
    postMessage: async (msg) => {
      posted.push(msg);
      return true;
    }
  };
  return {
    webview,
    posted,
    receive: async (msg: RequestMessage) => {
      await listener(msg);
    }
  };
}

/** One tier of `fakeStorage`; a value is copied on its way in, as a store
 *  that writes it out would. */
const memoryStore = (tier: Map<string, unknown>): StateStore => ({
  get: <T>(key: string, defaultValue: T) => (tier.has(key) ? (tier.get(key) as T) : defaultValue),
  update: async (key, value) => {
    tier.set(key, structuredClone(value));
  }
});

/** A `HostStorage` kept in memory. Each `open` is another session over the
 *  same two tiers. */
export function fakeStorage() {
  const tiers = { workspace: new Map<string, unknown>(), global: new Map<string, unknown>() };
  const open = (): HostStorage => ({
    workspace: memoryStore(tiers.workspace),
    global: memoryStore(tiers.global),
    globalStoragePath: "/global-storage"
  });
  return { open };
}

/** Every port, recording what it was asked in one ordered log. Answers the
 *  prompts and the clipboard can be steered per test. */
export function fakePorts() {
  const calls: unknown[][] = [];
  const record =
    (name: string) =>
    (...args: unknown[]) => {
      calls.push([name, ...args]);
    };
  const answers = {
    showError: undefined as string | undefined,
    /** Answers to the questions `choose`, `pick`, `pickMany`, `input` and a
     *  `showInformation` with options ask, in the order they are asked: the
     *  label clicked or picked (labels, for a `pickMany`), or the text typed;
     *  `undefined` dismisses. Once it runs out, each question takes its own
     *  answer below. */
    replies: [] as PromptReply[],
    /** The label of the action clicked on an information message. */
    showInformation: undefined as string | undefined,
    /** The label of the action clicked. */
    choose: undefined as string | undefined,
    /** The label of the row picked. */
    pick: undefined as string | undefined,
    /** The labels of the rows checked. */
    pickMany: undefined as string[] | undefined,
    input: undefined as string | undefined,
    saveLocation: undefined as string | undefined,
    clipboard: Promise.resolve() as Promise<void>,
    /** Known repositories that are no longer repositories, which
     *  `checkReposExist` drops. */
    goneRepos: [] as string[],
    commitDiffOpened: true,
    /** Whether opening a file or diff fails, as VS Code's open command does
     *  for a document it cannot show. */
    openRejects: false,
    /** Why `config.update` refuses, when it does; it writes nothing then. */
    updateRejects: undefined as string | undefined
  };
  const opened = (call: unknown[]) => {
    calls.push(call);
    if (answers.openRejects) throw new Error("cannot open");
  };
  /** What the ports hold now, as the host would show it: the text on the
   *  clipboard, how many times the watcher refreshed the graph, the known
   *  repositories (a test may replace them), each set the repo source
   *  broadcast, and the settings `config.update` wrote, by key. */
  const held = {
    settings: {} as Record<string, unknown>,
    clipboard: undefined as string | undefined,
    refreshes: 0,
    repos: { "/a": { columnWidths: null } } as GitRepoSet,
    broadcasts: [] as GitRepoSet[]
  };
  const broadcast = () => held.broadcasts.push({ ...held.repos });
  const dropKnown = (repo: string) => {
    const { [repo]: _dropped, ...rest } = held.repos;
    held.repos = rest;
  };
  const watching = { repo: null as string | null, muted: false };
  /** A change to `repo` made outside GING, as the watcher would see it. */
  const changeOutside = (repo: string) => {
    if (repo === watching.repo && !watching.muted) held.refreshes++;
  };
  /** The watcher stops of its own accord, as a real one does when the
   *  folder it watches goes away. */
  const watcherStops = () => {
    watching.repo = null;
  };
  const reply = <A extends PromptReply>(own: A): A =>
    answers.replies.length > 0 ? (answers.replies.shift() as A) : own;
  const ports: HostPorts = {
    config: {
      signTags: () => false,
      signCommits: () => false,
      squashMergeMessageFormat: () => "Default",
      commitOrder: () => "date",
      dateType: () => "Author Date",
      showUncommittedChanges: () => false,
      showSignatureStatus: () => false,
      useMailmap: () => false,
      inactiveBranchAlwaysShow: () => [],
      fetchAndPrune: () => true,
      fetchAndPruneTags: () => false,
      autoFetchEnabled: () => false,
      autoFetchIntervalMinutes: () => 10,
      pullRequestProviders: () => [],
      showRemoteBranches: () => false,
      repoSettingDefaults: () => ({
        onlyFollowFirstParent: false,
        includeReflogCommits: false,
        showStashes: false,
        showTagOnlyCommits: false,
        showRemoteHeads: false,
        showUpstreamOfFiltered: false,
        showInactiveBranches: false,
        showMergedBranches: false
      }),
      // What only the graph's view state reads.
      autoCenterCommitDetailsView: () => true,
      commitDetailsViewLocation: () => "Docked to Bottom",
      referenceLabelAlignment: () => "Branches (on the left) & Tags (on the right)",
      combineLocalAndRemoteBranchLabels: () => true,
      dialogDeleteBranchForceDelete: () => false,
      dialogCherryPickNoCommit: () => true,
      dialogAddTagType: () => "lightweight",
      dialogCreateBranchCheckOut: () => true,
      dialogMergeNoFastForward: () => false,
      dialogMergeSquash: () => true,
      dialogResetMode: () => "hard",
      contextMenuActionsVisibility: () => DEFAULT_CONTEXT_MENU_ACTIONS_VISIBILITY,
      customBranchGlobPatterns: () => [{ name: "Features", glob: "feature/*" }],
      customEmojiShortcodeMappings: () => ({ ship: "🚢" }),
      dateFormat: () => "ISO Date Only",
      dateCustomFormat: () => "YYYY-MM-DD",
      defaultColumnVisibility: () => ({ date: true, author: false, commit: true }),
      enhancedAccessibility: () => false,
      fetchAvatars: () => true,
      fileTreeCompactFolders: () => false,
      fileViewType: () => "File List",
      graphColours: () => ["#0085d9", "#d9008f"],
      graphStyle: () => "angular",
      initialLoadCommits: () => 300,
      issueLinkingRegex: () => "#(\\d+)",
      issueLinkingUrl: () => "https://example.com/issues/$1",
      keybindings: () => ({ find: "f", refresh: "r", scrollToHead: null, scrollToStash: "s" }),
      loadMoreAutomatically: () => true,
      loadMoreCount: () => 100,
      markdown: () => false,
      muteCommitsNotAncestorsOfHead: () => true,
      muteMergeCommits: () => false,
      onLoadScrollToHead: () => true,
      referenceInputSpaceSubstitution: () => "Hyphen",
      scmMultiRepoSelection: () => true,
      showCurrentBranchByDefault: () => false,
      uncommittedChangesAtHead: () => true,
      showSpecificBranches: () => ["main"],
      showTags: () => false,
      // One tier, as the desktop host has: what `update` wrote is the user's.
      inspect: (key) => ({
        source: Object.hasOwn(held.settings, key) ? "global" : null,
        scopes: ["global"]
      }),
      // Keeps what it is told in `held.settings`; the reads above stay fixed,
      // so a test steers them as before. A scope named is logged after the
      // value.
      update: async (key, value, scope) => {
        calls.push(["config.update", key, value, ...(scope === undefined ? [] : [scope])]);
        if (answers.updateRejects !== undefined) throw new Error(answers.updateRejects);
        held.settings[key] = structuredClone(value);
      }
    },
    prompts: {
      // A plain notice is logged as its message alone, and asks nothing.
      showInformation: async (message, options) => {
        if (options === undefined) {
          calls.push(["showInformation", message]);
          return undefined;
        }
        const { modal, actions = [] } = options;
        calls.push(["showInformation", message, { modal, actions: actions.map((a) => a.label) }]);
        const label = reply(answers.showInformation);
        return actions.find((action) => action.label === label)?.value;
      },
      showWarning: record("showWarning"),
      showError: async (...args) => {
        calls.push(["showError", ...args]);
        return answers.showError;
      },
      choose: async (message, { detail, actions }) => {
        calls.push(["choose", message, { detail, actions: actions.map(({ label }) => label) }]);
        const label = reply(answers.choose);
        return actions.find((action) => action.label === label)?.value;
      },
      pick: async (items, options) => {
        calls.push(["pick", shown(items), options]);
        const label = reply(answers.pick);
        return items.find((item) => item.label === label)?.value;
      },
      pickMany: async (items, options) => {
        calls.push(["pickMany", shown(items), options]);
        const labels = reply(answers.pickMany);
        return labels && items.filter((item) => labels.includes(item.label)).map((i) => i.value);
      },
      pickSaveLocation: async (options) => {
        calls.push(["pickSaveLocation", options]);
        return answers.saveLocation;
      },
      input: async (options) => {
        calls.push(["input", options]);
        return reply(answers.input);
      }
    },
    opener: {
      openFile: async (...args) => opened(["openFile", ...args]),
      openFileAtRevision: async (...args) => opened(["openFileAtRevision", ...args]),
      diffWithWorking: async (...args) => opened(["diffWithWorking", ...args]),
      openCommitDiff: async (...args) => {
        calls.push(["openCommitDiff", ...args]);
        return answers.commitDiffOpened;
      },
      openMergeEditor: record("openMergeEditor"),
      openTerminal: record("openTerminal"),
      openExternalUrl: record("openExternalUrl")
    },
    // Holds the text once `answers.clipboard` lets the write through.
    clipboard: {
      writeText: (text) => {
        calls.push(["writeText", text]);
        return answers.clipboard.then(() => {
          held.clipboard = text;
        });
      }
    },
    // Logs what it is told, and refreshes for `changeOutside` the way the
    // contract says a host's watcher does.
    watcher: {
      start: (repo) => {
        calls.push(["watcher.start", repo]);
        watching.repo = repo;
      },
      isWatching: async (repo) => watching.repo === repo,
      mute: () => {
        calls.push(["mute"]);
        watching.muted = true;
      },
      unmute: () => {
        calls.push(["unmute"]);
        watching.muted = false;
      }
    },
    // Not the real bundles: the key and its arguments, so a test can see which
    // string was asked for without depending on its wording.
    l10n: { t: (key, ...args) => [key, ...args].join("|") },
    // Logs each write it is asked for, and keeps `held.repos` the way the
    // contract says a host's repo source does. "/a" is the current repository.
    repoSource: {
      getRepos: () => ({ ...held.repos }),
      getBootRepo: () =>
        pickBootRepo("/a", Object.keys(held.repos), (repo) => !answers.goneRepos.includes(repo)),
      checkReposExist: async () => {
        const gone = Object.keys(held.repos).filter((repo) => answers.goneRepos.includes(repo));
        gone.forEach(dropKnown);
        if (gone.length > 0) broadcast();
        return gone.length > 0;
      },
      dropRepo: (repo) => {
        calls.push(["dropRepo", repo]);
        dropKnown(repo);
        broadcast();
      },
      setRepoState: (repo, state) => {
        calls.push(["setRepoState", repo, state]);
        held.repos = { ...held.repos, [repo]: state };
      },
      updateRepoState: (repo, patch) => {
        calls.push(["updateRepoState", repo, patch]);
        const current = held.repos[repo];
        if (current === undefined) return;
        held.repos = { ...held.repos, [repo]: { ...current, ...patch } };
        broadcast();
      }
    },
    logger: { log: record("log"), logError: record("logError"), reveal: record("reveal") }
  };
  return { ports, calls, answers, held, changeOutside, watcherStops };
}
