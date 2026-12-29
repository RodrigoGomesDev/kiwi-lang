import type {
  AssignOp,
  BinaryOp,
  Block,
  Expr,
  FnDecl,
  IfExpr,
  Param,
  Program,
  Stmt,
  TypeAnnotation,
} from './ast.ts';
import { spanFrom, type Diagnostic, type Span } from './diagnostics.ts';
import type { Token } from './tokens.ts';
import type { ScalarType } from './types.ts';

export interface ParseResult {
  program: Program;
  diagnostics: Diagnostic[];
}

/** Binding power of each infix operator; higher binds tighter. */
const PRECEDENCE: Record<BinaryOp, number> = {
  '||': 1,
  '&&': 2,
  '==': 3,
  '!=': 3,
  '<': 4,
  '<=': 4,
  '>': 4,
  '>=': 4,
  '+': 5,
  '-': 5,
  '*': 6,
  '/': 6,
  '%': 6,
};

const ASSIGN_OPS: ReadonlySet<string> = new Set(['=', '+=', '-=', '*=', '/=', '%=']);
const STATEMENT_KEYWORDS: ReadonlySet<string> = new Set(['let', 'var', 'return', 'break', 'continue', 'while', 'for', 'if', 'fn']);
const TYPE_NAMES: ReadonlySet<string> = new Set(['int', 'float', 'bool']);

class ParseError extends Error {}
/** Aborts the whole parse: there is nothing sensible to recover to. */
class NestingError extends Error {}

/** Every later phase walks the tree recursively, so its height has to be bounded. */
const MAX_NESTING = 1000;

export function parse(tokens: Token[]): ParseResult {
  return new Parser(tokens).parseProgram();
}

class Parser {
  private pos = 0;
  private depth = 0;
  private readonly diagnostics: Diagnostic[] = [];

  constructor(private readonly tokens: Token[]) {}

  parseProgram(): ParseResult {
    const functions: FnDecl[] = [];
    const start = this.peek().span;
    try {
      while (!this.atEnd()) this.parseItem(functions);
    } catch (e) {
      if (!(e instanceof NestingError)) throw e;
    }
    const program: Program = { kind: 'Program', functions, span: spanFrom(start, this.peek().span) };
    return { program, diagnostics: this.diagnostics };
  }

  private parseItem(functions: FnDecl[]): void {
    try {
      if (!this.check('keyword', 'fn')) {
        const tok = this.peek();
        throw this.fail(`expected \`fn\` at top level, found ${describe(tok)}`, tok.span, 'all code lives inside functions; execution starts at `fn main()`');
      }
      functions.push(this.parseFunction());
    } catch (e) {
      if (!(e instanceof ParseError)) throw e;
      this.depth = 0;
      this.advance();
      while (!this.atEnd() && !this.check('keyword', 'fn')) this.advance();
    }
  }

  // ---------------------------------------------------------------- items

  private parseFunction(): FnDecl {
    const fnTok = this.expect('keyword', 'fn');
    const nameTok = this.expectIdent('function name');
    this.expect('punct', '(');
    const params: Param[] = [];
    if (!this.check('punct', ')')) {
      do {
        if (this.check('punct', ')')) break;
        const p = this.expectIdent('parameter name');
        this.expect('punct', ':', 'parameters need an explicit type, e.g. `n: int`');
        const annotation = this.parseType();
        params.push({ name: p.text, annotation, span: spanFrom(p.span, annotation.span) });
      } while (this.match('punct', ','));
    }
    this.expect('punct', ')');
    let returnType: TypeAnnotation | null = null;
    if (this.match('punct', '->')) returnType = this.parseType();
    const body = this.parseBlock();
    return { kind: 'Fn', name: nameTok.text, nameSpan: nameTok.span, params, returnType, body, span: spanFrom(fnTok.span, body.span) };
  }

  private parseType(): TypeAnnotation {
    const tok = this.peek();
    if (this.match('punct', '[')) {
      const element = this.parseScalarType();
      const close = this.expect('punct', ']');
      return { name: `[${element.name}]`, span: spanFrom(tok.span, close.span) };
    }
    return this.parseScalarType();
  }

  private parseScalarType(): { name: ScalarType; span: Span } {
    const tok = this.peek();
    if (tok.kind === 'keyword' && TYPE_NAMES.has(tok.text)) {
      this.advance();
      return { name: tok.text as ScalarType, span: tok.span };
    }
    throw this.fail(`expected a type (\`int\`, \`float\`, \`bool\` or an array such as \`[int]\`), found ${describe(tok)}`, tok.span);
  }

  // ---------------------------------------------------------------- blocks & statements

  private parseBlock(): Block {
    this.enter();
    const block = this.parseBraces();
    this.depth--;
    return block;
  }

