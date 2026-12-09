/**
 * Every fetch GING runs: the git call and its prune flags (ADR-0012), plus the
 * entry points that reach it from outside the graph's webview bridge — the
 * `fetch` and `fetchRemote` commands, the auto-fetch timer and the fetch of one
 * listed remote — which run inside the host's `runRepoMutation`. The graph's
 * own fetches take the git call alone; the bridge's `mutatesRepo` already
 * wraps them, and the two must not nest.
 *
 * The timer is Node's `setInterval`, not a host port. Restarting it when its
 * settings change is the host's business. Its fetches ask nobody (#532): see
 * `quietNetworkGit`.
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import type { SimpleGit } from "simple-git";

import { fetchFromRemotes, fetchRemote as gitFetchRemote } from "@ging/core/backend/actions/fetch";
import { type NetworkGit, stoppableNetworkCommands } from "@ging/core/backend/gitRun";
import { formatGitError } from "@ging/core/backend/utils/gitError";
import { withoutAskpass } from "@ging/core/extension/askpass/askpassManager";
import {
  type CommandKitDeps,
  createMutatingCommandKit,
  type MutationDeps
} from "@ging/core/extension/commandKit";
import type { HostConfig, Prompts } from "@ging/core/host/ports";

export type FetchServiceDeps = CommandKitDeps &
  MutationDeps & {
    config: Pick<
      HostConfig,
      "fetchAndPrune" | "fetchAndPruneTags" | "autoFetchEnabled" | "autoFetchIntervalMinutes"
    >;
    prompts: Pick<Prompts, "showError" | "showInformation" | "pick">;
    /** How the commands' and the timer's fetches spawn git, and the signal
     *  that stops them (#450): once it aborts, a fetch running is sent a kill
     *  aimed at everything it started (best-effort, ADR-0028), none starts
     *  again, and the timer is stopped. The timer's run with its `gitEnv`
     *  made unable to ask (#532, #597), and are not handed to its `onRun`
     *  (#611). Without it they run on `gitClientFor`'s client, which nothing
     *  stops and whose env is the client's own. */
    networkGit?: NetworkGit;
  };

export type FetchService = ReturnType<typeof createFetchService>;

const FETCH_FAILED = "error.unableToFetch";

/** GIT_SSH_COMMAND for a fetch made to ask nobody (#532, #597): runs the ssh
 *  command git would have run — `GING_SSH_COMMAND` (the GIT_SSH_COMMAND of
 *  `net.gitEnv`), else the `core.sshCommand` of the repository whose git runs
 *  ssh, else `ssh` — with the batch flag of its kind, and writes the kind
 *  and the flag it chose (not the command, which may hold a secret) as a
 *  line of `GING_SSH_AUDIT`, when that names a file. Looked up each time ssh runs, not
 *  once: a `fetch --all` that recurses into a submodule runs ssh from the
 *  submodule's git, with the submodule's own `core.sshCommand` (#532 review
 *  1). Git runs ssh in the top of that repository's worktree with GIT_DIR and
 *  the other repository variables cleared, so `$GING_GIT config` finds the
 *  repository from where it runs.
 *
 *  Its first word is `ssh`, so git takes it for OpenSSH without the `-G`
 *  probe and passes it OpenSSH's options, unless GIT_SSH_VARIANT or
 *  `ssh.variant` says otherwise; it then decides the kind of the command it
 *  runs as git would have (those two, else the name of its first word, else
 *  the `-G` probe) and turns OpenSSH's options into that kind's:
 *  - OpenSSH (`ssh`): `-o BatchMode=yes` after the command's own options.
 *  - plink, TortoisePlink: `-batch`, and `-P` for the port.
 *  - anything else (`putty`, `simple`, a command the probe fails): no batch
 *    flag, its options as git would give them; `simple` cannot take a port.
 *  `eval` runs the command the way git would have, the shell command it is,
 *  with ssh's arguments kept whole. */
