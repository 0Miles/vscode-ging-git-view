/* A new tab's page (#501): the Welcome page (GLOSSARY.md), in a view of the
 * new tab's own below the tab strip. It is the Home page, as the documents
 * call it from ADR-0046 on; the names here stay `welcome*`. Its left column
 * offers Open Folder, Clone Repository (#395), Initialize Repository and the
 * recently opened list (#394); each is only asked of the host, which does the
 * rest — a repository opened from here takes the new tab's place. The main
 * area beside it says why a launch opened nothing, if it did not, over the
 * worktrees that changed last (#763), each opened the same way. A clone this
 * new tab started is shown over both while it runs, with a way to cancel it,
 * and its questions — the URL, a credential git asks for — come up in the host
 * prompt overlay over that (desktop/main.ts). */

import { postToHost } from "@ging/webview/desktop/postToHost";
import { escapeHtml } from "@ging/webview/utils/html";
import { svgIcons } from "@ging/webview/utils/icons";

import {
  type ClonePanel,
  isWelcomeStateMessage,
  type RecentChangeEntry,
  type RecentRepoEntry,
  type ScanDirectoryEntry,
  type WelcomeContent,
  type WelcomeRequest,
  type WelcomeStateMessage
} from "./protocol";
import { relativeTime } from "./relativeTime";

/** Only the desktop bundle carries these, so they live here rather than in
 *  `media/main.css`, which ships in the extension too (ADR-0031). Nor does
 *  the page keep the document scrollbar `main.css` holds open on `<html>`
 *  for the graph: each column scrolls by itself, on the desktop's thin
 *  scrollbar (#500) — or, in a window too narrow for the two side by side,
 *  the left one stands over the main area and the page scrolls as one. */
