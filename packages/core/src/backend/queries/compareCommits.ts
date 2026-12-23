import type { SimpleGit } from "simple-git";

import type { GitFileChange, SelectionConflict, SelectionDiff } from "@ging/shared/backend/types";

import { parseDiffFileChanges, toPath, unquoteGitPath } from "./diffFileChanges";

const eolRegex = /\r\n|\r|\n/g;

/** The empty tree's name in each object format git has: a diff from it lists
 *  every file of the other side as added, which is what a range starting at a
 *  root commit shows. */
export const emptyTree: Record<string, string> = {
  sha1: "4b825dc642cb6eb9a060e54bf8d69288fbee4904",
  sha256: "6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321"
};

/** Who the temporary commits of a selection with holes are written as. Fixed,
 *  so that a user with no git identity set up still gets the diff: without one
 *  `commit-tree` refuses, and nothing about a read should depend on it. */
const tempIdentity = ["-c", "user.name=GING", "-c", "user.email=ging@localhost"];

type CompareCommitsInput = {
  /** The selection, in any order. */
  hashes: string[];
};

// `-c core.quotePath=false` keeps non-ASCII paths as raw UTF-8 (see commitDetails).
// The two-argument `diff-tree <from> <to>` form lists the changes between the two
// trees and prints no leading commit-hash line, so parsing starts at line 0.
function diffArgs(fromHash: string, toHash: string, stat: "--name-status" | "--numstat"): string[] {
  return [
    "-c",
    "core.quotePath=false",
    "diff-tree",
    stat,
    "-r",
    "--find-renames",
    "--diff-filter=AMDR",
    fromHash,
    toHash
  ];
}

async function diff(git: SimpleGit, fromHash: string, toHash: string): Promise<GitFileChange[]> {
  const [nameStatusLines, numStatLines] = await Promise.all([
    git.raw(diffArgs(fromHash, toHash, "--name-status")).then((o) => o.split(eolRegex)),
    git.raw(diffArgs(fromHash, toHash, "--numstat")).then((o) => o.split(eolRegex))
  ]);
  return parseDiffFileChanges(nameStatusLines, numStatLines, 0);
}

/** Commits per git call. Every selected hash goes on a command line, and a
 *  Shift-selected stretch can run to thousands: a hundred sha256 hashes and
 *  their separators stay well under Windows' 32767 characters. */
const HASHES_PER_CALL = 100;

function inCalls(hashes: string[]): string[][] {
  const parts: string[][] = [];
  for (let i = 0; i < hashes.length; i += HASHES_PER_CALL) {
    parts.push(hashes.slice(i, i + HASHES_PER_CALL));
  }
  return parts;
}

/** The outer commit `ask` finds among `hashes`, asking at most
 *  {@link HASHES_PER_CALL} of them at a time. `ask` answers for a part, or
 *  null when the part has none. The outer commit of the whole is the outer
 *  commit of whichever part holds it, and of the parts' answers together, so
 *  it is never missed; whatever is found is a candidate the caller checks
 *  against every selected commit. */
async function outerCandidate(
  hashes: string[],
  ask: (part: string[]) => Promise<string | null>
): Promise<string | null> {
  if (hashes.length <= HASHES_PER_CALL) return ask(hashes);
  const found = (await Promise.all(inCalls(hashes).map(ask))).filter((h) => h !== null);
  return found.length === 0 ? null : outerCandidate(found, ask);
}

function lines(output: string): string[] {
  return output.split(eolRegex).filter((l) => l !== "");
}

/**
 * The diff of a selection of commits (#553, ADR-0037): only what the selected
 * commits themselves changed. See `SelectionDiff` for the four answers.
 *
 * Everything is read off git, never off the rows the webview has loaded: the
 * outer commits are an ancestry question, and the range between them can run
 * past the loaded commit window.
 *
 * A read: the temporary commits a selection with holes needs are written as
 * loose objects only — no ref, no reflog, no index, no working tree — and left
 * to `git gc`.
 *
 * `result` is null when git fails for any other reason (an unknown hash).
 */
export async function compareCommits(
  git: SimpleGit,
  input: CompareCommitsInput
): Promise<{ result: SelectionDiff | null }> {
  try {
    return { result: await selectionDiff(git, input.hashes) };
  } catch {
    return { result: null };
  }
}

