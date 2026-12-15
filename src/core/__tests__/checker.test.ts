import { describe, expect, it } from 'vitest';
import { compile } from '../compiler.ts';
import { errorsOf } from './helpers.ts';

const inMain = (body: string, extra = '') => errorsOf(`${extra}\nfn main() {\n${body}\n}`);

describe('type checker', () => {
  it('accepts a well-typed program', () => {
    expect(inMain('let x = 1; var y = 2.0; y = y * float(x); print(y > 1.0);')).toEqual([]);
  });

  it('infers local types from initializers', () => {
    expect(inMain('let x = 1.5; let y: int = x;')).toEqual(['mismatched types: expected `int`, found `float`']);
  });

  it('never converts implicitly between int and float', () => {
    const result = compile('fn main() { let x = 1 + 2.0; }');
    expect(result.diagnostics[0]!.message).toBe('mismatched types: `+` between `int` and `float`');
    expect(result.diagnostics[0]!.hint).toMatch(/float\(x\)/);
  });

  it('rejects assignment to immutable bindings', () => {
    expect(inMain('let x = 1; x = 2;')).toEqual(['cannot assign to `x`, it is immutable']);
  });

  it('rejects assignment to the for-loop variable', () => {
    expect(inMain('for i in 0..3 { i = 5; }')).toEqual(['cannot assign to `i`, it is immutable']);
  });

  it('suggests a close name for unknown variables', () => {
    const result = compile('fn main() { let count = 1; print(cuont); }');
    expect(result.diagnostics[0]!.message).toBe('unknown variable `cuont`');
    expect(result.diagnostics[0]!.hint).toBe('did you mean `count`?');
  });

  it('suggests a close name for unknown functions', () => {
    const result = compile('fn main() { pritn(1); }');
    expect(result.diagnostics[0]!.hint).toBe('did you mean `print`?');
  });

  it('respects block scoping', () => {
    expect(inMain('if true { let inner = 1; } print(inner);')).toEqual(['unknown variable `inner`']);
  });

  it('allows shadowing, with the initializer seeing the outer binding', () => {
    expect(inMain('let x = 1; let x = float(x) + 0.5; print(x);')).toEqual([]);
  });

  it('requires bool conditions (no truthiness)', () => {
    expect(inMain('if 1 { } while 2.0 { }')).toEqual([
      '`if` condition must be `bool`, found `int`',
      '`while` condition must be `bool`, found `float`',
    ]);
  });

  it('checks logical operators', () => {
    expect(inMain('let b = 1 && true;')).toEqual(['`&&` expects `bool` operands, found `int`']);
  });

  it('rejects ordering bools and float remainder', () => {
    expect(inMain('let a = true < false; let b = 5.0 % 2.0;')).toEqual([
      '`<` is not defined for `bool`',
      '`%` is only defined for `int`',
    ]);
  });

  it('rejects comparing values of different types', () => {
    expect(inMain('let a = 1 == 1.0;')).toEqual(['cannot compare `int` with `float`']);
  });

  it('checks call arity and argument types', () => {
    expect(inMain('add(1); add(1, true);', 'fn add(a: int, b: int) -> int { a + b }')).toEqual([
      '`add` takes 2 arguments, but 1 was given',
      'mismatched types: expected `int`, found `bool`',
    ]);
  });

  it('rejects using a void call as a value', () => {
    expect(inMain('let x = print(1);')).toEqual(['expected a value, but this expression produces nothing']);
  });

  it('requires both branches when `if` is used as a value', () => {
    const result = compile('fn main() { let x = if true { 1 }; }');
    expect(result.diagnostics[0]!.hint).toBe('an `if` without `else` has no value');
  });

  it('rejects `if` branches with different types', () => {
    expect(inMain('let x = if true { 1 } else { false };')).toEqual(['`if` and `else` have incompatible types: `int` and `bool`']);
  });

  it('requires every path of a non-void function to return', () => {
    expect(errorsOf('fn f(x: int) -> int { if x > 0 { return 1; } }\nfn main() {}')).toEqual([
      'function `f` must return `int` on every path',
    ]);
  });

  it('accepts functions where every branch returns', () => {
    expect(errorsOf('fn sign(x: int) -> int { if x < 0 { return -1; } else { return 1; } }\nfn main() {}')).toEqual([]);
  });

  it('checks return value types', () => {
    expect(errorsOf('fn f() -> float { return 1; }\nfn g() { return 2; }\nfn main() {}')).toEqual([
      'mismatched types: expected `float`, found `int`',
      'this function returns nothing, but a value was given',
    ]);
  });

  it('checks the type of a tail expression', () => {
    expect(errorsOf('fn f() -> bool { 1 }\nfn main() {}')).toEqual(['expected `bool` as the return value of `f`, found `int`']);
  });

  it('rejects break and continue outside loops', () => {
    expect(inMain('break; continue;')).toEqual(['`break` outside of a loop', '`continue` outside of a loop']);
  });

  it('requires a main function with the right signature', () => {
    expect(errorsOf('fn start() {}')).toEqual(['program has no `main` function']);
    expect(errorsOf('fn main(x: int) {}')).toEqual(['`main` must take no parameters and return nothing']);
  });

  it('rejects duplicate functions, parameters and built-in names', () => {
    expect(errorsOf('fn f(a: int, a: int) {}\nfn f() {}\nfn print() {}\nfn main() {}')).toEqual([
      'parameter `a` is declared more than once',
      'function `f` is defined more than once',
      '`print` is a built-in function and cannot be redefined',
    ]);
  });

  it('reports a function used as a variable', () => {
    expect(inMain('let x = helper;', 'fn helper() {}')).toEqual(['`helper` is a function, not a variable']);
  });

  it('rejects casting bools', () => {
    expect(inMain('let x = int(true);')).toEqual(['cannot convert `bool` to `int`']);
  });

  it('reports many independent errors in one pass, sorted by position', () => {
    const result = compile('fn main() {\n  let a = b;\n  let c = 1 + true;\n  d();\n}');
    expect(result.diagnostics.map((d) => d.span.line)).toEqual([2, 3, 4]);
  });

  it('does not cascade errors from an unknown variable', () => {
    expect(inMain('let x = missing + 1; let y = x * 2;')).toEqual(['unknown variable `missing`']);
  });
});
