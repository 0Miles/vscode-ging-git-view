/* A Tab page's first commit row drawn, told to its host (#490): how long
 * after the page started, by the page's own clock, its graph drew the first
 * row of `#commitTable`. The host writes it to its log beside its own steps of
 * the first graph (apps/desktop/src/firstGraphTimes.ts), so a first graph
 * slow on a loaded machine says where its time went, the page's share
 * included. Imported by the host as well as the page. */

import type { RequestMessage } from "@ging/shared/types";

import { isRecord, type NoCommandShared } from "./protocolGuards";

/** The page's time, in milliseconds since it started (`performance.now()`),
 *  at which its graph drew its first commit row. */
export type FirstCommitRowDrawn = { command: "firstCommitRowDrawn"; ms: number };

/** Kept apart from the graph's requests (ADR-0031). */
export const FIRST_COMMIT_ROW_COMMANDS_STAY_APART: NoCommandShared<
  FirstCommitRowDrawn["command"],
  RequestMessage["command"]
> = true;

/** Whether `data`, posted by a Tab's page, is its first commit row's time. */
export function isFirstCommitRowDrawn(data: unknown): data is FirstCommitRowDrawn {
  return (
    isRecord(data) &&
    data.command === "firstCommitRowDrawn" &&
    typeof data.ms === "number" &&
    Number.isFinite(data.ms) &&
    data.ms >= 0
  );
}

const COMMIT_ROW = "#commitTable tr.commit";

/** Tell the host, once, when `doc`'s graph draws its first commit row: at
 *  once when it has one already. */
export function reportFirstCommitRow(
  doc: Document,
  post: (message: FirstCommitRowDrawn) => void,
  now: () => number = () => performance.now()
): void {
  const report = () => post({ command: "firstCommitRowDrawn", ms: now() });
  if (doc.querySelector(COMMIT_ROW) !== null) {
    report();
    return;
  }
  const observer = new MutationObserver(() => {
    if (doc.querySelector(COMMIT_ROW) === null) return;
    observer.disconnect();
    report();
  });
  observer.observe(doc, { childList: true, subtree: true });
}
