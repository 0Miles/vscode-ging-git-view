import { afterEach, describe, expect, it, vi } from "vitest";

import { CloneCancelledError, CloneFailedError } from "@ging/core/backend/actions/clone";
import { createRepoCloneCommand } from "@ging/core/extension/repoCloneCommand";

import { fakePorts } from "@ging/core/tests/helpers";

// What the Clone Repository command service says of a clone that stopped and
// could not remove the folder it made (`leftBehind`). No real git can be made
// to leave a folder it cannot remove on cue on every system, so core's clone
// answers here as set in `failure`; the rest of the service runs on real git
// in packages/core/tests/actions/clone.

const failure = vi.hoisted(() => ({ error: null as unknown }));
vi.mock("@ging/core/backend/actions/clone", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@ging/core/backend/actions/clone")>();
  return {
    ...actual,
    cloneRepository: () => Promise.reject(failure.error)
  };
});

afterEach(() => {
  failure.error = null;
});

const FOLDER = "/work/app";
const WITH_TOKEN = "https://user:s3cr3t-token@example.com/owner/app.git";
const WITHOUT = "https://example.com/owner/app.git";

function command() {
  const { ports, calls } = fakePorts();
  const service = createRepoCloneCommand({
    prompts: ports.prompts,
    l10n: ports.l10n,
    gitPath: () => "git"
  });
  return { service, calls };
}

/** The warnings the service showed, by what they say. */
const warnings = (calls: unknown[][]) =>
  calls.filter(([kind]) => kind === "showWarning").map(([, message]) => message);

describe("a clone that left its folder behind (#528)", () => {
  it.each([
    ["failed", () => new CloneFailedError("fatal: the remote hung up", true)],
    ["was cancelled", () => new CloneCancelledError(true)]
  ])(
    "that %s from a URL with credentials in it says they are still in its .git/config",
    async (_, error) => {
      failure.error = error();
      const { service, calls } = command();

      expect(await service.cloneRepo(WITH_TOKEN, FOLDER)).toBeUndefined();

      expect(warnings(calls)).toEqual([`clone.leftBehindWithCredentials|${FOLDER}`]);
      // Said without the token.
      for (const call of calls) expect(JSON.stringify(call)).not.toContain("s3cr3t-token");
    }
  );

  it.each([
    ["failed", () => new CloneFailedError("fatal: the remote hung up", true)],
    ["was cancelled", () => new CloneCancelledError(true)]
  ])("that %s from a URL with no credentials says what it did before", async (_, error) => {
    failure.error = error();
    const { service, calls } = command();

    expect(await service.cloneRepo(WITHOUT, FOLDER)).toBeUndefined();

    expect(warnings(calls)).toEqual([`clone.leftBehind|${FOLDER}`]);
  });

  it("says nothing of a folder when it was removed", async () => {
    failure.error = new CloneCancelledError(false);
    const { service, calls } = command();

    expect(await service.cloneRepo(WITH_TOKEN, FOLDER)).toBeUndefined();

    expect(warnings(calls)).toEqual([]);
  });
});