/* eslint-disable no-template-curly-in-string -- sh, not JS: each `${…}` is the shell's */
const BATCH_SSH_COMMAND = [
  "ssh () {",
  "  unset -f ssh",
  '  c=${GING_SSH_COMMAND:-$("$GING_GIT" config --get core.sshCommand)}',
  '  [ -n "$c" ] || c=ssh',
  '  v=${GIT_SSH_VARIANT:-$("$GING_GIT" config --get ssh.variant)}',
  // `s`: the kind git gave its options for; `v`: the kind of the command.
  "  case $v in",
  "    plink|putty|tortoiseplink|simple) s=$v ;;",
  "    ''|auto) s=ssh",
  '      w=${c#"${c%%[![:space:]]*}"}',
  "      case $w in",
  '        \\"*) w=${w#?}; w=${w%%\\"*} ;;',
  "        \\'*) w=${w#?}; w=${w%%\\'*} ;;",
  "        *) w=${w%%[[:space:]]*} ;;",
  "      esac",
  "      w=${w##*/}; w=${w##*\\\\}",
  `      case $(printf %s "$w" | tr '[:upper:]' '[:lower:]') in`,
  "        ssh|ssh.exe) v=ssh ;;",
  "        plink|plink.exe) v=plink ;;",
  "        tortoiseplink|tortoiseplink.exe) v=tortoiseplink ;;",
  "        *) v=auto ;;",
  "      esac ;;",
  "    *) s=ssh; v=ssh ;;",
  "  esac",
  // OpenSSH's options git gave, ahead of the host: `-o SendEnv=GIT_PROTOCOL`,
  // `-4` or `-6`, `-p <port>`.
  "  p= f= h= n=",
  '  for a in "$@"; do',
  "    case $n in p) p=$a; n=; continue ;; o) n=; continue ;; esac",
  "    case $a in -p) n=p ;; -o) n=o ;; -4|-6) f=$a ;; *) h=$a; break ;; esac",
  "  done",
  '  if [ "$v" = auto ]; then',
  '    if eval "$c -G \\$f \\${p:+-p \\"\\$p\\"} \\"\\$h\\"" </dev/null >/dev/null 2>&1; then v=ssh; else v=simple; fi',
  "  fi",
  "  b= m=",
  "  case $v in",
  "    ssh) b='-o BatchMode=yes'; m=$b ;;",
  "    plink) b=-batch; m=$b ;;",
  // Given TortoisePlink's options, git has put `-batch` among them itself.
  '    tortoiseplink) m=-batch; [ "$s" = tortoiseplink ] || b=$m ;;',
  "  esac",
  // The kind and the flag, never the command: it may hold a secret.
  '  [ -z "$GING_SSH_AUDIT" ] || printf \'%s\\n\' "$v, ${m:-no batch flag}" >> "$GING_SSH_AUDIT"',
  '  if [ "$s" = ssh ] && [ "$v" != ssh ]; then',
  "    while case $1 in -o|-p) shift 2 ;; -4|-6) shift ;; *) false ;; esac; do :; done",
  '    if [ "$v" = simple ]; then',
  '      [ -z "$p" ] || { echo "fatal: ssh variant \'simple\' does not support setting port" >&2; exit 128; }',
  '      [ -z "$f" ] || { echo "fatal: ssh variant \'simple\' does not support $f" >&2; exit 128; }',
  "    else",
  '      [ -z "$p" ] || set -- -P "$p" "$@"',
  '      [ -z "$f" ] || set -- "$f" "$@"',
  "    fi",
  "  fi",
  '  eval "$c $b \\"\\$@\\""',
  "}",
  "ssh"
].join("\n");
/* eslint-enable no-template-curly-in-string */

/** `file` as the sh git runs ssh with reads it: Git for Windows' sh takes
 *  `C:/…`, while a backslash is part of a name everywhere else. */
const shPath = (file: string): string =>
  process.platform === "win32" ? file.replace(/\\/g, "/") : file;

