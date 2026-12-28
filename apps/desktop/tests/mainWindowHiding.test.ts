import path from "node:path";

import { describe, expect, it } from "vitest";

import { handleLaterLaunches, type LaunchingApp } from "@ging/desktop/laterLaunches";
import {
  closeAction,
  createMainWindowHiding,
  type HideableWindow
} from "@ging/desktop/mainWindowHiding";

// The main window hidden in place of closed (#752), with Electron's window
// faked as macOS has it: `focus()` does nothing to a window not on screen.

describe("closeAction", () => {
  it.each([
    { platform: "darwin", menuBarIconOn: true, quitting: false, action: "hide" },
    { platform: "darwin", menuBarIconOn: true, quitting: true, action: "close" },
    { platform: "darwin", menuBarIconOn: false, quitting: false, action: "close" },
    { platform: "darwin", menuBarIconOn: false, quitting: true, action: "close" },
    { platform: "win32", menuBarIconOn: true, quitting: false, action: "close" },
    { platform: "win32", menuBarIconOn: true, quitting: true, action: "close" },
    { platform: "win32", menuBarIconOn: false, quitting: false, action: "close" },
    { platform: "win32", menuBarIconOn: false, quitting: true, action: "close" },
    { platform: "linux", menuBarIconOn: true, quitting: false, action: "close" },
    { platform: "linux", menuBarIconOn: true, quitting: true, action: "close" },
    { platform: "linux", menuBarIconOn: false, quitting: false, action: "close" },
    { platform: "linux", menuBarIconOn: false, quitting: true, action: "close" }
  ] as const)(
    "$platform, icon on: $menuBarIconOn, quitting: $quitting → $action",
    ({ action, ...asked }) => {
      expect(closeAction(asked)).toBe(action);
    }
  );
});

function fakeWindow() {
  const state = {
    destroyed: false,
    visible: true,
    minimized: false,
    fullScreen: false,
    focused: false
  };
  const calls: string[] = [];
  let left: (() => void)[] = [];
  const window: HideableWindow = {
    isDestroyed: () => state.destroyed,
    isMinimized: () => state.minimized,
    isVisible: () => state.visible && !state.minimized,
    isFullScreen: () => state.fullScreen,
    setFullScreen: (flag) => calls.push(`setFullScreen ${flag}`),
    restore: () => {
      calls.push("restore");
      state.minimized = false;
    },
    show: () => {
      calls.push("show");
      state.visible = true;
    },
    hide: () => {
      calls.push("hide");
      state.visible = false;
      state.focused = false;
    },
    focus: () => {
      calls.push("focus");
      if (state.visible && !state.minimized) state.focused = true;
    },
    once: (_event, listener) => left.push(listener)
  };
  /** macOS has taken the window out of full screen. */
  const leaveFullScreen = () => {
    state.fullScreen = false;
    const listeners = left;
    left = [];
    for (const l of listeners) l();
  };
  return { window, state, calls, leaveFullScreen };
}

function setUp(action: "hide" | "close" = "hide") {
  const fake = fakeWindow();
  const hiding = createMainWindowHiding(fake.window, () => action);
  /** The user closes the window: whether it was kept from closing. */
  const close = () => {
    let prevented = false;
    hiding.onClose({ preventDefault: () => (prevented = true) });
    return prevented;
  };
  return { ...fake, hiding, close };
}

