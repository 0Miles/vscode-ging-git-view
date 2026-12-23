import * as fs from "node:fs";
import * as path from "node:path";

/**
 * Find the repository (from `repoPaths`, each a forward-slash repo root) that
 * contains `filePath`, choosing the deepest match when repos are nested. Both
 * inputs must use "/" separators. Returns null when no repo contains the file.
 */
export function repoContainingPath(filePath: string, repoPaths: string[]): string | null {
  let best: string | null = null;
  for (const repo of repoPaths) {
    if (filePath === repo || filePath.startsWith(repo.replace(/\/$/, "") + "/")) {
      if (best === null || repo.length > best.length) best = repo;
    }
  }
  return best;
}

/**
 * Where inline blame blames `filePath`: the known repository containing it
 * (the deepest, so a submodule or worktree file gets its own repository) and
 * the file's path inside it. Null outside every known repository, or for a
 * repository root itself. Same "/" separator contract as `repoContainingPath`.
 */
export function blameLocation(filePath: string, knownRepoPaths: string[]): RepoLocation | null {
  const repo = repoContainingPath(filePath, knownRepoPaths);
  return repo === null ? null : locationIn(repo, filePath);
}

export type RepoLocation = { repo: string; filePath: string };

/** `filePath` inside `repo`, which contains it; null for the root itself. */
function locationIn(repo: string, filePath: string): RepoLocation | null {
  const root = repo.replace(/\/$/, "");
  if (filePath.length <= root.length + 1) return null;
  return { repo, filePath: filePath.slice(root.length + 1) };
}

/** Resolves a path to its real path, or null if it can't be resolved. */
export type Realpath = (p: string) => string | null;

/** Resolves a path to its real path off the calling thread, or to null if it
 *  can't be resolved. */
export type RealpathInBackground = (p: string) => Promise<string | null>;

/** The current time in milliseconds, injectable for testing. */
export type Clock = () => number;

/**
 * Resolve a path to the one spelling the OS gives its directory, or null if
 * it can't be resolved. Injectable for testing.
 *
 * The OS is asked first (`realpathSync.native`): only it expands a Windows 8.3
 * short name (`C:/Users/RUNNER~1`) and restores the letter case on disk, both
 * of which git does too when it reports a repository's path (#413). It fails
 * on some network drives and RAM disks where Node's own implementation works
 * — the reason Node does not use it by default — so that one is the fallback;
 * it follows links only.
 *
 * The fallback is decided per call, so two paths compared could in theory be
 * resolved by different implementations. That is accepted: the native one
 * fails by volume, so two spellings of one directory fail together, and a
 * mixed pair can only miss a match (what happened before), never invent one.
 */
function defaultRealpath(p: string): string | null {
  try {
    return fs.realpathSync.native(p);
  } catch {
    try {
      return fs.realpathSync(p);
    } catch {
      return null;
    }
  }
}

/**
 * `defaultRealpath` off the extension host's thread: Node runs both on its
 * thread pool, so a repository on an off-line share keeps a pool thread
 * waiting rather than the extension host (#622). `fs.promises.realpath` is the
 * OS's, like `realpathSync.native`; `fs.realpath` is Node's own.
 *
 * A path asked for again while the disk has not answered yet shares that one
 * answer: on a mount that answers nothing each ask would keep a pool thread
 * for good, and the pool has four (#778).
 */
export function realpathInBackground(p: string): Promise<string | null> {
  const asked = beingResolved.get(p);
  if (asked !== undefined) return asked;
  const answer = askRealpath(p).finally(() => beingResolved.delete(p));
  beingResolved.set(p, answer);
  return answer;
}

/** The paths `realpathInBackground` waits for now, each with its answer. */
const beingResolved = new Map<string, Promise<string | null>>();

async function askRealpath(p: string): Promise<string | null> {
  try {
    return await fs.promises.realpath(p);
  } catch {
    return new Promise((resolve) => fs.realpath(p, (err, real) => resolve(err ? null : real)));
  }
}

/** How long a repository path that failed to resolve is taken as unresolvable
 *  before it is tried again (#522). */
