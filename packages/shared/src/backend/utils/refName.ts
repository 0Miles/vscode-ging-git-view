/* What a ref name may not be (#509): one rule for the host and the page,
 * asked one way (#616). The graph's dialogs check what is typed against it
 * (gitGraphView.ts), and the host's prompts — the desktop's Add Worktree —
 * check theirs. It is git's `check-ref-format` rules as a page can test them
 * without asking git. */

/** Matches what makes a non-empty ref name invalid. Not global, so `test`
 *  keeps no `lastIndex` between names. Private: the empty name is invalid
 *  too, which the pattern alone does not say. */
const REF_INVALID = /^[-/].*|[\\" ><~^:?*[]|\.\.|\/\/|\/\.|@{|[./]$|\.lock$|^@$/;

/** Whether `name` cannot be a branch or tag name: empty, or one git's rules
 *  refuse. */
export function isRefNameInvalid(name: string): boolean {
  return name === "" || REF_INVALID.test(name);
}