async function selectionDiff(git: SimpleGit, hashes: string[]): Promise<SelectionDiff> {
  if (hashes.length === 0) throw new Error("No commits selected");
  // Full hashes, so the selection compares with what git prints below.
  const resolved = await Promise.all(
    inCalls(hashes).map((part) => git.raw(["rev-parse", ...part.map((h) => h + "^{commit}")]))
  );
  const selected = [...new Set(resolved.flatMap(lines))];
  const isSelected = new Set(selected);

  // `T`: the only selected commit no other selected commit can reach.
  const tip = await outerCandidate(selected, async (part) => {
    const tips = lines(await git.raw(["merge-base", "--independent", ...part]));
    return tips.length === 1 ? tips[0] : null;
  });
  // `L`: a selected commit every other selected commit descends from is their
  // best common ancestor, so this names it when there is one. Unrelated
  // histories have no common ancestor: git exits non-zero with nothing on
  // stderr, which simple-git does not treat as an error — hence the
  // membership check rather than a catch.
  const bottom = await outerCandidate(selected, async (part) => {
    const best = (await git.raw(["merge-base", "--octopus", ...part])).trim();
    return part.includes(best) ? best : null;
  });
  if (tip === null || bottom === null) return { kind: "noOuter" };
  // The candidates are only candidates once the selection is too long for one
  // call: what makes them `L` and `T` is that every other selected commit
  // descends from `L` and reaches `T`, which is exactly `--ancestry-path`.
  const between = new Set(
    lines(await git.raw(["rev-list", "--ancestry-path", bottom + ".." + tip]))
  );
  if (selected.some((h) => h !== bottom && !between.has(h))) return { kind: "noOuter" };

  // `L^`, the first parent, or the empty tree for a root commit.
  const bottomParents = lines(await git.raw(["rev-list", "--parents", "-n", "1", bottom]))[0]
    .split(" ")
    .slice(1);
  const isRoot = bottomParents.length === 0;
  const base = isRoot ? await emptyTreeOf(git) : bottomParents[0];
  const rangeArgs = isRoot ? [tip] : [base + ".." + tip];

  const range = lines(await git.raw(["rev-list", ...rangeArgs]));
  if (range.length === isSelected.size && range.every((h) => isSelected.has(h))) {
    return { kind: "range", base, tip, fileChanges: await diff(git, base, tip) };
  }

  // Holes. Every selected commit lies in the range — a descendant of `L` that
  // `T` reaches — so the range's ancestry order is the order to apply them in.
  // `L` comes first, and applying it onto `L^` gives `L` itself, so it is the
  // starting point rather than a step.
  const order = lines(
    await git.raw(["rev-list", "--topo-order", "--reverse", ...rangeArgs])
  ).filter((h) => isSelected.has(h));
  let current = bottom;
  const conflicted = new Set<string>();
  for (const commit of order.slice(1)) {
    let merged: string;
    try {
      // The only step that needs git 2.40, so the only one whose failure may be
      // reported as such (as `checkBranchRedundancy` does for 2.38). A conflict
      // is no failure: git exits 1 but writes only to stdout, and simple-git
      // rejects only when stderr has something in it. `C^` is the first parent,
      // a merge commit's included.
      // eslint-disable-next-line no-await-in-loop -- each step applies onto the last one's result
      merged = await git.raw([
        "-c",
        "core.quotePath=false",
        "merge-tree",
        "--write-tree",
        "--name-only",
        "--merge-base=" + commit + "^",
        current,
        commit
      ]);
    } catch {
      return { kind: "unsupported" };
    }
    // Line 0 is the merged tree, written even on a conflict; it carries on, so
    // the other files still get their net diff. Then (`--name-only`) the
    // conflicted paths up to a blank line, then messages.
    const out = merged.split(eolRegex);
    for (let i = 1; i < out.length && out[i] !== ""; i++) {
      conflicted.add(toPath(unquoteGitPath(out[i])));
    }
    // `merge-tree` in git 2.40 takes commits, not trees, so each result is
    // wrapped in one to be the next step's `current`.
    // eslint-disable-next-line no-await-in-loop -- the next step applies onto this
    const written = await git.raw([
      ...tempIdentity,
      "commit-tree",
      "--no-gpg-sign",
      "-m",
      "GING selection diff",
      out[0].trim()
    ]);
    current = written.trim();
  }

  const fileChanges = (await diff(git, base, current)).filter(
    (c) => !conflicted.has(c.newFilePath) && !conflicted.has(c.oldFilePath)
  );
  const conflicts = await conflictCommits(git, [...conflicted].toSorted(), order, base, bottom);
  return { kind: "holes", base, tip: current, fileChanges, conflicts };
}

/** Each conflicted path with the selected commits that changed it — its new or
 *  old path in the commit's own diff against its first parent — in `order`. */
async function conflictCommits(
  git: SimpleGit,
  paths: string[],
  order: string[],
  base: string,
  bottom: string
): Promise<SelectionConflict[]> {
  if (paths.length === 0) return [];
  // `L`'s own parent is `base`: the empty tree for a root commit, which has no
  // `^` to name.
  const changes = await Promise.all(
    order.map(async (commit) => {
      const parent = commit === bottom ? base : commit + "^";
      const nameStatus = await git.raw(diffArgs(parent, commit, "--name-status"));
      return parseDiffFileChanges(nameStatus.split(eolRegex), [], 0);
    })
  );
  return paths.map((path) => ({
    path,
    commits: order.flatMap((hash, i) =>
      changes[i]
        .filter((c) => c.newFilePath === path || c.oldFilePath === path)
        .map((c) => ({
          hash,
          oldFilePath: c.oldFilePath,
          newFilePath: c.newFilePath,
          type: c.type
        }))
    )
  }));
}

async function emptyTreeOf(git: SimpleGit): Promise<string> {
  const format = (await git.raw(["rev-parse", "--show-object-format"])).trim();
  return emptyTree[format] ?? emptyTree.sha1;
}
