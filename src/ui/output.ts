/** Writes posted one by one, so a short program's output is visible even if it never returns. */
const EAGER_WRITES = 1000;
const BATCH_SIZE = 4096;
const BATCH_MS = 100;

export interface Batcher {
  /** `urgent` posts at once: nothing more will come, although the program may keep running. */
  write(text: string, urgent?: boolean): void;
  flush(): void;
}

/**
 * Groups program output into messages. `main` runs synchronously and the worker
 * is terminated on timeout, so anything still buffered at that point is lost:
 * the buffer is only used once output is frequent enough to flood the page.
 */
export function createBatcher(post: (text: string) => void, now: () => number = () => performance.now()): Batcher {
  let buffer = '';
  let writes = 0;
  let flushedAt = now();
  const flush = () => {
    if (buffer) post(buffer);
    buffer = '';
    flushedAt = now();
  };
  return {
    write(text, urgent = false) {
      buffer += text;
      writes++;
      if (urgent || writes <= EAGER_WRITES || buffer.length >= BATCH_SIZE || now() - flushedAt >= BATCH_MS) flush();
    },
    flush,
  };
}
