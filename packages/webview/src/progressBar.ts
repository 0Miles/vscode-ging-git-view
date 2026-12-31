/**
 * How far a batch of known size is, as the two cleanup dialogs draw it: what it
 * is done with solid, what it is at now in moving stripes, and the rest left as
 * the empty track. Styled in `main.css`, which every page with the graph loads.
 */
export function progressBar(of: {
  total: number;
  /** Over, whatever came of it. */
  done: number;
  running: number;
  label: string;
}): HTMLElement {
  const bar = document.createElement("div");
  bar.className = "progressBar";
  bar.setAttribute("role", "progressbar");
  bar.setAttribute("aria-label", of.label);
  bar.setAttribute("aria-valuemin", "0");
  bar.setAttribute("aria-valuemax", String(of.total));
  bar.setAttribute("aria-valuenow", String(of.done));
  const segment = (className: string, size: number) => {
    if (size === 0) return;
    const part = document.createElement("div");
    part.className = className;
    part.style.width = `${(size / of.total) * 100}%`;
    bar.append(part);
  };
  segment("progressBarDone", of.done);
  segment("progressBarRunning", of.running);
  return bar;
}
