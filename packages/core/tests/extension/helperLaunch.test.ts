import { describe, expect, it } from "vitest";

import { helperLaunchEnv, RUN_AS_NODE } from "@ging/core/extension/helperLaunch";

describe("helperLaunchEnv", () => {
  // Emptied, not left out: a VS Code the desktop app's git started inherits
  // the desktop's.
  it("runs the helper as Node through ELECTRON_RUN_AS_NODE, VS Code's way, the app's variables emptied", () => {
    expect(helperLaunchEnv(RUN_AS_NODE)).toEqual({
      ELECTRON_RUN_AS_NODE: "1",
      GING_HELPER_SWITCHES: "",
      GING_HELPER_APP: ""
    });
  });

  it("names an unpackaged app's switches and path for the scripts, ELECTRON_RUN_AS_NODE unset", () => {
    expect(
      helperLaunchEnv({
        kind: "app",
        switches: ["--no-sandbox", "--disable-gpu"],
        appPath: "/repo/apps/my app"
      })
    ).toEqual({
      GING_HELPER_SWITCHES: "--no-sandbox --disable-gpu",
      GING_HELPER_APP: "/repo/apps/my app"
    });
  });

  it("names a packaged app's none as empty values, ELECTRON_RUN_AS_NODE unset", () => {
    expect(helperLaunchEnv({ kind: "app", switches: [], appPath: null })).toEqual({
      GING_HELPER_SWITCHES: "",
      GING_HELPER_APP: ""
    });
  });
});
