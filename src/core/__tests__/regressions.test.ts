import { describe, expect, it } from 'vitest';
import { compile, compileToWasm, compileToWat, formatFloat, runModule } from '../index.ts';
import { errorsOf, run, runMain } from './helpers.ts';

const valid = (source: string) => WebAssembly.validate(compileToWasm(source) as BufferSource);

describe('dead code after a diverging expression', () => {
  const cases: Record<string, string> = {
    'print of a value that never arrives': 'fn main() { print(if true { return; } else { return; }); }',
    'unreachable tail of another type': 'fn f() -> int { return 1; 2.5 } fn main() { print(f()); }',
    'unreachable branch tail': 'fn f(c: bool) -> int { if c { return 1; 1.5 } else { 2 } } fn main() { print(f(true)); }',
    'comparison of two diverging operands':
      'fn f() -> int { print(!((if true { return 1; 1.5 } else { return 2; }) < (if true { return 1; 1.5 } else { return 2; }))); 0 } fn main() { print(f()); }',
    'break before a value in a loop':
      'fn main() { var x = 0; while x < 3 { x += if true { break; 1.5 } else { continue; }; } print(x); }',
    'diverging condition': 'fn f() -> int { if (if true { return 7; } else { return 8; }) { 1 } else { 2 } } fn main() { print(f()); }',
    'diverging range bound': 'fn f() -> int { for i in (if true { return 7; } else { return 8; })..3 { print(i); } 0 } fn main() { print(f()); }',
    'cast of a diverging value': 'fn f() -> int { let z = float(if true { return 1; 1.5 } else { return 2; }); 0 } fn main() { print(f()); }',
  };
  for (const [name, source] of Object.entries(cases)) {
    it(`emits a valid module: ${name}`, async () => {
      expect(valid(source)).toBe(true);
      await run(source);
    });
  }

  it('lets break and continue in a loop condition target the enclosing loop', async () => {
    const out = await runMain(
      'for i in 0..3 { while (if i == 1 { break; } else { false }) {} print(i); } print(9);',
    );
    expect(out).toEqual(['0', '9']);
  });
});

describe('names and literals', () => {
  it('keeps user functions apart from host imports of the same name', async () => {
    const source = 'fn print_int(x: int) { print(x + 1); } fn main() { print(5); print_int(5); }';
    expect(valid(source)).toBe(true);
    expect(await run(source)).toBe('5\n6\n');
  });

  it('rejects 2147483648 unless it is negated', async () => {
    expect(errorsOf('fn main() { print(2147483648); }')).toEqual(['integer literal `2147483648` does not fit in 32 bits']);
    expect(await runMain('print(-2147483648); print(-2_147_483_648);')).toEqual(['-2147483648', '-2147483648']);
  });

  it('rejects float literals that overflow to infinity', () => {
    expect(errorsOf('fn main() { print(1e999); }')).toEqual(['float literal `1e999` is out of range']);
  });

  it('keeps the sign of negative zero', async () => {
    expect(formatFloat(-0)).toBe('-0.0');
    expect(await runMain('print(-0.0);')).toEqual(['-0.0']);
    expect(compileToWat('fn main() { print(-0.0); }')).toContain('f64.const -0.0');
  });

  it('reports a character outside the BMP once', () => {
    expect(errorsOf('fn main() { let x = 1 \u{1F600}; }')).toEqual(['unexpected character `\u{1F600}`']);
  });
});

describe('statements', () => {
  it('does not read `-x` after a statement `if` as subtraction', async () => {
    const extra = 'fn abs(a: int) -> int { if a > 0 { return a; } -a }';
    expect(await runMain('print(abs(-3)); print(abs(4));', extra)).toEqual(['3', '4']);
  });

  it('still allows an `if` with values as the left operand', async () => {
    expect(await runMain('if true { 1 } else { 2 } - 1; let v = if true { 5 } else { 6 } - 1; print(v);')).toEqual(['4']);
  });

  it('accepts `while true` without `break` as never falling through', async () => {
    const extra = 'fn f() -> int { var i = 0; while true { i += 1; if i > 3 { return i; } } }';
    expect(await runMain('print(f());', extra)).toEqual(['4']);
    expect(errorsOf('fn f() -> int { while true { break; } } fn main() {}')).toEqual(['function `f` must return `int` on every path']);
  });

  it('terminates an inclusive range that ends at the largest int', async () => {
    const source = 'fn main() { var n = 0; for i in 2147483646..=2147483647 { print(i); n += 1; if n > 5 { break; } } }';
    expect(await run(source)).toBe('2147483646\n2147483647\n');
  });

  it('honours continue in the last iteration of an inclusive range', async () => {
    const source = 'fn main() { var n = 0; for i in 2147483647..=2147483647 { n += 1; if n > 3 { break; } continue; } print(n); }';
    expect(await run(source)).toBe('1\n');
  });
});

describe('limits', () => {
  const deep: Record<string, string> = {
    parentheses: `fn main() { print(${'('.repeat(20000)}1${')'.repeat(20000)}); }`,
    'unary operators': `fn main() { print(${'!'.repeat(20000)}true); }`,
    'an operator chain': `fn main() { print(1${' + 1'.repeat(20000)}); }`,
    blocks: `fn main() { ${'if true { '.repeat(5000)}${'}'.repeat(5000)} }`,
    'an else-if chain': `fn main() { if false {} ${'else if false {} '.repeat(20000)} }`,
  };
  for (const [name, source] of Object.entries(deep)) {
    it(`reports deeply nested ${name} instead of overflowing the stack`, () => {
      const result = compile(source);
      expect(result.diagnostics.map((d) => d.message)).toEqual(['program is nested too deeply']);
    });
  }

  it('still compiles reasonably long chains', async () => {
    expect(await runMain(`print(1${' + 1'.repeat(400)});`)).toEqual(['401']);
  });

  it('caps the number of diagnostics', () => {
    expect(compile('@'.repeat(5000)).diagnostics.length).toBeLessThanOrEqual(100);
  });

  it('names the trap for the one overflowing division', async () => {
    const wasm = compileToWasm('fn main() { let m = -2147483648; print(m / -1); }');
    await expect(runModule(wasm)).rejects.toThrow('integer overflow in division');
  });

  it('truncates runaway output once', async () => {
    const chunks: string[] = [];
    const wasm = compileToWasm('fn main() { for i in 0..1000 { print(i); } }');
    const finals: boolean[] = [];
    const { output } = await runModule(wasm, { maxOutput: 20, onOutput: (c, final) => (chunks.push(c), finals.push(final)) });
    expect(finals.indexOf(true)).toBe(finals.length - 1);
    expect(output).toBe('0\n1\n2\n3\n4\n5\n6\n7\n8\n9\n\n… output truncated\n');
    expect(chunks.join('')).toBe(output);
  });
});
