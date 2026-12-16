import type { SimpleGit } from "simple-git";

import { type ChildRebaseRecords, runChildRebase } from "@ging/core/backend/childRebaseRecord";
import type { ActionPayload, RebaseChildren } from "@ging/shared/backend/types";
import {
  rebaseChildrenTodo,
  type ChildCommit,
  type ChildReplay
} from "@ging/shared/backend/utils/rebaseChildrenTodo";

/** Rebase the currently checked-out branch onto `obj` (a branch name or commit
 *  hash). On conflict git stops mid-rebase and the error is surfaced. */
export async function rebaseOn(
  git: SimpleGit,
  input: ActionPayload<"rebaseOn">,
  signCommits: boolean = false
): Promise<void> {
  // `-S` GPG/SSH-signs the rebased commits.
  await git.rebase(signCommits ? ["-S", input.obj] : [input.obj]);
}

/**
 * Replay the commits in `upstream..tip` onto `newBase` — `git rebase --onto`.
 *
 * `upstream` is the exclusive lower bound of the range, so it must be the
 * ancestor of the two commits the caller selected; the webview resolves that
 * order before sending. `tip` is spelled as a branch name whenever one points
 * at that commit, which is what makes git move the branch; given a raw hash git
 * leaves HEAD detached at the replayed tip instead.
 */
export async function rebaseOnto(
  git: SimpleGit,
  input: ActionPayload<"rebaseOnto">,
  signCommits: boolean = false
): Promise<void> {
  const args = ["rebase"];
  if (signCommits) args.push("-S"); // GPG/SSH-sign the replayed commits
  args.push("--onto", input.newBase, input.upstream, input.tip);
  await git.raw(args);
}

/** What the action needs from the sequence editor: stage a todo, and afterwards
 *  say whether git actually consumed it. Kept as an interface so the action can
 *  be tested without the extension host's file plumbing. */
export interface RebaseTodoStager {
  stage(todo: string): void;
  wasApplied(): boolean;
  discard(): void;
}

/**
 * Replay a chosen subset of a range — `git rebase -i` with a todo we write.
 *
 * Only reached when the subset is a shape a range cannot spell: a gap in the
 * middle, or the newest commits dropped (see `planRebase`). `tip` is spelled as
 * a branch name whenever one points at it, which is what makes git move the
 * branch rather than leave the replay on a detached HEAD.
 *
 * The staged todo is verified afterwards. If git never asked our sequence
 * editor for it, every commit would have been kept and the rebase would look
 * like it worked — so that case is turned into a failure rather than reported
 * as success.
 */
export async function rebaseInteractive(
  git: SimpleGit,
  input: ActionPayload<"rebaseInteractive">,
  options: { signCommits?: boolean; stager: RebaseTodoStager }
): Promise<void> {
  const { stager } = options;
  stager.stage(input.todo);
  const args = ["rebase", "--interactive"];
  if (options.signCommits === true) args.push("-S"); // GPG/SSH-sign the replayed commits
  args.push("--onto", input.newBase, input.upstream);
  if (input.tip !== null) args.push(input.tip);
  try {
    await git.raw(args);
  } catch (e: unknown) {
    // git's own failure is the truth here — a conflict stops the rebase long
    // after the todo was read. Clear any todo it never got to, and let the real
    // error through rather than replacing it with a guess about the editor.
    stager.discard();
    throw e;
  }
  // git returned successfully, so a surviving staged todo can only mean the
  // sequence editor never ran: every commit was kept and nothing was dropped.
  if (!stager.wasApplied()) {
    stager.discard();
    throw new Error(
      "The prepared rebase todo never reached git, so no commits were dropped. Nothing was changed as requested."
    );
  }
}

/** The 子分支 query (`rebaseChildren`), asked again just before the move. */
export type FindChildren = (
  git: SimpleGit,
  range: { upstream: string; tip: string }
) => Promise<RebaseChildren | null>;

/** A chosen child branch that can no longer be moved as the user agreed to:
 *  the move is refused before git runs, so no ref has changed. */
export class ChildrenRefusedError extends Error {}