export const REALPATH_RETRY_MS = 30_000;

/**
 * `realpath` remembering each path that failed to resolve, for
 * `REALPATH_RETRY_MS`: until then the path is not asked of the disk again.
 * Meanwhile, and in the failing call itself, it is answered by the real path
 * it last resolved to, so another spelling of a known repository whose share
 * went off line is still recognized as that repository (#624); a path that
 * never resolved is answered as unresolvable.
 *
 * Resolving a repository on a network share that is off line blocks the
 * extension host's thread for about 21 seconds (#522), and the known
 * repositories' spelling checks resolve every known repository; this keeps an
 * off-line one to one such wait per retry time. It is meant for repository
 * paths, and holds one entry per repository path it ever resolved or failed.
 */
export function rememberingFailures(realpath: Realpath, now: Clock = Date.now): Realpath {
  const failedAt = new Map<string, number>();
  const lastReal = new Map<string, string>();
  return (p) => {
    const at = failedAt.get(p);
    if (at !== undefined && now() - at < REALPATH_RETRY_MS) return lastReal.get(p) ?? null;
    const real = realpath(p);
    if (real === null) {
      failedAt.set(p, now());
      return lastReal.get(p) ?? null;
    }
    failedAt.delete(p);
    lastReal.set(p, real);
    return real;
  };
}

/** The repository resolver shared by every caller that resolves known
 *  repositories on the extension host's thread by default: the spelling
 *  checks (`reposNotYetKnown`), the mapping of a repository path to a known
 *  one (`resolveToKnownRepo`), and the shared locator's walk over the known
 *  repositories for a file no known repository's spelling holds
 *  (`locateInKnownRepos`). An off-line repository found by one is not tried
 *  again by another within the retry time. */
export const knownRepoRealpath: Realpath = rememberingFailures(defaultRealpath);

/**
 * Map a repository path (e.g. one supplied by the VS Code Source Control View,
 * which may go through a symbolic link) to the matching already-known repo,
 * comparing real paths so every spelling of the same repository matches: a
 * link to it, and on Windows a short name or another letter case. Returns the
 * known repo path, or null when none corresponds. By default an off-line known
 * repository is resolved once per retry time (`knownRepoRealpath`, #622).
 */
export function resolveToKnownRepo(
  repoPath: string,
  knownRepoPaths: string[],
  realpath: Realpath = knownRepoRealpath
): string | null {
  if (knownRepoPaths.includes(repoPath)) return repoPath; // exact match — no resolution needed
  const target = realpath(repoPath);
  if (target === null) return null;
  for (const known of knownRepoPaths) {
    if (realpath(known) === target) return known;
  }
  return null;
}

/**
 * The repository paths in `repoPaths` that are not yet known under any
 * spelling (see `resolveToKnownRepo`), in order. Of two spellings of one new
 * repository only the first is kept. A path that cannot be resolved counts as
 * new unless it is known exactly as spelled.
 */
export function reposNotYetKnown(
  repoPaths: readonly string[],
  knownRepoPaths: readonly string[],
  realpath: Realpath = knownRepoRealpath
): string[] {
  const known = new Set(knownRepoPaths);
  // Each known repository is resolved once, and only when a path needs it.
  let knownReal: Set<string> | null = null;
  const fresh: string[] = [];
  for (const repoPath of repoPaths) {
    if (known.has(repoPath)) continue;
    const real = realpath(repoPath);
    if (real !== null) {
      knownReal ??= new Set([...known].map(realpath).filter((r): r is string => r !== null));
      if (knownReal.has(real)) continue;
      knownReal.add(real);
    }
    fresh.push(repoPath);
    known.add(repoPath);
  }
  return fresh;
}

/** Finds the known repository holding a file: see `createRepoLocator`. */
export type RepoLocator = (filePath: string, knownRepoPaths: string[]) => RepoLocation | null;

/** How many missed files a locator remembers per set of known repositories. */
const LOCATED_FILES_KEPT = 256;

/** `p` with "/" separators and no trailing one. */
function slashed(p: string): string {
  return (path.sep === "\\" ? p.replace(/\\/g, "/") : p).replace(/\/+$/, "");
}

