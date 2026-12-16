/* What the desktop page asks of the host to open a conflicted file one way
 * rather than the other (#411): the built-in merge editor, or the merge tool
 * configured for git. Imported by the host as well as the page, so it
 * touches nothing but its arguments. */

import type { RequestMessage } from "@ging/shared/types";
import { isRecord, type NoCommandShared } from "@ging/webview/desktop/protocolGuards";

/** The two ways a conflicted file opens. */
export type ConflictOpener = "mergeEditor" | "mergeTool";

export const isConflictOpener = (value: unknown): value is ConflictOpener =>
  value === "mergeEditor" || value === "mergeTool";

/** Page → host: a file of the graph's conflict banner, relative to the Tab's
 *  repository, opened the way the user picked from its menu. */
export type GraphOpenConflictRequest = {
  command: "graphOpenConflict";
  filePath: string;
  using: ConflictOpener;
};

/** Checked by the compiler: a request named like one of the graph's would be
 *  taken by the graph's dispatch for its own (ADR-0031). */
export const GRAPH_OPEN_CONFLICT_STAYS_APART: NoCommandShared<
  GraphOpenConflictRequest["command"],
  RequestMessage["command"]
> = true;

/** Whether `data`, posted by a Tab's page, is the banner's request. */
export function isGraphOpenConflictRequest(data: unknown): data is GraphOpenConflictRequest {
  return (
    isRecord(data) &&
    data.command === "graphOpenConflict" &&
    typeof data.filePath === "string" &&
    isConflictOpener(data.using)
  );
}
