import { describe, expect, it } from 'vitest';
import type { BinaryExpr, Expr, FnDecl, IfExpr, Program } from '../ast.ts';
import { lex } from '../lexer.ts';
import { parse } from '../parser.ts';

function parseOk(src: string): Program {
  const { program, diagnostics } = parse(lex(src).tokens);
  expect(diagnostics).toEqual([]);
  return program;
}

/** Renders an expression with explicit parentheses to make precedence visible. */
function show(e: Expr): string {
  switch (e.kind) {
    case 'Int':
    case 'Float':
    case 'Bool':
      return String(e.value);
    case 'Ident':
      return e.name;
    case 'Unary':
      return `(${e.op}${show(e.operand)})`;
    case 'Binary':
      return `(${show(e.left)} ${e.op} ${show(e.right)})`;
    case 'Call':
      return `${e.callee}(${e.args.map(show).join(', ')})`;
    case 'Cast':
      return `${e.to}(${show(e.arg)})`;
    case 'If':
      return 'if';
    case 'Array':
      return `[${e.elements.map(show).join(', ')}]`;
    case 'Repeat':
      return `[${show(e.value)}; ${show(e.length)}]`;
    case 'Index':
      return `${show(e.array)}[${show(e.index)}]`;
  }
}

const expr = (src: string) => {
  const fn = parseOk(`fn main() { ${src} }`).functions[0]!;
  return show(fn.body.tail!);
};

describe('parser', () => {
  it('binds indexing tighter than prefix and infix operators', () => {
    expect(expr('-a[1] + [b, 2][c[0]] * [0; 3][1]')).toBe('((-a[1]) + ([b, 2][c[0]] * [0; 3][1]))');
  });

  it('parses a function signature', () => {
    const fn = parseOk('fn add(a: int, b: float) -> bool { true }').functions[0]!;
    expect(fn.name).toBe('add');
    expect(fn.params.map((p) => `${p.name}:${p.annotation.name}`)).toEqual(['a:int', 'b:float']);
    expect(fn.returnType?.name).toBe('bool');
  });

  it('respects arithmetic precedence', () => {
    expect(expr('1 + 2 * 3 - 4 / 2')).toBe('((1 + (2 * 3)) - (4 / 2))');
  });

  it('is left associative', () => {
    expect(expr('a - b - c')).toBe('((a - b) - c)');
  });

  it('binds comparison tighter than logic, and && tighter than ||', () => {
    expect(expr('a < b || c == d && !e')).toBe('((a < b) || ((c == d) && (!e)))');
  });

  it('honours parentheses', () => {
    expect(expr('(1 + 2) * 3')).toBe('((1 + 2) * 3)');
  });

  it('parses unary minus with higher precedence than multiplication', () => {
    expect(expr('-a * b')).toBe('((-a) * b)');
  });

  it('folds negative literals', () => {
    expect(expr('-2147483648')).toBe('-2147483648');
  });

  it('parses calls and casts', () => {
    expect(expr('f(1, g(x)) + float(n)')).toBe('(f(1, g(x)) + float(n))');
  });

  it('treats a trailing expression as the block value', () => {
    const fn = parseOk('fn f() -> int { let x = 1; x + 1 }').functions[0]!;
    expect(fn.body.stmts).toHaveLength(1);
    expect(fn.body.tail?.kind).toBe('Binary');
  });

  it('desugars else-if chains into nested ifs', () => {
    const fn = parseOk('fn f(x: int) -> int { if x < 0 { 1 } else if x == 0 { 2 } else { 3 } }').functions[0]!;
    const outer = fn.body.tail as IfExpr;
    expect(outer.else?.tail?.kind).toBe('If');
    expect((outer.else!.tail as IfExpr).else?.tail?.kind).toBe('Int');
  });

  it('allows `if` statements without semicolons in the middle of a block', () => {
    const fn = parseOk('fn main() { if true { print(1); } print(2); }').functions[0]!;
    expect(fn.body.stmts.map((s) => s.kind)).toEqual(['ExprStmt', 'ExprStmt']);
  });

  it('parses let, var, assignment and compound assignment', () => {
    const fn = parseOk('fn main() { let a: int = 1; var b = 2; b = 3; b += a; }').functions[0]!;
    expect(fn.body.stmts.map((s) => (s.kind === 'Let' ? (s.mutable ? 'var' : 'let') : s.kind === 'Assign' ? s.op : s.kind))).toEqual([
      'let', 'var', '=', '+=',
    ]);
  });

  it('parses exclusive and inclusive for loops', () => {
    const fn = parseOk('fn main() { for i in 0..10 {} for j in 1..=n {} }').functions[0]!;
    expect(fn.body.stmts.map((s) => (s.kind === 'For' ? `${s.variable}:${s.inclusive}` : '?'))).toEqual(['i:false', 'j:true']);
  });

  it('parses while, break, continue and return', () => {
    const fn = parseOk('fn f() { while true { break; continue; } return; }').functions[0]!;
    expect(fn.body.stmts.map((s) => s.kind)).toEqual(['While', 'Return']);
  });

  it('records spans on binary operators', () => {
    const fn = parseOk('fn f() -> int { 1 + 2 }').functions[0]! as FnDecl;
    expect((fn.body.tail as BinaryExpr).opSpan.column).toBe(19);
  });

  it('reports a missing semicolon at the end of the previous token', () => {
    const { diagnostics } = parse(lex('fn main() {\n  let x = 1\n  print(x);\n}').tokens);
    expect(diagnostics[0]!.message).toMatch(/expected `;`/);
    expect(diagnostics[0]!.span).toMatchObject({ line: 2, column: 12 });
  });

  it('recovers from errors and reports several of them', () => {
    const src = 'fn main() {\n  let = 1;\n  print(1 +);\n  let y = 2;\n}\nfn other() { return; }';
    const { program, diagnostics } = parse(lex(src).tokens);
    expect(diagnostics.length).toBe(2);
    expect(program.functions.map((f) => f.name)).toEqual(['main', 'other']);
  });

  it('rejects statements at the top level', () => {
    const { diagnostics } = parse(lex('let x = 1;\nfn main() {}').tokens);
    expect(diagnostics[0]!.message).toMatch(/expected `fn` at top level/);
  });

  it('requires parameter types', () => {
    const { diagnostics } = parse(lex('fn f(a) {}').tokens);
    expect(diagnostics[0]!.message).toBe('expected `:`, found `)`');
  });

  it('rejects nested functions', () => {
    const { diagnostics } = parse(lex('fn main() { fn inner() {} }').tokens);
    expect(diagnostics[0]!.message).toBe('nested functions are not supported');
  });

  it('reports unexpected end of input', () => {
    const { diagnostics } = parse(lex('fn main() { print(1);').tokens);
    expect(diagnostics[0]!.message).toBe('expected `}`, found end of input');
  });
});