const STYLES = `
html { overflow: hidden; }
body.welcomePage { margin: 0; padding: 0; overflow: hidden; }
#welcome { position: fixed; inset: 0; overflow: auto; }
.welcomeBody { display: flex; height: 100%; }
.welcomeSide, .welcomeMain { box-sizing: border-box; padding: 16px; overflow: auto; }
.welcomeSide { flex: 0 0 300px; border-right: 1px solid var(--vscode-panel-border); }
.welcomeMain { flex: 1 1 0; min-width: 0; }
.welcomeNotice {
  padding: 8px 12px; border-left: 3px solid var(--vscode-editorWarning-foreground);
  background: var(--vscode-inputValidation-warningBackground); overflow-wrap: anywhere;
}
.welcomeNotice > h2 { margin: 0 0 4px; font-size: 1.1em; font-weight: 600; }
.welcomeNotice > p { margin: 0; }
.welcomeActions { display: flex; flex-direction: column; gap: 8px; }
.welcomeAction {
  display: flex; align-items: center; gap: 6px; padding: 6px 14px; border-radius: 2px; cursor: pointer;
  border: 1px solid var(--vscode-button-border); font: inherit;
  background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground);
}
.welcomeAction:hover { background: var(--vscode-button-secondaryHoverBackground); }
.welcomeAction:focus-visible, .recentOpen:focus-visible, .recentForget:focus-visible,
.changedOpen:focus-visible, .scanRemove:focus-visible, .headAction:focus-visible {
  outline: 1px solid var(--vscode-focusBorder); outline-offset: 1px;
}
.welcomeAction svg { fill: currentColor; width: 16px; height: 16px; }
.recent h3 { margin: 24px 0 8px; font-size: 1em; font-weight: 600; }
/* A title with a button at its end, no taller for it. */
.sectionHead { display: flex; align-items: center; justify-content: space-between; gap: 8px; height: 22px; margin-bottom: 8px; }
.sectionHead > h3 { margin: 0; font-size: 1em; font-weight: 600; }
.scan { margin-top: 24px; }
.scanList, .recentList { list-style: none; margin: 0; padding: 0; }
.scanDirectory, .recentRepo { display: flex; align-items: center; border-radius: 2px; }
.scanDirectory:hover, .recentRepo:hover { background: var(--vscode-list-hoverBackground); }
.recentOpen {
  display: flex; align-items: baseline; gap: 8px; flex: 1 1 auto; min-width: 0; padding: 4px 6px;
  border: 0; background: transparent; color: var(--vscode-textLink-foreground); font: inherit; text-align: left; cursor: pointer;
}
.scanFolder { display: flex; align-items: baseline; gap: 8px; flex: 1 1 auto; min-width: 0; padding: 4px 6px; }
/* The name is whole and the path takes what is left, up to its own length: its
   basis is 0, so the two never share out a shrink, of which even a fraction of
   a pixel would cut the name. Only a name too long for the row is cut. */
.scanName, .recentName { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.scanPath, .recentPath {
  flex: 1 1 0; min-width: 0; max-width: max-content; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  color: var(--vscode-descriptionForeground);
}
.recentRepo.missing .recentName { color: var(--vscode-descriptionForeground); text-decoration: line-through; }
.scanDirectory.unreadable .scanName { color: var(--vscode-descriptionForeground); }
.scanUnreadable, .recentMissing { flex: 0 0 auto; color: var(--vscode-errorForeground); }
.scanRemove, .recentForget, .headAction {
  display: flex; align-items: center; justify-content: center; width: 22px; height: 22px; padding: 0; margin-right: 4px;
  border: 0; border-radius: 4px; background: transparent; color: var(--vscode-descriptionForeground); cursor: pointer; flex: 0 0 auto;
}
.headAction { margin-right: 4px; }
.scanRemove svg, .recentForget svg { fill: currentColor; width: 12px; height: 12px; }
.headAction svg { fill: currentColor; width: 14px; height: 14px; }
.scanRemove:hover, .recentForget:hover, .headAction:hover { background: var(--vscode-toolbar-hoverBackground); }
.scanEmpty, .recentEmpty, .changedNone { color: var(--vscode-descriptionForeground); }
.welcomeNotice + .changed { margin-top: 24px; }
.changedList { list-style: none; margin: 0; padding: 0; }
.changedOpen {
  display: flex; align-items: baseline; gap: 8px; box-sizing: border-box; width: 100%; padding: 4px 6px; border: 0; border-radius: 2px;
  background: transparent; color: var(--vscode-descriptionForeground); font: inherit; text-align: left; cursor: pointer;
}
.changedOpen:hover { background: var(--vscode-list-hoverBackground); }
/* A clean worktree's keeps the room, so that the names line up. */
.changedMark { flex: 0 0 8px; align-self: center; height: 8px; border-radius: 50%; }
.changedMark.dirty { background: var(--vscode-gitDecoration-modifiedResourceForeground); }
/* The path has the room the others leave; without enough for them either, the
 * branch and the name are cut short alike, never the time. */
.changedName, .changedBranch, .changedPath {
  flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.changedName { color: var(--vscode-textLink-foreground); }
.changedBranch { color: var(--vscode-foreground); }
.changedPath { flex: 1 1 0; }
.changedTime { flex: 0 0 auto; white-space: nowrap; }
@media (width < 600px) {
  .welcomeBody { flex-direction: column; height: auto; }
  .welcomeSide, .welcomeMain { flex: none; overflow: visible; }
  .welcomeSide { border-right: 0; border-bottom: 1px solid var(--vscode-panel-border); }
}
#clonePanel {
  position: fixed; inset: 0; display: flex; align-items: center; justify-content: center; padding: 0 20px;
  background: var(--vscode-editor-background);
}
#clonePanel[hidden] { display: none; }
.cloneBox {
  width: 100%; max-width: 520px; box-sizing: border-box; padding: 16px 20px;
  background: var(--vscode-editorWidget-background); color: var(--vscode-editorWidget-foreground);
  border: 1px solid var(--vscode-widget-border); border-radius: 4px; box-shadow: 0 0 8px 2px var(--vscode-widget-shadow);
}
.cloneTitle { margin: 0 0 4px; font-size: 1em; font-weight: 600; overflow-wrap: anywhere; }
.cloneFolder, .cloneStage { color: var(--vscode-descriptionForeground); overflow-wrap: anywhere; }
.cloneStage { margin-top: 6px; min-height: 1.4em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.cloneBar { position: relative; height: 4px; margin-top: 12px; overflow: hidden; border-radius: 2px; background: var(--vscode-widget-border); }
.cloneBarFill { position: absolute; top: 0; bottom: 0; left: 0; background: var(--vscode-button-background); }
.cloneBar.indeterminate .cloneBarFill { width: 30%; animation: cloneSweep 1.2s ease-in-out infinite; }
@keyframes cloneSweep { from { left: -30%; } to { left: 100%; } }
.cloneButtons { display: flex; justify-content: flex-end; margin-top: 16px; }
.cloneCancel:disabled { cursor: default; opacity: 0.6; }
`;

