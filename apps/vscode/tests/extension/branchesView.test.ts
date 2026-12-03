import * as assert from "node:assert";

import * as vscode from "vscode";

import {
  type BranchTreeLeaf,
  type BranchTreeNode,
  buildBranchTree
} from "@ging/shared/backend/utils/branchTree";
import { branchLeafIcon } from "@ging/vscode/extension/branchesView";

// The Branches view's leaf icons in the extension host (#508): a branch another
// worktree has checked out wears the worktree codicon; the head keeps its check.

const flatten = (nodes: readonly BranchTreeNode[]): BranchTreeLeaf[] =>
  nodes.flatMap((node) => (node.type === "leaf" ? [node] : flatten(node.children)));

suite("Branches view leaf icons", () => {
  const worktreeIcon = {
    light: vscode.Uri.file("/ext/resources/icons/worktree-light.svg"),
    dark: vscode.Uri.file("/ext/resources/icons/worktree-dark.svg")
  };
  const leaves = flatten(
    buildBranchTree(["main", "held", "free", "remotes/origin/held"], "main", {
      merged: new Set(),
      inactive: new Set(),
      hidable: new Set(),
      dates: {},
      // The host never lists the head here; a stray entry for it must not
      // outrank the check either.
      checkedOutElsewhere: { held: "/wt/held", main: "/wt/main" }
    })
  );
  const iconOf = (ref: string) =>
    branchLeafIcon(leaves.find((leaf) => leaf.branch === ref)!, worktreeIcon);
  const themeIconId = (icon: unknown) =>
    icon instanceof vscode.ThemeIcon ? icon.id : "(not a theme icon)";

  test("a branch another worktree has checked out wears the worktree icon, for each theme", () => {
    assert.deepStrictEqual(iconOf("held"), worktreeIcon);
  });

  test("the head keeps its check, a free branch its branch icon, a remote its cloud", () => {
    assert.strictEqual(themeIconId(iconOf("main")), "check");
    assert.strictEqual(themeIconId(iconOf("free")), "git-branch");
    assert.strictEqual(themeIconId(iconOf("remotes/origin/held")), "cloud");
  });
});
