import type { HostImportName } from './builtins.ts';
import { HOST_MODULE } from './builtins.ts';

export interface RunOptions {
  /** Receives program output as it is produced, in chunks. */
  onOutput?: (chunk: string) => void;
}

export interface RunResult {
  output: string;
  durationMs: number;
}

export class KiwiRuntimeError extends Error {
  constructor(
    message: string,
    readonly output: string,
  ) {
    super(message);
    this.name = 'KiwiRuntimeError';
  }
}

/** How `print` renders a float: always with a decimal point, so `3.0` is distinguishable from `3`. */
export function formatFloat(v: number): string {
  if (Number.isNaN(v)) return 'NaN';
  if (!Number.isFinite(v)) return v > 0 ? 'inf' : '-inf';
  if (Number.isInteger(v) && Math.abs(v) < 1e21) return v.toFixed(1);
  return String(v);
}

/** Builds the `env` imports that back Kiwi's built-in functions. */
export function createHost(write: (text: string) => void): Record<string, Record<HostImportName, (v: number) => void>> {
  return {
    [HOST_MODULE]: {
      print_int: (v) => write(`${v}\n`),
      print_float: (v) => write(`${formatFloat(v)}\n`),
      print_bool: (v) => write(v ? 'true\n' : 'false\n'),
      putc: (v) => write(String.fromCodePoint(Math.max(0, Math.min(v, 0x10ffff)))),
    },
  };
}

const TRAP_MESSAGES: [RegExp, string][] = [
  [/divi(de|sion) by zero|divide by zero/i, 'integer division by zero'],
  [/remainder by zero/i, 'integer remainder by zero'],
  [/overflow/i, 'integer overflow'],
  [/unreachable/i, 'reached unreachable code'],
];

/** Instantiates a compiled Kiwi module and runs its `main` function. */
export async function runModule(bytes: Uint8Array, options: RunOptions = {}): Promise<RunResult> {
  let output = '';
  const write = (text: string) => {
    output += text;
    options.onOutput?.(text);
  };
  const { instance } = await WebAssembly.instantiate(bytes as BufferSource, createHost(write));
  const main = instance.exports.main as (() => void) | undefined;
  if (typeof main !== 'function') throw new KiwiRuntimeError('module does not export `main`', output);

  const started = performance.now();
  try {
    main();
  } catch (e) {
    throw new KiwiRuntimeError(describeTrap(e), output);
  }
  return { output, durationMs: performance.now() - started };
}

export function describeTrap(e: unknown): string {
  if (e instanceof RangeError && /call stack/i.test(e.message)) {
    return 'runtime error: stack overflow (recursion too deep)';
  }
  if (e instanceof WebAssembly.RuntimeError) {
    const known = TRAP_MESSAGES.find(([re]) => re.test(e.message));
    return `runtime error: ${known ? known[1] : e.message}`;
  }
  return `runtime error: ${e instanceof Error ? e.message : String(e)}`;
}
