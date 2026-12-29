import { describeTrap, runModule } from '../core/runtime.ts';
import { createBatcher } from './output.ts';

export type WorkerRequest = { bytes: Uint8Array };
export type WorkerMessage =
  | { type: 'output'; text: string }
  | { type: 'done'; durationMs: number }
  | { type: 'error'; message: string };

/** Characters of output the page keeps; a print loop must not grow without bound. */
const MAX_OUTPUT = 200_000;

self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const post = (message: WorkerMessage) => self.postMessage(message);
  const batcher = createBatcher((text) => post({ type: 'output', text }));
  try {
    const { durationMs } = await runModule(event.data.bytes, { onOutput: batcher.write, maxOutput: MAX_OUTPUT });
    batcher.flush();
    post({ type: 'done', durationMs });
  } catch (e) {
    batcher.flush();
    post({ type: 'error', message: e instanceof Error ? e.message : describeTrap(e) });
  }
};
