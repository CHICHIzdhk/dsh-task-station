/** One replaceable pending snapshot per subscriber. No callbacks run in the writer. */
export class SnapshotObservers {
  #subscribers = new Set();

  observe(initial, signal) {
    let latest = initial, stopped = false, failure, waiter;
    const settle = () => {
      if (!waiter) return;
      const { resolve, reject } = waiter;
      if (failure) { waiter = undefined; reject(failure); }
      else if (stopped) { waiter = undefined; resolve({ done: true }); }
      else if (latest !== undefined) {
        const value = latest; latest = undefined; waiter = undefined;
        resolve({ value: structuredClone(value), done: false });
      }
    };
    const finish = error => {
      if (stopped) return;
      stopped = true; failure = error; latest = undefined;
      this.#subscribers.delete(subscriber);
      signal?.removeEventListener('abort', onAbort);
      settle();
    };
    const onAbort = () => finish();
    const subscriber = { push(value) { if (!stopped) { latest = value; settle(); } }, finish };
    this.#subscribers.add(subscriber);
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) finish();
    return {
      [Symbol.asyncIterator]() { return this; },
      next() {
        if (waiter) return Promise.reject(new Error('Only one outstanding snapshot read is supported'));
        return new Promise((resolve, reject) => { waiter = { resolve, reject }; settle(); });
      },
      return() { finish(); return Promise.resolve({ done: true }); },
    };
  }

  publish(snapshot) { for (const subscriber of this.#subscribers) subscriber.push(snapshot); }
  close(error) { for (const subscriber of this.#subscribers) subscriber.finish(error); }
}
