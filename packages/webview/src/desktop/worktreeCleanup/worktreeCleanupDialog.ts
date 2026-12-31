/* The worktree cleanup dialog (#759): the worktrees that can go, for the user
 * to tick, then how far their removal is, then what came of each. The host
 * says what to show (`WorktreeCleanupView`); the ticks are kept here.
 *
 * On the desktop's page rather than in the graph's own dialog (ADR-0045): a
 * modal `<dialog>` outside `<body>`, drawn as the host prompt overlay is and
 * for the reasons it gives (hostPromptOverlay.ts).
 *
 * It is the one confirmation (ADR-0017). The branches of the worktrees removed
 * are deleted by the graph's batch delete once the batch is over; this dialog
 * steps aside meanwhile, since the graph may offer its force round, and comes
 * back with the summary. */

import type { BatchDeleteResult } from "@ging/shared/backend/types";
import { isWorktreePreChecked } from "@ging/shared/backend/utils/worktreeCleanup";
import { factToggles, mergeCheckedKeys, toggleStateOf } from "@ging/webview/checkedRows";
import type { GraphInPage } from "@ging/webview/gitGraphView";
import { progressBar } from "@ging/webview/progressBar";
import { fillTemplate } from "@ging/webview/utils/html";

import {
  isWorktreeCleanupMessage,
  type WorktreeCleanupMessage,
  type WorktreeCleanupReason,
  type WorktreeCleanupRequest,
  type WorktreeCleanupResult,
  type WorktreeCleanupRow,
  type WorktreeCleanupStrings,
  type WorktreeCleanupView
} from "./protocol";
import { WORKTREE_CLEANUP_STYLES } from "./styles";

/** The reasons a worktree is suggested for, in the order a row says them. */
const REASONS: readonly WorktreeCleanupReason[] = ["prunable", "merged", "redundant", "inactive"];

type CleanupGraph = Pick<
  GraphInPage,
  "deleteConfirmedBranches" | "rememberedInputs" | "rememberInputs" | "dateTitle"
>;
type Choosing = Extract<WorktreeCleanupView, { phase: "choosing" }>;
type Running = Extract<WorktreeCleanupView, { phase: "running" }>;
type Done = Extract<WorktreeCleanupView, { phase: "done" }>;

/** The dialogMemory key of this dialog, and its one input's name (see
 *  dialogMemory.ts). */
const MEMORY_KEY = "cleanUpWorktrees";
const DELETE_BRANCHES = "deleteBranches";
const deleteBranchesInput = (value: boolean): DialogInput[] => [
  { type: "checkbox", name: DELETE_BRANCHES, value, remember: true }
];

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string
): HTMLElementTagNameMap[K] {
  const elem = document.createElement(tag);
  if (className !== undefined) elem.className = className;
  if (text !== undefined) elem.textContent = text;
  return elem;
}

function button(action: string, label: string, onClick: () => void, primary = false) {
  const elem = el("button", primary ? "roundedBtn primary" : "roundedBtn", label);
  elem.type = "button";
  elem.dataset.action = action;
  elem.addEventListener("click", onClick);
  return elem;
}

/** A tick box and what it says, as one label. */
function checkbox(id: string, text: string) {
  const label = el("label", "worktreeCleanupCheck");
  const box = el("input");
  box.type = "checkbox";
  box.id = id;
  label.append(box, el("span", undefined, text));
  return { label, box };
}

function nameOf({ label, at, path }: { label: string; at: string; path: string }): HTMLElement {
  const name = el("div", "worktreeCleanupName");
  name.append(el("strong", undefined, label), el("span", "worktreeCleanupAt", at));
  const block = el("div", "worktreeCleanupWhat");
  block.append(name, el("div", "worktreeCleanupPath", path));
  return block;
}

const line = (className: string, text: string) => el("div", className, text);

/** Listen for the host's word on what the dialog shows, in the graph page that
 *  `graph` is on. */
