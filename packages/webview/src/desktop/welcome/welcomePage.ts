/* A new tab's page (#501): the Welcome page (GLOSSARY.md), in a view of the
 * new tab's own below the tab strip. It says why a launch opened nothing, if
 * it did not, and offers Open Folder, Clone Repository (#395), Initialize
 * Repository and the recently opened list (#394); each is only asked of the
 * host, which does the rest — a repository opened from here takes the new
 * tab's place. A clone this new tab started is shown over it while it runs,
 * with a way to cancel it, and its questions — the URL, a credential git asks
 * for — come up in the host prompt overlay over that (desktop/main.ts). */

import { postToHost } from "@ging/webview/desktop/postToHost";
import { escapeHtml } from "@ging/webview/utils/html";
import { svgIcons } from "@ging/webview/utils/icons";

import {
  type ClonePanel,
  isWelcomeStateMessage,
  type RecentRepoEntry,
  type WelcomeContent,
  type WelcomeRequest,
  type WelcomeStateMessage
} from "./protocol";

/** Only the desktop bundle carries these, so they live here rather than in
 *  `media/main.css`, which ships in the extension too (ADR-0031). Nor does
 *  the page keep the document scrollbar `main.css` holds open on `<html>`
 *  for the graph: the Welcome page scrolls in its own box, on the desktop's
 *  thin scrollbar (#500). */
const STYLES = `
html { overflow: hidden; }
body.welcomePage { margin: 0; padding: 0; overflow: hidden; }
#welcome { position: fixed; inset: 0; overflow: auto; padding: 0 20px; }
.welcomeBody { max-width: 640px; margin: 48px auto; }
.welcomeBody > h2, .welcomeBody > p { text-align: center; }
.welcomeBody > p { margin-bottom: 24px; }
.welcomeActions { display: flex; flex-wrap: wrap; gap: 8px; justify-content: center; }
.welcomeAction {
  display: flex; align-items: center; gap: 6px; padding: 6px 14px; border-radius: 2px; cursor: pointer;
  border: 1px solid var(--vscode-button-border); font: inherit;
  background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground);
}
.welcomeAction:hover { background: var(--vscode-button-secondaryHoverBackground); }
.welcomeAction:focus-visible, .recentOpen:focus-visible, .recentForget:focus-visible {
  outline: 1px solid var(--vscode-focusBorder); outline-offset: 1px;
}
.welcomeAction svg { fill: currentColor; width: 16px; height: 16px; }
.recent h3 { margin: 32px 0 8px; font-size: 1em; font-weight: 600; }
.recentList { list-style: none; margin: 0; padding: 0; }
.recentRepo { display: flex; align-items: center; border-radius: 2px; }
.recentRepo:hover { background: var(--vscode-list-hoverBackground); }
.recentOpen {
  display: flex; align-items: baseline; gap: 8px; flex: 1 1 auto; min-width: 0; padding: 4px 6px;
  border: 0; background: transparent; color: var(--vscode-textLink-foreground); font: inherit; text-align: left; cursor: pointer;
}
.recentName { flex: 0 0 auto; }
.recentPath {
  flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  color: var(--vscode-descriptionForeground);
}
.recentRepo.missing .recentName { color: var(--vscode-descriptionForeground); text-decoration: line-through; }
.recentMissing { flex: 0 0 auto; color: var(--vscode-errorForeground); }
.recentForget {
  display: flex; align-items: center; justify-content: center; width: 22px; height: 22px; padding: 0; margin-right: 4px;
  border: 0; border-radius: 4px; background: transparent; color: var(--vscode-descriptionForeground); cursor: pointer; flex: 0 0 auto;
}
.recentForget svg { fill: currentColor; width: 12px; height: 12px; }
.recentForget:hover { background: var(--vscode-toolbar-hoverBackground); }
.recentEmpty { color: var(--vscode-descriptionForeground); }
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

/** The Welcome page's entries and its recent list. */
function welcomeHtml({ recent, strings }: WelcomeContent): string {
  const action = (command: string, icon: string, label: string) =>
    `<button class="welcomeAction" type="button" data-welcome="${command}">${icon}<span>${escapeHtml(label)}</span></button>`;
  return `<div class="welcomeActions">${action("openFolder", svgIcons.openFolder, strings.openFolder)}${action("cloneRepo", svgIcons.download, strings.cloneRepo)}${action("initRepo", svgIcons.branch, strings.initRepo)}</div><section class="recent"><h3>${escapeHtml(strings.recent)}</h3>${
    recent.length === 0
      ? `<p class="recentEmpty">${escapeHtml(strings.noRecent)}</p>`
      : `<ul class="recentList">${recent.map((repo) => recentHtml(repo, strings)).join("")}</ul>`
  }</section>`;
}

/** Draw `state`: why a launch opened nothing, if it did not, over what the
 *  Welcome page offers. */
function render(welcome: HTMLElement, state: WelcomeStateMessage): void {
  const notice =
    state.notice === null
      ? ""
      : `<h2>${escapeHtml(state.notice.title)}</h2><p>${escapeHtml(state.notice.detail)}</p>`;
  welcome.innerHTML = `<div class="welcomeBody">${notice}${welcomeHtml(state.welcome)}</div>`;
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
  if (action === "openFolder" || action === "cloneRepo" || action === "initRepo") {
    return { command: action };
  }
  const forget = target.closest<HTMLElement>(".recentForget")?.dataset.path;
  if (forget !== undefined) return { command: "forgetRecent", path: forget };
  const open = target.closest<HTMLElement>(".recentOpen")?.dataset.path;
  if (open !== undefined) return { command: "openRecent", path: open };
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
  const clonePanel = createClonePanel();
  welcome.after(clonePanel.root);
  clonePanel.cancel.addEventListener("click", () => post({ command: "cancelClone" }));
  window.addEventListener("message", (event: MessageEvent) => {
    if (!isWelcomeStateMessage(event.data)) return;
    render(welcome, event.data);
    showClonePanel(clonePanel, welcome, event.data.clone ?? null);
  });
  post({ command: "welcomeReady" });
}
