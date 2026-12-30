/* The desktop app's settings page (#397): one row per setting the app has,
 * built from the schema the host hands it, and above them the theme and, on
 * macOS, the menu bar icon (#753) and the Dock (#754), which are the desktop
 * app's alone. Each change is sent to the host as it is made; the host writes
 * it and answers with what the setting is now, which the row then shows. */

import { postToHost } from "@ging/webview/desktop/postToHost";
import { escapeHtml, fillTemplate } from "@ging/webview/utils/html";

import { renderDescriptionMarkdown } from "./markdown";
import type {
  SettingsPageSetting,
  SettingsPageState,
  SettingsHostMessage,
  SettingsRequest,
  ThemeChoice
} from "./protocol";
import { SETTING_PARAM, SETTINGS_PAGE_READY, THEME_CHOICES } from "./protocol";

/** Only the desktop bundle carries these, so they live here rather than in
 *  `media/main.css`, which ships in the extension too (ADR-0031). */
const STYLES = `
body.settingsPage { padding: 0; }
#settings { max-width: 820px; margin: 0 auto; padding: 16px 24px 48px; }
#settings h1 { font-size: 26px; font-weight: normal; margin: 8px 0 16px; }
.settingRow, .themeRow, .macosRow { padding: 10px 12px; margin: 0 -12px; border-left: 2px solid transparent; }
.settingRow:target, .settingRow.revealed { border-left-color: var(--vscode-focusBorder); background: var(--vscode-list-hoverBackground); }
.settingTitle { font-weight: 600; margin-bottom: 4px; }
.settingCategory { font-weight: normal; }
.settingDescription { color: var(--vscode-descriptionForeground); margin-bottom: 6px; }
.settingDescription p { margin: 0 0 4px; }
.settingDescription code { font-family: var(--vscode-editor-font-family); }
.settingDescription a { color: var(--vscode-textLink-foreground); }
.settingControl input[type="text"], .settingControl input[type="number"], .settingControl select, .settingControl textarea {
  background: var(--vscode-input-background); color: var(--vscode-input-foreground);
  border: 1px solid var(--vscode-input-border, transparent); padding: 3px 6px; font: inherit;
}
.settingControl select { background: var(--vscode-dropdown-background); color: var(--vscode-dropdown-foreground); border-color: var(--vscode-dropdown-border); }
.settingControl input[type="text"] { width: 100%; max-width: 480px; box-sizing: border-box; }
.settingControl input[type="number"] { width: 120px; }
.settingControl textarea { width: 100%; box-sizing: border-box; min-height: 64px; font-family: var(--vscode-editor-font-family); }
.settingControl label { display: flex; align-items: flex-start; gap: 6px; }
.settingHint { color: var(--vscode-descriptionForeground); font-size: 90%; margin-top: 2px; }
.settingError { color: var(--vscode-errorForeground); margin-top: 4px; }
`;

const post: (message: SettingsRequest) => void = postToHost;

/** `Dates: Format` as its category and its name, which the title sets apart. */
function titleHtml(title: string): string {
  const colon = title.lastIndexOf(": ");
  if (colon < 0) return `<span class="settingName">${escapeHtml(title)}</span>`;
  return `<span class="settingCategory">${escapeHtml(title.slice(0, colon + 2))}</span><span class="settingName">${escapeHtml(title.slice(colon + 2))}</span>`;
}

function descriptionHtml(setting: SettingsPageSetting): string {
  return setting.markdown
    ? renderDescriptionMarkdown(setting.description)
    : `<p>${escapeHtml(setting.description)}</p>`;
}

/** A setting the page edits as JSON text: a list, or an object. */
const editedAsJson = (setting: SettingsPageSetting) =>
  setting.type === "array" || setting.type === "object";

const asJson = (value: unknown) => JSON.stringify(value, null, 2);

/** The control for `setting`, by its schema: a checkbox, a choice, a number,
 *  a line of text, or JSON for the rest. Boolean rows carry their description
 *  beside the checkbox, as VS Code's Settings editor does. */
