import { describe, expect, it } from 'vitest';
import { compile, compileToWasm, compileToWat, listSections, runModule } from '../index.ts';
import { errorsOf, run, runMain } from './helpers.ts';

const trap = (source: string) => runModule(compileToWasm(source));

describe('arrays', () => {
  it('builds literals and reads elements of every scalar type', async () => {
    expect(
      await runMain('let a = [10, 20, 30]; let f = [0.5, 1.5]; let b = [true, false]; print(a[0] + a[2]); print(f[1]); print(b[1]); print(len(a)); print(len(f));'),
    ).toEqual(['40', '1.5', 'false', '3', '2']);
  });

  it('fills `[value; length]` with a length known at run time', async () => {
    expect(await runMain('var n = 2; n += 3; let a = [7; n]; let f = [2.5; 2]; print(len(a)); print(a[4]); print(f[1]); print(len([0; 0]));')).toEqual([
      '5', '7', '2.5', '0',
    ]);
  });

  it('writes elements, through `let` bindings too, with compound operators', async () => {
    const body = 'let a = [1, 2, 3]; a[0] = 10; a[1] += 5; a[2] *= 4; a[2] %= 5; let f = [1.0]; f[0] /= 4.0; print(a[0]); print(a[1]); print(a[2]); print(f[0]);';
    expect(await runMain(body)).toEqual(['10', '7', '2', '0.25']);
  });

  it('passes arrays by reference and returns them', async () => {
    const extra = `
      fn squares(n: int) -> [int] { let out = [0; n]; for i in 0..n { out[i] = i * i; } out }
      fn bump(a: [int]) { for i in 0..len(a) { a[i] += 1; } }`;
    expect(await runMain('let a = squares(4); bump(a); print(a[3]); print(squares(3)[2]);', extra)).toEqual(['10', '4']);
  });

  it('allows annotations and rebinding a `var`', async () => {
    expect(await runMain('var a: [int] = [1]; a = [2, 3]; print(a[1]); print(len(a));')).toEqual(['3', '2']);
  });

  it('evaluates array, index and value left to right, each once', async () => {
    const extra = `
      fn pick(a: [int]) -> [int] { print(1); a }
      fn at() -> int { print(2); 0 }
      fn val() -> int { print(3); 5 }`;
    expect(await runMain('let a = [1]; pick(a)[at()] += val(); print(a[0]);', extra)).toEqual(['1', '2', '3', '6']);
  });

  it('keeps nested element expressions apart', async () => {
    const body = 'let a = [1, 2]; a[0] += if true { a[1] += 10; a[1] } else { 0 }; print(a[0]); print(a[1]); let b = [a[0], [a[1]; 2][1]]; print(b[0] + b[b[0] - 13]);';
    expect(await runMain(body)).toEqual(['13', '12', '26']);
  });

  it('grows memory past the first page', async () => {
    expect(await runMain('var total = 0; for i in 0..100 { let a = [1.5; 1000]; a[999] = 2.0; total += int(a[999] + a[0]); } print(total);')).toEqual(['300']);
  });

  it('sorts', async () => {
    const extra = 'fn sort(a: [int]) { for i in 1..len(a) { let x = a[i]; var j = i - 1; while j >= 0 && a[j] > x { a[j + 1] = a[j]; j -= 1; } a[j + 1] = x; } }';
    expect(await runMain('let a = [5, -1, 9, 0]; sort(a); for i in 0..len(a) { print(a[i]); }', extra)).toEqual(['-1', '0', '5', '9']);
  });

  it('stays valid around diverging expressions', async () => {
    const source = 'fn f() -> int { let a = [1, if true { return 4; } else { return 5; }]; 0 } fn g() -> int { let a = [0; 1]; a[if true { return 6; } else { return 7; }] += 1; 0 } fn main() { print(f()); print(g()); }';
    expect(await run(source)).toBe('4\n6\n');
  });

  it('does not allocate memory in programs without arrays', () => {
    expect(listSections(compileToWasm('fn main() {}')).map((s) => s.name)).not.toContain('memory');
  });

  it('disassembles the memory instructions it emits', () => {
    const wat = compileToWat('fn main() { let a = [1.5]; a[0] += 1.0; print(len([1])); }');
    for (const text of ['(memory', '(global', 'f64.load', 'f64.store offset=8', 'memory.grow', 'call $array.at8']) expect(wat).toContain(text);
  });
});

describe('array runtime errors', () => {
  it('reports an index past the end with its line', async () => {
    await expect(trap('fn main() {\n  let a = [1, 2];\n  print(a[2]);\n}')).rejects.toThrow('runtime error: index 2 out of bounds for length 2 (line 3)');
  });

  it('reports a negative index on write', async () => {
    await expect(trap('fn main() { let a = [1]; a[-1] = 0; }')).rejects.toThrow('index -1 out of bounds for length 1');
  });

  it('rejects impossible lengths', async () => {
    await expect(trap('fn main() { let n = -1; let a = [0; n]; }')).rejects.toThrow('invalid array length -1');
    await expect(trap('fn main() { let a = [0; 2000000000]; }')).rejects.toThrow('invalid array length 2000000000');
  });

  it('reports running out of memory', async () => {
    await expect(trap('fn main() { while true { let a = [0.0; 1000000]; } }')).rejects.toThrow('out of memory');
  });
});

describe('array type errors', () => {
  const cases: [string, string][] = [
    ['let a = [];', 'an empty array literal has no element type'],
    ['let a = [1, 2.0];', 'mismatched types: expected `int`, found `float`'],
    ['let a = [[1]];', 'arrays cannot be nested'],
    ['let a = [0; 1.5];', 'mismatched types: expected `int`, found `float`'],
    ['let a = 1; print(a[0]);', 'cannot index a value of type `int`'],
    ['let a = [1]; print(a[true]);', 'mismatched types: expected `int`, found `bool`'],
    ['let a = [1]; a[0] = 2.0;', 'mismatched types: expected `int`, found `float`'],
    ['let a = [1]; print(a);', 'cannot print a value of type `[int]`'],
    ['let a = [1]; print(a == a);', '`==` is not defined for `[int]`'],
    ['let a = [1]; let b = a + a;', '`+` is not defined for `[int]`'],
    ['let a = [1]; print(int(a));', 'cannot convert `[int]` to `int`'],
    ['print(len(1));', '`len` expects an array, found `int`'],
    ['1 + 2 = 3;', 'only a variable or an array element can be assigned to'],
  ];
  for (const [body, message] of cases) {
    it(`rejects \`${body}\``, () => {
      expect(errorsOf(`fn main() { ${body} }`)).toContain(message);
    });
  }

  it('keeps a statement starting with `[` separate from a preceding `if`', () => {
    expect(compile('fn main() { if true {} [1, 2]; }').diagnostics).toEqual([]);
  });
});
