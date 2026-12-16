import { beforeAll, describe, expect, it, vi } from "vitest";

import type * as GG from "@ging/shared/types";

import { createVscodeMock, makeViewState, receive, setupHtml } from "./setup";

// The conflict banner during a rebase that moves child branches along (#702):
// it names the branch whose commit the rebase stopped on and how many branches
// are left to move, and says nothing of the sort for any other rebase. The
// expected wording is the English bundle's, written out rather than looked up,
// so a change to the bundle shows here.

function banner() {
  return document.getElementById("conflictBanner")!;
}

function progressLine() {
  return banner().querySelector(".conflictBannerProgress");
}

function operationState(
  extra: Partial<Extract<GG.ResponseMessage, { command: "operationState" }>> = {}
): GG.ResponseMessage {
  return { command: "operationState", operation: "rebase", conflictedFiles: ["f"], ...extra };
}

describe("the conflict banner of a rebase moving child branches", () => {
  beforeAll(async () => {
    vi.resetModules();
    createVscodeMock();
    setupHtml(makeViewState());
    await import("@ging/webview/main");
  });

  it("names the branch being moved and how many are left", () => {
    receive(operationState({ childRebase: { branch: "feature-b", remaining: 2 } }));

    expect(progressLine()?.textContent).toBe("Moving feature-b — branches left to move: 2");
    // The rest of the banner is as for any rebase.
    expect(banner().querySelector(".conflictBannerTitle")?.textContent).toBe(
      "Rebase in progress — resolve conflicts"
    );
    expect(banner().querySelector(".conflictFile")?.textContent).toBe("f");
  });

  it("says only how many are left when the rebased commits are on no branch", () => {
    receive(operationState({ childRebase: { branch: null, remaining: 1 } }));

    expect(progressLine()?.textContent).toBe("Branches left to move: 1");
  });

  it("escapes the branch name", () => {
    receive(operationState({ childRebase: { branch: "<b>x</b>", remaining: 1 } }));

    expect(progressLine()?.textContent).toBe("Moving <b>x</b> — branches left to move: 1");
    expect(progressLine()?.querySelector("b")).toBeNull();
  });

  it("stays as it was for a rebase moving no child branch", () => {
    receive(operationState());

    expect(progressLine()).toBeNull();
    expect(banner().querySelector(".conflictBannerTitle")?.textContent).toBe(
      "Rebase in progress — resolve conflicts"
    );
    expect(banner().querySelector(".conflictFile")?.textContent).toBe("f");
  });
});
