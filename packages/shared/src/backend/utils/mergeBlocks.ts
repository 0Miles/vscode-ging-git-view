import type { MergeBlock, MergeChoice } from "@ging/shared/backend/types";

/** The line break a conflict's own text uses: CRLF when any of its three sides
 *  has one, as git writes the markers of a CRLF file. */
function lineBreakOf(block: Extract<MergeBlock, { kind: "conflict" }>): string {
  return /\r\n/.test(block.ours + block.base + block.theirs) ? "\r\n" : "\n";
}

/** `text` ending in a line break, unless it is empty: a file's last line may
 *  have none, and something is about to follow it. */
function asLines(text: string, lineBreak: string): string {
  return text === "" || text.endsWith("\n") ? text : text + lineBreak;
}

/**
 * The merge result the user's choices make of `blocks` (#703): the merged
 * text as it is, and each conflict block as its choice — `choices[i]` for the
 * i-th conflict block, counting conflicts only — says:
 *
 * - `ours` or `theirs`: that side's text.
 * - `both`: ours, then theirs.
 * - `none`, or no choice given: the block left unresolved, written with the
 *   standard conflict markers (`<<<<<<< ours`, `=======`, `>>>>>>> theirs`)
 *   around the two sides, so what still needs resolving is in the file as git
 *   itself would have left it.
 *
 * A side whose last line ends the file without a newline gets one before
 * anything that follows it, and only then.
 */
export function resolveMergeBlocks(
  blocks: readonly MergeBlock[],
  choices: readonly MergeChoice[]
): string {
  let conflictIndex = 0;
  return blocks
    .map((block) =>
      block.kind === "merged" ? block.text : resolved(block, choices[conflictIndex++] ?? "none")
    )
    .join("");
}

/** `block` as `choice` resolves it (see `resolveMergeBlocks`). */
function resolved(block: Extract<MergeBlock, { kind: "conflict" }>, choice: MergeChoice): string {
  const lineBreak = lineBreakOf(block);
  switch (choice) {
    case "ours":
      return block.ours;
    case "theirs":
      return block.theirs;
    case "both":
      return block.theirs === "" ? block.ours : asLines(block.ours, lineBreak) + block.theirs;
    case "none":
      return (
        `<<<<<<< ours${lineBreak}` +
        asLines(block.ours, lineBreak) +
        `=======${lineBreak}` +
        asLines(block.theirs, lineBreak) +
        `>>>>>>> theirs${lineBreak}`
      );
  }
}