/** `net`, its git unable to ask anyone (#532): an auto-fetch runs every few
 *  minutes unattended, so a remote that needs an answer — a key's
 *  passphrase, an unknown host key, a password, a security key's touch —
 *  fails it, to be told only in the log; the user's own Fetch still asks.
 *  Git's prompts go to no askpass (an empty GIT_ASKPASS is taken over
 *  core.askPass and SSH_ASKPASS) and not to the terminal. ssh runs with the
 *  batch flag of its kind (`BATCH_SSH_COMMAND`), which `audit` records when
 *  there is one, and
 *  with an empty SSH_ASKPASS: BatchMode stops ssh's questions but not its
 *  notices, which it shows through any SSH_ASKPASS it inherits — the user's
 *  own included — when there is a display, whatever SSH_ASKPASS_REQUIRE says
 *  (a FIDO key's `Confirm user presence`, #597). Not `askpass-empty.sh`: ssh
 *  takes its empty answer to some questions as a yes (#529). The user's
 *  environment has no GIT_SSH_COMMAND to give (`gitChildEnv` keeps it from
 *  git); one in `net.gitEnv` is what every git of the fetch would run,
 *  submodules' too, and stays so. */
function quietNetworkGit(net: NetworkGit, audit: string | undefined): NetworkGit {
  const own = net.gitEnv?.["GIT_SSH_COMMAND"];
  return {
    ...net,
    // No one's work to keep (#611): a host that asks before it drops a git
    // still out on the network (`onRun`) is not to ask for a tick's, which
    // is stopped unasked and runs again at the next tick.
    onRun: undefined,
    gitEnv: {
      ...withoutAskpass(net.gitEnv ?? {}),
      GIT_ASKPASS: "",
      GIT_TERMINAL_PROMPT: "0",
      // Git Credential Manager's own windows.
      GCM_INTERACTIVE: "never",
      SSH_ASKPASS: "",
      SSH_ASKPASS_REQUIRE: "never",
      GIT_SSH_COMMAND: BATCH_SSH_COMMAND,
      ...(own ? { GING_SSH_COMMAND: own } : {}),
      GING_GIT: shPath(net.gitPath()),
      GING_SSH_AUDIT: audit === undefined ? "" : shPath(audit)
    }
  };
}

/** The lines `file` holds; none when there is no such file. */
async function linesOf(file: string): Promise<string[]> {
  try {
    return (await fs.promises.readFile(file, "utf8")).split(/\r?\n/).filter((l) => l !== "");
  } catch {
    return [];
  }
}