  private parseBraces(): Block {
    const open = this.expect('punct', '{');
    const stmts: Stmt[] = [];
    let tail: Expr | null = null;
    const depth = this.depth;

    while (!this.check('punct', '}') && !this.atEnd()) {
      try {
        if (tail) {
          // A block-like expression (e.g. `if`) followed by more code is just a statement.
          stmts.push({ kind: 'ExprStmt', expr: tail, span: tail.span });
          tail = null;
        }
        const result = this.parseStatement();
        if (result.kind === 'tail') tail = result.expr;
        else stmts.push(result.stmt);
      } catch (e) {
        if (!(e instanceof ParseError)) throw e;
        this.depth = depth;
        this.synchronize();
      }
    }
    const close = this.expect('punct', '}');
    return { kind: 'Block', stmts, tail, span: spanFrom(open.span, close.span) };
  }

  private parseStatement(): { kind: 'stmt'; stmt: Stmt } | { kind: 'tail'; expr: Expr } {
    const tok = this.peek();
    const stmt = (s: Stmt) => ({ kind: 'stmt' as const, stmt: s });

    if (tok.kind === 'keyword') {
      switch (tok.text) {
        case 'let':
        case 'var':
          return stmt(this.parseLet());
        case 'return': {
          this.advance();
          const value = this.check('punct', ';') || this.check('punct', '}') ? null : this.parseExpr();
          const end = this.expectSemicolon();
          return stmt({ kind: 'Return', value, span: spanFrom(tok.span, end) });
        }
        case 'break':
        case 'continue': {
          this.advance();
          const end = this.expectSemicolon();
          const span = spanFrom(tok.span, end);
          return stmt(tok.text === 'break' ? { kind: 'Break', span } : { kind: 'Continue', span });
        }
        case 'while': {
          this.advance();
          const condition = this.parseExpr();
          const body = this.parseBlock();
          return stmt({ kind: 'While', condition, body, span: spanFrom(tok.span, body.span) });
        }
        case 'for':
          return stmt(this.parseFor());
        case 'fn':
          throw this.fail('nested functions are not supported', tok.span, 'declare the function at the top level');
      }
    }

    let expr: Expr;
    if (tok.kind === 'keyword' && tok.text === 'if') {
      const statement = this.parseIf();
      // An `if` without a value on both sides cannot be an operand, so a following `-x` starts a new statement.
      const hasValue = statement.else !== null && (statement.then.tail !== null || statement.else.tail !== null);
      expr = hasValue ? this.parseInfix(statement, 0) : statement;
    } else {
      expr = this.parseExpr();
    }
    const next = this.peek();
    if (next.kind === 'punct' && ASSIGN_OPS.has(next.text)) {
      if (expr.kind !== 'Ident' && expr.kind !== 'Index') {
        throw this.fail('only a variable or an array element can be assigned to', expr.span);
      }
      this.advance();
      const value = this.parseExpr();
      const end = this.expectSemicolon();
      return stmt({ kind: 'Assign', target: expr, op: next.text as AssignOp, value, span: spanFrom(tok.span, end) });
    }
    if (this.check('punct', '}')) return { kind: 'tail', expr };
    if (expr.kind === 'If') {
      // `if` used as a statement does not need a trailing `;`, but may have one.
      this.match('punct', ';');
      return { kind: 'tail', expr };
    }
    const end = this.expectSemicolon();
    return stmt({ kind: 'ExprStmt', expr, span: spanFrom(expr.span, end) });
  }

  private parseLet(): Stmt {
    const kw = this.advance();
    const nameTok = this.expectIdent('variable name');
    let annotation: TypeAnnotation | null = null;
    if (this.match('punct', ':')) annotation = this.parseType();
    this.expect('punct', '=', `variables must be initialized, e.g. \`${kw.text} ${nameTok.text} = 0;\``);
    const init = this.parseExpr();
    const end = this.expectSemicolon();
    return {
      kind: 'Let',
      mutable: kw.text === 'var',
      name: nameTok.text,
      nameSpan: nameTok.span,
      annotation,
      init,
      span: spanFrom(kw.span, end),
    };
  }

  private parseFor(): Stmt {
    const kw = this.advance();
    const variable = this.expectIdent('loop variable');
    this.expect('keyword', 'in');
    const start = this.parseExpr();
    let inclusive = false;
    if (this.match('punct', '..=')) inclusive = true;
    else this.expect('punct', '..', 'ranges are written `start..end` (exclusive) or `start..=end`');
    const end = this.parseExpr();
    const body = this.parseBlock();
    return {
      kind: 'For',
      variable: variable.text,
      variableSpan: variable.span,
      start,
      end,
      inclusive,
      body,
      span: spanFrom(kw.span, body.span),
    };
  }

