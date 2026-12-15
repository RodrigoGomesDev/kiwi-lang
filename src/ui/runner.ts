import type { WorkerMessage } from './runner.worker.ts';

export type RunOutcome =
  | { status: 'done'; durationMs: number }
  | { status: 'error'; message: string }
  | { status: 'timeout'; message: string }
  | { status: 'cancelled' };

export interface RunHandle {
  result: Promise<RunOutcome>;
  cancel(): void;
}

export const RUN_TIMEOUT_MS = 5000;

/**
 * Runs a module in a dedicated worker so an infinite loop cannot freeze the
 * page: the worker is simply terminated when the time budget runs out.
 */
export function runInWorker(bytes: Uint8Array, onOutput: (text: string) => void, timeoutMs = RUN_TIMEOUT_MS): RunHandle {
  const worker = new Worker(new URL('./runner.worker.ts', import.meta.url), { type: 'module' });
  let settle: (outcome: RunOutcome) => void = () => {};
  const result = new Promise<RunOutcome>((resolve) => {
    settle = (outcome) => {
      clearTimeout(timer);
      worker.terminate();
      resolve(outcome);
    };
  });
  const timer = setTimeout(
    () => settle({ status: 'timeout', message: `stopped after ${timeoutMs / 1000}s — is there an infinite loop?` }),
    timeoutMs,
  );

  worker.onmessage = (event: MessageEvent<WorkerMessage>) => {
    const message = event.data;
    if (message.type === 'output') onOutput(message.text);
    else if (message.type === 'done') settle({ status: 'done', durationMs: message.durationMs });
    else settle({ status: 'error', message: message.message });
  };
  worker.onerror = (event) => settle({ status: 'error', message: event.message || 'worker failed to start' });
  worker.postMessage({ bytes });

  return { result, cancel: () => settle({ status: 'cancelled' }) };
}
