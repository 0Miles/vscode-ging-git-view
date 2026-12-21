import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createVscodeMock, hear, makeViewState, setupHtml } from "./setup";
import { startDesktop } from "./startDesktop";

// The side views sit in the order the user last dragged them into: the host
// serves the page the app's order as the `sideViewOrder` global, hears each
// order the user leaves them in, and tells every Tab. Remotes last until then.

const ids = () => Array.from(document.querySelectorAll("#sideViews > section")).map((s) => s.id);
const isOpen = (id: string) => document.getElementById(id)!.classList.contains("open");
const title = (id: string) => document.querySelector<HTMLElement>(`#${id} .sideViewTitle`)!;

let mock: ReturnType<typeof createVscodeMock>;
const orders = () =>
  (mock.sentMessages as unknown as { command: string; order?: unknown }[])
    .filter((m) => m.command === "sideViewSectionOrder")
    .map((m) => m.order);

/** Load the desktop entry afresh on a graph page served `order`. */
async function load(order: unknown) {
  vi.resetModules();
  mock = createVscodeMock();
  setupHtml(makeViewState());
  document.documentElement.dataset.gingPage = "graph";
  (globalThis as { sideViewOrder?: unknown }).sideViewOrder = order;
  await startDesktop();
  // jsdom lays nothing out: each section 100px tall, stacked as it sits now.
  for (const section of Array.from(
    document.querySelectorAll<HTMLElement>("#sideViews > section")
  )) {
    section.getBoundingClientRect = () => {
      const at = Array.from(section.parentElement!.children).indexOf(section);
      return { top: at * 100, height: 100, bottom: at * 100 + 100 } as DOMRect;
    };
  }
}

const pointer = (type: string, target: EventTarget, y: number, buttons = 1) =>
  target.dispatchEvent(
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      button: 0,
      buttons,
      clientY: y,
      pointerId: 1
    })
  );

/** Press `id`'s heading, move to `y`, and let go there, clicking as a real
 *  pointer does. */
function drag(id: string, y: number) {
  const heading = title(id);
  const from = heading.closest("section")!.getBoundingClientRect().top + 10;
  pointer("pointerdown", heading, from);
  pointer("pointermove", heading, y);
  pointer("pointerup", heading, y, 0);
  heading.click();
}

