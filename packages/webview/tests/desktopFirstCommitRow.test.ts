import { afterEach, describe, expect, it } from "vitest";

import {
  type FirstCommitRowDrawn,
  isFirstCommitRowDrawn,
  reportFirstCommitRow
} from "@ging/webview/desktop/firstCommitRow";

// A Tab page tells its host when its graph drew its first commit row, by the
// page's own clock (#490): the host writes it to its log beside its own steps.

/** The mutation observers' callbacks run as microtasks. */
const settled = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** A commit table in `document`, with `rows` rows of class `className`. */
function commitTable(rows: number, className = "commit"): HTMLTableElement {
  const table = document.createElement("table");
  table.id = "commitTable";
  for (let i = 0; i < rows; i++) {
    const row = document.createElement("tr");
    row.className = className;
    table.appendChild(row);
  }
  return table;
}

afterEach(() => {
  document.body.replaceChildren();
});

describe("a Tab page's first commit row", () => {
  it("is told once, at the page's time it was drawn", async () => {
    const posted: FirstCommitRowDrawn[] = [];
    const clock = { ms: 1_250 };
    reportFirstCommitRow(
      document,
      (message) => posted.push(message),
      () => clock.ms
    );

    document.body.appendChild(commitTable(0));
    await settled();
    expect(posted).toEqual([]);

    clock.ms = 2_480;
    document.getElementById("commitTable")!.appendChild(commitTable(1).rows[0]);
    await settled();
    clock.ms = 3_000;
    document.body.replaceChildren(commitTable(3));
    await settled();

    expect(posted).toEqual([{ command: "firstCommitRowDrawn", ms: 2_480 }]);
  });

  it("is told at once when the row is there already", () => {
    document.body.appendChild(commitTable(2));
    const posted: FirstCommitRowDrawn[] = [];
    reportFirstCommitRow(
      document,
      (message) => posted.push(message),
      () => 700
    );

    expect(posted).toEqual([{ command: "firstCommitRowDrawn", ms: 700 }]);
  });

  it("is not told of a row that is no commit's", async () => {
    const posted: FirstCommitRowDrawn[] = [];
    reportFirstCommitRow(
      document,
      (message) => posted.push(message),
      () => 1
    );
    document.body.appendChild(commitTable(1, "unsavedChanges"));
    await settled();

    expect(posted).toEqual([]);
  });

  it("takes only its own message, a time in milliseconds", () => {
    expect(isFirstCommitRowDrawn({ command: "firstCommitRowDrawn", ms: 412.5 })).toBe(true);
    expect(isFirstCommitRowDrawn({ command: "firstCommitRowDrawn", ms: -1 })).toBe(false);
    expect(isFirstCommitRowDrawn({ command: "firstCommitRowDrawn", ms: "412" })).toBe(false);
    expect(isFirstCommitRowDrawn({ command: "firstCommitRowDrawn", ms: Number.NaN })).toBe(false);
    expect(isFirstCommitRowDrawn({ command: "loadCommits", ms: 1 })).toBe(false);
    expect(isFirstCommitRowDrawn(null)).toBe(false);
  });
});