  // ---------------------------------------------------------------- expressions (Pratt)

  parseExpr(minPrecedence = 0): Expr {
    return this.parseInfix(this.parseUnary(), minPrecedence);
  }

  private parseInfix(first: Expr, minPrecedence: number): Expr {
    let left = first;
    const depth = this.depth;
    for (;;) {
      const tok = this.peek();
      const prec = tok.kind === 'punct' ? PRECEDENCE[tok.text as BinaryOp] : undefined;
      if (prec === undefined || prec <= minPrecedence) break;
      // A chain like `a + b + c` is as tall a tree as nested parentheses.
      this.enter();
      this.advance();
      const right = this.parseExpr(prec);
      left = { kind: 'Binary', op: tok.text as BinaryOp, left, right, opSpan: tok.span, span: spanFrom(left.span, right.span) };
    }
    this.depth = depth;
    return left;
  }

  private parseUnary(): Expr {
    this.enter();
    const expr = this.parsePrefix();
    this.depth--;
    return expr;
  }

  private enter(): void {
    if (++this.depth <= MAX_NESTING) return;
    this.fail('program is nested too deeply', this.peek().span);
    throw new NestingError();
  }

  private parsePrefix(): Expr {
    const tok = this.peek();
    if (tok.kind === 'punct' && (tok.text === '-' || tok.text === '!')) {
      this.advance();
      // `2147483648` only fits once negated, so it is taken here, before `parsePrefix` rejects it.
      const next = this.peek();
      if (tok.text === '-' && next.kind === 'int' && next.value! < 0) {
        this.advance();
        return { kind: 'Int', value: next.value!, span: spanFrom(tok.span, next.span) };
      }
      const operand = this.parseUnary();
      // Fold `-literal`.
      if (tok.text === '-' && (operand.kind === 'Int' || operand.kind === 'Float')) {
        const value = operand.kind === 'Int' ? -operand.value | 0 : -operand.value;
        return { ...operand, value, span: spanFrom(tok.span, operand.span) };
      }
      return { kind: 'Unary', op: tok.text, operand, span: spanFrom(tok.span, operand.span) };
    }
    return this.parsePostfix(this.parsePrimary());
  }

  private parsePostfix(primary: Expr): Expr {
    let expr = primary;
    const depth = this.depth;
    while (this.check('punct', '[')) {
      this.enter();
      this.advance();
      const index = this.parseExpr();
      const close = this.expect('punct', ']');
      expr = { kind: 'Index', array: expr, index, span: spanFrom(expr.span, close.span) };
    }
    this.depth = depth;
    return expr;
  }

  private parseArray(): Expr {
    const open = this.expect('punct', '[');
    const elements: Expr[] = [];
    if (!this.check('punct', ']')) {
      elements.push(this.parseExpr());
      if (this.match('punct', ';')) {
        const length = this.parseExpr();
        const close = this.expect('punct', ']');
        return { kind: 'Repeat', value: elements[0]!, length, span: spanFrom(open.span, close.span) };
      }
      while (this.match('punct', ',') && !this.check('punct', ']')) elements.push(this.parseExpr());
    }
    const close = this.expect('punct', ']');
    return { kind: 'Array', elements, span: spanFrom(open.span, close.span) };
  }

  private parsePrimary(): Expr {
    const tok = this.peek();
    switch (tok.kind) {
      case 'int':
      case 'char':
        this.advance();
        // Only `2147483648` wraps to a negative value here; the lexer rejects anything larger.
        if (tok.value! < 0) {
          this.diagnostics.push({ phase: 'parser', message: `integer literal \`${tok.text}\` does not fit in 32 bits`, span: tok.span, hint: 'int is a signed 32-bit integer' });
        }
        return { kind: 'Int', value: tok.value!, span: tok.span };
      case 'float':
        this.advance();
        return { kind: 'Float', value: tok.value!, span: tok.span };
      case 'ident': {
        this.advance();
        if (this.check('punct', '(')) {
          const { args, end } = this.parseArgs();
          return { kind: 'Call', callee: tok.text, calleeSpan: tok.span, args, span: spanFrom(tok.span, end) };
        }
        return { kind: 'Ident', name: tok.text, span: tok.span };
      }
      case 'keyword':
        if (tok.text === 'true' || tok.text === 'false') {
          this.advance();
          return { kind: 'Bool', value: tok.text === 'true', span: tok.span };
        }
        if (tok.text === 'if') return this.parseIf();
        if ((tok.text === 'int' || tok.text === 'float') && this.peek(1).text === '(') {
          this.advance();
          const { args, end } = this.parseArgs();
          const span = spanFrom(tok.span, end);
          if (args.length !== 1) throw this.fail(`\`${tok.text}(...)\` takes exactly one argument`, span);
          return { kind: 'Cast', to: tok.text, arg: args[0]!, span };
        }
        break;
      case 'punct':
        if (tok.text === '[') return this.parseArray();
        if (tok.text === '(') {
          this.advance();
          const inner = this.parseExpr();
          this.expect('punct', ')');
          return inner;
        }
        break;
      case 'eof':
        break;
    }
    throw this.fail(`expected an expression, found ${describe(tok)}`, tok.span);
  }