describe("the side views in the order the user dragged them into", () => {
  beforeEach(() => {
    document.getElementById("sideViews")?.remove();
    document.getElementById("sideViewResizer")?.remove();
  });
  afterEach(() => {
    delete (globalThis as { sideViewOrder?: unknown }).sideViewOrder;
    vi.useRealTimers();
  });

  it("puts Remotes last without one", async () => {
    await load(undefined);
    expect(ids()).toEqual([
      "changesView",
      "branchesView",
      "stashView",
      "worktreesView",
      "remotesView"
    ]);
  });

  it("lays the views out as served, each still open or closed as it would be", async () => {
    await load(["remotes", "worktrees", "stashes", "branches", "changes"]);
    expect(ids()).toEqual([
      "remotesView",
      "worktreesView",
      "stashView",
      "branchesView",
      "changesView"
    ]);
    expect(isOpen("remotesView")).toBe(false);
    expect(isOpen("changesView")).toBe(true);
  });

  it("takes of what it was served only views it knows, once, the rest after them in their place", async () => {
    await load(["stashes", "tags", "stashes", 3, "remotes"]);
    expect(ids()).toEqual([
      "stashView",
      "remotesView",
      "changesView",
      "branchesView",
      "worktreesView"
    ]);
  });

  it("moves a view dragged by its heading to where it is let go, and tells the host", async () => {
    vi.useFakeTimers();
    await load(undefined);
    // Remotes, from the bottom, let go over the top half of Branches.
    drag("remotesView", 120);
    expect(ids()).toEqual([
      "changesView",
      "remotesView",
      "branchesView",
      "stashView",
      "worktreesView"
    ]);
    expect(orders()).toEqual([["changes", "remotes", "branches", "stashes", "worktrees"]]);
    // The click the drag ended in left the view as it was.
    expect(isOpen("remotesView")).toBe(false);
    vi.runAllTimers();
    // And the next click is the heading's again.
    title("remotesView").click();
    expect(isOpen("remotesView")).toBe(true);
  });

  it("moves a view to the bottom when let go under the last", async () => {
    vi.useFakeTimers();
    await load(undefined);
    drag("changesView", 480);
    expect(ids().at(-1)).toBe("changesView");
    expect(orders()).toEqual([["branches", "stashes", "worktrees", "remotes", "changes"]]);
  });

  it("shows where the view lands while it is dragged", async () => {
    await load(undefined);
    const heading = title("remotesView");
    pointer("pointerdown", heading, 410);
    pointer("pointermove", heading, 120);
    expect(document.getElementById("remotesView")!.classList.contains("sideViewDragged")).toBe(
      true
    );
    expect(document.getElementById("branchesView")!.classList.contains("sideViewDropBefore")).toBe(
      true
    );
    pointer("pointercancel", heading, 120, 0);
    // Cancelled: nothing moves, and nothing is marked.
    expect(ids().at(-1)).toBe("remotesView");
    expect(document.querySelectorAll(".sideViewDropBefore, .sideViewDragged")).toHaveLength(0);
    expect(orders()).toEqual([]);
  });

  it("takes a press that barely moves for a click", async () => {
    await load(undefined);
    const heading = title("remotesView");
    pointer("pointerdown", heading, 410);
    pointer("pointermove", heading, 412);
    pointer("pointerup", heading, 412, 0);
    heading.click();
    expect(isOpen("remotesView")).toBe(true);
    expect(orders()).toEqual([]);
  });

  it("does not drag a view by its heading's buttons", async () => {
    await load(undefined);
    const bar = document.querySelector<HTMLElement>("#remotesView .sideViewActions")!;
    pointer("pointerdown", bar, 410);
    pointer("pointermove", bar, 120);
    pointer("pointerup", bar, 120, 0);
    expect(ids().at(-1)).toBe("remotesView");
    expect(orders()).toEqual([]);
  });

  it("tells the host nothing when a view is let go where it was", async () => {
    vi.useFakeTimers();
    await load(undefined);
    drag("stashView", 230);
    expect(ids()[2]).toBe("stashView");
    expect(orders()).toEqual([]);
  });

  it("moves a view a step with Alt+Up and Alt+Down on its heading, the keyboard staying on it", async () => {
    await load(undefined);
    const heading = title("stashView");
    heading.focus();
    const press = (key: string) =>
      heading.dispatchEvent(
        new KeyboardEvent("keydown", { key, altKey: true, bubbles: true, cancelable: true })
      );
    press("ArrowUp");
    expect(ids().slice(0, 3)).toEqual(["changesView", "stashView", "branchesView"]);
    expect(document.activeElement).toBe(heading);
    press("ArrowUp");
    press("ArrowUp");
    // At the top already: nothing more.
    expect(ids()[0]).toBe("stashView");
    press("ArrowDown");
    expect(ids().slice(0, 2)).toEqual(["changesView", "stashView"]);
    expect(orders()).toEqual([
      ["changes", "stashes", "branches", "worktrees", "remotes"],
      ["stashes", "changes", "branches", "worktrees", "remotes"],
      ["changes", "stashes", "branches", "worktrees", "remotes"]
    ]);
  });

  it("steps over a hidden view: a step is past the next view that shows", async () => {
    await load(undefined);
    // As in a standalone worktree Tab (#516).
    document.getElementById("worktreesView")!.hidden = true;
    title("remotesView").dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowUp", altKey: true, bubbles: true })
    );
    expect(ids()).toEqual([
      "changesView",
      "branchesView",
      "remotesView",
      "stashView",
      "worktreesView"
    ]);
  });

  it("follows the order the host says another Tab left, and nothing short of every view", async () => {
    await load(undefined);
    hear({
      command: "sideViewOrder",
      order: ["worktrees", "remotes", "changes", "branches", "stashes"]
    });
    expect(ids()).toEqual([
      "worktreesView",
      "remotesView",
      "changesView",
      "branchesView",
      "stashView"
    ]);
    hear({ command: "sideViewOrder", order: ["changes", "branches"] });
    expect(ids()[0]).toBe("worktreesView");
    // Told, not asked: the host already has it.
    expect(orders()).toEqual([]);
  });
});
