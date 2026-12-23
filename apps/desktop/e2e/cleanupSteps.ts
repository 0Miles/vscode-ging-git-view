/** What came on screen, and how many milliseconds after recording started. */
export type CleanupStep = { step: string; ms: number };

/**
 * Record each step a worktree cleanup batch goes through on the graph page: the
 * dialog's phase, or that it is closed; each row's outcome, with why it or its
 * branch stayed; the graph's own dialog, which has the page once the batch is
 * over, and its force offer. Every one is kept, though the
 * next may replace it at once: a poll of the page alone would miss the last
 * row's outcome. A test that waits for them in turn fails on the one that did
 * not come, listing those that did (#804).
 *
 * Runs in the page (`page.evaluate`), so it uses nothing from out here.
 */
export function recordCleanupSteps(): void {
  const steps: CleanupStep[] = [];
  (globalThis as Record<string, unknown>).cleanupSteps = steps;
  const started = performance.now();
  /** The last step of each thing watched: only a change is a step. */
  const last = new Map<string, string>();
  const say = (about: string, step: string) => {
    if (last.get(about) === step) return;
    last.set(about, step);
    if (step !== "") steps.push({ step, ms: Math.round(performance.now() - started) });
  };
  const look = () => {
    const cleanup = document.getElementById("worktreeCleanup") as HTMLDialogElement | null;
    const phase = cleanup?.open === true ? cleanup.dataset.phase : "closed";
    say("cleanup", `cleanup dialog: ${phase}`);
    for (const row of cleanup?.querySelectorAll<HTMLElement>("li[data-outcome]") ?? []) {
      const why = row.querySelector(".worktreeCleanupReason, .worktreeCleanupBranchKept");
      const because = why === null ? "" : ` (${why.textContent})`;
      say(`row ${row.dataset.path}`, `${row.dataset.path}: ${row.dataset.outcome}${because}`);
    }
    const graphs = document.querySelector("#dialog.active");
    say("graph", graphs === null ? "" : `graph dialog: ${graphs.textContent?.slice(0, 300)}`);
    say("offer", document.getElementById("batchRetryOffer") === null ? "" : "force offer");
  };
  new MutationObserver(look).observe(document.documentElement, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["class", "open", "data-phase", "data-outcome"]
  });
  look();
}

/** The steps so far. Runs in the page, as `recordCleanupSteps` does. */
export const cleanupSteps = () =>
  (globalThis as Record<string, unknown>).cleanupSteps as CleanupStep[];