/**
 * The real path of `filePath` ("/" separators), or null. A file that does not
 * exist is resolved through its nearest existing folder, keeping the rest of
 * the path as given.
 */
function realFilePath(filePath: string, realpath: Realpath): string | null {
  // A UNC path may come spelled with backslashes; walk it with "/".
  let head = (filePath.startsWith("\\\\") ? filePath.replace(/\\/g, "/") : filePath).replace(
    /\/+$/,
    ""
  );
  // A UNC path is walked no higher than its share: above it is the server
  // alone, then the root, which Windows resolves to the current drive's (#522).
  const share = /^\/\/[^/]+(?:\/[^/]+)?/.exec(head);
  const floor = share === null ? 0 : share[0].length;
  let tail = "";
  for (;;) {
    const real = realpath(head);
    if (real !== null) return slashed(real) + tail;
    const cut = head.lastIndexOf("/");
    // Stop at the root: "" on POSIX, a bare drive ("C:") on Windows, which
    // would resolve to that drive's current folder rather than its root.
    if (cut <= 0 || cut < floor || /^[A-Za-z]:$/.test(head.slice(0, cut))) return null;
    tail = head.slice(cut) + tail;
    head = head.slice(0, cut);
  }
}

/** A located file, and until when the answer holds. */
type Located = { location: RepoLocation | null; until: number };

/**
 * A `blameLocation` that also matches a file spelled differently from the
 * known repository holding it: through a link, and on Windows by a short name
 * or another letter case (#435). It answers with the repository as it is known
 * and the file's path inside it as git spells it.
 *
 * A file whose path starts with a known repository is answered from the
 * strings alone when no other known repository lies inside that one on disk.
 * When one does (a worktree or clone known only by another spelling, #521),
 * the file is resolved on disk too, so it goes to the innermost repository.
 * Whether one does is told from the known repositories' real paths resolved
 * in the background (`repoRealpathInBackground`) once the known repositories
 * change, never on the calling thread, so an off-line repository cannot hold
 * up a file in a local one (#622); until they are in, the file is answered
 * from the strings. A file that matches no repository by its string is
 * resolved on disk, on the calling thread.
 *
 * Since the cursor moves within one file far more often than it changes
 * files, an answer is remembered until the known repositories change, or the
 * background brings in a real path; the repositories' real paths are
 * remembered for as long as the locator lives. A repository that fails to
 * resolve is tried again only after `REALPATH_RETRY_MS` (see
 * `rememberingFailures`; pass `repoRealpath` to share that memory), and an
 * answer found while some path failed to resolve is looked up again after
 * that time too: the disk may be back (#522, #624).
 */
