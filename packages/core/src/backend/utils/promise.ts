// Evaluate promises in parallel, with at most maxParallel running at any time.
// Rejects with the reason of the first promise to reject, as it was given.
export function evalPromises<X, Y>(
  data: X[],
  maxParallel: number,
  createPromise: (val: X) => Promise<Y>
) {
  return new Promise<Y[]>((resolve, reject) => {
    if (data.length === 1) {
      createPromise(data[0])
        .then((v) => resolve([v]))
        .catch((reason: unknown) => reject(reason));
    } else if (data.length === 0) {
      resolve([]);
    } else {
      let results: Y[] = Array.from({ length: data.length }),
        nextPromise = 0,
        rejected = false,
        completed = 0;
      function startNext() {
        let cur = nextPromise;
        nextPromise++;
        createPromise(data[cur])
          .then((result) => {
            if (!rejected) {
              results[cur] = result;
              completed++;
              if (nextPromise < data.length) startNext();
              else if (completed === data.length) resolve(results);
            }
          })
          .catch((reason: unknown) => {
            if (!rejected) reject(reason);
            rejected = true;
          });
      }
      for (let i = 0; i < maxParallel && i < data.length; i++) startNext();
    }
  });
}

/** What `reading` answers, or null once `deadline` (epoch ms) has passed: a
 *  look at a disk that does not answer (a network share gone away) never
 *  ends. It is not stopped, only no longer waited for. */
export function answerBy<T>(deadline: number, reading: Promise<T>): Promise<T | null> {
  let late: NodeJS.Timeout | undefined;
  const timeUp = new Promise<null>((resolve) => {
    late = setTimeout(() => resolve(null), Math.max(0, deadline - Date.now()));
  });
  return Promise.race([reading, timeUp]).finally(() => clearTimeout(late));
}