  private parseArgs(): { args: Expr[]; end: Span } {
    this.expect('punct', '(');
    const args: Expr[] = [];
    if (!this.check('punct', ')')) {
      do {
        if (this.check('punct', ')')) break;
        args.push(this.parseExpr());
      } while (this.match('punct', ','));
    }
    const close = this.expect('punct', ')');
    return { args, end: close.span };
  }

  private parseIf(): IfExpr {
    const kw = this.advance();
    const condition = this.parseExpr();
    const then = this.parseBlock();
    let elseBlock: Block | null = null;
    if (this.match('keyword', 'else')) {
      if (this.check('keyword', 'if')) {
        this.enter();
        const nested = this.parseIf();
        this.depth--;
        elseBlock = { kind: 'Block', stmts: [], tail: nested, span: nested.span };
      } else {
        elseBlock = this.parseBlock();
      }
    }
    return { kind: 'If', condition, then, else: elseBlock, span: spanFrom(kw.span, (elseBlock ?? then).span) };
  }

  // ---------------------------------------------------------------- token helpers

  private peek(offset = 0): Token {
    return this.tokens[Math.min(this.pos + offset, this.tokens.length - 1)]!;
  }

  private advance(): Token {
    const tok = this.peek();
    if (tok.kind !== 'eof') this.pos++;
    return tok;
  }

  private atEnd(): boolean {
    return this.peek().kind === 'eof';
  }

  private check(kind: Token['kind'], text?: string): boolean {
    const tok = this.peek();
    return tok.kind === kind && (text === undefined || tok.text === text);
  }

  private match(kind: Token['kind'], text?: string): boolean {
    if (!this.check(kind, text)) return false;
    this.advance();
    return true;
  }

  private expect(kind: Token['kind'], text: string, hint?: string): Token {
    if (this.check(kind, text)) return this.advance();
    const tok = this.peek();
    throw this.fail(`expected \`${text}\`, found ${describe(tok)}`, this.errorSpan(tok), hint);
  }

  private expectIdent(what: string): Token {
    const tok = this.peek();
    if (tok.kind === 'ident') return this.advance();
    const hint = tok.kind === 'keyword' ? `\`${tok.text}\` is a reserved word` : undefined;
    throw this.fail(`expected ${what}, found ${describe(tok)}`, tok.span, hint);
  }

  private expectSemicolon(): Span {
    if (this.check('punct', ';')) return this.advance().span;
    // Point just past the previous token: that is where the `;` is missing.
    const prev = this.tokens[this.pos - 1];
    const span: Span = prev
      ? { start: prev.span.end, end: prev.span.end + 1, line: prev.span.line, column: prev.span.column + (prev.span.end - prev.span.start) }
      : this.peek().span;
    throw this.fail(`expected \`;\`, found ${describe(this.peek())}`, span);
  }

  /** At end of input, highlight a single position instead of an empty span. */
  private errorSpan(tok: Token): Span {
    return tok.kind === 'eof' ? { ...tok.span, end: tok.span.start + 1 } : tok.span;
  }

  private fail(message: string, span: Span, hint?: string): ParseError {
    this.diagnostics.push({ phase: 'parser', message, span, ...(hint ? { hint } : {}) });
    return new ParseError(message);
  }

  /** Panic-mode recovery: skip to a plausible statement boundary so later errors are still reported. */
  private synchronize(): void {
    const startPos = this.pos;
    while (!this.atEnd()) {
      const tok = this.peek();
      if (tok.kind === 'punct' && tok.text === ';') {
        this.advance();
        return;
      }
      // Never consume `}`: it belongs to the enclosing block.
      if (tok.kind === 'punct' && tok.text === '}') return;
      if (tok.kind === 'keyword' && STATEMENT_KEYWORDS.has(tok.text) && this.pos !== startPos) return;
      this.advance();
    }
  }
}

function describe(tok: Token): string {
  switch (tok.kind) {
    case 'eof':
      return 'end of input';
    case 'ident':
      return `identifier \`${tok.text}\``;
    case 'keyword':
      return `keyword \`${tok.text}\``;
    case 'int':
    case 'float':
    case 'char':
      return `literal \`${tok.text}\``;
    default:
      return `\`${tok.text}\``;
  }
}