export function createRepoLocator(
  realpath: Realpath = defaultRealpath,
  {
    now = Date.now,
    repoRealpath = rememberingFailures(realpath, now),
    repoRealpathInBackground = realpathInBackground
  }: { now?: Clock; repoRealpath?: Realpath; repoRealpathInBackground?: RealpathInBackground } = {}
): RepoLocator {
  const realRepoPaths = new Map<string, string>();
  const located = new Map<string, Located>();
  let locatedFor: string | null = null;
  const resolving = new Set<string>();
  const failedInBackground = new Map<string, number>();

  /** Resolve in the background each of `repos` whose real path is not in yet,
   *  unless it is being resolved or failed within the retry time. */
  const resolveInBackground = (repos: string[]) => {
    for (const repo of repos) {
      if (realRepoPaths.has(repo) || resolving.has(repo)) continue;
      const at = failedInBackground.get(repo);
      if (at !== undefined && now() - at < REALPATH_RETRY_MS) continue;
      resolving.add(repo);
      void repoRealpathInBackground(repo)
        .catch(() => null)
        .then((real) => {
          resolving.delete(repo);
          if (real === null) {
            failedInBackground.set(repo, now());
            return;
          }
          failedInBackground.delete(repo);
          if (realRepoPaths.has(repo)) return;
          realRepoPaths.set(repo, slashed(real));
          located.clear(); // an answer from the strings may now be another
        });
    }
  };

  /** Locates one file, noting whether any path failed to resolve meanwhile. */
  const lookup = (filePath: string, knownRepoPaths: string[], spelledRepo: string | null) => {
    let failed = false;

    const realRepoPath = (repo: string): string | null => {
      const cached = realRepoPaths.get(repo);
      if (cached !== undefined) return cached;
      const real = repoRealpath(repo);
      if (real === null) {
        failed = true; // not remembered here: it may exist later
        return null;
      }
      const spelled = slashed(real);
      realRepoPaths.set(repo, spelled);
      return spelled;
    };

    const realFile = (): string | null => {
      const real = realFilePath(filePath, realpath);
      if (real === null) failed = true;
      return real;
    };

    /** The file in whichever of `roots` (real root -> known repo) holds it,
     *  the deepest, or undefined when none does; null for a root itself. */
    const inRealRoots = (real: string, roots: Map<string, string>) => {
      const root = repoContainingPath(real, [...roots.keys()]);
      if (root === null) return undefined;
      const inRoot = locationIn(root, real);
      return inRoot === null ? null : { repo: roots.get(root)!, filePath: inRoot.filePath };
    };

    const onDisk = (): RepoLocation | null => {
      const real = realFile();
      if (real === null) return null;
      // Real root -> the known repository spelled that way first.
      const repoOfRoot = new Map<string, string>();
      for (const repo of knownRepoPaths) {
        const root = realRepoPath(repo);
        if (root !== null && !repoOfRoot.has(root)) repoOfRoot.set(root, repo);
      }
      return inRealRoots(real, repoOfRoot) ?? null;
    };

    /** Inside `outer`, which the path starts with: the innermost repository
     *  holding the file on disk, resolving the file only when some known
     *  repository spelled otherwise lies inside `outer` on disk, as far as
     *  the real paths in so far tell. */
    const nestedIn = (outer: string): RepoLocation | null => {
      const asSpelled = locationIn(outer, filePath);
      const outerRoot = realRepoPaths.get(outer);
      if (outerRoot === undefined) return asSpelled;
      const outerFolder = outer.replace(/\/$/, "") + "/";
      const nested = new Map<string, string>();
      for (const repo of knownRepoPaths) {
        // One spelled inside `outer` would have matched the path by its string.
        if (repo === outer || repo.startsWith(outerFolder)) continue;
        const root = realRepoPaths.get(repo);
        if (root !== undefined && root.startsWith(outerRoot + "/") && !nested.has(root)) {
          nested.set(root, repo);
        }
      }
      if (nested.size === 0) return asSpelled;
      const real = realFile();
      if (real === null) return asSpelled;
      const inNested = inRealRoots(real, nested);
      return inNested === undefined ? asSpelled : inNested;
    };

    const location = spelledRepo === null ? onDisk() : nestedIn(spelledRepo);
    return { location, failed };
  };

  return (filePath, knownRepoPaths) => {
    const spelledRepo = repoContainingPath(filePath, knownRepoPaths);
    // Alone, the repository the path starts with has nothing nested in it.
    if (spelledRepo !== null && knownRepoPaths.length === 1) {
      return locationIn(spelledRepo, filePath);
    }
    const knownKey = knownRepoPaths.join("\0");
    if (knownKey !== locatedFor) {
      located.clear();
      locatedFor = knownKey;
    }
    if (spelledRepo !== null) resolveInBackground(knownRepoPaths);
    const cached = located.get(filePath);
    if (cached !== undefined && now() < cached.until) return cached.location;
    const { location, failed } = lookup(filePath, knownRepoPaths, spelledRepo);
    located.delete(filePath);
    if (located.size >= LOCATED_FILES_KEPT) located.delete(located.keys().next().value as string);
    // An answer some failure led to holds only until the failure is retried.
    const until = failed ? now() + REALPATH_RETRY_MS : Infinity;
    located.set(filePath, { location, until });
    return location;
  };
}

/** The locator inline blame and "open to the repo of the active editor" share. */
export const locateInKnownRepos: RepoLocator = createRepoLocator(defaultRealpath, {
  repoRealpath: knownRepoRealpath
});
