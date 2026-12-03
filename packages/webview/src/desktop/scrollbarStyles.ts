/* The desktop pages' scrollbars (#500). VS Code gives every webview thin
 * scrollbars in its theme's colours by writing its own styles into the page
 * (its webview `index.html`); the desktop host has no VS Code to do that, so
 * without these its pages fall back to the platform's thick grey ones. Written
 * into the page by the desktop bundle, not into `media/main.css`, which ships
 * in the extension too (ADR-0031): in VS Code, VS Code's own stand.
 *
 * The same rules as VS Code's, but for two things:
 * - No `scrollbar-color` on `<html>`. Chromium draws the standard properties
 *   in place of `::-webkit-scrollbar` wherever they are set, and they are
 *   inherited, so every scroller would get the platform's width and lose its
 *   hover and pressed colours.
 * - The track and corner are transparent rather than the editor's background:
 *   the side views and the working tree panel are not on the editor's
 *   background, and a scrollbar should not paint a stripe of another colour
 *   down them.
 *
 * A scroller that should draw none says so with `scrollbar-width: none`, which
 * wins over these (the tab strip, windowPage.ts). */

export const SCROLLBAR_STYLES = `
::-webkit-scrollbar { width: 10px; height: 10px; background: transparent; }
::-webkit-scrollbar-track, ::-webkit-scrollbar-corner { background: transparent; }
::-webkit-scrollbar-thumb { background-color: var(--vscode-scrollbarSlider-background); }
::-webkit-scrollbar-thumb:hover { background-color: var(--vscode-scrollbarSlider-hoverBackground); }
::-webkit-scrollbar-thumb:active { background-color: var(--vscode-scrollbarSlider-activeBackground); }
`;

/** Give the page the desktop's scrollbars: once per page, whatever it shows. */
export function addScrollbarStyles(doc: Document): void {
  const style = doc.createElement("style");
  style.textContent = SCROLLBAR_STYLES;
  doc.head.appendChild(style);
}
