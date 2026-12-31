import type { SimpleGit } from "simple-git";

import type { CommitOrdering } from "@ging/shared/backend/types";

import { upstreamRefs } from "./upstreamRefs";

const commitOrderFlag: Record<CommitOrdering, string> = {
  date: "--date-order",
  "author-date": "--author-date-order",
  topo: "--topo-order"
};

export function gitLogTraversalArgs(
  commitOrder: CommitOrdering,
  onlyFollowFirstParent: boolean
): string[] {
  return onlyFollowFirstParent
    ? [commitOrderFlag[commitOrder], "--first-parent"]
    : [commitOrderFlag[commitOrder]];
}

export type GitLogScope = {
  branchNames: string[];
  showRemoteBranches: boolean;
  hiddenRemotes: string[];
  includeTagOnlyCommits?: boolean;
  includeReflogCommits?: boolean;
  /** Also walk the upstreams of the local branches named. They widen what is
   *  read and nothing else: the branch filter stays as the user made it
   *  (ADR-0050). */
  includeUpstreams?: boolean;
};

function showsAllBranches(branchNames: string[]): boolean {
  return branchNames.length === 0 || branchNames.includes("");
}

/** Whether the scope's log walks the reflogs (`--reflog`). That reaches
 *  `refs/stash`'s own reflog, so every stash is then one of the log's entries. */
export function gitLogScopeReachesReflogs(
  scope: Pick<GitLogScope, "branchNames" | "includeReflogCommits">
): boolean {
  return scope.includeReflogCommits === true && showsAllBranches(scope.branchNames);
}

/** Build the revision arguments shared by bounded and unbounded graph queries. */
export async function gitLogScopeArgs(git: SimpleGit, scope: GitLogScope): Promise<string[]> {
  const args: string[] = [];
  const globs = scope.branchNames
    .filter((branch) => branch.startsWith("glob:"))
    .map((branch) => branch.slice(5));
  const named = scope.branchNames.filter((branch) => branch !== "" && !branch.startsWith("glob:"));

  if (!showsAllBranches(scope.branchNames)) {
    for (const glob of globs) {
      args.push("--branches=" + glob);
      if (scope.showRemoteBranches) {
        for (const remote of scope.hiddenRemotes) args.push("--exclude=" + remote + "/*");
        args.push("--remotes=" + glob);
      }
    }
    // With remote branches not shown, an upstream's commits would be drawn
    // without the label that says whose they are.
    const upstreams =
      scope.includeUpstreams && scope.showRemoteBranches && named.length > 0
        ? await upstreamRefs(git, named, scope.hiddenRemotes)
        : [];
    if (named.length > 0) args.push(...named, ...upstreams, "--");
    return args;
  }

  args.push("--branches");
  if (scope.includeTagOnlyCommits) args.push("--tags");
  if (scope.showRemoteBranches) {
    for (const remote of scope.hiddenRemotes) args.push("--exclude=" + remote + "/*");
    args.push("--remotes");
  }
  if (gitLogScopeReachesReflogs(scope)) args.push("--reflog");
  args.push("HEAD");
  return args;
}
