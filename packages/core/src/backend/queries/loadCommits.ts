import type { SimpleGit } from "simple-git";

import type {
  CommitOrdering,
  DateType,
  GitCommitNode,
  GitLogEntry,
  GitRef,
  GitRefData,
  QueryResult
} from "@ging/shared/backend/types";

import { gitLogScopeArgs, gitLogScopeReachesReflogs, gitLogTraversalArgs } from "./gitLogScope";
import { type GraphStash, loadStashes } from "./loadStashes";

const eolRegex = /\r\n|\r|\n/g;
const gitLogSeparator = "XX7Nal-YARtTpjCikii9nJxER19D6diSyk-AWkPb";

/** Everything here is read. The webview's `hard` flag and its navigation
 *  `token` are deliberately absent: neither steers which commits get read, and
 *  the message handler echoes both back on its own (see `messageHandler.ts`). */
type LoadCommitsInput = {
  /** Branch refs to show commits from; see the request type. */
  branchNames: string[];
  maxCommits: number;
  showRemoteBranches: boolean;
  dateType: DateType;
  showUncommittedChanges: boolean;
  commitOrder: CommitOrdering;
  onlyFollowFirstParent: boolean;
  showCommitsOnlyReferencedByTags: boolean;
  showRemoteHeads: boolean;
  includeCommitsMentionedByReflogs: boolean;
  showSignatureStatus: boolean;
  showStashes: boolean;
  useMailmap: boolean;
  /** Also show the upstreams of the local branches in `branchNames`. */
  showUpstreamOfFiltered?: boolean;
  /** Remote names whose branches are hidden. */
  hiddenRemotes: string[];
};

async function getRefs(
  git: SimpleGit,
  showRemoteBranches: boolean,
  showRemoteHeads: boolean,
  hiddenRemotes: string[]
): Promise<GitRefData> {
  try {
    const args = ["show-ref"];
    if (!showRemoteBranches) args.push("--heads", "--tags");
    args.push("-d", "--head");
    const stdout = await git.raw(args);
    const refData: GitRefData = { head: null, refs: [] };
    const lines = stdout.split(eolRegex);
    for (let i = 0; i < lines.length - 1; i++) {
      const parts = lines[i].split(" ");
      if (parts.length < 2) continue;
      const hash = parts.shift()!;
      const ref = parts.join(" ");
      if (ref.startsWith("refs/heads/")) {
        refData.refs.push({ hash, name: ref.substring(11), type: "head" });
      } else if (ref.startsWith("refs/tags/")) {
        refData.refs.push({
          hash,
          name: ref.endsWith("^{}") ? ref.substring(10, ref.length - 3) : ref.substring(10),
          type: "tag"
        });
      } else if (ref.startsWith("refs/remotes/")) {
        const name = ref.substring(13);
        // Don't show labels for branches of a hidden remote.
        if (hiddenRemotes.some((r) => name === r || name.startsWith(r + "/"))) continue;
        // Skip the symbolic "<remote>/HEAD" ref unless remote heads are shown.
        if (showRemoteHeads || !name.endsWith("/HEAD")) {
          refData.refs.push({ hash, name, type: "remote" });
        }
      } else if (ref === "HEAD") {
        refData.head = hash;
      }
    }
    return refData;
  } catch {
    return { head: null, refs: [] };
  }
}

