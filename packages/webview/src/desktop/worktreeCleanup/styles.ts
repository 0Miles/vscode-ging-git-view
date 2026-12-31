/* The worktree cleanup dialog's styles (#759). In the desktop entry's own
 * bundle (ADR-0031), and stating the font and colours itself, the dialog being
 * outside <body>: as hostPromptStyles.ts. */

import { MODAL_BACKDROP } from "@ging/webview/desktop/modalBackdrop";

export const WORKTREE_CLEANUP_STYLES = `
#worktreeCleanup {
  box-sizing: border-box;
  width: min(680px, calc(100vw - 32px));
  max-height: calc(100vh - 64px);
  margin: auto;
  padding: 16px;
  border: 1px solid var(--vscode-widget-border, transparent);
  border-radius: 6px;
  background-color: var(--vscode-editorWidget-background);
  color: var(--vscode-editorWidget-foreground);
  box-shadow: 0 0 8px 2px var(--vscode-widget-shadow, rgba(0, 0, 0, 0.36));
  font-family: var(--vscode-font-family);
  font-size: var(--vscode-font-size, 13px);
  font-weight: var(--vscode-font-weight, normal);
  line-height: 1.4;
  overflow: hidden;
}
#worktreeCleanup[open] {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
#worktreeCleanup:focus {
  outline: none;
}
#worktreeCleanup::backdrop {
  background-color: ${MODAL_BACKDROP};
}
#worktreeCleanup [hidden] {
  display: none;
}
#worktreeCleanup > * {
  flex: none;
}
#worktreeCleanup h2 {
  margin: 0;
  font-size: 1.15em;
  font-weight: 600;
}
#worktreeCleanup .worktreeCleanupNotices:empty {
  display: none;
}
#worktreeCleanup .worktreeCleanupNotices,
#worktreeCleanup .worktreeCleanupNotes,
#worktreeCleanup .worktreeCleanupPath,
#worktreeCleanup .worktreeCleanupAt,
#worktreeCleanup .worktreeCleanupRefused,
#worktreeCleanup .worktreeCleanupReason,
#worktreeCleanup .worktreeCleanupBranchDeleted {
  color: var(--vscode-descriptionForeground);
}
#worktreeCleanup .worktreeCleanupScan {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
#worktreeCleanup .worktreeCleanupScan[hidden] {
  display: none;
}
#worktreeCleanup .worktreeCleanupCheck {
  display: flex;
  align-items: flex-start;
  gap: 8px;
}
#worktreeCleanup .worktreeCleanupTicks {
  display: flex;
  flex-wrap: wrap;
  gap: 2px 16px;
}
#worktreeCleanup .worktreeCleanupTicks[hidden],
#worktreeCleanup .worktreeCleanupCheck[hidden] {
  display: none;
}
#worktreeCleanup input[type="checkbox"] {
  flex: none;
  margin: 2px 0 0;
}
/* The one part that gives way: the notes and the buttons stay in view. */
#worktreeCleanup .worktreeCleanupList {
  flex: 0 1 auto;
  min-height: 64px;
  margin: 0;
  padding: 0;
  border-top: 1px solid var(--vscode-widget-border, transparent);
  border-bottom: 1px solid var(--vscode-widget-border, transparent);
  list-style: none;
  overflow-y: auto;
}
#worktreeCleanup .worktreeCleanupRow {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 6px 4px 6px 0;
}
#worktreeCleanup label.worktreeCleanupRow:hover {
  background-color: var(--vscode-list-hoverBackground);
}
#worktreeCleanup .worktreeCleanupOthers summary {
  padding: 6px 4px;
  cursor: pointer;
}
#worktreeCleanup .worktreeCleanupOthers summary:hover {
  background-color: var(--vscode-list-hoverBackground);
}
#worktreeCleanup .worktreeCleanupOthers ul {
  margin: 0;
  padding: 0;
  list-style: none;
}
#worktreeCleanup .worktreeCleanupWhat {
  flex: 1 1 auto;
  min-width: 0;
  overflow-wrap: anywhere;
}
#worktreeCleanup .worktreeCleanupName {
  display: flex;
  flex-wrap: wrap;
  column-gap: 8px;
}
#worktreeCleanup .worktreeCleanupPath {
  font-size: 0.9em;
}
#worktreeCleanup .worktreeCleanupBadges {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-top: 2px;
}
#worktreeCleanup .worktreeCleanupFact,
#worktreeCleanup .worktreeCleanupMark {
  padding: 0 6px;
  border: 1px solid transparent;
  border-radius: 8px;
  font-size: 0.85em;
}
#worktreeCleanup .worktreeCleanupFact {
  background-color: var(--vscode-badge-background);
  color: var(--vscode-badge-foreground);
}
#worktreeCleanup .worktreeCleanupMark {
  border-color: var(--vscode-descriptionForeground);
}
#worktreeCleanup .worktreeCleanupLoss {
  white-space: pre-line;
  color: var(--vscode-errorForeground);
}
#worktreeCleanup .worktreeCleanupOutcome {
  flex: none;
}
#worktreeCleanup [data-outcome="failed"] .worktreeCleanupOutcome {
  color: var(--vscode-errorForeground);
}
#worktreeCleanup .worktreeCleanupNotes {
  margin: 0;
  padding-left: 18px;
  font-size: 0.9em;
}
#worktreeCleanup .worktreeCleanupButtons {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
/* Sized as the host prompt overlay's: the base .roundedBtn has no padding. */
#worktreeCleanup .roundedBtn {
  display: inline-block;
  line-height: 18px;
  padding: 3px 14px;
}
#worktreeCleanup .worktreeCleanupWhat .roundedBtn {
  margin-top: 4px;
}
#worktreeCleanup .roundedBtn:disabled {
  opacity: 0.5;
  cursor: default;
}
#worktreeCleanup .primary {
  background-color: var(--vscode-button-background);
  color: var(--vscode-button-foreground);
}
#worktreeCleanup .primary:hover:not(:disabled) {
  background-color: var(--vscode-button-hoverBackground);
}
`;
