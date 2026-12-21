import { existsSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  SIDE_VIEW_TITLE_ACTIONS,
  type SideViewName,
  type TitleButton,
  type TitleMenuItem
} from "@ging/shared/backend/utils/sideViewTitleActions";

/**
 * Consistency lock between the shared declaration of the side views' title
 * actions (SIDE_VIEW_TITLE_ACTIONS — ADR-0010's addendum on title actions) and
 * the hand-written `view/title` rows of the real package.json. The desktop
 * page draws its headings from the declaration; VS Code's are these rows,
 * which stay hand written (the manifest is static, no codegen), so this suite
 * is what turns a missed edit on either side from a silent drift into a red
 * test: a row reordered, removed or added, moved between the buttons and
 * "…", a toggle's when-clause pair crossed, or a command's icon changed.
 */

type TitleRow = { command: string; when: string; group: string };
type CommandEntry = { command: string; icon?: string | { light: string; dark: string } };

const packageJsonUrl = new URL("../../../package.json", import.meta.url);
const packageJson = JSON.parse(readFileSync(packageJsonUrl, "utf8")) as {
  contributes: {
    commands: CommandEntry[];
    views: Record<string, { id: string }[]>;
    menus: { "view/title": TitleRow[] };
  };
};

const titleRows = packageJson.contributes.menus["view/title"];
const commandEntries = new Map(packageJson.contributes.commands.map((c) => [c.command, c]));
const manifestViews = Object.values(packageJson.contributes.views)
  .flat()
  .map((view) => view.id);

const VIEW_NAMES = Object.keys(SIDE_VIEW_TITLE_ACTIONS) as SideViewName[];

/** One row as the facts it carries: its view, the toggle condition it is
 *  under (`ctx`, `!ctx`, or none), its group and its order in the group. */
type ParsedRow = {
  command: string;
  view: string;
  condition: string | null;
  group: string;
  order: number;
};

/**
 * Split a row into its facts. A title row may say which view it is on and at
 * most one context key (a toggle's state); anything else fails the suite — a
 * new kind of condition must be declared and taught here, not smuggled past
 * the lock. Every row carries an explicit `@order`, so order is never left to
 * VS Code's title sort.
 */
function parseRow(row: TitleRow): ParsedRow {
  const terms = row.when.split(" && ");
  const viewTerm = /^view == (\S+)$/.exec(terms[0]);
  expect(viewTerm, `${row.command}: the when-clause starts with its view`).not.toBeNull();
  const rest = terms.slice(1);
  expect(rest.length, `${row.command}: at most one condition besides the view`).toBeLessThanOrEqual(
    1
  );
  if (rest.length === 1) {
    expect(rest[0], `${row.command}: the condition is one context key, maybe negated`).toMatch(
      /^!?ging-git-view\.[\w.]+$/
    );
  }
  const group = /^(\w+)@(\d+)$/.exec(row.group);
  expect(group, `${row.command}: group is <name>@<order>`).not.toBeNull();
  return {
    command: row.command,
    view: viewTerm![1],
    condition: rest[0] ?? null,
    group: group![1],
    order: Number(group![2])
  };
}

/** A slot: the rows that share one place — one row, or a toggle's pair. Each
 *  as `<condition> → <command>`, sorted, so a pair compares as a set. */
type Slot = string[];
const slotEntry = (condition: string | null, command: string) =>
  `${condition ?? "always"} → ${command}`;

/** A view's title as slots: its buttons, and its "…" groups in order. */
type TitleShape = { buttons: Slot[]; overflow: Slot[][] };

/** The slots of one ordered run of rows, rows of equal order sharing one. */
function slotsOf(rows: ParsedRow[]): Slot[] {
  const byOrder = new Map<number, Slot>();
  for (const row of rows.toSorted((a, b) => a.order - b.order)) {
    const slot = byOrder.get(row.order) ?? [];
    slot.push(slotEntry(row.condition, row.command));
    byOrder.set(row.order, slot);
  }
  return [...byOrder.values()].map((slot) => slot.toSorted());
}

/** What package.json's rows for `viewId` say. Groups other than `navigation`
 *  are "…"'s, in the order VS Code sorts them: by name. */
function manifestShape(viewId: string): TitleShape {
  const rows = titleRows.map(parseRow).filter((row) => row.view === viewId);
  const groups = [...new Set(rows.map((row) => row.group))]
    .filter((group) => group !== "navigation")
    .toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return {
    buttons: slotsOf(rows.filter((row) => row.group === "navigation")),
    overflow: groups.map((group) => slotsOf(rows.filter((row) => row.group === group)))
  };
}

