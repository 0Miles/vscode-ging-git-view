import { describe, expect, it } from "vitest";

import {
  activateIfLost,
  menuBarIconShown,
  readDockHidden,
  setDockHidden,
  writeDockHidden
} from "@ging/desktop/dockHiding";

import { fakeStorage } from "@ging/core/tests/helpers";

// GING kept out of the macOS Dock (#754): the setting, kept in HostStorage's
// global tier, what it makes of the menu bar icon, and Electron's `app` told of
// it. Electron's `app` and window are fakes (ADR-0032).

describe("whether GING is hidden from the Dock", () => {
  it("is in the Dock until it is hidden, and hidden in a later session too", async () => {
    const storage = fakeStorage();
    expect(readDockHidden(storage.open().global)).toBe(false);
    await writeDockHidden(storage.open().global, true);
    expect(readDockHidden(storage.open().global)).toBe(true);
    await writeDockHidden(storage.open().global, false);
    expect(readDockHidden(storage.open().global)).toBe(false);
  });

  it("is in the Dock for something that is not a choice", async () => {
    const store = fakeStorage().open().global;
    await store.update("desktopHideDock", "yes");
    expect(readDockHidden(store)).toBe(false);
  });
});

describe("whether the menu bar icon is shown", () => {
  it.each([
    { chosen: false, dockHidden: false, shown: false },
    { chosen: true, dockHidden: false, shown: true },
    // With no Dock icon, it is how the user gets back to GING.
    { chosen: false, dockHidden: true, shown: true },
    { chosen: true, dockHidden: true, shown: true }
  ])("chosen: $chosen, hidden from the Dock: $dockHidden → $shown", ({ shown, ...asked }) => {
    expect(menuBarIconShown(asked)).toBe(shown);
  });
});

function subject({ active = true, visible = true, destroyed = false } = {}) {
  const calls: string[] = [];
  const state = { active, visible, destroyed };
  const app = {
    setActivationPolicy: (policy: string) => calls.push(`policy ${policy}`),
    dock: {
      show: async () => {
        calls.push("dock.show");
      }
    },
    isActive: () => state.active,
    focus: ({ steal }: { steal: boolean }) => calls.push(`app.focus steal=${steal}`)
  };
  const window = {
    isDestroyed: () => state.destroyed,
    isVisible: () => state.visible,
    show: () => calls.push("show"),
    focus: () => calls.push("focus")
  };
  let due: (() => void) | null = null;
  const later = (run: () => void) => {
    due = run;
  };
  return {
    app,
    window,
    state,
    calls,
    later,
    /** The wait for macOS to have taken the policy is over. */
    settle: () => due?.()
  };
}

describe("hiding GING from the Dock", () => {
  it("makes it an accessory", () => {
    const { app, calls } = subject();
    setDockHidden(app, true);
    expect(calls).toEqual(["policy accessory"]);
  });

  // The policy alone left an app in use without the menu bar (review F1).
  it.each([true, false])(
    "puts it back by Electron's Dock, which activates an app in use anew; in use: %s",
    (active) => {
      const { app, calls } = subject({ active });
      setDockHidden(app, false);
      expect(calls).toEqual(["dock.show"]);
    }
  );

  it("brings the window in use back in front when macOS took the app out of it", () => {
    const { app, window, state, calls, later, settle } = subject();
    activateIfLost(app, window, later);
    // Looked at once the wait is over, not as the policy changes.
    expect(calls).toEqual([]);
    state.active = false;
    settle();
    expect(calls).toEqual(["app.focus steal=true", "show", "focus"]);
  });

  it.each([
    ["the app kept the focus", { active: true }],
    ["the window was hidden or minimized meanwhile", { active: false, visible: false }],
    ["the window has gone meanwhile", { active: false, destroyed: true }]
  ])("leaves things alone when %s", (_, state) => {
    const { app, window, calls, later, settle } = subject(state);
    activateIfLost(app, window, later);
    settle();
    expect(calls).toEqual([]);
  });
});
