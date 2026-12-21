import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { openDesktopStorage } from "@ging/desktop/ports/storage";
import { createSideViewLayoutStore } from "@ging/desktop/sideViewLayout";

// The side views' column layout (#459): the app's, kept in the desktop
// host's own state file, so a new Tab and the next launch open with it.

let userData: string;

beforeEach(() => {
  userData = fs.mkdtempSync(path.join(os.tmpdir(), "ging-side-view-layout-"));
});

afterEach(() => {
  fs.rmSync(userData, { recursive: true, force: true });
});

/** The store over the state file as it is on disk now: a launch of the app. */
const launch = () => {
  const storage = openDesktopStorage(userData);
  return { storage, layout: createSideViewLayoutStore(storage.global) };
};

describe("the side views' column layout", () => {
  it("is 260 pixels wide and shown until the user says otherwise", () => {
    expect(launch().layout.get()).toEqual({ width: 260, shown: true });
  });

  it("keeps the width dragged to and whether it is shown, for the next launch", async () => {
    const first = launch();
    first.layout.setWidth(420);
    first.layout.setShown(false);
    expect(first.layout.get()).toEqual({ width: 420, shown: false });
    await first.storage.flush();

    expect(launch().layout.get()).toEqual({ width: 420, shown: false });
  });

  it("holds a width to between 160 and 600 pixels, on the way in and out", async () => {
    const { storage, layout } = launch();
    layout.setWidth(90);
    expect(layout.get().width).toBe(160);
    layout.setWidth(1200);
    expect(layout.get().width).toBe(600);

    // Written by hand, or by a later version: held to the bounds all the same.
    storage.global.update("desktopSideViewWidth", 2);
    expect(layout.get().width).toBe(160);
    storage.global.update("desktopSideViewWidth", "wide");
    storage.global.update("desktopSideViewShown", "no");
    expect(layout.get()).toEqual({ width: 260, shown: true });
    await storage.flush();
  });

  it("writes nothing for a layout it has already, as steps past a bound ask (#534)", async () => {
    const { storage, layout } = launch();
    layout.setWidth(600);
    layout.setShown(false);
    const update = vi.spyOn(storage.global, "update");

    // Pushed on past the bound, and told what it is.
    layout.setWidth(600);
    layout.setWidth(610);
    layout.setWidth(5000);
    layout.setShown(false);
    expect(update).not.toHaveBeenCalled();

    // What moves something is written.
    layout.setWidth(590);
    layout.setShown(true);
    expect(update.mock.calls).toEqual([
      ["desktopSideViewWidth", 590],
      ["desktopSideViewShown", true]
    ]);
    await storage.flush();
  });

  it("tells every listener of a change that moved something, and only then", () => {
    const { layout } = launch();
    const heard: unknown[] = [];
    const sub = layout.onDidChange((changed) => heard.push(changed));

    layout.setShown(true);
    layout.setWidth(260);
    layout.setWidth(300);
    layout.setShown(false);
    sub.dispose();
    layout.setShown(true);

    expect(heard).toEqual([
      { width: 300, shown: true },
      { width: 300, shown: false }
    ]);
  });

  it("keeps which views the user left open or closed, for the next launch", async () => {
    const first = launch();
    expect(first.layout.getSections()).toEqual({});
    first.layout.setSectionOpen("remotes", true);
    first.layout.setSectionOpen("worktrees", false);
    first.layout.setSectionOpen("remotes", false);
    expect(first.layout.getSections()).toEqual({ remotes: false, worktrees: false });
    await first.storage.flush();

    expect(launch().layout.getSections()).toEqual({ remotes: false, worktrees: false });
  });

  it("reads of the views' open state only what names a view and says open or closed", async () => {
    const { storage, layout } = launch();
    storage.global.update("desktopSideViewSections", {
      branches: false,
      remotes: "yes",
      tags: true
    });
    expect(layout.getSections()).toEqual({ branches: false });
    storage.global.update("desktopSideViewSections", ["branches"]);
    expect(layout.getSections()).toEqual({});
    await storage.flush();
  });

  it("puts Remotes last until the user drags the views into another order, kept for the next launch", async () => {
    const first = launch();
    expect(first.layout.getOrder()).toEqual([
      "changes",
      "branches",
      "stashes",
      "worktrees",
      "remotes"
    ]);
    const heard: unknown[] = [];
    first.layout.onDidChangeOrder((order) => heard.push(order));
    first.layout.setOrder(["remotes", "changes", "branches", "stashes", "worktrees"]);
    // Already so: not written, not told.
    first.layout.setOrder(["remotes", "changes", "branches", "stashes", "worktrees"]);
    expect(heard).toEqual([["remotes", "changes", "branches", "stashes", "worktrees"]]);
    await first.storage.flush();

    expect(launch().layout.getOrder()).toEqual([
      "remotes",
      "changes",
      "branches",
      "stashes",
      "worktrees"
    ]);
  });

  it("reads of the views' order only the views it knows, once each, the rest after them", async () => {
    const { storage, layout } = launch();
    storage.global.update("desktopSideViewOrder", ["worktrees", "tags", "worktrees", 1]);
    expect(layout.getOrder()).toEqual(["worktrees", "changes", "branches", "stashes", "remotes"]);
    storage.global.update("desktopSideViewOrder", { remotes: 0 });
    expect(layout.getOrder()).toEqual(["changes", "branches", "stashes", "worktrees", "remotes"]);
    await storage.flush();
  });

  it("writes nothing for a view already kept so, and tells no listener of the views", async () => {
    const { storage, layout } = launch();
    layout.setSectionOpen("stashes", false);
    const update = vi.spyOn(storage.global, "update");
    const heard: unknown[] = [];
    const sub = layout.onDidChange((changed) => heard.push(changed));

    layout.setSectionOpen("stashes", false);
    expect(update).not.toHaveBeenCalled();
    layout.setSectionOpen("stashes", true);
    expect(update.mock.calls).toEqual([["desktopSideViewSections", { stashes: true }]]);
    expect(heard).toEqual([]);
    sub.dispose();
    await storage.flush();
  });
});