const post: (message: WelcomeRequest) => void = postToHost;

/** How often the page says anew how long ago each worktree changed (#764):
 *  the least it says is a minute. */
const RETELL_TIMES_EVERY_MS = 60_000;

/** Fill a clone's progress bar to `percent`, or sweep it while unknown. */
function setCloneBar(bar: HTMLElement, fill: HTMLElement, percent: number | null): void {
  bar.classList.toggle("indeterminate", percent === null);
  if (percent === null) fill.style.removeProperty("width");
  else fill.style.width = `${percent}%`;
}

function recentHtml(repo: RecentRepoEntry, strings: WelcomeContent["strings"]): string {
  const path = escapeHtml(repo.path);
  return `<li class="recentRepo${repo.missing ? " missing" : ""}"><button class="recentOpen" type="button" data-path="${path}" title="${path}"><span class="recentName">${escapeHtml(repo.name)}</span><span class="recentPath">${path}</span>${
    repo.missing ? `<span class="recentMissing">${escapeHtml(strings.missing)}</span>` : ""
  }</button><button class="recentForget" type="button" data-path="${path}" title="${escapeHtml(strings.forget)}" aria-label="${escapeHtml(strings.forget)}">${svgIcons.close}</button></li>`;
}

/** A section's title, and the button at its end that asks for `command`. */
function headHtml(title: string, command: string, icon: string, label: string): string {
  const said = escapeHtml(label);
  return `<div class="sectionHead"><h3>${escapeHtml(title)}</h3><button class="headAction" type="button" data-welcome="${command}" title="${said}" aria-label="${said}">${icon}</button></div>`;
}

function scanDirectoryHtml(
  directory: ScanDirectoryEntry,
  strings: WelcomeContent["strings"]
): string {
  const path = escapeHtml(directory.path);
  const remove = escapeHtml(strings.removeScanDirectory);
  const mark = directory.unreadable
    ? `<span class="scanUnreadable">${escapeHtml(strings.unreadable)}</span>`
    : "";
  return `<li class="scanDirectory${directory.unreadable ? " unreadable" : ""}"><div class="scanFolder" title="${path}"><span class="scanName">${escapeHtml(directory.name)}</span><span class="scanPath">${path}</span>${mark}</div><button class="scanRemove" type="button" data-path="${path}" title="${remove}" aria-label="${remove}">${svgIcons.close}</button></li>`;
}

/** The folders whose repositories are listed though not opened (#765). */
function scanHtml({ scanDirectories, strings }: WelcomeContent): string {
  const head = headHtml(
    strings.scanDirectories,
    "addScanDirectory",
    svgIcons.add,
    strings.addScanDirectory
  );
  const list =
    scanDirectories.length === 0
      ? `<p class="scanEmpty">${escapeHtml(strings.noScanDirectories)}</p>`
      : `<ul class="scanList">${scanDirectories.map((one) => scanDirectoryHtml(one, strings)).join("")}</ul>`;
  return `<section class="scan">${head}${list}</section>`;
}

/** The left column: the Welcome page's entries, the scan directories and the
 *  recent list. */
function sideHtml(content: WelcomeContent): string {
  const { recent, strings } = content;
  const action = (command: string, icon: string, label: string) =>
    `<button class="welcomeAction" type="button" data-welcome="${command}">${icon}<span>${escapeHtml(label)}</span></button>`;
  return `<div class="welcomeActions">${action("openFolder", svgIcons.openFolder, strings.openFolder)}${action("cloneRepo", svgIcons.download, strings.cloneRepo)}${action("initRepo", svgIcons.branch, strings.initRepo)}</div>${scanHtml(content)}<section class="recent"><h3>${escapeHtml(strings.recent)}</h3>${
    recent.length === 0
      ? `<p class="recentEmpty">${escapeHtml(strings.noRecent)}</p>`
      : `<ul class="recentList">${recent.map((repo) => recentHtml(repo, strings)).join("")}</ul>`
  }</section>`;
}

/** How long ago `entry` changed; nothing when nothing tells. */
function changedTime(entry: RecentChangeEntry, now: number, locale: string): string {
  return entry.changedAt === null ? "" : relativeTime(entry.changedAt, now, locale);
}