async function getLog(
  git: SimpleGit,
  branches: string[],
  maxCommits: number,
  showRemoteBranches: boolean,
  dateType: DateType,
  commitOrder: CommitOrdering,
  onlyFollowFirstParent: boolean,
  showCommitsOnlyReferencedByTags: boolean,
  includeCommitsMentionedByReflogs: boolean,
  showSignatureStatus: boolean,
  useMailmap: boolean,
  showUpstreamOfFiltered: boolean,
  hiddenRemotes: string[]
): Promise<GitLogEntry[]> {
  const dateField = dateType === "Author Date" ? "%at" : "%ct";
  // %aN/%aE always apply .mailmap; %an/%ae never do (the --use-mailmap flag has
  // no effect on these format placeholders), so switch placeholders directly.
  const nameField = useMailmap ? "%aN" : "%an";
  const emailField = useMailmap ? "%aE" : "%ae";
  const fields = ["%H", "%P", nameField, emailField, dateField, "%s"];
  // %G? appends the signature-verification status; only request it on demand,
  // since verifying signatures for every commit is comparatively expensive.
  if (showSignatureStatus) fields.push("%G?");
  const format = fields.join(gitLogSeparator);
  const expectedFields = fields.length;
  const args = [
    "log",
    `--max-count=${maxCommits}`,
    `--format=${format}`,
    ...gitLogTraversalArgs(commitOrder, onlyFollowFirstParent)
  ];
  args.push(
    ...(await gitLogScopeArgs(git, {
      branchNames: branches,
      showRemoteBranches,
      hiddenRemotes,
      includeTagOnlyCommits: showCommitsOnlyReferencedByTags,
      includeReflogCommits: includeCommitsMentionedByReflogs,
      includeUpstreams: showUpstreamOfFiltered
    }))
  );
  try {
    const stdout = await git.raw(args);
    const lines = stdout.split(eolRegex);
    const commits: GitLogEntry[] = [];
    for (let i = 0; i < lines.length - 1; i++) {
      const line = lines[i].split(gitLogSeparator);
      if (line.length !== expectedFields) break;
      commits.push({
        hash: line[0],
        parentHashes: line[1] === "" ? [] : line[1].split(" "),
        author: line[2],
        email: line[3],
        date: parseInt(line[4]),
        message: line[5],
        signatureStatus: showSignatureStatus ? line[6] : ""
      });
    }
    return commits;
  } catch {
    return [];
  }
}

async function getUnsavedChanges(git: SimpleGit) {
  try {
    const status = await git.status();
    // The uncommitted-changes node counts staged + tracked working-tree changes
    // only. `not_added` (untracked paths, a subset of `files`) never contributes,
    // so a tree with nothing but untracked files shows no node.
    //
    // Unconditional, and no setting governs it. A `show.untrackedFiles` setting
    // was once declared and threaded down to here, where nothing ever read it,
    // so it offered a choice this line never honoured. The setting is gone
    // rather than made live: switching it on would change the number every user
    // already reads on that row (see `packages/core/tests/queries/loadCommits`).
    const changes = status.files.length - status.not_added.length;
    if (changes <= 0) return null;
    return { branch: status.current ?? "HEAD", changes };
  } catch {
    return null;
  }
}

/**
 * Where to splice a stash into the loaded commits, or -1 when its place lies
 * past the end of a window that is still hiding commits.
 *
 * The index is the first loaded commit older than the stash — or the stash's
 * base commit, when that one sits higher still. **That clamp to the base is a
 * correctness requirement, not tidiness.** The graph layout assumes a commit's
 * parents appear below it (a higher index), and a stash's date can disagree
 * with the commits around it in three ways: the stash date is always its
 * committer date (%ct) while the commits carry %at or %ct per `dateType`, topo
 * ordering isn't date-sorted at all, and clock skew happens. Any of those can
 * place a stash *below* its own base, pointing its only parent upward, which
 * the layout walk cannot terminate on (see `packages/webview/tests/graphLayout.test.ts`).
 *
 * When neither exists, the stash is older than everything loaded, so its place
 * is past the last loaded commit. Appending it there — what this used to do —
 * makes the row a function of how much is loaded: the stash sits at the bottom
 * of whatever happens to be loaded, then moves down each time a later load
 * reveals the commits that belong above it. So the end of the list counts as a
 * real place only when the list *is* the whole history; otherwise the stash
 * waits for the loaded commit window to reach the commits it belongs among.
 *
 * **The -1 is a knowingly accepted trade.** Two facts sharpen it. First, the
 * old fallback was not holding the layout together on this path: a stash
 * appended past the end has an unloaded base, so its parent is the id -1
 * sentinel and the walk was never at risk. This buys a stable row with the
 * stash's visibility, not with correctness. Second, what it costs is the
 * stash's row, not the stash: the Stashes view lists the full `listStashes`,
 * whatever the graph has loaded, and its actions follow ADR-0029 (#102). So a
 * stash whose base is unreachable is missing only from the graph — its row,
 * its ref context menu, and the `scrollToStash` cycle, which walks the loaded
 * rows — until the whole history is loaded. Accepted: a row at a position that
 * is invented, and that moves when the user loads more, is harder to explain
 * than a row that is not there yet.
 */
function stashInsertIndex(
  commits: GitLogEntry[],
  stash: GraphStash,
  moreCommitsAvailable: boolean
): number {
  const byDate = commits.findIndex((c) => c.date < stash.date);
  const base = stash.baseHash === null ? -1 : commits.findIndex((c) => c.hash === stash.baseHash);
  if (base !== -1 && (byDate === -1 || base < byDate)) return base;
  if (byDate !== -1) return byDate;
  return moreCommitsAvailable ? -1 : commits.length;
}