export function createFetchService(deps: FetchServiceDeps) {
  const { config, prompts, l10n } = deps;
  const net = deps.networkGit;
  /** The commands' and the timer's client: its fetches through `networkGit`
   *  when there is one. */
  const gitClientFor = (repo: string | null): SimpleGit => {
    const git = deps.gitClientFor(repo);
    return net === undefined || repo === null
      ? git
      : stoppableNetworkCommands(git, () => repo, net);
  };
  const kit = createMutatingCommandKit({ ...deps, gitClientFor });
  const pruneFlags = () => ({
    prune: config.fetchAndPrune(),
    pruneTags: config.fetchAndPruneTags()
  });

  /** Every remote of the repo `git` is bound to. */
  const fetchAll = (git: SimpleGit): Promise<void> => fetchFromRemotes(git, pruneFlags());
  /** One named remote. */
  const fetchRemote = (git: SimpleGit, remote: string): Promise<void> =>
    gitFetchRemote(git, { remote, ...pruneFlags() });

  let autoFetchTimer: ReturnType<typeof setInterval> | undefined;
  /** A tick's fetch still running: the next tick skips rather than stack a
   *  second one, whose finish would unmute the watcher under the first. */
  let autoFetchInFlight = false;
  const stopAutoFetch = () => {
    if (autoFetchTimer !== undefined) clearInterval(autoFetchTimer);
    autoFetchTimer = undefined;
  };
  const aborted = () => net?.signal?.aborted === true;
  /** A tick's fetch of every remote of `repo`, made to ask nobody, and a
   *  line in the log for each ssh it ran, saying which batch flag it was
   *  given (#597). The lines are best-effort: without a temp folder to
   *  write them to, the fetch runs all the same, unrecorded, and a folder
   *  that cannot be removed leaves the fetch's outcome as it was. */
  const quietFetch = async (repo: string, network: NetworkGit): Promise<void> => {
    const dir = await fs.promises
      .mkdtemp(path.join(os.tmpdir(), "ging-autofetch-"))
      .catch(() => undefined);
    const audit = dir === undefined ? undefined : path.join(dir, "ssh");
    try {
      await fetchAll(
        stoppableNetworkCommands(
          deps.gitClientFor(repo),
          () => repo,
          quietNetworkGit(network, audit)
        )
      );
    } finally {
      if (dir !== undefined && audit !== undefined) {
        for (const line of await linesOf(audit)) deps.logger?.log(`Auto-fetch: ssh ${line}`);
        await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {});
      }
    }
  };
  net?.signal?.addEventListener("abort", stopAutoFetch, { once: true });

  return {
    /** The git call alone, for a caller whose channel already mutes the watcher
     *  and refreshes afterwards — the graph's Fetch button and the cleanup
     *  dialog, behind the bridge's `mutatesRepo`. Rejects on failure; the
     *  caller reports it. */
    fetchAll,

    /** The `fetch` command: every remote of the current repository. No
     *  repository, or a failure, is a notification. */
    async fetchCommand(): Promise<void> {
      const repo = kit.currentRepoOrSay();
      if (repo !== null) await kit.mutateOrToast(FETCH_FAILED, repo, fetchAll);
    },

    /** The `fetchRemote` command: one remote of the current repository — the
     *  only one without asking, or the one picked. No repository, no remotes,
     *  or a failure, is a notification. */
    async fetchRemoteCommand(): Promise<void> {
      const repo = kit.currentRepoOrSay();
      if (repo === null) return;
      const remotes = await kit.listRemotesOrToast(FETCH_FAILED, repo);
      if (remotes === undefined) return;
      if (remotes.length === 0) {
        prompts.showInformation(l10n.t("fetch.noRemotes"));
        return;
      }
      const remote =
        remotes.length === 1
          ? remotes[0].name
          : await prompts.pick(
              remotes.map(({ name }) => ({ label: name, value: name })),
              { placeholder: l10n.t("fetch.pickRemote") }
            );
      if (remote === undefined) return;
      await kit.mutateOrToast(FETCH_FAILED, repo, (git) => fetchRemote(git, remote));
    },

    /** The fetch of one listed remote, from the host's menu on it. A failure
     *  is a toast. */
    fetchOneCommand: (repo: string, remote: string): Promise<void> =>
      kit.mutateOrToast(FETCH_FAILED, repo, (git) => fetchRemote(git, remote)),

    /** Re-arm the auto-fetch timer from the settings as they are now: off, or
     *  every remote of the current repository each 1–60 minutes. Silent — no
     *  repository, offline, no remotes, or a remote that would ask must not
     *  nag every few minutes. */
    restartAutoFetch(): void {
      stopAutoFetch();
      if (aborted() || !config.autoFetchEnabled()) return;
      const minutes = Math.min(60, Math.max(1, config.autoFetchIntervalMinutes()));
      autoFetchTimer = setInterval(
        () => {
          const repo = kit.currentRepo();
          if (repo === null || autoFetchInFlight) return;
          autoFetchInFlight = true;
          deps
            .runRepoMutation(repo, () =>
              net === undefined ? fetchAll(gitClientFor(repo)) : quietFetch(repo, net)
            )
            .catch((e: unknown) => {
              // Best-effort: a failure is the log's, never the user's.
              deps.logger?.log(`Auto-fetch: ${formatGitError(e)}`);
            })
            .finally(() => {
              autoFetchInFlight = false;
            });
        },
        minutes * 60 * 1000
      );
    },

    /** Stop the timer. */
    dispose: stopAutoFetch
  };
}
