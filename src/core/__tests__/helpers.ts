import { compile, formatDiagnostic, runModule } from '../index.ts';

/** Compiles and runs a program, returning everything it printed. */
export async function run(source: string): Promise<string> {
  const result = compile(source);
  if (!result.wasm) {
    throw new Error(result.diagnostics.map((d) => formatDiagnostic(source, d)).join('\n\n'));
  }
  return (await runModule(result.wasm)).output;
}

/** Wraps statements in `fn main() { ... }` and returns printed lines. */
export async function runMain(body: string, extra = ''): Promise<string[]> {
  const output = await run(`${extra}\nfn main() {\n${body}\n}\n`);
  const lines = output.split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines;
}

/** Returns the diagnostic messages for a program that should fail to compile. */
export function errorsOf(source: string): string[] {
  return compile(source).diagnostics.map((d) => d.message);
}
