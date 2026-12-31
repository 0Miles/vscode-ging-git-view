/* The desktop host's prompts (#390): what the main process asks the page to put
 * in front of the user — the questions of `Prompts` (`@ging/core/host/ports`)
 * that are not the system's own dialogs — and what the page answers. Both sides
 * share these types: the page draws them (`hostPromptOverlay.ts`), the main
 * process asks and reads the answers (`apps/desktop/src/ports/prompts.ts`).
 *
 * They travel the graph's own `message` channel but stay out of
 * `ResponseMessage` and `RequestMessage` (ADR-0031), so neither the VS Code
 * entry nor the host's dispatch ever learns of them. */

import type { RequestMessage, ResponseMessage } from "@ging/shared/types";
import { isRecord, type NoCommandShared } from "@ging/webview/desktop/protocolGuards";

/** One row of a pick or pickMany, without its value: the page answers with
 *  the row's index, and the host holds the values. */
export type HostPromptItem = {
  label: string;
  description?: string;
  /** A second line under the label (`PickItem.detail`); not filtered on. */
  detail?: string;
  /** A rule above the row, or the name of the group it starts
   *  (`PickItem.separatorAbove`). */
  separatorAbove?: boolean | string;
  /** Checked when a pickMany opens. */
  picked?: boolean;
  /** Marked as a warning (`PickItem.warning`); the page draws the mark. */
  warning?: boolean;
  /** The keys that do the same, drawn at the row's end: a command's. */
  keybinding?: string;
};

export type HostPrompt =
  | {
      kind: "pick" | "pickMany";
      items: HostPromptItem[];
      placeholder?: string;
      /** Filter on the descriptions as well as the labels. */
      matchOnDescription: boolean;
    }
  | {
      /** The command palette (ADR-0051): a pick of a command, filtered as VS
       *  Code filters its own (`matchCommand`) — on the detail too, which
       *  holds the command's English name — and dismissed by a click outside
       *  it or by the page losing the keyboard. */
      kind: "commands";
      items: HostPromptItem[];
      placeholder: string;
      /** Said in place of the rows when none matches. */
      noMatches: string;
    }
  | {
      kind: "choose";
      message: string;
      detail?: string;
      /** The buttons besides Cancel, which the page adds. */
      actions: string[];
    }
  | {
      kind: "input";
      prompt: string;
      placeholder?: string;
      /** Mask what is typed. */
      password: boolean;
      /** Text the answer starts from. */
      value?: string;
      /** Why the text last answered was refused (`Prompts.input`'s
       *  `validate`): the host asks again from it, saying why. */
      error?: string;
    };

/** The words on the overlay's own buttons, in the host's language: they come
 *  with each prompt, so the overlay needs no strings of the page's. */
export type HostPromptLabels = { ok: string; cancel: string };

/** Host → page: show `prompt`, after any shown or waiting before it. */
export type HostPromptMessage = {
  command: "hostPrompt";
  /** Unique within the page's host instance; the answer carries it back. */
  id: number;
  prompt: HostPrompt;
  labels: HostPromptLabels;
};

/** The answer to each kind of prompt; `null` is the prompt dismissed. */
export type HostPromptAnswers = {
  /** The index of the row chosen. */
  pick: number;
  /** The index of the command chosen. */
  commands: number;
  /** The indices of the rows checked — none is an answer too. */
  pickMany: number[];
  /** The index of the action clicked. */
  choose: number;
  /** The text entered. */
  input: string;
};
export type HostPromptAnswer = HostPromptAnswers[keyof HostPromptAnswers] | null;

/** Page → host. */
export type HostPromptReply =
  /** The page is listening for prompts: until it says so after each load,
   *  the host holds them back rather than send them into nothing. */
  | { command: "hostPromptReady" }
  | { command: "hostPromptAnswer"; id: number; answer: HostPromptAnswer };

/**
 * Checked by the compiler, not at runtime: a host prompt message named like
 * one of the graph's would be taken by the graph's dispatch for its own, and a
 * reply named like a request would be handled by the host's (ADR-0031).
 */