/**
 * Rebase `upstream..tip` onto `newBase` as the user ticked it, and carry the
 * chosen 子分支 along in the same interactive rebase (ADR-0038).
 *
 * The query is asked again first. Any chosen branch that is no longer where the
 * user saw it, or that the query would now leave behind, refuses the whole move
 * before git runs: what the user agreed to was those branches at those commits
 * (ADR-0019). Then each child's commits are read from git — they are usually
 * outside the loaded commit window, which is why the todo is written here and
 * not in the webview — and the todo runs through {@link rebaseInteractive}, so
 * the staged-todo and signing rules are that action's.
 *
 * Resolves to the chosen children it moved, when it finished without stopping
 * (#702). Stopped on a conflict, it rejects with git's error, and the children
 * are named by the Continue that finishes it (`continueOperation`).
 */
export async function rebaseWithChildren(
  git: SimpleGit,
  input: ActionPayload<"rebaseWithChildren">,
  options: {
    signCommits?: boolean;
    stager: RebaseTodoStager;
    findChildren: FindChildren;
    records?: ChildRebaseRecords;
  }
): Promise<string[]> {
  const tip = input.tip ?? "HEAD";
  const children =
    input.children.length === 0 ? [] : await chosenChildren(git, input, tip, options.findChildren);
  const rebase = () =>
    rebaseInteractive(
      git,
      {
        newBase: input.newBase,
        upstream: input.upstream,
        tip: input.tip,
        todo: rebaseChildrenTodo(input.picks, children)
      },
      options
    );
  if (children.length === 0) {
    await rebase();
    return [];
  }
  // Recorded as it starts (#702), so the action that finishes it — this one,
  // or a Continue after a conflict — can name the children it moved.
  return runChildRebase(git, { tip, children: input.children }, rebase, options.records);
}

/** The chosen children as the todo needs them, parent child first — or a
 *  refusal, before anything has run, when any of them is not where the user saw
 *  it or can no longer be carried. */
async function chosenChildren(
  git: SimpleGit,
  input: ActionPayload<"rebaseWithChildren">,
  tip: string,
  findChildren: FindChildren
): Promise<ChildReplay[]> {
  const now = await findChildren(git, { upstream: input.upstream, tip });
  if (now === null) {
    throw new ChildrenRefusedError(
      "Could not read the branches that grow from this rebase again, so none were moved."
    );
  }
  if (!now.supported) {
    throw new ChildrenRefusedError(
      "This git is older than 2.38, which cannot move other branches with a rebase. Nothing was changed."
    );
  }
  const chosen: { name: string; tip: string; order: number }[] = [];
  for (const { name, expectedTip } of input.children) {
    const skipped = now.skipped.find((branch) => branch.name === name);
    const order = now.children.findIndex((branch) => branch.name === name);
    const current = order === -1 ? undefined : now.children[order];
    if (skipped !== undefined || current === undefined || current.tip !== expectedTip) {
      throw new ChildrenRefusedError(
        `Branch ${name} changed since the rebase dialog was opened${skipped === undefined ? "" : ` (now ${skipped.reason})`}. Nothing was changed; open the dialog again.`
      );
    }
    chosen.push({ name, tip: current.tip, order });
  }
  // A nested child after its parent child: the parent's section then holds the
  // commits they share, and the nested one resets into it.
  chosen.sort((a, b) => a.order - b.order);

  return Promise.all(
    chosen.map(
      async (child): Promise<ChildReplay> => ({
        name: child.name,
        tip: child.tip,
        commits: await childCommits(git, tip, child.tip)
      })
    )
  );
}

/** `<tip>..<childTip>` oldest first, with parents and subjects — the child's
 *  side of the history, which the parent's tip cannot reach. Read at the hash
 *  the query just confirmed, not the branch name, so it is the same commit. */
async function childCommits(git: SimpleGit, tip: string, childTip: string): Promise<ChildCommit[]> {
  const out = await git.raw([
    "log",
    "--topo-order",
    "--reverse",
    "--format=%H%x1f%P%x1f%s",
    `${tip}..${childTip}`,
    "--"
  ]);
  return out
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => {
      const [hash, parents, message] = line.split("\x1f");
      return { hash, message, parentHashes: parents === "" ? [] : parents.split(" ") };
    });
}
