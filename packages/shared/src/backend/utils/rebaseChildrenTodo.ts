/**
 * The todo for a rebase that carries its **子分支** along: the parent chain as
 * the user ticked it, and every chosen child branch re-attached to where its
 * fork point lands in the rewritten chain — all in one interactive rebase, so
 * git's sequencer holds the state and `--abort` puts every branch back at once
 * (ADR-0038).
 *
 * The todo is written here, in the backend, because the child branches' commits
 * usually sit outside the loaded commit window: the webview never saw them.
 *
 * Shape of what comes out:
 *
 * ```
 * label onto                      ← only when something attaches to <newBase>
 * pick  a1 …
 * label fork-<a1>                 ← a child forks here
 * drop  a2 …                      ← dropped commits stay listed (ADR-0023)
 * pick  a3 …
 * label tip                       ← the parent's rewritten tip
 * reset fork-<a1>
 * pick  b1 …
 * update-ref refs/heads/child-b
 * reset tip                       ← git moves the parent branch to HEAD at the end
 * ```
 *
 * The closing `reset tip` is load-bearing: an interactive rebase ends by
 * pointing the branch it is rebasing (`head-name`) at whatever HEAD is when the
 * todo runs out. Without it the parent branch would land on the last child's
 * tip.
 */

import { todoLine, type RebaseCommit } from "@ging/shared/backend/utils/rebasePlan";

/** A commit on a child branch: one line of `git rev-list --topo-order
 *  --reverse --parents <tip>..<child>`, plus its subject for the todo comment. */
export type ChildCommit = {
  hash: string;
  /** Only ever written as a comment to the right of the hash. */
  message: string;
  parentHashes: readonly string[];
};

/** One child branch the user chose to carry along. */
export type ChildReplay = {
  /** The branch name, without `refs/heads/`. */
  name: string;
  /** The commit the branch points at — what the user saw and the backend
   *  re-checked. Needed on its own for a child with no commits of its own,
   *  whose tip is a commit of the parent chain or of another child. */
  tip: string;
  /** `<tip>..<child>`, **oldest first**: every commit on the branch that the
   *  parent's tip cannot reach. For a nested child this includes the commits it
   *  shares with its parent child; those are placed once, by whichever child
   *  comes first, and the other one attaches to their new copy. */
  commits: readonly ChildCommit[];
};

/** Where a branch ends up in the todo: right after the line that leaves HEAD at
 *  the new copy of a commit, or at `<newBase>` before any line has run. */
type Slot = { kind: "onto" } | { kind: "after"; line: number };

function sameSlot(a: Slot, b: Slot): boolean {
  return a.kind === "onto" ? b.kind === "onto" : b.kind === "after" && a.line === b.line;
}

/** The label `reset` names to reach `<newBase>`; the todo defines it first. */
const ONTO_LABEL = "onto";
/** The label for the parent's rewritten tip, which the todo returns to last. */
const TIP_LABEL = "tip";

/**
 * Build the todo.
 *
 * `chain` is the parent's replay list, **oldest first**, with the user's
 * ticks — the same list {@link rebaseTodo} writes. `children` are the chosen
 * child branches. A branch that is not in `children` does not appear in the
 * todo at all, and so stays where it is.
 *
 * Where a child attaches: to the new copy of its fork point. When the fork
 * point was dropped, to the nearest kept commit before it in the todo — which
 * is its nearest kept ancestor in the rewritten, linear history — and when
 * nothing before it was kept, to `<newBase>`, spelled as the `onto` label.
 * Commits the user dropped from the chain are thereby gone from the children
 * too.
 *
 * Throws when a child's commits are not one line of non-merge commits growing
 * out of something already placed: the backend refuses such a branch before it
 * gets here (`containsMerge`, a fork point outside the range), so reaching it
 * means the input is wrong, and a todo built from it would move commits nobody
 * was shown.
 */