export async function loadCommits(
  git: SimpleGit,
  input: LoadCommitsInput
): Promise<Omit<QueryResult<"loadCommits">, "hard" | "token" | "onlyFollowFirstParent">> {
  const {
    branchNames,
    maxCommits,
    showRemoteBranches,
    dateType,
    showUncommittedChanges,
    commitOrder,
    onlyFollowFirstParent,
    showCommitsOnlyReferencedByTags,
    showRemoteHeads,
    includeCommitsMentionedByReflogs,
    showSignatureStatus,
    showStashes,
    useMailmap,
    showUpstreamOfFiltered = false,
    hiddenRemotes
  } = input;

  const [rawCommits, refData] = await Promise.all([
    getLog(
      git,
      branchNames,
      maxCommits + 1,
      showRemoteBranches,
      dateType,
      commitOrder,
      onlyFollowFirstParent,
      showCommitsOnlyReferencedByTags,
      includeCommitsMentionedByReflogs,
      showSignatureStatus,
      useMailmap,
      showUpstreamOfFiltered,
      hiddenRemotes
    ),
    getRefs(git, showRemoteBranches, showRemoteHeads, hiddenRemotes)
  ]);

  let commits = rawCommits;
  const moreCommitsAvailable = commits.length === maxCommits + 1;
  if (moreCommitsAvailable) commits = commits.slice(0, -1);

  if (refData.head !== null) {
    for (let i = 0; i < commits.length; i++) {
      if (refData.head === commits[i].hash) {
        const unsaved = showUncommittedChanges ? await getUnsavedChanges(git) : null;
        if (unsaved !== null) {
          commits.unshift({
            hash: "*",
            parentHashes: [refData.head],
            author: "*",
            email: "",
            date: Math.round(new Date().getTime() / 1000),
            message: `Uncommitted Changes (${unsaved.changes})`,
            signatureStatus: ""
          });
        }
        break;
      }
    }
  }

  const spliced = new Set<string>();
  if (showStashes) {
    // Merge stashes in as commit nodes (first parent = their base commit),
    // positioned by date, and add a "stash" ref so they're labelled on the graph.
    const stashes = await loadStashes(git);
    // With reflog commits included, `--reflog` reaches `refs/stash`'s own
    // reflog, so every stash is a `git log` entry already. Its row keeps git's
    // place and parents and only gains the label. Splicing a second row would
    // be counted twice — by Find, and by `commitLookup`, which reaches just one
    // — and splicing one ahead of a window that has not reached the entry yet
    // draws a row that jumps to the entry's place on the next load.
    const stashesAreLogEntries = gitLogScopeReachesReflogs({
      branchNames,
      includeReflogCommits: includeCommitsMentionedByReflogs
    });
    for (const stash of stashes) {
      const label: GitRef = { hash: stash.hash, name: stash.selector, type: "stash" };
      if (stashesAreLogEntries || commits.some((c) => c.hash === stash.hash)) {
        refData.refs.push(label);
        continue;
      }
      const idx = stashInsertIndex(commits, stash, moreCommitsAvailable);
      // The stash belongs below everything this window holds; it gets its row
      // (and its label with it) once the window reaches that far.
      if (idx === -1) continue;
      commits.splice(idx, 0, {
        hash: stash.hash,
        parentHashes: stash.baseHash !== null ? [stash.baseHash] : [],
        author: "",
        email: "",
        date: stash.date,
        message: stash.message,
        signatureStatus: ""
      });
      spliced.add(stash.hash);
      refData.refs.push(label);
    }
  }

  const commitNodes: GitCommitNode[] = [];
  const commitLookup: { [hash: string]: number } = {};
  for (let i = 0; i < commits.length; i++) {
    commitLookup[commits[i].hash] = i;
    commitNodes.push({
      hash: commits[i].hash,
      parentHashes: commits[i].parentHashes,
      author: commits[i].author,
      email: commits[i].email,
      date: commits[i].date,
      message: commits[i].message,
      refs: [],
      signatureStatus: commits[i].signatureStatus,
      ...(spliced.has(commits[i].hash) ? { spliced: true as const } : {})
    });
  }
  for (const ref of refData.refs) {
    if (typeof commitLookup[ref.hash] === "number") {
      commitNodes[commitLookup[ref.hash]].refs.push(ref);
    }
  }

  return { commits: commitNodes, head: refData.head, moreCommitsAvailable };
}
