import { describe, expect, it } from 'vitest';
import { compile, compileToWasm, compileToWat, disassemble, formatDiagnostic, listSections } from '../index.ts';
import { ByteReader, ByteWriter, encodeI32, encodeU32 } from '../wasm/encoding.ts';

describe('LEB128 encoding', () => {
  it('encodes unsigned values', () => {
    expect(encodeU32(0)).toEqual([0x00]);
    expect(encodeU32(127)).toEqual([0x7f]);
    expect(encodeU32(128)).toEqual([0x80, 0x01]);
    expect(encodeU32(624485)).toEqual([0xe5, 0x8e, 0x26]);
    expect(encodeU32(0xffffffff)).toEqual([0xff, 0xff, 0xff, 0xff, 0x0f]);
  });

  it('encodes signed values', () => {
    expect(encodeI32(0)).toEqual([0x00]);
    expect(encodeI32(63)).toEqual([0x3f]);
    expect(encodeI32(64)).toEqual([0xc0, 0x00]);
    expect(encodeI32(-1)).toEqual([0x7f]);
    expect(encodeI32(-64)).toEqual([0x40]);
    expect(encodeI32(-65)).toEqual([0xbf, 0x7f]);
    expect(encodeI32(-123456)).toEqual([0xc0, 0xbb, 0x78]);
  });

  it('round-trips through the reader', () => {
    const values = [0, 1, -1, 63, 64, -64, -65, 1000, -1000, 2147483647, -2147483648];
    const w = new ByteWriter();
    for (const v of values) w.i32(v).u32(Math.abs(v)).f64(v / 3);
    const r = new ByteReader(w.toBytes());
    for (const v of values) {
      expect(r.i32()).toBe(v);
      expect(r.u32()).toBe(Math.abs(v));
      expect(r.f64()).toBe(v / 3);
    }
    expect(r.done).toBe(true);
  });

  it('rejects out-of-range unsigned values', () => {
    expect(() => encodeU32(-1)).toThrow(RangeError);
  });

  it('length-prefixes names as UTF-8', () => {
    expect([...new ByteWriter().name('añ').toBytes()]).toEqual([3, 0x61, 0xc3, 0xb1]);
  });
});

describe('disassembler', () => {
  const source = 'fn add(a: int, b: float) -> float { float(a) + b }\nfn main() { print(add(2, 0.5)); }';

  it('recovers function and local names from the name section', () => {
    const wat = compileToWat(source);
    expect(wat).toContain('(func $add (export "add") (param $a i32) (param $b f64) (result f64)');
    expect(wat).toContain('local.get $b');
    expect(wat).toContain('call $print_float');
  });

  it('prints instructions with immediates', () => {
    const wat = compileToWat('fn main() { var x = -5; while x < 0 { x += 1; } print(2.5); }');
    expect(wat).toContain('i32.const -5');
    expect(wat).toContain('f64.const 2.5');
    expect(wat).toContain('br_if 1');
    expect(wat).toContain('(import "env" "print_float" (func $print_float (type 0) (param f64)))');
  });

  it('indents nested blocks', () => {
    const wat = compileToWat('fn f(c: bool) -> int { if c { 1 } else { 2 } }\nfn main() {}');
    expect(wat).toMatch(/\n {4}if \(result i32\)\n {6}i32\.const 1\n {4}else\n {6}i32\.const 2\n {4}end/);
  });

  it('decodes the saturating float-to-int conversion', () => {
    expect(compileToWat('fn main() { print(int(2.5)); }')).toContain('i32.trunc_sat_f64_s');
  });

  it('lists sections in order with sizes that add up', () => {
    const bytes = compileToWasm(source);
    const sections = listSections(bytes);
    expect(sections.map((s) => s.name)).toEqual(['type', 'import', 'function', 'export', 'code', 'custom "name"']);
    expect(8 + sections.reduce((n, s) => n + s.size, 0)).toBe(bytes.length);
  });

  it('rejects bytes that are not a module', () => {
    expect(() => disassemble(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]))).toThrow(/not a WebAssembly module/);
  });
});

describe('compile API', () => {
  it('returns tokens, AST and timings even when there are errors', () => {
    const result = compile('fn main() { let x: int = true; }');
    expect(result.ok).toBe(false);
    expect(result.wasm).toBeNull();
    expect(result.tokens.length).toBeGreaterThan(5);
    expect(result.ast?.functions[0]?.name).toBe('main');
    expect(result.timings.total).toBeGreaterThanOrEqual(0);
  });

  it('skips type checking when there are syntax errors', () => {
    const result = compile('fn main() { let x = ; print(undefined_name); }');
    expect(result.diagnostics.every((d) => d.phase === 'parser')).toBe(true);
  });

  it('formats diagnostics with a source excerpt and caret', () => {
    const source = 'fn main() {\n  print(cout);\n}';
    const [diagnostic] = compile(source).diagnostics;
    expect(formatDiagnostic(source, diagnostic!)).toBe(
      ['error: unknown variable `cout`', ' --> 2:9', '  |', '2 |   print(cout);', '  |         ^^^^'].join('\n'),
    );
  });

  it('throws a CompileError from compileToWasm on invalid input', () => {
    expect(() => compileToWasm('fn main() { x = 1; }')).toThrow(/unknown variable `x`/);
  });
});