export function rebaseChildrenTodo(
  chain: readonly Pick<RebaseCommit, "hash" | "message" | "keep">[],
  children: readonly ChildReplay[]
): string {
  /** Every pick / drop line, chain first and then each child section in turn. */
  const entries: { hash: string; message: string; keep: boolean }[] = [...chain];
  /** Which entry each placed commit is. */
  const placed = new Map<string, number>(chain.map((commit, i) => [commit.hash, i]));

  /** The slot a commit's new copy is in: right after its own line when it was
   *  kept; otherwise after the nearest kept line before it, or `<newBase>`.
   *  Only the chain has dropped lines, so the walk back stays in the chain. */
  const slotOf = (hash: string, owner: string): Slot => {
    const at = placed.get(hash);
    if (at === undefined) {
      throw new Error(
        `Child branch ${owner} does not grow out of the commits being rebased (${hash} is not among them).`
      );
    }
    for (let line = at; line >= 0; line--) {
      if (entries[line].keep) return { kind: "after", line };
    }
    return { kind: "onto" };
  };

  /** Child sections, in order: the slot each one resets to, and its entries. */
  const sections: { from: Slot; first: number; end: number }[] = [];
  /** Branches to point at a slot, in the order they were given. */
  const refUpdates: { slot: Slot; name: string }[] = [];

  for (const child of children) {
    const own = child.commits.filter((commit) => !placed.has(commit.hash));
    if (own.length === 0) {
      // Nothing of its own left to replay: the branch just follows its tip.
      refUpdates.push({ slot: slotOf(child.tip, child.name), name: child.name });
      continue;
    }
    if (own[own.length - 1].hash !== child.tip) {
      throw new Error(`Child branch ${child.name}'s commits do not end at its tip ${child.tip}.`);
    }
    own.forEach((commit, i) => {
      if (commit.parentHashes.length !== 1) {
        throw new Error(`Child branch ${child.name} has a merge commit (${commit.hash}).`);
      }
      if (i > 0 && commit.parentHashes[0] !== own[i - 1].hash) {
        throw new Error(`Child branch ${child.name}'s commits are not one line (${commit.hash}).`);
      }
    });
    // Resolved before this child's own commits are placed: its first commit's
    // parent is somewhere earlier, never in its own section.
    const from = slotOf(own[0].parentHashes[0], child.name);
    const first = entries.length;
    for (const commit of own) {
      placed.set(commit.hash, entries.length);
      entries.push({ hash: commit.hash, message: commit.message, keep: true });
    }
    sections.push({ from, first, end: entries.length });
    refUpdates.push({ slot: { kind: "after", line: entries.length - 1 }, name: child.name });
  }

  // What each slot needs woven in after it: a label when a section resets to
  // it, then the update-refs of the branches that end there.
  const labelOf = (slot: Slot) =>
    slot.kind === "onto" ? ONTO_LABEL : `fork-${entries[slot.line].hash}`;
  const after = (slot: Slot): string[] => [
    ...(sections.some((section) => sameSlot(section.from, slot)) ? [`label ${labelOf(slot)}`] : []),
    ...refUpdates
      .filter((update) => sameSlot(update.slot, slot))
      .map((update) => `update-ref refs/heads/${update.name}`)
  ];
  const linesFor = (from: number, end: number): string[] => {
    const out: string[] = [];
    for (let line = from; line < end; line++) {
      const entry = entries[line];
      out.push(todoLine(entry.keep ? "pick" : "drop", entry), ...after({ kind: "after", line }));
    }
    return out;
  };

  const todo = [...after({ kind: "onto" }), ...linesFor(0, chain.length)];
  if (sections.length > 0) {
    todo.push(`label ${TIP_LABEL}`);
    for (const section of sections) {
      todo.push(`reset ${labelOf(section.from)}`, ...linesFor(section.first, section.end));
    }
    todo.push(`reset ${TIP_LABEL}`);
  }
  return todo.join("\n") + "\n";
}
