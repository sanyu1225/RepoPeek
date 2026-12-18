// Refill free download slots without changing evidence order. Bound buffered
// responses as well as active reads when an early file is slow.
export function orderedReads<T, R>(
  items: readonly T[], width: number, read: (item: T) => Promise<R>, visit: (item: T, result: R) => void,
): Promise<void> {
  if (!Number.isSafeInteger(width) || width < 1) throw new RangeError("Expected a positive read limit");
  return new Promise((resolve, reject) => {
    const ready = new Map<number, R>();
    let next = 0;
    let consumed = 0;
    let running = 0;
    let stopped = false;

    async function load(index: number) {
      try {
        const file = await read(items[index]);
        if (stopped) return;
        running--;
        ready.set(index, file);
        while (ready.has(consumed)) {
          visit(items[consumed], ready.get(consumed)!);
          ready.delete(consumed);
          consumed++;
        }
        fill();
      } catch (error) {
        stopped = true;
        reject(error);
      }
    }

    function fill() {
      if (consumed === items.length) return resolve();
      while (!stopped && running < width && next < items.length && next - consumed < width * 2) {
        running++;
        void load(next++);
      }
    }
    fill();
  });
}