describe("closing the main window", () => {
  it("closes it, untouched, when it is to close", () => {
    const t = setUp("close");
    expect(t.close()).toBe(false);
    expect(t.calls).toEqual([]);
  });

  it("hides it in place of closing, till it is shown again", () => {
    const t = setUp();
    expect(t.hiding.isHidden()).toBe(false);
    expect(t.close()).toBe(true);
    expect(t.calls).toEqual(["hide"]);
    expect(t.hiding.isHidden()).toBe(true);
    t.hiding.showIfHidden();
    expect(t.hiding.isHidden()).toBe(false);
  });

  it("hides it once it has left full screen", () => {
    const t = setUp();
    t.state.fullScreen = true;
    expect(t.close()).toBe(true);
    expect(t.calls).toEqual(["setFullScreen false"]);
    t.leaveFullScreen();
    expect(t.calls).toEqual(["setFullScreen false", "hide"]);
  });

  it("leaves it shown when it was asked for while leaving full screen", () => {
    const t = setUp();
    t.state.fullScreen = true;
    t.close();
    t.hiding.showIfHidden();
    t.leaveFullScreen();
    expect(t.state).toMatchObject({ visible: true, focused: true });
  });
});

describe("showIfHidden", () => {
  it("shows and focuses the window that closing hid, once", () => {
    const t = setUp();
    t.close();
    t.hiding.showIfHidden();
    expect(t.state).toMatchObject({ visible: true, focused: true });
    t.calls.length = 0;
    t.hiding.showIfHidden();
    expect(t.calls).toEqual([]);
  });

  it("leaves a window alone that closing did not hide: behind another, minimized, or the app hidden", () => {
    const t = setUp();
    t.hiding.showIfHidden();
    t.state.minimized = true;
    t.hiding.showIfHidden();
    t.state.minimized = false;
    t.state.visible = false;
    t.hiding.showIfHidden();
    expect(t.calls).toEqual([]);
  });

  it("does nothing to a window that has gone", () => {
    const t = setUp();
    t.close();
    t.calls.length = 0;
    t.state.destroyed = true;
    t.hiding.showIfHidden();
    expect(t.calls).toEqual([]);
  });
});

describe("bringForward", () => {
  it("only focuses a window on screen", () => {
    const t = setUp();
    t.hiding.bringForward();
    expect(t.calls).toEqual(["focus"]);
  });

  it("restores a minimized window", () => {
    const t = setUp();
    t.state.minimized = true;
    t.hiding.bringForward();
    expect(t.calls).toEqual(["restore", "focus"]);
  });

  it("shows a hidden window before it focuses it", () => {
    const t = setUp();
    t.close();
    t.hiding.bringForward();
    expect(t.calls).toEqual(["hide", "show", "focus"]);
    expect(t.state.focused).toBe(true);
  });
});

// As main.ts puts the two together: what `app` tells of reaches the window.
describe("the hidden window, with the app still running", () => {
  function launched() {
    const t = setUp();
    const listeners: Record<string, (...args: unknown[]) => void> = {};
    const app = {
      on: (event: string, listener: (...args: unknown[]) => void) => {
        listeners[event] = listener;
      },
      relaunch: () => {}
    } as unknown as LaunchingApp;
    const opened: { data: unknown; visible: boolean }[] = [];
    const thisLaunch = { argv: [path.resolve("/ging")], workingDirectory: path.resolve("/") };
    handleLaterLaunches({
      app,
      runtime: { defaultApp: false },
      thisLaunch,
      logger: { log: () => {} },
      open: (data) => {
        t.hiding.bringForward();
        opened.push({ data, visible: t.state.visible });
        return Promise.resolve(true);
      },
      activated: () => t.hiding.showIfHidden()
    });
    return { ...t, listeners, opened, thisLaunch };
  }

  it("is shown for the repository a later launch brings, and opens it", () => {
    const t = launched();
    t.close();
    const later = { ...t.thisLaunch, argv: [...t.thisLaunch.argv, "--repo", "other"] };
    t.listeners["second-instance"]({}, [], "", later);
    expect(t.opened).toEqual([{ data: later, visible: true }]);
    expect(t.state.focused).toBe(true);
  });

  it("is shown and focused on a click on the Dock icon", () => {
    const t = launched();
    t.close();
    t.listeners.activate();
    expect(t.state).toMatchObject({ visible: true, focused: true });
  });
});
