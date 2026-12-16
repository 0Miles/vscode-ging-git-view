/*---------------------------------------------------------------------------------------------
 *  What git's GIT_SEQUENCE_EDITOR helper does: it replaces the todo git
 *  generated for an interactive rebase with the one the host staged. Run as a
 *  Node program of its own (`sequenceEditorMain`, VS Code) or inside the
 *  desktop app's main process (its helper mode, ADR-0039).
 *--------------------------------------------------------------------------------------------*/

import * as fs from "node:fs";

import type { HelperOutput } from "@ging/core/extension/askpass/askpassHelper";

/**
 * Copy the staged todo over git's, the file `args[0]` names, then delete the
 * staged file. Returns the exit code: 0, or 1 after saying why on `stderr`.
 *
 * The delete is the contract, not tidiness. GIT_SEQUENCE_EDITOR is set for
 * every git child the extension spawns, so the staged file is the only thing
 * that says "this particular rebase wants a todo of its own": present means
 * replace, absent means leave git's alone. Removing it on use makes the file's
 * survival a fact the caller can test — a staged todo still sitting there after
 * git returned means this helper never ran, and the caller reports that rather
 * than letting a rebase that silently kept every commit pass for success.
 */
export function runSequenceEditor(
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  stderr: HelperOutput = process.stderr
): number {
  const todoPath = args[0];
  if (todoPath === undefined) {
    stderr.write("No todo path was passed to the sequence editor.\n");
    return 1;
  }
  const staged = env["GING_REBASE_TODO"];
  // Nothing staged: an interactive rebase this extension did not prepare, so
  // git's own todo stands.
  if (staged === undefined || staged === "" || !fs.existsSync(staged)) return 0;
  try {
    fs.copyFileSync(staged, todoPath);
    fs.unlinkSync(staged);
  } catch (e: unknown) {
    stderr.write("Could not apply the prepared rebase todo.\n");
    stderr.write(String(e) + "\n");
    return 1;
  }
  return 0;
}
