import { describe, expect, it } from "vitest";

import { createTabs } from "@ging/desktop/tabs";

// The desktop host's Tabs as a list (#393): open, focus and close, a
// repository open in at most one Tab, and a new tab whenever there would be
// none (#501; GLOSSARY.md's Tab and New tab).

function setUp() {
  const disposed: string[] = [];
  let changes = 0;
  const tabs = createTabs<string>({
    newTab: (id) => `new tab ${id}`,
    dispose: (content) => disposed.push(content),
    onChange: () => changes++
  });
  /** Open `repo`, its Tab showing `repo` itself. */
  const open = (repo: string) => tabs.open(repo, () => repo);
  const repos = () => tabs.list().map((tab) => tab.repo);
  const contents = () => tabs.list().map((tab) => tab.content);
  return { tabs, open, repos, contents, disposed, changes: () => changes };
}

describe("the desktop host's Tabs", () => {
  it("open a repository in a Tab of its own, after the others, and focus it", () => {
    const { tabs, open, repos } = setUp();
    open("/a");
    const { tab, opened } = open("/b");

    expect(opened).toBe(true);
    expect(repos()).toEqual(["/a", "/b"]);
    expect(tabs.focused()).toBe(tab);
  });

  it("open a repository in the background after the others, the focused Tab left in front (#510)", () => {
    const { tabs, open, repos, changes } = setUp();
    const front = open("/a").tab;
    open("/b");
    tabs.focus(front.id);
    const before = changes();

    const { opened } = tabs.open("/c", () => "/c", { background: true });

    expect(opened).toBe(true);
    expect(repos()).toEqual(["/a", "/b", "/c"]);
    expect(tabs.focused()).toBe(front);
    expect(changes()).toBe(before + 1);
  });

  it("focus the Tab a repository is open in rather than open it twice", () => {
    const { tabs, open, repos, changes } = setUp();
    const first = open("/a").tab;
    open("/b");
    const before = changes();
    let made = false;

    const again = tabs.open("/a", () => {
      made = true;
      return "another";
    });

    expect(again).toEqual({ tab: first, opened: false });
    expect(made).toBe(false);
    expect(repos()).toEqual(["/a", "/b"]);
    expect(tabs.focused()).toBe(first);
    expect(changes()).toBe(before + 1);
  });

  it("close the focused Tab to the one in front before it, wherever it is on the strip", () => {
    const { tabs, open, repos, disposed } = setUp();
    const [a, b, c, d] = ["/a", "/b", "/c", "/d"].map((repo) => open(repo).tab);
    tabs.focus(a.id);
    tabs.focus(c.id);

    tabs.close(c.id);
    expect(tabs.focused()).toBe(a);
    // Never gone back to since it opened, but the last in front before that.
    tabs.close(a.id);
    expect(tabs.focused()).toBe(d);
    tabs.close(d.id);
    expect(tabs.focused()).toBe(b);
    expect(repos()).toEqual(["/b"]);
    expect(disposed).toEqual(["/c", "/a", "/d"]);
  });

  it("close the settings' and a new tab to the one in front before them as well", () => {
    const { tabs, open } = setUp();
    const [a, b] = ["/a", "/b"].map((repo) => open(repo).tab);
    tabs.focus(a.id);

    tabs.close(tabs.openSettings(() => "the settings").id);
    expect(tabs.focused()).toBe(a);
    tabs.close(tabs.openNew().id);
    expect(tabs.focused()).toBe(a);

    // Gone from in between, it is passed over.
    const settings = tabs.openSettings(() => "the settings");
    tabs.focus(b.id);
    tabs.close(settings.id);
    tabs.close(b.id);
    expect(tabs.focused()).toBe(a);
  });

  it("close to a Tab never in front only when none that was is left, the first opened first", () => {
    const { tabs, open } = setUp();
    const front = open("/front").tab;
    const [one, two] = ["/one", "/two"].map(
      (repo) => tabs.open(repo, () => repo, { background: true }).tab
    );
    const last = open("/last").tab;

    tabs.close(last.id);
    expect(tabs.focused()).toBe(front);
    tabs.close(front.id);
    expect(tabs.focused()).toBe(one);
    tabs.close(one.id);
    expect(tabs.focused()).toBe(two);
  });

  it("focus the next or the previous Tab in the strip's order, new tabs included, round from one end to the other (#626)", () => {
    const { tabs, open } = setUp();
    const a = open("/a").tab;
    const fresh = tabs.openNew();
    const b = open("/b").tab;
    const front = () => tabs.focused()?.id;

    // Forward from the last: round to the first.
    tabs.focusBeside(1);
    expect(front()).toBe(a.id);
    tabs.focusBeside(1);
    expect(front()).toBe(fresh.id);
    tabs.focusBeside(1);
    expect(front()).toBe(b.id);
    // Back from the first: round to the last.
    tabs.focus(a.id);
    tabs.focusBeside(-1);
    expect(front()).toBe(b.id);
    tabs.focusBeside(-1);
    expect(front()).toBe(fresh.id);
  });

  it("change nothing on the next or previous Tab with one Tab, or none (#626)", () => {
    const { tabs, open, changes } = setUp();
    tabs.focusBeside(1);
    expect(tabs.focused()).toBeNull();
    const only = open("/a").tab;
    const before = changes();

    tabs.focusBeside(1);
    tabs.focusBeside(-1);

    expect(tabs.focused()).toBe(only);
    expect(changes()).toBe(before);
  });

  it("leave the focus where it is when another Tab closes", () => {
    const { tabs, open } = setUp();
    const a = open("/a").tab;
    const b = open("/b").tab;

    tabs.close(a.id);

    expect(tabs.focused()).toBe(b);
  });

  it("open a new tab in the last one's place, focused, once it closes (#501)", () => {
    const { tabs, open, repos, contents, disposed, changes } = setUp();
    const a = open("/a").tab;
    const before = changes();

    tabs.close(a.id);

    expect(repos()).toEqual([null]);
    expect(tabs.focused()).toBe(tabs.list()[0]);
    expect(tabs.focused()!.id).not.toBe(a.id);
    expect(contents()).toEqual([`new tab ${tabs.focused()!.id}`]);
    expect(disposed).toEqual(["/a"]);
    expect(changes()).toBe(before + 1);

    // The only new tab closed: another in its place.
    const only = tabs.focused()!;
    tabs.close(only.id);
    expect(repos()).toEqual([null]);
    expect(tabs.focused()!.id).not.toBe(only.id);
    expect(disposed).toEqual(["/a", `new tab ${only.id}`]);
  });

  it("open new tabs after the others, each its own, focused (#501)", () => {
    const { tabs, open, repos, contents, changes } = setUp();
    open("/a");
    const before = changes();

    const first = tabs.openNew();
    const second = tabs.openNew();

    expect(repos()).toEqual(["/a", null, null]);
    expect(contents()).toEqual(["/a", `new tab ${first.id}`, `new tab ${second.id}`]);
    expect(first.id).not.toBe(second.id);
    expect(tabs.focused()).toBe(second);
    expect(changes()).toBe(before + 2);
    // A new tab is on no repository: never found as one.
    expect(tabs.find("/a")).toBe(tabs.list()[0]);
  });

  it("make a new tab a repository's where it stands, unless another Tab holds it (#501)", () => {
    const { tabs, open, repos } = setUp();
    open("/a");
    const blank = tabs.openNew();
    open("/b");

    expect(tabs.rekey(blank.id, "/a")).toBe(false);
    expect(tabs.rekey(blank.id, "/c")).toBe(true);

    expect(repos()).toEqual(["/a", "/c", "/b"]);
    expect(tabs.find("/c")).toBe(blank);
  });

  it("open no new tab once the window is gone", () => {
    const { tabs, open } = setUp();
    open("/a");
    tabs.disposeAll();

    expect(() => tabs.openNew()).toThrow(/window is gone/);
    expect(tabs.list()).toEqual([]);
    expect(tabs.focused()).toBeNull();
  });

  it("let a repository open again once its Tab has closed", () => {
    const { tabs, open } = setUp();
    const first = open("/a").tab;
    tabs.close(first.id);

    const { tab, opened } = open("/a");

    expect(opened).toBe(true);
    expect(tab.id).not.toBe(first.id);
  });

  it("change nothing for a Tab that is not there", () => {
    const { tabs, open, changes } = setUp();
    const a = open("/a").tab;
    const before = changes();

    tabs.focus(a.id + 100);
    tabs.close(a.id + 100);
    tabs.focus(a.id);

    expect(changes()).toBe(before);
    expect(tabs.focused()).toBe(a);
  });

  it("dispose of every Tab when the window goes, even after one of them throws", () => {
    const disposed: string[] = [];
    const errors: unknown[] = [];
    const tabs = createTabs<string>({
      newTab: (id) => `new tab ${id}`,
      dispose: (content) => {
        disposed.push(content);
        if (content === "/a") throw new Error("gone already");
      },
      onChange: () => {},
      onDisposeError: (e) => errors.push(e)
    });
    for (const repo of ["/a", "/b", "/c"]) tabs.open(repo, () => repo);

    tabs.disposeAll();

    expect(disposed).toEqual(["/a", "/b", "/c"]);
    expect(errors).toEqual([new Error("gone already")]);
  });

  it("dispose of every Tab when the window goes, without a change to save", () => {
    const { tabs, open, disposed, changes } = setUp();
    open("/a");
    open("/b");
    const before = changes();

    tabs.disposeAll();

    expect(disposed).toEqual(["/a", "/b"]);
    expect(tabs.list()).toEqual([]);
    expect(changes()).toBe(before);
  });

  it("open a new tab, focused, only when there is no Tab and the window is there (#590)", () => {
    const { tabs, open, repos, changes } = setUp();

    const blank = tabs.ensureOne();

    expect(blank).not.toBeNull();
    expect(repos()).toEqual([null]);
    expect(tabs.focused()).toBe(blank);
    expect(changes()).toBe(1);
    open("/a");
    expect(tabs.ensureOne()).toBeNull();
    expect(repos()).toEqual([null, "/a"]);
    expect(changes()).toBe(2);
    tabs.disposeAll();
    expect(tabs.ensureOne()).toBeNull();
    expect(tabs.list()).toEqual([]);
  });

  it("move a Tab to another repository key, unless another Tab holds it (#506)", () => {
    const { tabs, open, repos } = setUp();
    const a = open("/a").tab;
    open("/b");

    expect(tabs.rekey(a.id, "/b")).toBe(false);
    expect(tabs.rekey(a.id, "/a-common")).toBe(true);
    expect(tabs.rekey(999, "/c")).toBe(false);

    expect(repos()).toEqual(["/a-common", "/b"]);
    expect(tabs.find("/a-common")).toBe(a);
  });
});

