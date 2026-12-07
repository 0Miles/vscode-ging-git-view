/* A Tab page's first graph, timed step by step into the log (#490). On a
 * loaded machine the E2E's wait for it once ran past 5 s, the page still
 * saying Loading…, with nothing in the log past `launch: opening` to say
 * where the time went. Each step now gets one line, in the form the E2E's
 * own step times take (`phaseC step <s>s: <step>`, #473):
 *
 *   page to loadBranches asked  the page loading, until its graph asks for
 *                               its branches: the webview starting up
 *   loadBranches                that request, until it is answered
 *   loadCommits                 the graph's request for its commits, until
 *                               it is answered
 *   git log                     the `git log` that answer runs, from its
 *                               spawn until its output closed
 *   page to first commit row    the page starting, until its graph drew its
 *                               first commit row, as the page tells it
 *                               (`firstCommitRowDrawn`)
 *
 * Once per page load: a page loaded anew times its first graph again. */

import type { GitCommandHandler } from "@ging/core/backend/gitClient";
import { subcommand } from "@ging/core/backend/gitRun";

export type FirstGraphTimes = {
  /** The page is loading, the first time or anew. */
  pageLoading(): void;
  /** A request of the page's, as it arrives. */
  asked(message: { command: string }): void;
  /** A message posted to the page. */
  answered(message: { command: string }): void;
  /** The graph's git client's command handler. */
  spawned: GitCommandHandler;
  /** The page drew its first commit row `ms` after it started, by its own
   *  clock. */
  drawn(ms: number): void;
};

/** The requests whose first answer is a step of the first graph. */
const LOADS = new Set(["loadBranches", "loadCommits"]);

export function createFirstGraphTimes(
  log: (line: string) => void,
  now: () => number = Date.now
): FirstGraphTimes {
  let pageStart = now();
  /** When each of `LOADS` was first asked, this page load. */
  let asked = new Map<string, number>();
  /** The steps logged, this page load. */
  let logged = new Set<string>();
  /** Whether this page load's git log has been spawned. */
  let logSpawned = false;

  /** Log `step` once per page load, as taking `ms`. */
  const took = (step: string, ms: number) => {
    if (logged.has(step)) return;
    logged.add(step);
    log(`firstGraph step ${(ms / 1000).toFixed(1)}s: ${step}`);
  };
  /** Log `step` once per page load, as the time since `from`. */
  const timed = (step: string, from: number) => took(step, now() - from);

  return {
    pageLoading() {
      pageStart = now();
      // New sets, not cleared ones: a git log of the old page's, still out,
      // logs into the old ones.
      asked = new Map();
      logged = new Set();
      logSpawned = false;
    },
    asked({ command }) {
      if (!LOADS.has(command) || asked.has(command)) return;
      asked.set(command, now());
      if (command === "loadBranches") timed("page to loadBranches asked", pageStart);
    },
    answered({ command }) {
      const at = asked.get(command);
      if (at !== undefined) timed(command, at);
    },
    spawned(_command, args, ended) {
      // The first git log while the first commit load is out: the one it runs.
      if (ended === undefined || subcommand(args) !== "log") return;
      if (logSpawned || !asked.has("loadCommits") || logged.has("loadCommits")) return;
      logSpawned = true;
      const spawnedAt = now();
      const steps = logged;
      void ended.then(() => {
        if (steps === logged) timed("git log", spawnedAt);
      });
    },
    drawn(ms) {
      took("page to first commit row", ms);
    }
  };
}
