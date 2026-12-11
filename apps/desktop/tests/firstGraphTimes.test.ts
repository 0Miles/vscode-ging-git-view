import { describe, expect, it } from "vitest";

import { createFirstGraphTimes } from "@ging/desktop/firstGraphTimes";

// A Tab page's first graph, timed step by step into the log (#490): what a
// slow first graph on a loaded machine leaves to say where its time went.

/** The times under a clock the test moves, and the lines they log. */
function setUp() {
  let clock = 10_000;
  const logged: string[] = [];
  const times = createFirstGraphTimes(
    (line) => logged.push(line),
    () => clock
  );
  /** Move the clock on by `ms`. */
  const wait = (ms: number) => {
    clock += ms;
  };
  /** A git command spawned now, with its own `end`. */
  const spawn = (...args: string[]) => {
    let end!: () => void;
    const ended = new Promise<void>((resolve) => {
      end = resolve;
    });
    times.spawned("git", args, ended);
    return async () => {
      end();
      await ended;
    };
  };
  return { times, logged, wait, spawn };
}

describe("a Tab page's first graph timed", () => {
  it("logs each step of the first graph once, in the seconds it took", async () => {
    const { times, logged, wait, spawn } = setUp();

    wait(1_200);
    times.asked({ command: "loadBranches" });
    wait(2_340);
    times.answered({ command: "loadBranches" });
    times.asked({ command: "loadCommits" });
    wait(100);
    const logDone = spawn("-c", "color.ui=false", "log", "--max-count=301");
    wait(4_560);
    await logDone();
    wait(50);
    times.answered({ command: "loadCommits" });

    expect(logged).toEqual([
      "firstGraph step 1.2s: page to loadBranches asked",
      "firstGraph step 2.3s: loadBranches",
      "firstGraph step 4.6s: git log",
      "firstGraph step 4.7s: loadCommits"
    ]);
  });

  it("logs nothing more for the loads after the first", async () => {
    const { times, logged, wait, spawn } = setUp();
    times.asked({ command: "loadBranches" });
    times.answered({ command: "loadBranches" });
    times.asked({ command: "loadCommits" });
    await spawn("log")();
    times.answered({ command: "loadCommits" });
    logged.length = 0;

    times.asked({ command: "loadBranches" });
    wait(500);
    times.answered({ command: "loadBranches" });
    times.asked({ command: "loadCommits" });
    await spawn("log")();
    times.answered({ command: "loadCommits" });

    expect(logged).toEqual([]);
  });

  it("times only the git log the first commit load runs, not other git", async () => {
    const { times, logged, wait, spawn } = setUp();
    // Before the graph asked for its commits: some other git log.
    await spawn("log", "-1")();
    times.asked({ command: "loadCommits" });
    const refsDone = spawn("show-ref");
    const logDone = spawn("log");
    wait(800);
    await refsDone();
    wait(700);
    await logDone();
    // A second log while the load is still out is not the one timed.
    await spawn("log")();

    expect(logged).toEqual(["firstGraph step 1.5s: git log"]);
  });

  it("times the first git log, not a second one spawned while it is out (#654)", async () => {
    const { times, logged, wait, spawn } = setUp();
    times.asked({ command: "loadCommits" });
    // A spawned at 0s, ending at 1.5s; B spawned at 0.5s, ending at 0.8s.
    const firstDone = spawn("log");
    wait(500);
    const secondDone = spawn("log");
    wait(300);
    await secondDone();
    wait(700);
    await firstDone();

    expect(logged).toEqual(["firstGraph step 1.5s: git log"]);
  });

  it("logs no answer it never saw asked, nor what else the page asks", () => {
    const { times, logged } = setUp();
    times.answered({ command: "loadBranches" });
    times.asked({ command: "loadRepos" });
    times.answered({ command: "loadRepos" });

    expect(logged).toEqual([]);
  });

  it("times the first graph again for a page loaded anew, from its load", async () => {
    const { times, logged, wait, spawn } = setUp();
    times.asked({ command: "loadBranches" });
    times.answered({ command: "loadBranches" });
    times.asked({ command: "loadCommits" });
    // The page reloads while the old page's git log is still out: it is no
    // longer the new page's.
    const oldLog = spawn("log");
    times.answered({ command: "loadCommits" });
    logged.length = 0;

    wait(3_000);
    times.pageLoading();
    await oldLog();
    wait(900);
    times.asked({ command: "loadBranches" });
    wait(300);
    times.answered({ command: "loadBranches" });

    expect(logged).toEqual([
      "firstGraph step 0.9s: page to loadBranches asked",
      "firstGraph step 0.3s: loadBranches"
    ]);
  });

  it("logs the page's own time to its first commit row, once per page load", () => {
    const { times, logged } = setUp();

    times.drawn(2_480);
    times.drawn(2_900);
    times.pageLoading();
    times.drawn(640);

    expect(logged).toEqual([
      "firstGraph step 2.5s: page to first commit row",
      "firstGraph step 0.6s: page to first commit row"
    ]);
  });
});
