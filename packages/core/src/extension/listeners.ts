/**
 * The listeners to one kind of event, and telling them of one.
 *
 * They are told synchronously, each in turn, in the order they were added, the
 * way VS Code's `EventEmitter` tells them: one added while they are being told
 * hears the next value, not this one; one let go — or all of them, by
 * `dispose` — hears nothing more, the value being told included. One function
 * added twice is one listener, let go by either `dispose`.
 *
 * A listener that throws stops the rest and the throw reaches `fire`'s caller,
 * unless there is an `onError`: then it is handed the error and the value, and
 * the rest are told.
 */
export function createListeners<T>(options?: { onError?: (error: unknown, value: T) => void }) {
  /** `null` once disposed. */
  let listeners: Set<(value: T) => void> | null = new Set();

  return {
    add(listener: (value: T) => void): { dispose(): void } {
      listeners?.add(listener);
      return {
        dispose: () => {
          listeners?.delete(listener);
        }
      };
    },

    fire(value: T): void {
      for (const listener of Array.from(listeners ?? [])) {
        if (!listeners?.has(listener)) continue;
        if (options?.onError === undefined) {
          listener(value);
          continue;
        }
        try {
          listener(value);
        } catch (error) {
          options.onError(error, value);
        }
      }
    },

    /** Tell nobody anything from now on. */
    dispose(): void {
      listeners = null;
    }
  };
}
