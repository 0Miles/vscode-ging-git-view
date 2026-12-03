/* What a ref name may not be (#509): one rule for the host and the page.
 * The graph's dialogs check what is typed against it (gitGraphView.ts), and
 * the host's prompts — the desktop's Add Worktree — check theirs. It is git's
 * `check-ref-format` rules as a page can test them without asking git. */

/** Matches what makes a ref name invalid. Global, as the graph's dialogs use
 *  it with `match`: never call `test` on it, which keeps `lastIndex`. */
export const refInvalid = /^[-/].*|[\\" ><~^:?*[]|\.\.|\/\/|\/\.|@{|[./]$|\.lock$|^@$/g;

/** Whether `name` cannot be a branch or tag name: empty, or caught by
 *  `refInvalid`. */
export function isRefNameInvalid(name: string): boolean {
  return name === "" || name.match(refInvalid) !== null;
}
