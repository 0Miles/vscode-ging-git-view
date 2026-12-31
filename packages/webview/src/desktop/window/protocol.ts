/* What the desktop host and its window's own page say to each other (#393).
 * The window's page is the tab strip along the top; each Tab's page — a new
 * tab's Welcome page among them (#501, welcome/protocol.ts) — is a view of
 * its own laid out below it. Desktop-only, so declared under desktop/ and
 * never part of `RequestMessage` / `ResponseMessage` (ADR-0031). */

import type { RequestMessage, ResponseMessage } from "@ging/shared/types";
import { isRecord, type NoCommandShared } from "@ging/webview/desktop/protocolGuards";

/** The tab strip's height in CSS pixels: the page draws the strip this tall,
 *  and the main process lays each Tab's view out below it. */
export const TAB_STRIP_HEIGHT = 35;

/** One Tab, as the strip shows it. */
export type TabStripEntry = {
  id: number;
  /** What the Tab is called (tabTitles.ts); a new tab's word for itself
   *  (#501), and the settings'. */
  title: string;
  /** Its path, in full; a new tab's title again, and the settings'. */
  tooltip: string;
  /** The Tab in front. */
  focused: boolean;
  /** A prompt of the Tab's is waiting for an answer in its page. */
  asking: boolean;
  /** A standalone worktree Tab (#516), drawn with the worktree icon: its
   *  title the worktree's folder name, its repository's before it where
   *  another Tab is called the same, its tooltip its path and its repository. */
  standalone: boolean;
  /** A new tab (#501): on no repository yet, showing the Welcome page. */
  newTab: boolean;
  /** The settings' Tab, drawn with a gear. */
  settings: boolean;
};

/** Host → page: the Tabs, whole each time. */
export type WindowStateMessage = {
  command: "windowState";
  tabs: TabStripEntry[];
  /** `newTab`: the strip's + button's tooltip and accessible name (#502). */
  strings: { closeTab: string; newTab: string };
};

/** Page → host. */
export type WindowRequest =
  /** The page listens: until it says so after each load, the host holds the
   *  state back rather than send it into nothing. */
  | { command: "windowReady" }
  | { command: "focusTab"; id: number }
  | { command: "closeTab"; id: number }
  /** A right click on Tab `id`'s entry, or the context menu key with it
   *  focused: the host shows the Tab's menu (Close, Close Others, Close to
   *  the Right, Close All) natively — the strip is too short to hold one. */
  | { command: "tabMenu"; id: number }
  /** Tab `id` dragged to `index` along the strip, counted among the Tabs as
   *  they stand with it taken out. */
  | { command: "moveTab"; id: number; index: number }
  /** The strip's + button (#502): a new tab, focused — the menu's New Tab. */
  | { command: "newTab" };

/** Checked by the compiler: the window's messages share the page's `message`
 *  event and the host's channel with the graph's (ADR-0031). */
export const WINDOW_COMMANDS_STAY_APART: NoCommandShared<
  WindowStateMessage["command"],
  ResponseMessage["command"]
> &
  NoCommandShared<WindowRequest["command"], RequestMessage["command"]> = true;

/** Whether `data`, heard on the page's `message` channel, is the window's state. */
export function isWindowStateMessage(data: unknown): data is WindowStateMessage {
  return (
    isRecord(data) &&
    data.command === "windowState" &&
    Array.isArray(data.tabs) &&
    isRecord(data.strings)
  );
}

/** Whether `data`, posted by the window's page, is one of its requests. */
export function isWindowRequest(data: unknown): data is WindowRequest {
  if (!isRecord(data)) return false;
  switch (data.command) {
    case "windowReady":
    case "newTab":
      return true;
    case "focusTab":
    case "closeTab":
    case "tabMenu":
      return typeof data.id === "number";
    case "moveTab":
      return typeof data.id === "number" && typeof data.index === "number";
    default:
      return false;
  }
}