function changedHtml(
  entry: RecentChangeEntry,
  { strings, locale }: WelcomeContent,
  now: number
): string {
  const path = escapeHtml(entry.path);
  // Not known (null) is not marked, nor said to be an error.
  const mark = entry.dirty
    ? `<span class="changedMark dirty" role="img" title="${escapeHtml(strings.dirty)}" aria-label="${escapeHtml(strings.dirty)}"></span>`
    : '<span class="changedMark"></span>';
  const time = changedTime(entry, now, locale);
  return `<li><button class="changedOpen" type="button" data-path="${path}" title="${path}">${mark}<span class="changedName">${escapeHtml(entry.name)}</span><span class="changedBranch">${escapeHtml(entry.branch)}</span><span class="changedPath">${path}</span><span class="changedTime">${escapeHtml(time)}</span></button></li>`;
}

/** The main area: why a launch opened nothing, if it did not, as a banner at
 *  its head, and the recent changes. */
function mainHtml({ notice, welcome }: WelcomeStateMessage): string {
  const { changed, strings } = welcome;
  const banner =
    notice === null
      ? ""
      : `<div class="welcomeNotice"><h2>${escapeHtml(notice.title)}</h2><p>${escapeHtml(notice.detail)}</p></div>`;
  const now = Date.now();
  const none = (said: string) => `<p class="changedNone">${escapeHtml(said)}</p>`;
  const list =
    changed === null
      ? none(strings.changedComputing)
      : changed.length === 0
        ? none(strings.noChanged)
        : `<ul class="changedList">${changed.map((entry) => changedHtml(entry, welcome, now)).join("")}</ul>`;
  const head = headHtml(strings.changed, "rescan", svgIcons.refresh, strings.rescan);
  return `${banner}<section class="changed">${head}${list}</section>`;
}

/** The Welcome page's two columns. Made once and filled anew for each state:
 *  each is its own scroller, and drawn anew it would be back at its top after
 *  every Forget. */
type WelcomeColumns = { side: HTMLElement; main: HTMLElement };

function createColumns(welcome: HTMLElement): WelcomeColumns {
  welcome.innerHTML =
    '<div class="welcomeBody"><div class="welcomeSide"></div><div class="welcomeMain"></div></div>';
  return {
    side: welcome.querySelector<HTMLElement>(".welcomeSide")!,
    main: welcome.querySelector<HTMLElement>(".welcomeMain")!
  };
}

/** Fill `column` with `html`. The host sends its state again on its own, each
 *  time it has worked the recent changes out: a column it says the same of is
 *  left as it is, since a button being pressed must be the one still there
 *  when the press ends; in one it does not, the keyboard stays on the button
 *  it was on, if that is still there. */
function fillColumn(column: HTMLElement, html: string): void {
  // Read back as the page writes what it holds, to be told from it.
  const made = document.createElement("div");
  made.innerHTML = html;
  if (made.innerHTML === column.innerHTML) return;
  const held = document.activeElement;
  const from = held instanceof HTMLElement && column.contains(held) ? held : null;
  column.replaceChildren(...Array.from(made.childNodes));
  if (from === null) return;
  Array.from(column.querySelectorAll<HTMLElement>("button"))
    .find(
      (button) =>
        button.className === from.className &&
        button.dataset.path === from.dataset.path &&
        button.dataset.welcome === from.dataset.welcome
    )
    ?.focus({ preventScroll: true });
}

/** Draw `state`: what the Welcome page offers in the left column, and the
 *  main area. */
function render({ side, main }: WelcomeColumns, state: WelcomeStateMessage): void {
  fillColumn(side, sideHtml(state.welcome));
  fillColumn(main, mainHtml(state));
}

/** Say anew how long ago each worktree listed in the main area changed, the
 *  host having sent nothing since `state` (#764). In place, the rows as they
 *  are: one being pressed must be the one still there when the press ends. */
function retellTimes({ main }: WelcomeColumns, { welcome }: WelcomeStateMessage): void {
  const now = Date.now();
  const times = main.querySelectorAll<HTMLElement>(".changedTime");
  welcome.changed?.forEach((entry, i) => {
    const said = changedTime(entry, now, welcome.locale);
    if (times[i].textContent !== said) times[i].textContent = said;
  });
}

/** The clone panel's parts (#395). Made once and changed in place as the
 *  clone goes, never drawn anew: the Cancel button being pressed must be the
 *  one still there when the press ends, and progress comes several times a
 *  second. */
type ClonePanelParts = {
  root: HTMLElement;
  title: HTMLElement;
  folder: HTMLElement;
  bar: HTMLElement;
  fill: HTMLElement;
  stage: HTMLElement;
  cancel: HTMLButtonElement;
};

