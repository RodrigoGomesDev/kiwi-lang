import { describe, expect, it } from 'vitest';
import { compile, compileToWasm, runModule } from '../index.ts';
import { run, runMain } from './helpers.ts';

describe('codegen: emitted modules', () => {
  it('produces a module WebAssembly.validate accepts', () => {
    const bytes = compileToWasm('fn main() { print(1); }');
    expect(WebAssembly.validate(bytes as BufferSource)).toBe(true);
  });

  it('starts with the wasm magic number and version 1', () => {
    const bytes = compileToWasm('fn main() {}');
    expect([...bytes.slice(0, 8)]).toEqual([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
  });

  it('imports only the host functions a program uses', async () => {
    const bytes = compileToWasm('fn main() { print(1.5); }');
    const module = await WebAssembly.compile(bytes as BufferSource);
    expect(WebAssembly.Module.imports(module).map((i) => i.name)).toEqual(['print_float']);
  });

  it('exports every function so the host can call them directly', async () => {
    const bytes = compileToWasm('fn square(x: int) -> int { x * x }\nfn main() {}');
    const { instance } = await WebAssembly.instantiate(bytes as BufferSource, {});
    expect((instance.exports.square as (x: number) => number)(12)).toBe(144);
  });

  it('keeps an empty program tiny', () => {
    expect(compileToWasm('fn main() {}').length).toBeLessThan(60);
  });
});

describe('codegen: semantics', () => {
  it('prints ints, floats and bools', async () => {
    expect(await runMain('print(42); print(-7); print(2.5); print(3.0); print(true); print(false);')).toEqual([
      '42', '-7', '2.5', '3.0', 'true', 'false',
    ]);
  });

  it('evaluates arithmetic with correct precedence', async () => {
    expect(await runMain('print(2 + 3 * 4); print((2 + 3) * 4); print(20 / 3); print(20 % 3); print(-20 / 3);')).toEqual([
      '14', '20', '6', '2', '-6',
    ]);
  });

  it('does float arithmetic in double precision', async () => {
    expect(await runMain('print(1.0 / 4.0); print(0.1 + 0.2); print(-(2.5 * 2.0));')).toEqual(['0.25', '0.30000000000000004', '-5.0']);
  });

  it('wraps int overflow like i32', async () => {
    expect(await runMain('let big = 2147483647; print(big + 1); print(-2147483648);')).toEqual(['-2147483648', '-2147483648']);
  });

  it('compares ints, floats and bools', async () => {
    expect(await runMain('print(1 < 2); print(2 <= 1); print(1.5 >= 1.5); print(true == false); print(3 != 3);')).toEqual([
      'true', 'false', 'true', 'false', 'false',
    ]);
  });

  it('negates with unary minus and !', async () => {
    expect(await runMain('let x = 5; print(-x); print(!true); print(!(x > 3));')).toEqual(['-5', 'false', 'false']);
  });

  it('short-circuits && and ||', async () => {
    const extra = 'fn loud(v: bool) -> bool { print(v); v }';
    expect(await runMain('print(false && loud(true)); print(true || loud(false)); print(true && loud(true));', extra)).toEqual([
      'false', 'true', 'true', 'true',
    ]);
  });

  it('converts between int and float', async () => {
    expect(await runMain('print(float(7) / 2.0); print(int(3.99)); print(int(-3.99)); print(int(1e20));')).toEqual([
      '3.5', '3', '-3', '2147483647',
    ]);
  });

  it('computes square roots', async () => {
    expect(await runMain('print(sqrt(2.0) * sqrt(2.0) > 1.999); print(sqrt(16.0));')).toEqual(['true', '4.0']);
  });

  it('supports mutable variables and compound assignment', async () => {
    expect(await runMain('var x = 10; x += 5; x -= 3; x *= 2; x /= 4; x %= 4; print(x); var f = 1.0; f /= 4.0; print(f);')).toEqual([
      '2', '0.25',
    ]);
  });

  it('uses if/else as an expression', async () => {
    expect(await runMain('let n = 7; let kind = if n % 2 == 0 { 0 } else { 1 }; print(kind);')).toEqual(['1']);
  });

  it('evaluates else-if chains', async () => {
    const extra = 'fn grade(s: int) -> int { if s >= 90 { 4 } else if s >= 80 { 3 } else if s >= 70 { 2 } else { 0 } }';
    expect(await runMain('print(grade(95)); print(grade(85)); print(grade(72)); print(grade(10));', extra)).toEqual(['4', '3', '2', '0']);
  });

  it('runs while loops', async () => {
    expect(await runMain('var i = 0; var sum = 0; while i < 5 { sum += i; i += 1; } print(sum);')).toEqual(['10']);
  });

  it('runs exclusive and inclusive for loops', async () => {
    expect(await runMain('var a = 0; for i in 0..5 { a += i; } var b = 0; for i in 1..=5 { b += i; } print(a); print(b);')).toEqual([
      '10', '15',
    ]);
  });

  it('evaluates range bounds once', async () => {
    const extra = 'fn limit() -> int { print(99); 3 }';
    expect(await runMain('for i in 0..limit() { print(i); }', extra)).toEqual(['99', '0', '1', '2']);
  });

  it('skips empty ranges', async () => {
    expect(await runMain('for i in 5..5 { print(i); } for i in 3..1 { print(i); } print(0);')).toEqual(['0']);
  });

  it('supports break and continue in for loops', async () => {
    expect(await runMain('for i in 0..10 { if i == 6 { break; } if i % 2 == 0 { continue; } print(i); }')).toEqual(['1', '3', '5']);
  });

  it('supports break and continue in while loops', async () => {
    expect(await runMain('var i = 0; while true { i += 1; if i > 5 { break; } if i == 2 { continue; } print(i); }')).toEqual([
      '1', '3', '4', '5',
    ]);
  });

  it('targets the innermost loop with break', async () => {
    expect(await runMain('for i in 0..3 { for j in 0..10 { if j > i { break; } print(i * 10 + j); } }')).toEqual([
      '0', '10', '11', '20', '21', '22',
    ]);
  });

  it('handles recursion and mutual recursion', async () => {
    const extra = `
      fn is_even(n: int) -> bool { if n == 0 { true } else { is_odd(n - 1) } }
      fn is_odd(n: int) -> bool { if n == 0 { false } else { is_even(n - 1) } }
      fn fact(n: int) -> int { if n <= 1 { 1 } else { n * fact(n - 1) } }`;
    expect(await runMain('print(is_even(10)); print(is_odd(7)); print(fact(10));', extra)).toEqual(['true', 'true', '3628800']);
  });

  it('returns early from nested loops', async () => {
    const extra = 'fn find(target: int) -> int { for i in 0..10 { for j in 0..10 { if i * j == target { return i * 100 + j; } } } -1 }';
    expect(await runMain('print(find(12)); print(find(1000));', extra)).toEqual(['206', '-1']);
  });

  it('handles diverging branches in value position', async () => {
    const extra = 'fn safe_div(a: int, b: int) -> int { let q = if b == 0 { return 0; } else { a / b }; q }';
    expect(await runMain('print(safe_div(10, 2)); print(safe_div(1, 0));', extra)).toEqual(['5', '0']);
  });

  it('discards unused values of expression statements', async () => {
    expect(await runMain('1 + 2; if true { 5 } else { 6 }; print(1);', '')).toEqual(['1']);
  });

  it('shadows variables in nested scopes', async () => {
    expect(await runMain('let x = 1; if true { let x = 2.5; print(x); } print(x);')).toEqual(['2.5', '1']);
  });

  it('writes characters with putc', async () => {
    expect(await run("fn main() { putc('h'); putc('i'); putc(10); }")).toBe('hi\n');
  });

  it('passes mixed parameter types', async () => {
    const extra = 'fn lerp(a: float, b: float, t: float) -> float { a + (b - a) * t }\nfn pick(c: bool, x: int, y: int) -> int { if c { x } else { y } }';
    expect(await runMain('print(lerp(0.0, 10.0, 0.25)); print(pick(false, 1, 2));', extra)).toEqual(['2.5', '2']);
  });
});

describe('runtime errors', () => {
  it('reports integer division by zero', async () => {
    const wasm = compile('fn main() { let z = 0; print(1); print(10 / z); }').wasm!;
    await expect(runModule(wasm)).rejects.toMatchObject({ message: 'runtime error: integer division by zero', output: '1\n' });
  });

  it('reports stack overflow from unbounded recursion', async () => {
    const wasm = compile('fn down(n: int) -> int { down(n + 1) }\nfn main() { print(down(0)); }').wasm!;
    await expect(runModule(wasm)).rejects.toThrow(/stack overflow/);
  });

  it('streams output through onOutput', async () => {
    const chunks: string[] = [];
    await runModule(compile('fn main() { print(1); print(2); }').wasm!, { onOutput: (c) => chunks.push(c) });
    expect(chunks).toEqual(['1\n', '2\n']);
  });
});
