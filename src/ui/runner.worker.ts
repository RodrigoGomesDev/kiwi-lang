import { describeTrap, runModule } from '../core/runtime.ts';

export type WorkerRequest = { bytes: Uint8Array };
export type WorkerMessage =
  | { type: 'output'; text: string }
  | { type: 'done'; durationMs: number }
  | { type: 'error'; message: string };

const FLUSH_AT = 4096;

self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  let buffer = '';
  const post = (message: WorkerMessage) => self.postMessage(message);
  const flush = () => {
    if (buffer) post({ type: 'output', text: buffer });
    buffer = '';
  };
  try {
    // `main` runs synchronously, so output is batched instead of posted per character.
    const { durationMs } = await runModule(event.data.bytes, {
      onOutput: (chunk) => {
        buffer += chunk;
        if (buffer.length >= FLUSH_AT) flush();
      },
    });
    flush();
    post({ type: 'done', durationMs });
  } catch (e) {
    flush();
    post({ type: 'error', message: e instanceof Error ? e.message : describeTrap(e) });
  }
};