function controlHtml(setting: SettingsPageSetting, editAsJson: string): string {
  const id = `control:${setting.key}`;
  if (setting.type === "boolean") {
    return `<label><input type="checkbox" id="${escapeHtml(id)}"><span class="settingDescription">${descriptionHtml(setting)}</span></label>`;
  }
  if (setting.enum !== undefined) {
    const options = setting.enum
      .map((value, i) => {
        const hint = setting.enumDescriptions?.[i];
        return `<option value="${i}"${hint === undefined ? "" : ` title="${escapeHtml(hint)}"`}>${escapeHtml(String(value))}</option>`;
      })
      .join("");
    return `<select id="${escapeHtml(id)}">${options}</select>`;
  }
  if (setting.type === "number" || setting.type === "integer") {
    const attrs = [
      setting.minimum === undefined ? "" : ` min="${setting.minimum}"`,
      setting.maximum === undefined ? "" : ` max="${setting.maximum}"`,
      ` step="${setting.type === "integer" ? 1 : "any"}"`
    ].join("");
    return `<input type="number" id="${escapeHtml(id)}"${attrs}>`;
  }
  if (editedAsJson(setting)) {
    return `<textarea id="${escapeHtml(id)}" spellcheck="false"></textarea><div class="settingHint">${escapeHtml(editAsJson)}</div>`;
  }
  return `<input type="text" id="${escapeHtml(id)}" spellcheck="false">`;
}

function rowHtml(setting: SettingsPageSetting, editAsJson: string): string {
  const description =
    setting.type === "boolean"
      ? ""
      : `<div class="settingDescription">${descriptionHtml(setting)}</div>`;
  return `<div class="settingRow" id="${escapeHtml(setting.key)}" data-type="${setting.type}">
<div class="settingTitle">${titleHtml(setting.title)}</div>
${description}<div class="settingControl">${controlHtml(setting, editAsJson)}</div>
<div class="settingError" hidden></div>
</div>`;
}

/** One row on the page: shows a value, and says why one was not saved. */
type Row = { show(value: unknown): void; showError(message: string | null): void };

/** Wire `row`'s control to send each change, and show the values it is told. */
function bindRow(
  setting: SettingsPageSetting,
  element: HTMLElement,
  state: SettingsPageState
): Row {
  const control = element.querySelector<HTMLInputElement & HTMLSelectElement & HTMLTextAreaElement>(
    ".settingControl input, .settingControl select, .settingControl textarea"
  )!;
  const error = element.querySelector<HTMLElement>(".settingError")!;
  let current = setting.value;

  const showError = (message: string | null) => {
    error.hidden = message === null;
    error.textContent = message ?? "";
  };
  const show = (value: unknown) => {
    current = value;
    if (setting.type === "boolean") control.checked = value === true;
    else if (setting.enum !== undefined) control.value = String(setting.enum.indexOf(value));
    else if (editedAsJson(setting)) control.value = asJson(value);
    else control.value = value === undefined || value === null ? "" : String(value);
  };
  const send = (value: unknown) => post({ command: "updateSetting", key: setting.key, value });

  control.addEventListener("change", () => {
    if (setting.type === "boolean") return send(control.checked);
    if (setting.enum !== undefined) return send(setting.enum[Number(control.value)]);
    if (setting.type === "number" || setting.type === "integer") {
      // An emptied or half-typed number is no value to send: back to the last.
      if (control.value.trim() === "") return show(current);
      return send(Number(control.value));
    }
    if (editedAsJson(setting)) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(control.value);
      } catch {
        return showError(state.strings.invalidJson);
      }
      return send(parsed);
    }
    send(control.value);
  });
  show(setting.value);
  return { show, showError };
}

function themeRowHtml(state: SettingsPageState): string {
  const { strings } = state;
  const label: Record<ThemeChoice, string> = {
    system: strings.themeSystem,
    dark: strings.themeDark,
    light: strings.themeLight
  };
  const options = THEME_CHOICES.map(
    (choice) =>
      `<option value="${choice}"${choice === state.theme ? " selected" : ""}>${escapeHtml(label[choice])}</option>`
  ).join("");
  return `<div class="themeRow" id="ging-theme">
<div class="settingTitle"><span class="settingName">${escapeHtml(strings.themeTitle)}</span></div>
<div class="settingDescription"><p>${escapeHtml(strings.themeDescription)}</p></div>
<div class="settingControl"><select id="control:ging-theme">${options}</select></div>
</div>`;
}

/** What only macOS has, each titled as a setting of that category is; nothing
 *  on another platform. */
