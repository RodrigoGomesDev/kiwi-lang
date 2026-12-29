import type { HostImportName } from './builtins.ts';
import { HOST_MODULE } from './builtins.ts';

export interface RunOptions {
  /** Receives program output as it is produced; `final` marks the truncation notice, after which nothing follows. */
  onOutput?: (chunk: string, final: boolean) => void;
  /** Characters kept and reported; the program keeps running but further output is discarded. */
  maxOutput?: number;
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
  if (Object.is(v, -0)) return '-0.0';
  if (Number.isInteger(v) && Math.abs(v) < 1e21) return v.toFixed(1);
  return String(v);
}

/** Raised by the host functions that a module calls when an array operation is invalid. */
class ArrayTrap extends Error {}

/** Builds the `env` imports that back Kiwi's built-in functions. */
export function createHost(write: (text: string) => void): Record<string, Record<HostImportName, (...values: number[]) => void>> {
  const fail = (message: string, line: number): never => {
    throw new ArrayTrap(`${message} (line ${line})`);
  };
  return {
    [HOST_MODULE]: {
      print_int: (v) => write(`${v}\n`),
      print_float: (v) => write(`${formatFloat(v!)}\n`),
      print_bool: (v) => write(v ? 'true\n' : 'false\n'),
      putc: (v) => write(String.fromCodePoint(Math.max(0, Math.min(v!, 0x10ffff)))),
      index_error: (index, length, line) => fail(`index ${index} out of bounds for length ${length}`, line!),
      length_error: (length, line) => fail(`invalid array length ${length}`, line!),
      memory_error: (line) => fail('out of memory', line!),
    },
  };
}

const TRAP_MESSAGES: [RegExp, string][] = [
  // V8, SpiderMonkey and JavaScriptCore word the INT_MIN / -1 trap differently.
  [/unrepresentable|integer overflow|out of bounds (trunc|division)/i, 'integer overflow in division'],
  [/divi(de|sion) by zero|divide by zero/i, 'integer division by zero'],
  [/remainder by zero/i, 'integer remainder by zero'],
  [/unreachable/i, 'reached unreachable code'],
];

/** Instantiates a compiled Kiwi module and runs its `main` function. */
export async function runModule(bytes: Uint8Array, options: RunOptions = {}): Promise<RunResult> {
  const limit = options.maxOutput ?? Infinity;
  let output = '';
  let truncated = false;
  const emit = (text: string) => {
    output += text;
    options.onOutput?.(text, truncated);
  };
  const write = (text: string) => {
    if (truncated) return;
    if (output.length + text.length <= limit) return emit(text);
    truncated = true;
    emit(`${text.slice(0, limit - output.length)}\n… output truncated\n`);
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
