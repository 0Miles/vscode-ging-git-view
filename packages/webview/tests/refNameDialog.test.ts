import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import type { GitCommitNode } from "@ging/shared/backend/types";

import {
  clickItem,
  createVscodeMock,
  englishStrings,
  makeViewState,
  receive,
  setupHtml
} from "./setup";

// A form's ref name field is held to the rule the host's prompts use
// (`isRefNameInvalid`, #509, #616): empty and invalid names are both refused,
// and the dialog says which of the two it is.

const L = englishStrings();
const E = "…"; // the rendered form of the ELLIPSIS entity

const commits: GitCommitNode[] = [
  {
    hash: "aaa111",
    parentHashes: [],
    author: "Alice",
    email: "alice@example.com",
    date: 1700000000,
    message: "commit aaa111",
    refs: [{ hash: "aaa111", name: "main", type: "head" }]
  }
];

let mock: ReturnType<typeof createVscodeMock>;

const dialog = () => document.getElementById("dialog")!;

function openCreateBranch() {
  const row = document.querySelector<HTMLElement>('tr.commit[data-hash="aaa111"]');
  expect(row).not.toBeNull();
  row!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
  clickItem(L.createBranch + E);
}

function typeName(text: string) {
  const input = document.querySelector<HTMLInputElement>("#dialogInput0")!;
  input.value = text;
  input.dispatchEvent(new KeyboardEvent("keyup"));
}

function submit() {
  mock.clearMessages();
  document.getElementById("dialogAction")!.dispatchEvent(new MouseEvent("click"));
}

const sentCreates = () => mock.sentMessages.filter((m) => m.command === "createBranch");

describe("a form's ref name field", () => {
  beforeAll(async () => {
    vi.resetModules();
    mock = createVscodeMock();
    setupHtml(makeViewState());
    await import("@ging/webview/main");
    receive({ command: "loadRemotes", remotes: [], pushDefault: null });
    receive({
      command: "loadBranches",
      token: 0,
      branches: ["main"],
      head: "main",
      hard: true,
      isRepo: true,
      filter: []
    });
    receive({
      command: "loadCommits",
      token: 0,
      commits,
      head: "aaa111",
      moreCommitsAvailable: false,
      hard: true
    });
  });

  afterEach(() => {
    document.getElementById("dialogDismiss")?.dispatchEvent(new MouseEvent("click"));
  });

  it("refuses an empty name, said as nothing entered", () => {
    openCreateBranch();
    typeName("");
    submit();
    expect(dialog().className).toBe("active noInput");
    expect(sentCreates()).toEqual([]);
  });

  it.each(["a b", "a..b", "x.lock", "-x", "@"])("refuses %s, said as invalid", (name) => {
    openCreateBranch();
    typeName(name);
    submit();
    expect(dialog().className).toBe("active inputInvalid");
    expect(sentCreates()).toEqual([]);
  });

  it("sends a valid name", () => {
    openCreateBranch();
    typeName("topic/x");
    expect(dialog().className).toBe("active");
    submit();
    expect(sentCreates()).toEqual([expect.objectContaining({ branchName: "topic/x" })]);
  });
});
