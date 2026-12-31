import type { MenuItemConstructorOptions } from "electron";
import { describe, expect, it, vi } from "vitest";

import { type AppMenuCommands, appMenuTemplate, type AppMenuState } from "@ging/desktop/appMenu";
import {
  keybindingLabel,
  noteRecentCommand,
  type PaletteCommand,
  paletteCommands,
  readRecentCommands,
  RECENT_COMMANDS_MAX,
  runCommandPalette
} from "@ging/desktop/commandPalette";
import { createDesktopL10n } from "@ging/desktop/ports/l10n";
import type { HostPromptItem } from "@ging/webview/desktop/hostPrompt";

import { fakeStorage } from "@ging/core/tests/helpers";

// The command palette (ADR-0051): the application menu's entries read off its
// template, listed as VS Code lists its own, and the one chosen run.

const english = createDesktopL10n("en");

/** The menu's commands, each a mock made when it is first looked up. */
function mockCommands(): AppMenuCommands {
  const mocks: Record<string, () => void> = {};
  return new Proxy(mocks, {
    get: (target, name: string) => (target[name] ??= vi.fn())
  }) as unknown as AppMenuCommands;
}

function commandsOf(
  state: AppMenuState,
  platform: NodeJS.Platform = "linux",
  commands = mockCommands()
) {
  return paletteCommands(appMenuTemplate(english, commands, platform, state), platform);
}

const labels = (commands: readonly PaletteCommand[]) => commands.map(({ label }) => label);

describe("the palette's commands", () => {
  it("are the menu's entries, named after their menus, with their keys", () => {
    const commands = commandsOf({ focus: "graph", recentRepos: ["/work/R&D"] });

    expect(labels(commands)).toEqual(
      expect.arrayContaining([
        "File: New Tab",
        "File: Open Recent: /work/R&D",
        "Repository: Set Git User Name & Email...",
        "View: Side Views",
        "Help: Check for Updates..."
      ])
    );
    expect(commands.find(({ id }) => id === "ging.newTab")?.keybinding).toBe("Ctrl+T");
    expect(commands.find(({ id }) => id === "ging.fetch")).not.toHaveProperty("keybinding");
  });

  it("run what the menu's entry runs", () => {
    const menu = mockCommands();
    const commands = commandsOf({ focus: "graph", recentRepos: ["/r"] }, "linux", menu);

    commands.find(({ id }) => id === "ging.viewReflog")?.run();
    expect(menu.viewReflog).toHaveBeenCalledWith();
    commands.find(({ label }) => label.endsWith("/r"))?.run();
    expect(menu.openRecent).toHaveBeenCalledWith("/r");
  });

  it("leave out what cannot run now, the palette itself, and Electron's roles", () => {
    const onNotice = labels(commandsOf({ focus: "notice" }));

    expect(onNotice).toContain("File: Settings...");
    expect(onNotice).not.toContain("Repository: Fetch from Remote(s)");
    expect(onNotice).not.toContain("View: Command Palette...");
    const roleOnly: MenuItemConstructorOptions[] = [{ role: "editMenu" }, { type: "separator" }];
    expect(paletteCommands(roleOnly, "linux")).toEqual([]);
  });
});

it("writes a key as the platform does", () => {
  expect(keybindingLabel("CmdOrCtrl+,", "darwin")).toBe("⌘,");
  expect(keybindingLabel("Ctrl+PageDown", "darwin")).toBe("⌃PageDown");
  expect(keybindingLabel("CmdOrCtrl+,", "win32")).toBe("Ctrl+,");
});

describe("the commands run lately", () => {
  it("are kept across sessions, the latest first, each once, up to a limit", () => {
    const storage = fakeStorage();
    const store = storage.open().global;
    for (const id of ["a", "b", "a"]) noteRecentCommand(store, id);
    expect(readRecentCommands(storage.open().global)).toEqual(["a", "b"]);

    for (let i = 0; i < RECENT_COMMANDS_MAX; i++) noteRecentCommand(store, `c${i}`);
    expect(readRecentCommands(store)).toHaveLength(RECENT_COMMANDS_MAX);
    expect(readRecentCommands(store)).not.toContain("a");
  });

  it("are none when what is kept is no list", () => {
    const store = fakeStorage().open().global;
    void store.update("desktopRecentCommands", "a");
    expect(readRecentCommands(store)).toEqual([]);
  });
});

describe("the palette opened", () => {
  const command = (id: string, label: string) => ({ id, label, run: vi.fn() });
  const l10n = { t: (key: string) => `<${key}>` };

  /** Open it over `commands`, choosing the row `choose` says. */
  async function open(
    commands: PaletteCommand[],
    choose: (rows: readonly HostPromptItem[]) => number | undefined,
    { store = fakeStorage().open().global, names = commands } = {}
  ) {
    let shown: readonly HostPromptItem[] = [];
    await runCommandPalette({
      commands,
      english: names,
      l10n,
      locale: "en",
      store,
      pick: async (rows) => {
        shown = rows;
        return choose(rows);
      }
    });
    return shown;
  }

  it("lists the commands by name, under no heading, until one has been run", async () => {
    const commands = [command("b", "B"), command("a", "A")];
    expect(await open(commands, () => undefined)).toEqual([{ label: "A" }, { label: "B" }]);
    expect(commands.some(({ run }) => run.mock.calls.length > 0)).toBe(false);
  });

  it("runs the one chosen, which comes first the next time", async () => {
    const store = fakeStorage().open().global;
    const commands = [command("a", "A"), command("b", "B"), command("c", "C")];

    await open(commands, () => 2, { store });
    expect(commands.map(({ run }) => run.mock.calls.length)).toEqual([0, 0, 1]);

    expect(await open(commands, () => undefined, { store })).toEqual([
      { label: "C", separatorAbove: "<desktop.palette.recentlyUsed>" },
      { label: "A", separatorAbove: "<desktop.palette.otherCommands>" },
      { label: "B" }
    ]);
    // One run lately that cannot run now is not listed, nor forgotten.
    expect(await open(commands.slice(0, 2), () => undefined, { store })).toEqual([
      { label: "A" },
      { label: "B" }
    ]);
    expect(readRecentCommands(store)).toEqual(["c"]);
  });

  it("shows a command's English name under it where the app speaks another language", async () => {
    const rows = await open([command("a", "檔案: 新分頁"), command("b", "GING")], () => undefined, {
      names: [command("a", "File: New Tab"), command("b", "GING")]
    });
    expect(rows).toEqual(
      expect.arrayContaining([
        { label: "檔案: 新分頁", detail: "File: New Tab" },
        { label: "GING" }
      ])
    );
  });
});