function createClonePanel(): ClonePanelParts {
  const root = document.createElement("div");
  root.id = "clonePanel";
  root.hidden = true;
  root.innerHTML =
    '<div class="cloneBox" role="dialog" aria-modal="true" aria-labelledby="cloneTitle">' +
    '<h3 class="cloneTitle" id="cloneTitle"></h3><div class="cloneFolder"></div>' +
    '<div class="cloneBar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-labelledby="cloneTitle"><div class="cloneBarFill"></div></div>' +
    '<div class="cloneStage" aria-live="polite"></div>' +
    '<div class="cloneButtons"><button class="welcomeAction cloneCancel" type="button"></button></div></div>';
  const part = (selector: string) => root.querySelector<HTMLElement>(selector)!;
  return {
    root,
    title: part(".cloneTitle"),
    folder: part(".cloneFolder"),
    bar: part(".cloneBar"),
    fill: part(".cloneBarFill"),
    stage: part(".cloneStage"),
    cancel: part(".cloneCancel") as HTMLButtonElement
  };
}

/** Show the clone running over the Welcome page, or put the panel away with
 *  none. The Welcome page behind it takes no clicks meanwhile: one clone at a
 *  time, and nothing else opened from under it. */
function showClonePanel(parts: ClonePanelParts, welcome: HTMLElement, panel: ClonePanel | null) {
  const appearing = parts.root.hidden && panel !== null;
  parts.root.hidden = panel === null;
  welcome.inert = panel !== null;
  if (panel === null) return;
  parts.title.textContent = panel.title;
  parts.folder.textContent = panel.folder;
  parts.stage.textContent = panel.stage;
  parts.stage.title = panel.stage;
  setCloneBar(parts.bar, parts.fill, panel.percent);
  if (panel.percent === null) parts.bar.removeAttribute("aria-valuenow");
  else parts.bar.setAttribute("aria-valuenow", String(panel.percent));
  parts.cancel.textContent = panel.cancel;
  parts.cancel.disabled = panel.cancelling;
  // Where the keyboard goes once the folder dialog has closed: to the way out.
  if (appearing) parts.cancel.focus();
}

/** What a click in the Welcome page asks of the host, if anything. */
function welcomeRequest(target: EventTarget | null): WelcomeRequest | null {
  if (!(target instanceof Element)) return null;
  const action = target.closest<HTMLElement>("[data-welcome]")?.dataset.welcome;
  switch (action) {
    case "openFolder":
    case "cloneRepo":
    case "initRepo":
    case "addScanDirectory":
    case "rescan":
      return { command: action };
  }
  const remove = target.closest<HTMLElement>(".scanRemove")?.dataset.path;
  if (remove !== undefined) return { command: "removeScanDirectory", path: remove };
  const forget = target.closest<HTMLElement>(".recentForget")?.dataset.path;
  if (forget !== undefined) return { command: "forgetRecent", path: forget };
  const open = target.closest<HTMLElement>(".recentOpen")?.dataset.path;
  if (open !== undefined) return { command: "openRecent", path: open };
  const changed = target.closest<HTMLElement>(".changedOpen")?.dataset.path;
  if (changed !== undefined) return { command: "openChangedWorktree", path: changed };
  return null;
}

/**
 * Start a new tab's page in `welcome`: draw what the host sends, and ask it
 * for what was clicked. A click only asks; the page changes when the host
 * says it has.
 */
export function startWelcomePage(welcome: HTMLElement): void {
  const style = document.createElement("style");
  style.textContent = STYLES;
  document.head.appendChild(style);
  document.body.classList.add("welcomePage");

  welcome.addEventListener("click", (event) => {
    const request = welcomeRequest(event.target);
    if (request !== null) post(request);
  });
  const columns = createColumns(welcome);
  const clonePanel = createClonePanel();
  welcome.after(clonePanel.root);
  clonePanel.cancel.addEventListener("click", () => post({ command: "cancelClone" }));
  let state: WelcomeStateMessage | null = null;
  window.addEventListener("message", (event: MessageEvent) => {
    if (!isWelcomeStateMessage(event.data)) return;
    state = event.data;
    render(columns, state);
    showClonePanel(clonePanel, welcome, state.clone ?? null);
  });
  window.setInterval(() => {
    if (state !== null) retellTimes(columns, state);
  }, RETELL_TIMES_EVERY_MS);
  post({ command: "welcomeReady" });
}