export function startWorktreeCleanupDialog(
  graph: CleanupGraph,
  post: (request: WorktreeCleanupRequest) => void
): void {
  let layer: HTMLDialogElement | null = null;
  /** What held focus when the dialog opened, to get it back when it closes. */
  let returnFocusTo: Element | null = null;
  let escapeDown = false;
  /** What Escape does in what is shown; null where it does nothing. */
  let dismiss: (() => void) | null = null;

  /** The dialog being chosen in, and what draws it; null in the later phases. */
  let choosing: { dialog: number; draw(view: Choosing): void } | null = null;

  const build = (): HTMLDialogElement => {
    document.head.append(el("style", undefined, WORKTREE_CLEANUP_STYLES));
    const dialog = el("dialog");
    dialog.id = "worktreeCleanup";
    dialog.tabIndex = -1;
    dialog.setAttribute("aria-labelledby", "worktreeCleanupTitle");
    document.documentElement.append(dialog);
    // Its keys and focus are not the graph's, and Escape acts on its keyup:
    // as in hostPromptOverlay.ts.
    dialog.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key !== "Escape" || e.isComposing) return;
      e.preventDefault();
      escapeDown = true;
    });
    dialog.addEventListener("keyup", (e) => {
      e.stopPropagation();
      if (e.key !== "Escape" || !escapeDown) return;
      escapeDown = false;
      dismiss?.();
    });
    dialog.addEventListener("keypress", (e) => e.stopPropagation());
    dialog.addEventListener("focusin", (e) => e.stopPropagation());
    dialog.addEventListener("cancel", (e) => e.preventDefault());
    return dialog;
  };

  const hide = () => {
    choosing = null;
    dismiss = null;
    if (layer?.open !== true) return;
    layer.close();
    layer.replaceChildren();
    const back = returnFocusTo;
    returnFocusTo = null;
    if (back instanceof HTMLElement && back.isConnected) back.focus({ preventScroll: true });
  };

  const closeForGood = () => {
    hide();
    post({ command: "sideViewWorktreeCleanupClose" });
  };

  /** Draw `parts` under the title in place of what is shown. */
  const present = (phase: string, strings: WorktreeCleanupStrings, parts: HTMLElement[]) => {
    const target = layer ?? (layer = build());
    const title = el("h2", undefined, strings.title);
    title.id = "worktreeCleanupTitle";
    target.dataset.phase = phase;
    target.replaceChildren(title, ...parts);
    escapeDown = false;
    if (!target.open) {
      returnFocusTo = document.activeElement;
      target.showModal();
    }
    target.focus();
  };

  const buttons = (...all: HTMLButtonElement[]) => {
    const row = el("div", "worktreeCleanupButtons");
    row.append(...all);
    return row;
  };

  /** Open a dialog to choose in: its parts, and how each view redraws them. */
  const openChoosing = (dialog: number, strings: WorktreeCleanupStrings) => {
    /** The rows ticked: never one drawn greyed out, which is drawn unticked. */
    const checked = new Set<string>();
    /** The rows whose tick no longer follows what is found out about them: the
     *  user set it, or the row could not be removed and was unticked for it. */
    const settled = new Set<string>();
    /** What each row drawn last said is lost. */
    let losing = new Map<string, string | null>();
    /** The rows that can be ticked now. */
    let open: WorktreeCleanupRow[] = [];
    let drawn = "";

    const intro = line("worktreeCleanupIntro", "");
    const notices = el("div", "worktreeCleanupNotices");
    const scan = el("div", "worktreeCleanupScan");
    scan.setAttribute("role", "status");
    const scanText = el("span");
    scan.append(
      scanText,
      button("stopScan", strings.stopScan, () =>
        post({ command: "sideViewWorktreeCleanupStopScan" })
      )
    );
    const all = checkbox("worktreeCleanupAll", strings.selectAll);
    // One for each reason, kept from one drawing to the next for the focus.
    const reasons = REASONS.map((reason) => {
      const tick = checkbox("worktreeCleanupAll-" + reason, "");
      tick.label.title = fillTemplate(strings.selectReason, strings.reasons[reason]);
      return { reason, ...tick, says: tick.label.querySelector("span")! };
    });
    const ticks = el("div", "worktreeCleanupTicks");
    ticks.append(all.label, ...reasons.map(({ label }) => label));
    const list = el("ul", "worktreeCleanupList");
    // The ones not suggested, folded away at the list's end: kept from one
    // drawing to the next, as the user left it.
    const othersItem = el("li");
    const others = el("details", "worktreeCleanupOthers");
    const othersSummary = el("summary");
    const othersList = el("ul");
    others.append(othersSummary, othersList);
    othersItem.append(others);
    const notes = el("ul", "worktreeCleanupNotes");
    notes.append(...strings.notes.map((note) => el("li", undefined, note)));
    const branches = checkbox("worktreeCleanupDeleteBranches", strings.deleteBranches);
    const [remembered] = graph.rememberedInputs(MEMORY_KEY, deleteBranchesInput(false));
    branches.box.checked = remembered.type === "checkbox" && remembered.value;

    const ticked = () => open.filter((row) => checked.has(row.path));
    const remove = button(
      "remove",
      strings.remove,
      () => {
        const rows = ticked().map(({ path, candidate }) => ({
          path,
          force: candidate.changes === "dirty",
          loseAutostash: candidate.inProgress?.autostash === true,
          loseSubmodules: candidate.submodules
        }));
        if (rows.length === 0) return;
        // Once: the host's next word is the batch's.
        remove.disabled = true;
        const deleteBranches = branches.box.checked;
        graph.rememberInputs(MEMORY_KEY, deleteBranchesInput(deleteBranches), [
          deleteBranches ? "checked" : "unchecked"
        ]);
        post({ command: "sideViewWorktreeCleanupRun", rows, deleteBranches });
      },
      true
    );

    const suggested = () => open.filter((row) => row.suggested);
    /** The suggested rows each reason ticks (`factToggles`). */
    const byReason = () =>
      factToggles(
        REASONS,
        suggested().map(({ path, candidate: { prunable, facts } }) => ({
          key: path,
          facts: { prunable, ...facts }
        })),
        checked
      );
    const sync = () => {
      const state = toggleStateOf(
        suggested().map((row) => row.path),
        checked
      );
      all.box.checked = state === "all";
      all.box.indeterminate = state === "some";
      all.box.disabled = suggested().length === 0;
      const toggles = byReason();
      for (const { reason, label, box, says } of reasons) {
        const toggle = toggles.find(({ fact }) => fact === reason);
        label.hidden = toggle === undefined;
        box.checked = toggle?.state === "all";
        box.indeterminate = toggle?.state === "some";
        says.textContent = `${strings.reasons[reason]} (${toggle?.keys.length ?? 0})`;
      }
      remove.disabled = ticked().length === 0;
      // Folded away or not, a tick in there is said.
      const picked = ticked().filter((row) => !row.suggested).length;
      othersSummary.textContent = fillTemplate(
        picked === 0 ? strings.others : strings.othersSelected,
        String(othersList.childElementCount),
        String(picked)
      );
    };
    const tickAll = (paths: ReadonlySet<string>, on: boolean) => {
      for (const path of paths) {
        settled.add(path);
        if (on) checked.add(path);
        else checked.delete(path);
      }
      list.querySelectorAll("input").forEach((box) => {
        if (paths.has(box.dataset.path ?? "")) box.checked = on;
      });
      sync();
    };
    // The suggested ones alone: never one folded away, out of sight.
    all.box.addEventListener("change", () =>
      tickAll(new Set(suggested().map((row) => row.path)), all.box.checked)
    );
    for (const { reason, box } of reasons) {
      box.addEventListener("change", () => {
        const toggle = byReason().find(({ fact }) => fact === reason);
        tickAll(new Set(toggle?.keys), box.checked);
      });
    }

    const drawRow = (row: WorktreeCleanupRow): HTMLElement => {
      const item = el("li");
      const label = el("label", "worktreeCleanupRow");
      const box = el("input");
      box.type = "checkbox";
      box.dataset.path = row.path;
      box.disabled = row.refused !== null;
      box.checked = checked.has(row.path);
      box.addEventListener("change", () => {
        settled.add(row.path);
        if (box.checked) checked.add(row.path);
        else checked.delete(row.path);
        sync();
      });
      const what = nameOf(row);
      const badges = el("div", "worktreeCleanupBadges");
      badges.append(
        ...row.facts.map((fact) => el("span", "worktreeCleanupFact", fact)),
        ...row.marks.map((mark) => el("span", "worktreeCleanupMark", mark))
      );
      // Idle is the last of the facts, and its days are counted from this.
      const { facts, lastActivitySec } = row.candidate;
      const idle = badges
        .querySelectorAll<HTMLElement>(".worktreeCleanupFact")
        .item(row.facts.length - 1);
      if (facts.inactive && lastActivitySec !== undefined) {
        idle.title = graph.dateTitle(lastActivitySec);
      }
      what.append(badges);
      if (row.loss !== null) what.append(line("worktreeCleanupLoss", row.loss));
      if (row.refused !== null) what.append(line("worktreeCleanupRefused", row.refused));
      label.append(box, what);
      item.append(label);
      return item;
    };

    const draw = (view: Choosing) => {
      intro.textContent = view.intro;
      notices.replaceChildren(...view.notices.map((text) => el("div", undefined, text)));
      scan.hidden = view.scan === null;
      scanText.textContent = view.scan ?? "";
      // The deep check's progress alone leaves the rows, and the focus, be.
      const rows = JSON.stringify(view.rows);
      sync();
      if (rows === drawn) return;
      drawn = rows;
      for (const row of view.rows) {
        // A row that says only now that something is lost, or says another
        // loss than before, was not ticked for that; one that cannot be
        // removed now is unticked, not just drawn so. Once either is over, it
        // must not tick itself behind the user.
        if (row.refused !== null) settled.add(row.path);
        const lossIsNew = row.loss !== null && row.loss !== losing.get(row.path);
        if (row.refused !== null || lossIsNew) checked.delete(row.path);
      }
      losing = new Map(view.rows.map((row) => [row.path, row.loss]));
      open = view.rows.filter((row) => row.refused === null);
      // The deep check finds rows listed already, as idle, squash merged: one
      // the user has not touched is ticked by what is known of it now.
      const kept = mergeCheckedKeys({
        rows: view.rows.map((row) => ({
          key: row.path,
          preChecked: isWorktreePreChecked(row.candidate)
        })),
        settled,
        checked
      });
      checked.clear();
      kept.forEach((path) => checked.add(path));
      const focused = document.activeElement;
      const held = focused instanceof HTMLElement ? focused.dataset.path : undefined;
      const rest = view.rows.filter((row) => !row.suggested);
      othersList.replaceChildren(...rest.map(drawRow));
      list.replaceChildren(
        ...view.rows.filter((row) => row.suggested).map(drawRow),
        ...(rest.length === 0 ? [] : [othersItem])
      );
      list.hidden = view.rows.length === 0;
      ticks.hidden = rest.length === view.rows.length;
      sync();
      if (focused === othersSummary) othersSummary.focus();
      if (held !== undefined) {
        const box = Array.from(list.querySelectorAll("input")).find(
          (input) => input.dataset.path === held && !input.disabled
        );
        (box ?? layer)?.focus();
      }
    };

    present("choosing", strings, [
      intro,
      notices,
      scan,
      ticks,
      list,
      branches.label,
      notes,
      buttons(button("cancel", strings.cancel, closeForGood), remove)
    ]);
    dismiss = closeForGood;
    choosing = { dialog, draw };
  };

  /** A row of the batch: the worktree, what came of it, and `after`. */
  const resultRow = (
    strings: WorktreeCleanupStrings,
    row: WorktreeCleanupResult,
    after: (HTMLElement | null)[] = []
  ): HTMLElement => {
    const item = el("li", "worktreeCleanupRow");
    item.dataset.path = row.path;
    item.dataset.outcome = row.outcome.kind;
    const what = nameOf(row);
    if ("reason" in row.outcome) what.append(line("worktreeCleanupReason", row.outcome.reason));
    what.append(...after.filter((part) => part !== null));
    item.append(what, el("span", "worktreeCleanupOutcome", strings.outcomes[row.outcome.kind]));
    return item;
  };

  /** How far the batch is: the rows it is done with, whatever came of them, and
   *  the one it is at. */
  const barOf = ({ rows }: Running, label: string): HTMLElement => {
    const count = (kind: WorktreeCleanupResult["outcome"]["kind"]) =>
      rows.filter((row) => row.outcome.kind === kind).length;
    const running = count("running");
    const done = rows.length - running - count("waiting") - count("notRun");
    return progressBar({ total: rows.length, done, running, label });
  };

  const showRunning = (view: Running, strings: WorktreeCleanupStrings) => {
    choosing = null;
    dismiss = null;
    const status = line("worktreeCleanupIntro", view.stopping ? strings.stopping : strings.running);
    status.setAttribute("role", "status");
    const list = el("ul", "worktreeCleanupList");
    list.append(...view.rows.map((row) => resultRow(strings, row)));
    const stop = button("stop", strings.cancel, () =>
      post({ command: "sideViewWorktreeCleanupStop" })
    );
    stop.disabled = view.stopping;
    present("running", strings, [status, barOf(view, strings.running), list, buttons(stop)]);
    list.querySelector('[data-outcome="running"]')?.scrollIntoView?.({ block: "nearest" });
    if (!stop.disabled) stop.focus();
  };

  /** `deleted` is what came of the branches: null when the graph was busy
   *  with another batch, so none was. */
  const showSummary = (
    view: Done,
    strings: WorktreeCleanupStrings,
    deleted: BatchDeleteResult[] | null
  ) => {
    choosing = null;
    /** What came of `row`'s branch, when the user asked for it to go. */
    const branchLine = ({ branch, outcome }: WorktreeCleanupResult): HTMLElement | null => {
      if (view.branches === null || branch === null) return null;
      const kept = (why: string) =>
        line("worktreeCleanupBranchKept", fillTemplate(strings.branchKept, branch, why));
      if (!view.branches.includes(branch)) {
        const gone = outcome.kind === "removed" || outcome.kind === "folderLeft";
        return kept(gone ? strings.branchExempt : strings.worktreeStays);
      }
      if (deleted === null) return kept(strings.batchBusy);
      const result = deleted.find((one) => one.ref === branch);
      if (result === undefined || result.status !== null) return kept(result?.status ?? "");
      return line("worktreeCleanupBranchDeleted", fillTemplate(strings.branchDeleted, branch));
    };
    const list = el("ul", "worktreeCleanupList");
    list.append(
      ...view.rows.map((row) =>
        resultRow(strings, row, [
          branchLine(row),
          row.outcome.kind === "folderLeft"
            ? button("reveal", strings.reveal, () =>
                post({ command: "sideViewWorktreeCleanupReveal", path: row.path })
              )
            : null
        ])
      )
    );
    const notices = el("div", "worktreeCleanupNotices");
    notices.append(...view.notices.map((text) => el("div", undefined, text)));
    const close = button("close", strings.close, closeForGood, true);
    present("done", strings, [
      line("worktreeCleanupIntro", strings.done),
      notices,
      list,
      buttons(close)
    ]);
    dismiss = closeForGood;
    close.focus();
  };

  const show = ({ view, strings }: WorktreeCleanupMessage) => {
    switch (view.phase) {
      case "choosing":
        if (choosing?.dialog !== view.dialog) openChoosing(view.dialog, strings);
        choosing?.draw(view);
        break;
      case "running":
        showRunning(view, strings);
        break;
      case "done":
        if (view.branches === null || view.branches.length === 0) {
          showSummary(view, strings, []);
          break;
        }
        // The graph's dialogs are the ones to answer now.
        hide();
        graph.deleteConfirmedBranches(view.branches, view.repo, (deleted) =>
          showSummary(view, strings, deleted)
        );
        break;
    }
  };

  window.addEventListener("message", (event: MessageEvent) => {
    if (isWorktreeCleanupMessage(event.data)) show(event.data);
  });
}
