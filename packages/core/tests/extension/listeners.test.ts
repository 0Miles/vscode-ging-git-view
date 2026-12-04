import { describe, expect, it } from "vitest";

import { createListeners } from "@ging/core/extension/listeners";

describe("createListeners", () => {
  it("tells every listener, in the order they came, until each lets go", () => {
    const listeners = createListeners<string>();
    const heard: string[] = [];
    const first = listeners.add((value) => heard.push(`first ${value}`));
    listeners.add((value) => heard.push(`second ${value}`));

    listeners.fire("a");
    first.dispose();
    listeners.fire("b");

    expect(heard).toEqual(["first a", "second a", "second b"]);
  });

  it("holds one function added twice as one listener", () => {
    const listeners = createListeners<string>();
    const heard: string[] = [];
    const listener = (value: string) => heard.push(value);
    listeners.add(listener);
    const again = listeners.add(listener);

    listeners.fire("a");
    again.dispose();
    listeners.fire("b");

    expect(heard).toEqual(["a"]);
  });

  it("tells a listener added while it tells the rest of the next value, not this one", () => {
    const listeners = createListeners<string>();
    const late: string[] = [];
    listeners.add(() => {
      listeners.add((value) => late.push(value));
    });

    listeners.fire("a");
    expect(late).toEqual([]);
    listeners.fire("b");
    expect(late).toEqual(["b"]);
  });

  it("tells a listener that lets go while it tells the rest nothing more, this value included", () => {
    const listeners = createListeners<string>();
    const heard: string[] = [];
    let second: { dispose(): void } | undefined;
    listeners.add(() => second?.dispose());
    second = listeners.add((value) => heard.push(value));

    listeners.fire("a");

    expect(heard).toEqual([]);
  });

  it("tells nobody once disposed, not the rest of a value being told nor anyone added after", () => {
    const listeners = createListeners<string>();
    const heard: string[] = [];
    listeners.add(() => listeners.dispose());
    listeners.add((value) => heard.push(value));

    listeners.fire("a");
    listeners.add((value) => heard.push(`late ${value}`));
    listeners.fire("b");

    expect(heard).toEqual([]);
  });

  it("without an error handler, lets a listener's throw stop the rest and reach the caller", () => {
    const listeners = createListeners<string>();
    const heard: string[] = [];
    listeners.add(() => {
      throw new Error("listener broke");
    });
    listeners.add((value) => heard.push(value));

    expect(() => listeners.fire("a")).toThrow("listener broke");
    expect(heard).toEqual([]);
  });

  it("with an error handler, hands it each throw and the value, and tells the rest", () => {
    const failures: [unknown, string][] = [];
    const listeners = createListeners<string>({
      onError: (error, value) => failures.push([error, value])
    });
    const heard: string[] = [];
    const broke = new Error("listener broke");
    listeners.add(() => {
      throw broke;
    });
    listeners.add((value) => heard.push(value));

    listeners.fire("a");

    expect(failures).toEqual([[broke, "a"]]);
    expect(heard).toEqual(["a"]);
  });
});
