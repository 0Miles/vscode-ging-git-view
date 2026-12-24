import type { SimpleGit } from "simple-git";

import { readPastWorktreeRemoval } from "@ging/core/backend/utils/gitError";
import type { WorktreeEntry } from "@ging/shared/backend/types";

const eolRegex = /\r?\n/;
const headsPrefix = "refs/heads/";

/** The bytes each of git's one-letter C escapes stands for. */
const C_ESCAPES: Record<string, number> = {
  a: 0x07,
  b: 0x08,
  t: 0x09,
  n: 0x0a,
  v: 0x0b,
  f: 0x0c,
  r: 0x0d,
  '"': 0x22,
  "\\": 0x5c
};

const utf8In = new TextDecoder();
const utf8Out = new TextEncoder();

/** `text` as git meant it: one it C-quoted (`quote_c_style`, which wraps in
 *  double quotes text holding a byte past ASCII, a control character, a
 *  double quote or a backslash) has its escapes undone and its bytes read as
 *  UTF-8; any other is as it stands (#511). */
function cUnquote(text: string): string {
  if (text.length < 2 || !text.startsWith('"') || !text.endsWith('"')) return text;
  const inner = text.slice(1, -1);
  const bytes: number[] = [];
  let i = 0;
  while (i < inner.length) {
    const letter = inner[i + 1];
    const octal = inner.slice(i + 1, i + 4);
    if (inner[i] !== "\\") {
      // A run up to the next escape, encoded whole: a character outside the
      // BMP is two UTF-16 units, never split.
      const next = inner.indexOf("\\", i);
      const end = next === -1 ? inner.length : next;
      bytes.push(...utf8Out.encode(inner.slice(i, end)));
      i = end;
    } else if (letter !== undefined && C_ESCAPES[letter] !== undefined) {
      bytes.push(C_ESCAPES[letter]);
      i += 2;
    } else if (/^[0-3][0-7]{2}$/.test(octal)) {
      bytes.push(parseInt(octal, 8));
      i += 4;
    } else {
      // Not an escape git writes: the backslash as it stands.
      bytes.push(0x5c);
      i += 1;
    }
  }
  return utf8In.decode(new Uint8Array(bytes));
}

/** What follows `name` on an attribute line that may carry a reason: `null`
 *  for the bare word, the reason after a space (unquoted: git C-quotes one
 *  with a byte past ASCII, a double quote or a backslash), `undefined` for
 *  another line. */
function withReason(line: string, name: string): string | null | undefined {
  if (line === name) return null;
  return line.startsWith(name + " ") ? cUnquote(line.slice(name.length + 1)) : undefined;
}

/**
 * Parse the output of `git worktree list --porcelain` into ordered entries.
 *
 * Records are separated by a blank line; each line is an attribute. The first
 * record is always the main worktree — a bare one when the repository is
 * bare, linked worktrees following it all the same. Exported separately from
 * the git call so it can be unit-tested against captured fixtures without
 * spawning git.
 */
export function parseWorktreeList(stdout: string): WorktreeEntry[] {
  const entries: WorktreeEntry[] = [];
  // Records are separated by a blank line; each record opens with `worktree <path>`.
  for (const block of stdout.split(/\r?\n\r?\n/)) {
    const lines = block.split(eolRegex).filter((line) => line !== "");
    const first = lines.find((line) => line.startsWith("worktree "));
    if (!first) continue;
    const entry: WorktreeEntry = {
      path: first.slice("worktree ".length),
      head: null,
      branch: null,
      detached: false,
      bare: false,
      locked: false,
      lockedReason: null,
      prunable: false,
      prunableReason: null
    };
    for (const line of lines) {
      const locked = withReason(line, "locked");
      const prunable = withReason(line, "prunable");
      if (line.startsWith("HEAD ")) {
        entry.head = line.slice("HEAD ".length);
      } else if (line.startsWith("branch ")) {
        const ref = line.slice("branch ".length);
        entry.branch = ref.startsWith(headsPrefix) ? ref.slice(headsPrefix.length) : ref;
      } else if (line === "detached") {
        entry.detached = true;
      } else if (line === "bare") {
        entry.bare = true;
      } else if (locked !== undefined) {
        entry.locked = true;
        entry.lockedReason = locked;
      } else if (prunable !== undefined) {
        entry.prunable = true;
        entry.prunableReason = prunable;
      }
    }
    entries.push(entry);
  }
  return entries;
}

/** Every worktree of the repository `git` is bound to, the main one first.
 *  Throws when git cannot list them: the caller decides what that means. One
 *  removed meanwhile is no such failure: they are listed again (#800). */
export async function listWorktrees(git: SimpleGit): Promise<WorktreeEntry[]> {
  return parseWorktreeList(
    await readPastWorktreeRemoval(async () => git.raw(["worktree", "list", "--porcelain"]))
  );
}
