import type { Program } from './ast.ts';
import { check } from './checker.ts';
import { generate } from './codegen.ts';
import { CompileError, type Diagnostic } from './diagnostics.ts';
import { disassemble } from './disassembler.ts';
import { lex } from './lexer.ts';
import { parse } from './parser.ts';
import type { Token } from './tokens.ts';

export interface CompileTimings {
  lex: number;
  parse: number;
  check: number;
  codegen: number;
  total: number;
}

export interface CompileResult {
  ok: boolean;
  diagnostics: Diagnostic[];
  tokens: Token[];
  /** Present whenever parsing ran, even if later phases reported errors. */
  ast: Program | null;
  /** The WebAssembly binary; only set when there are no diagnostics. */
  wasm: Uint8Array | null;
  timings: CompileTimings;
}

/** Enough to work with; a pasted binary file should not render thousands of problems. */
const MAX_DIAGNOSTICS = 100;

/**
 * Compiles Kiwi source to a WebAssembly module.
 *
 * Never throws for bad input: problems are returned as `diagnostics`, sorted
 * by position, with as many reported as the compiler can find in one pass.
 */
export function compile(source: string): CompileResult {
  const now = () => performance.now();
  const t0 = now();
  const lexed = lex(source);
  const t1 = now();
  const parsed = parse(lexed.tokens);
  const t2 = now();

  const diagnostics: Diagnostic[] = [...lexed.diagnostics, ...parsed.diagnostics];
  let wasm: Uint8Array | null = null;
  let t3 = t2;
  let t4 = t2;

  // Type errors on a tree built from broken syntax are mostly noise.
  if (diagnostics.length === 0) {
    const checked = check(parsed.program);
    diagnostics.push(...checked.diagnostics);
    t3 = now();
    if (diagnostics.length === 0) {
      wasm = generate(parsed.program, checked);
    }
    t4 = now();
  }

  diagnostics.sort((a, b) => a.span.start - b.span.start);
  diagnostics.splice(MAX_DIAGNOSTICS);
  return {
    ok: diagnostics.length === 0,
    diagnostics,
    tokens: lexed.tokens,
    ast: parsed.program,
    wasm,
    timings: { lex: t1 - t0, parse: t2 - t1, check: t3 - t2, codegen: t4 - t3, total: t4 - t0 },
  };
}

/** Like `compile`, but throws a `CompileError` instead of returning diagnostics. */
export function compileToWasm(source: string): Uint8Array {
  const result = compile(source);
  if (!result.wasm) throw new CompileError(result.diagnostics);
  return result.wasm;
}

/** Compiles and returns the module as WebAssembly text. */
export function compileToWat(source: string): string {
  return disassemble(compileToWasm(source));
}