describe("moving a Tab along the strip", () => {
  it("puts it where it was dragged, the others keeping their order and the focus staying", () => {
    const { tabs, open, repos, changes } = setUp();
    const a = open("/a").tab;
    open("/b");
    const c = open("/c").tab;
    const before = changes();

    tabs.move(a.id, 2);
    expect(repos()).toEqual(["/b", "/c", "/a"]);
    tabs.move(a.id, 0);
    expect(repos()).toEqual(["/a", "/b", "/c"]);
    tabs.move(c.id, 1);
    expect(repos()).toEqual(["/a", "/c", "/b"]);

    expect(tabs.focused()).toBe(c);
    expect(changes()).toBe(before + 3);
  });

  it("takes an index past either end as that end", () => {
    const { tabs, open, repos } = setUp();
    const a = open("/a").tab;
    const b = open("/b").tab;
    open("/c");

    tabs.move(a.id, 99);
    expect(repos()).toEqual(["/b", "/c", "/a"]);
    tabs.move(b.id, -4);
    expect(repos()).toEqual(["/b", "/c", "/a"]);
    tabs.move(a.id, -1);
    expect(repos()).toEqual(["/a", "/b", "/c"]);
  });

  it("changes nothing, and tells nothing, for a Tab already there or none at all", () => {
    const { tabs, open, repos, changes } = setUp();
    const a = open("/a").tab;
    open("/b");
    const before = changes();

    tabs.move(a.id, 0);
    tabs.move(12345, 0);
    tabs.move(a.id, Number.NaN);

    expect(repos()).toEqual(["/a", "/b"]);
    expect(changes()).toBe(before);
  });
});