export const COMMANDS_STAY_APART: NoCommandShared<
  HostPromptMessage["command"],
  ResponseMessage["command"]
> &
  NoCommandShared<HostPromptReply["command"], RequestMessage["command"]> = true;

const KINDS: ReadonlySet<unknown> = new Set<HostPrompt["kind"]>([
  "pick",
  "pickMany",
  "commands",
  "choose",
  "input"
]);

/** Whether `data`, heard on the page's `message` channel, is a host prompt. */
export function isHostPromptMessage(data: unknown): data is HostPromptMessage {
  return (
    isRecord(data) &&
    data.command === "hostPrompt" &&
    typeof data.id === "number" &&
    isRecord(data.prompt) &&
    KINDS.has(data.prompt.kind) &&
    isRecord(data.labels)
  );
}

/** Whether `data`, posted by the page, is a reply to the host's prompts. */
export function isHostPromptReply(data: unknown): data is HostPromptReply {
  if (!isRecord(data)) return false;
  if (data.command === "hostPromptReady") return true;
  return data.command === "hostPromptAnswer" && typeof data.id === "number" && "answer" in data;
}

/**
 * The rows of `items` that `query` matches, by index, in their order: those
 * whose label — and description, when `matchOnDescription` — contains the
 * query, ignoring case and the spaces around it. An empty query matches all.
 */
export function matchingItems(
  items: readonly HostPromptItem[],
  query: string,
  matchOnDescription: boolean
): number[] {
  const needle = query.trim().toLowerCase();
  const matches: number[] = [];
  items.forEach((item, index) => {
    const haystacks = [item.label, ...(matchOnDescription ? [item.description ?? ""] : [])];
    if (haystacks.some((text) => text.toLowerCase().includes(needle))) matches.push(index);
  });
  return matches;
}

const isWordSeparator = (char: string): boolean => /[\s()[\]{}<>`'"\-/;:,.?!]/.test(char);

/** Where the next word of `text` starts, from `from` on; its length when none
 *  does. */
function nextWord(text: string, from: number): number {
  for (let i = from; i < text.length; i++) {
    if (isWordSeparator(text[i]) || (i > 0 && isWordSeparator(text[i - 1]))) return i;
  }
  return text.length;
}

/** The positions in `text`, from `at` on, of `query` from `from` on: each
 *  character right after the one before it, or at the start of a later word. */
function matchWords(query: string, text: string, from: number, at: number): number[] | null {
  if (from === query.length) return [];
  if (at >= text.length) return null;
  const same =
    query[from] === text[at] || (isWordSeparator(query[from]) && isWordSeparator(text[at]));
  if (!same) return null;
  let rest = matchWords(query, text, from + 1, at + 1);
  for (let next = nextWord(text, at + 1); rest === null && next < text.length; ) {
    rest = matchWords(query, text, from + 1, next);
    next = nextWord(text, next + 1);
  }
  return rest === null ? null : [at, ...rest];
}

/**
 * The positions in `text` that `query` matches, or `null` when it does not: as
 * VS Code's command palette filters, `query` anywhere in it, or its characters
 * at the starts of words in their order ("ff" is "File: File History"),
 * ignoring case. An empty query matches, at no position. A `>` in front is
 * passed over: it is what asks VS Code's Ctrl/Cmd+P for commands.
 */
export function matchCommand(text: string, query: string): number[] | null {
  const needle = query.trim().replace(/^>/, "").trim().toLowerCase();
  if (needle === "") return [];
  // By UTF-16 unit, one for one with `text`, whatever its lower case is.
  const haystack = Array.from({ length: text.length }, (_, i) => {
    const lower = text[i].toLowerCase();
    return lower.length === 1 ? lower : text[i];
  }).join("");
  const found = haystack.indexOf(needle);
  if (found !== -1) return Array.from({ length: needle.length }, (_, i) => found + i);
  for (let at = 0; at < haystack.length; at = nextWord(haystack, at + 1)) {
    const matched = matchWords(needle, haystack, 0, at);
    if (matched !== null) return matched;
  }
  return null;
}