/** The slot one declared item needs in VS Code, or `null` if VS Code has no
 *  command for it (desktop only). A toggle needs its two rows, `off` under
 *  `!<contextKey>`, `on` under `<contextKey>`. */
function declaredSlot(item: TitleButton | TitleMenuItem): Slot | null {
  if (!("field" in item)) return item.command === null ? null : [slotEntry(null, item.command)];
  const on: string | null = item.on.command;
  const off: string | null = item.off.command;
  if (on === null && off === null) return null;
  expect(on, `${item.action}: a toggle VS Code has is VS Code's in both states`).not.toBeNull();
  expect(off, `${item.action}: a toggle VS Code has is VS Code's in both states`).not.toBeNull();
  const contextKey: string | null = item.contextKey;
  expect(contextKey, `${item.action}: a toggle VS Code has needs its context key`).not.toBeNull();
  return [slotEntry(`!${contextKey}`, off!), slotEntry(contextKey, on!)].toSorted();
}

const isSlot = (slot: Slot | null): slot is Slot => slot !== null;

/** What the declaration says `name`'s VS Code title must be. A "…" group with
 *  nothing VS Code has is no group there. */
function declaredShape(name: SideViewName): TitleShape {
  const view = SIDE_VIEW_TITLE_ACTIONS[name];
  return {
    buttons: view.buttons.map((button: TitleButton) => declaredSlot(button)).filter(isSlot),
    overflow: view.overflow
      .map((group: readonly TitleMenuItem[]) => group.map(declaredSlot).filter(isSlot))
      .filter((group) => group.length > 0)
  };
}

/** Every (command, icon) pair the declaration states, either state of a
 *  toggle included. */
function declaredIcons(): { command: string; icon: string }[] {
  const pairs: { command: string | null; icon: string }[] = [];
  for (const name of VIEW_NAMES) {
    const view = SIDE_VIEW_TITLE_ACTIONS[name];
    const items: (TitleButton | TitleMenuItem)[] = [...view.buttons, ...view.overflow.flat()];
    for (const item of items) {
      if ("field" in item) pairs.push(item.on, item.off);
      else pairs.push(item);
    }
  }
  return pairs.filter((pair): pair is { command: string; icon: string } => pair.command !== null);
}

describe("view/title rows stay consistent with the side views' title-action declaration", () => {
  it("each VS Code view's buttons and '…' groups are the declared ones, in the declared order, toggles as their when-clause pairs", () => {
    for (const name of VIEW_NAMES) {
      const viewId: string | null = SIDE_VIEW_TITLE_ACTIONS[name].vscodeView;
      if (viewId === null) continue;
      expect(manifestShape(viewId), name).toEqual(declaredShape(name));
    }
  });

  it("every view/title row belongs to a declared view, and a desktop-only view is not one VS Code has", () => {
    const declaredViews = VIEW_NAMES.map(
      (name): string | null => SIDE_VIEW_TITLE_ACTIONS[name].vscodeView
    );
    const vscodeViews = declaredViews.filter((id): id is string => id !== null);
    for (const row of titleRows) {
      expect(vscodeViews, `${row.command}: its view is declared`).toContain(parseRow(row).view);
    }
    for (const id of vscodeViews) expect(manifestViews, `${id} is a VS Code view`).toContain(id);
    // A view declared desktop-only (vscodeView: null) must not have quietly
    // become a VS Code one: every manifest view with a title is declared.
    for (const id of manifestViews) {
      if (titleRows.some((row) => parseRow(row).view === id)) expect(vscodeViews).toContain(id);
    }
  });

  it("each declared command exists, and wears the declared icon: the codicon, or the extension's own light/dark pair of that name", () => {
    for (const { command, icon } of declaredIcons()) {
      const entry = commandEntries.get(command);
      expect(entry, `${command} is a contributed command`).toBeDefined();
      const actual = entry!.icon;
      if (typeof actual === "object") {
        expect(actual, `${command}'s icon`).toEqual({
          light: `resources/icons/${icon}-light.svg`,
          dark: `resources/icons/${icon}-dark.svg`
        });
        for (const file of [actual.light, actual.dark]) {
          expect(existsSync(new URL(`../../../${file}`, import.meta.url)), file).toBe(true);
        }
      } else {
        expect(actual, `${command}'s icon`).toBe(`$(${icon})`);
      }
    }
  });

  it("the lock is not vacuous: it reads the rows it claims to", () => {
    // Were the parser to drop rows, every comparison above could pass on
    // nothing. Every title row is some declared view's, and counted.
    const declaredRows = VIEW_NAMES.flatMap((name) => {
      const shape = declaredShape(name);
      return [...shape.buttons, ...shape.overflow.flat()].flat();
    });
    expect(declaredRows).toHaveLength(titleRows.length);
  });
});
