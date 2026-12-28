import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildDesktopPage, type PageContent } from "@ging/desktop/page";
import { createL10n } from "@ging/desktop/ports/l10n";
import { DESKTOP_SETTINGS_SCHEMA } from "@ging/desktop/settings/schema";
import { buildSettingsPageState } from "@ging/desktop/settings/settingsPage";
import { themeFor } from "@ging/desktop/theme";
import english from "@ging/shared/l10n/bundle.l10n.json";
import { buildWebviewMarkup } from "@ging/webview/webviewMarkup";

import { englishStrings } from "@ging/webview/tests/englishStrings";
import { makeViewState } from "@ging/webview/tests/viewStateFixture";

// The webview harness's pages (scripts/webview-harness.js), which the webview
// E2E drives, are the desktop host's pages: buildDesktopPage's, in its dark
// theme, with the one line the harness adds — its stand-in for the preload —
// before the bundle (#525). The desktop entry's pages are the ones built here:
// the VS Code entry's needs `bun run compile` first, and all are written by
// the same code. One file, so no other suite rewrites a page while this one
// reads it; and the pages go in a folder of the suite's own, not the webview
// E2E's out/webview-harness, so a run of the E2E alongside never loads a page
// this suite is halfway through writing (#603).

const ROOT = path.resolve(__dirname, "../../..");
const HARNESS = path.join(ROOT, "scripts", "webview-harness.js");
const E2E_OUT = path.join(ROOT, "out", "webview-harness");
const OUT = fs.mkdtempSync(path.join(os.tmpdir(), "ging-harness-pages-"));

/** The bundle as buildDesktopPage loads it, and the harness's host before it. */
const BUNDLE = '<script src="web.js"></script>';
const WITH_HOST = '<script src="harnessHost.js"></script>\n' + BUNDLE;

/** buildDesktopPage's page for `content`, as the harness writes it. */
function expectedPage(content: PageContent): string {
  const page = buildDesktopPage(themeFor("dark", process.platform), content);
  expect(page.split(BUNDLE)).toHaveLength(2);
  return page.replace(BUNDLE, WITH_HOST);
}

/** The value a page's inline script hands `name`. */
function globalOf(html: string, name: string): unknown {
  const match = new RegExp(`var ${name} = (.*?);</script>`).exec(html);
  expect(match, name).not.toBeNull();
  return JSON.parse(match![1]);
}

/** What a written page holds inside <body>, before its first <script>. */
function bodyMarkup(html: string): string {
  const body = html.indexOf(">", html.indexOf("<body")) + 1;
  return html.slice(body, html.indexOf("<script", body));
}

const pages: Record<"graph" | "settings" | "window" | "welcome", string> = {
  graph: "",
  settings: "",
  window: "",
  welcome: ""
};

/** Where the harness said it wrote each page, off its "Wrote <path>" line. */
const wrote: string[] = [];

beforeAll(() => {
  const written = {
    graph: "desktop",
    settings: "desktop-settings",
    window: "desktop-window",
    welcome: "desktop-welcome"
  };
  for (const page of ["graph", "settings", "window", "welcome"] as const) {
    const said = execFileSync(
      process.execPath,
      [HARNESS, "--entry=desktop", ...(page === "graph" ? [] : [`--page=${page}`]), `--out=${OUT}`],
      { encoding: "utf8" }
    );
    wrote.push(/^Wrote (.*index\.html)/.exec(said)?.[1] ?? said);
    pages[page] = fs.readFileSync(path.join(OUT, written[page], "index.html"), "utf8");
  }
}, 180_000);

afterAll(() => fs.rmSync(OUT, { recursive: true, force: true }));

describe("the webview harness's pages for this suite", () => {
  it("are written to the suite's own folder, none to the webview E2E's (#603)", () => {
    expect(wrote).toEqual([
      path.join(OUT, "desktop", "index.html"),
      path.join(OUT, "desktop-settings", "index.html"),
      path.join(OUT, "desktop-window", "index.html"),
      path.join(OUT, "desktop-welcome", "index.html")
    ]);
    for (const file of wrote) expect(file.startsWith(E2E_OUT + path.sep)).toBe(false);
  });
});

describe("the webview harness's graph page", () => {
  it("is buildDesktopPage's graph page for the harness's view state, in English", () => {
    const manifest = JSON.parse(
      fs.readFileSync(path.join(ROOT, "apps", "vscode", "package.json"), "utf8")
    );
    const viewState = makeViewState({
      graphColours:
        manifest.contributes.configuration.properties["ging-git-view.graph.palette"].default,
      markdown: true,
      loadMoreAutomatically: false
    });

    expect(pages.graph).toBe(
      expectedPage({ graph: { viewState, l10n: englishStrings(), nonce: "harness" } })
    );
  });

  it("hands the page the English strings its markup is written in, not their keys", () => {
    const l10n = globalOf(pages.graph, "l10n") as Record<string, string>;

    expect(l10n).toEqual(englishStrings());
    expect(l10n.repoSettings).toBe("Repository Settings");
    expect(l10n.switchRepo).toBe("Switch Repository");
    expect(bodyMarkup(pages.graph).trim()).toBe(buildWebviewMarkup(englishStrings()).trim());
  });

  it("puts the desktop host's dark theme on <html>, not a list of its own", () => {
    const style = /<html [^>]*style="([^"]*)"/.exec(pages.graph)?.[1] ?? "";

    expect(style).toContain("--vscode-editor-background: #1f1f1f;");
    expect(style).toContain("--vscode-button-background: #0078d4;");
    expect(pages.graph).not.toContain(":root{");
  });
});

describe("the webview harness's desktop pages", () => {
  it("writes the settings page as buildDesktopPage does, from the settings the app ships", () => {
    const schema = DESKTOP_SETTINGS_SCHEMA;
    const state = buildSettingsPageState({
      schema,
      settings: { get: (key: string) => schema.settings.find((s) => s.key === key)?.default },
      locale: "en",
      l10n: createL10n(english),
      theme: "system",
      menuBarIcon: null
    });

    expect(pages.settings).toBe(expectedPage({ settings: { state, nonce: "harness" } }));
  });

  it("writes the window's page as buildDesktopPage does", () => {
    expect(pages.window).toBe(expectedPage({ window: true }));
  });

  it("writes a new tab's Welcome page as buildDesktopPage does (#501)", () => {
    expect(pages.welcome).toBe(expectedPage({ welcome: true }));
  });
});