function macosRowsHtml({ macos, strings }: SettingsPageState): string {
  if (macos === null) return "";
  const row = (id: string, title: string, description: string, hint = "") =>
    `<div class="macosRow" id="${id}">
<div class="settingTitle">${titleHtml(`macOS: ${title}`)}</div>
<div class="settingControl"><label><input type="checkbox" id="control:${id}"><span class="settingDescription"><p>${escapeHtml(description)}</p></span></label>${hint}</div>
</div>`;
  const kept = `<div class="settingHint" id="ging-menu-bar-icon-kept">${escapeHtml(strings.menuBarIconKept)}</div>`;
  return `<div id="ging-macos">${row("ging-menu-bar-icon", strings.menuBarIconTitle, strings.menuBarIconDescription, kept)}${row("ging-hide-dock", strings.hideDockTitle, strings.hideDockDescription)}</div>`;
}

/** Wire the macOS section's switches: each change is sent, and the icon's is
 *  held on, saying why, while GING is not in the Dock. */
function bindMacosRows(macos: NonNullable<SettingsPageState["macos"]>, root: HTMLElement): void {
  const icon = root.querySelector<HTMLInputElement>("#ging-menu-bar-icon input")!;
  const kept = root.querySelector<HTMLElement>("#ging-menu-bar-icon-kept")!;
  const dock = root.querySelector<HTMLInputElement>("#ging-hide-dock input")!;
  icon.setAttribute("aria-describedby", kept.id);
  /** As the user chose it, which it goes back to in the Dock again. */
  let chosen = macos.menuBarIcon;
  const show = () => {
    icon.disabled = dock.checked;
    icon.checked = dock.checked || chosen;
    kept.hidden = !dock.checked;
  };
  dock.checked = macos.hideDock;
  show();
  icon.addEventListener("change", () => {
    chosen = icon.checked;
    post({ command: "setMenuBarIcon", on: chosen });
  });
  dock.addEventListener("change", () => {
    show();
    post({ command: "setHideDock", on: dock.checked });
  });
}

/** Build the page from `state` into `root`, and answer the host's replies.
 *  Called once, by the desktop entry, on a page its host says is a settings
 *  page. */
export function startSettingsPage(state: SettingsPageState, root: HTMLElement): void {
  const style = document.createElement("style");
  style.textContent = STYLES;
  document.head.appendChild(style);
  document.body.classList.add("settingsPage");
  document.title = state.strings.title;

  root.innerHTML = `<h1>${escapeHtml(state.strings.title)}</h1>${themeRowHtml(state)}${macosRowsHtml(state)}${state.settings
    .map((setting) => rowHtml(setting, state.strings.editAsJson))
    .join("")}`;

  const theme = root.querySelector<HTMLSelectElement>("#ging-theme select")!;
  theme.addEventListener("change", () =>
    post({ command: "setTheme", theme: theme.value as ThemeChoice })
  );

  if (state.macos !== null) bindMacosRows(state.macos, root);

  const rows = new Map<string, Row>();
  for (const setting of state.settings) {
    rows.set(setting.key, bindRow(setting, document.getElementById(setting.key)!, state));
  }

  /** Setting `key`'s row in view, and marked as the one shown; nothing for a
   *  key the page has no row for. */
  const reveal = (key: string) => {
    if (!rows.has(key)) return;
    document
      .querySelectorAll(".settingRow.revealed")
      .forEach((marked) => marked.classList.remove("revealed"));
    const element = document.getElementById(key);
    element?.classList.add("revealed");
    element?.scrollIntoView({ block: "start" });
  };

  window.addEventListener("message", (event: MessageEvent<SettingsHostMessage | undefined>) => {
    const message = event.data;
    // Only the host's messages to this page; anything else is not for it.
    if (message?.command === "revealSetting") {
      reveal(message.key);
      return;
    }
    if (message?.command !== "settingUpdated") return;
    const row = rows.get(message.key);
    if (row === undefined) return;
    row.show(message.value);
    row.showError(
      message.error === null ? null : fillTemplate(state.strings.notSaved, message.error)
    );
  });

  // Opened at one setting (`SETTING_PARAM`).
  const shown = new URLSearchParams(window.location.search).get(SETTING_PARAM);
  if (shown !== null) reveal(shown);

  // Listening now: the host sends what it held until then (#524) — after the
  // row the URL names is shown, so a row it was asked to show since wins.
  post({ command: SETTINGS_PAGE_READY });
}
