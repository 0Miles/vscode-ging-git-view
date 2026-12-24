import { describe, expect, it } from "vitest";

import { readMenuBarIconOn } from "@ging/desktop/menuBarIcon";

import { fakeStorage } from "@ging/core/tests/helpers";

// Whether the macOS menu bar icon is on (#751), kept in HostStorage's global
// tier. Nothing writes it yet (#753).

describe("the menu bar icon", () => {
  it("is off until it is turned on", () => {
    expect(readMenuBarIconOn(fakeStorage().open().global)).toBe(false);
  });

  it("is on once kept as on, in a later session too", async () => {
    const storage = fakeStorage();
    await storage.open().global.update("desktopMenuBarIcon", true);
    expect(readMenuBarIconOn(storage.open().global)).toBe(true);
  });

  it("is off for something that is not a choice", async () => {
    const store = fakeStorage().open().global;
    await store.update("desktopMenuBarIcon", "yes");
    expect(readMenuBarIconOn(store)).toBe(false);
  });
});
