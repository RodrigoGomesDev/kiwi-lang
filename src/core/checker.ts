import type { ArrayExpr, AssignStmt, Block, CallExpr, Expr, FnDecl, IfExpr, IndexExpr, LocalSymbol, Program, RepeatExpr, Stmt } from './ast.ts';
import { BUILTIN_FUNCTIONS, HOST_IMPORTS, type HostImportName } from './builtins.ts';
import { closestName, type Diagnostic, type Span } from './diagnostics.ts';
import { elementType, isArrayType, isScalarType, isValueType, type ScalarType, type Type, type ValueType } from './types.ts';

export interface FunctionSignature {
  params: ValueType[];
  returns: ValueType | 'void';
}

export interface CheckResult {
  diagnostics: Diagnostic[];
  /** Host functions the program actually calls, in a stable order. */
  imports: HostImportName[];
  signatures: Map<string, FunctionSignature>;
  /** Whether the module needs linear memory. */
  usesArrays: boolean;
}

const builtinSet: ReadonlySet<string> = new Set(BUILTIN_FUNCTIONS);
const ARITHMETIC = new Set(['+', '-', '*', '/', '%']);
const ORDERING = new Set(['<', '<=', '>', '>=']);

/** `never` and `error` are compatible with anything: the code is unreachable or already reported. */
const fits = (actual: Type, expected: Type) => actual === expected || actual === 'never' || actual === 'error';

const fmt = (t: Type) => `\`${t}\``;

export function check(program: Program): CheckResult {
  return new Checker().run(program);
}

class Checker {
  private readonly diagnostics: Diagnostic[] = [];
  private readonly signatures = new Map<string, FunctionSignature>();
  private readonly usedImports = new Set<HostImportName>();
  private usesArrays = false;
  private scopes: Map<string, LocalSymbol>[] = [];
  private locals: LocalSymbol[] = [];
  private current: FunctionSignature = { params: [], returns: 'void' };
  /** One entry per enclosing loop; records whether a `break` targets it. */
  private loops: { broken: boolean }[] = [];

  run(program: Program): CheckResult {
    this.collectSignatures(program);
    for (const fn of program.functions) this.checkFunction(fn);
    const imports = (Object.keys(HOST_IMPORTS) as HostImportName[]).filter((n) => this.usedImports.has(n));
    return { diagnostics: this.diagnostics, imports, signatures: this.signatures, usesArrays: this.usesArrays };
  }

  private error(message: string, span: Span, hint?: string): void {
    this.diagnostics.push({ phase: 'checker', message, span, ...(hint ? { hint } : {}) });
  }

  // ---------------------------------------------------------------- declarations

  private collectSignatures(program: Program): void {
    for (const fn of program.functions) {
      if (builtinSet.has(fn.name)) {
        this.error(`\`${fn.name}\` is a built-in function and cannot be redefined`, fn.nameSpan);
        continue;
      }
      if (this.signatures.has(fn.name)) {
        this.error(`function \`${fn.name}\` is defined more than once`, fn.nameSpan);
        continue;
      }
      this.signatures.set(fn.name, {
        params: fn.params.map((p) => p.annotation.name),
        returns: fn.returnType?.name ?? 'void',
      });
    }

    const main = program.functions.find((f) => f.name === 'main');
    if (!main) {
      const at: Span = { start: 0, end: 0, line: 1, column: 1 };
      this.error('program has no `main` function', at, 'add `fn main() { ... }`; execution starts there');
    } else if (main.params.length > 0 || main.returnType) {
      this.error('`main` must take no parameters and return nothing', main.nameSpan, 'declare it as `fn main() { ... }`');
    }
  }

  private checkFunction(fn: FnDecl): void {
    const signature = this.signatures.get(fn.name);
    if (!signature) return;
    this.current = signature;
    this.locals = [];
    this.scopes = [new Map()];
    this.loops = [];

    for (const param of fn.params) {
      if (this.scopes[0]!.has(param.name)) {
        this.error(`parameter \`${param.name}\` is declared more than once`, param.span);
      }
      param.symbol = this.declare(param.name, param.annotation.name, false);
    }

    const bodyType = this.checkBlock(fn.body, signature.returns !== 'void');
    fn.locals = this.locals;

    const expected = signature.returns;
    if (expected === 'void') {
      if (fn.body.tail && isValueType(fn.body.tail.type) && fn.body.tail.kind !== 'If') {
        this.error(`function \`${fn.name}\` returns nothing, but its body ends with a value of type ${fmt(fn.body.tail.type)}`, fn.body.tail.span, 'add `;` to discard the value, or declare a return type with `-> type`');
      }
      return;
    }
    if (bodyType === 'never' || bodyType === 'error' || bodyType === expected) return;
    if (fn.body.tail && isValueType(bodyType)) {
      this.error(`expected ${fmt(expected)} as the return value of \`${fn.name}\`, found ${fmt(bodyType)}`, fn.body.tail.span, conversionHint(bodyType, expected));
      return;
    }
    this.error(`function \`${fn.name}\` must return ${fmt(expected)} on every path`, fn.nameSpan, 'end the body with an expression or a `return` statement');
  }

  // ---------------------------------------------------------------- scopes

  private declare(name: string, type: ValueType, mutable: boolean): LocalSymbol {
    const symbol: LocalSymbol = { name, type, mutable, index: this.locals.length };
    this.locals.push(symbol);
    this.scopes[this.scopes.length - 1]!.set(name, symbol);
    return symbol;
  }

  private hidden(name: string, type: ValueType): LocalSymbol {
    const symbol: LocalSymbol = { name, type, mutable: true, index: this.locals.length };
    this.locals.push(symbol);
    return symbol;
  }

  private lookup(name: string): LocalSymbol | undefined {
    for (let i = this.scopes.length - 1; i >= 0; i--) {
      const found = this.scopes[i]!.get(name);
      if (found) return found;
    }
    return undefined;
  }

  private visibleNames(): Set<string> {
    const names = new Set<string>();
    for (const scope of this.scopes) for (const name of scope.keys()) names.add(name);
    return names;
  }

  private unknownVariable(name: string, span: Span): void {
    if (this.signatures.has(name) || builtinSet.has(name)) {
      this.error(`\`${name}\` is a function, not a variable`, span, `call it: \`${name}(...)\``);
      return;
    }
    const suggestion = closestName(name, this.visibleNames());
    this.error(`unknown variable \`${name}\``, span, suggestion ? `did you mean \`${suggestion}\`?` : undefined);
  }

  // ---------------------------------------------------------------- statements

  /** Checks a block in a fresh scope and returns (and records) its type. */
  private checkBlock(block: Block, needsValue: boolean): Type {
    this.scopes.push(new Map());
    let diverges = false;
    for (const stmt of block.stmts) {
      if (this.checkStmt(stmt)) diverges = true;
    }
    let type: Type = diverges ? 'never' : 'void';
    if (block.tail) {
      const tailType = this.checkExpr(block.tail, needsValue);
      type = diverges ? 'never' : tailType;
    }
    this.scopes.pop();
    block.type = type;
    return type;
  }

  /** Returns true when the statement never completes normally. */
  private checkStmt(stmt: Stmt): boolean {
    switch (stmt.kind) {
      case 'Let': {
        const initType = this.checkValue(stmt.init);
        let type: ValueType | undefined = stmt.annotation?.name;
        if (stmt.annotation) {
          this.expectType(stmt.init, initType, stmt.annotation.name);
        } else if (isValueType(initType)) {
          type = initType;
        }
        // Declared after the initializer so `let x = x + 1;` refers to the outer `x`.
        stmt.symbol = this.declare(stmt.name, type ?? 'int', stmt.mutable);
        return initType === 'never';
      }
      case 'Assign':
        return this.checkAssign(stmt);
      case 'ExprStmt':
        return this.checkExpr(stmt.expr, false) === 'never';
      case 'Return': {
        const expected = this.current.returns;
        if (!stmt.value) {
          if (expected !== 'void') this.error(`missing return value of type ${fmt(expected)}`, stmt.span);
          return true;
        }
        const type = this.checkValue(stmt.value);
        if (expected === 'void') {
          this.error('this function returns nothing, but a value was given', stmt.value.span, 'declare a return type with `-> type`');
        } else {
          this.expectType(stmt.value, type, expected);
        }
        return true;
      }
      case 'Break':
      case 'Continue':
        if (this.loops.length === 0) {
          this.error(`\`${stmt.kind.toLowerCase()}\` outside of a loop`, stmt.span);
          return false;
        }
        if (stmt.kind === 'Break') this.loops.at(-1)!.broken = true;
        return true;
      case 'While': {
        this.expectCondition(stmt.condition, 'while');
        const loop = this.checkLoopBody(stmt.body);
        stmt.infinite = stmt.condition.kind === 'Bool' && stmt.condition.value && !loop.broken;
        return stmt.infinite;
      }
      case 'For': {
        for (const bound of [stmt.start, stmt.end]) {
          const type = this.checkValue(bound);
          if (!fits(type, 'int')) this.error(`range bounds must be \`int\`, found ${fmt(type)}`, bound.span);
        }
        stmt.endSymbol = this.hidden(`${stmt.variable}.end`, 'int');
        this.scopes.push(new Map());
        stmt.symbol = this.declare(stmt.variable, 'int', false);
        this.checkLoopBody(stmt.body);
        this.scopes.pop();
        return false;
      }
    }
  }

  private checkAssign(stmt: AssignStmt): boolean {
    const { target } = stmt;
    let targetType: Type;
    let diverges = false;
    if (target.kind === 'Index') {
      targetType = this.checkExpr(target, true);
      diverges = target.array.type === 'never' || target.index.type === 'never';
      if (stmt.op !== '=') stmt.address = this.hidden('element', 'int');
    }
    const valueType = this.checkValue(stmt.value);
    if (target.kind === 'Ident') {
      const symbol = this.lookup(target.name);
      if (!symbol) {
        this.unknownVariable(target.name, target.span);
        return false;
      }
      target.symbol = symbol;
      target.type = symbol.type;
      targetType = symbol.type;
      if (!symbol.mutable) {
        this.error(`cannot assign to \`${symbol.name}\`, it is immutable`, target.span, `declare it with \`var ${symbol.name}\` to allow reassignment`);
      }
    }
    if (stmt.op !== '=') this.arithmeticResult(stmt.op.slice(0, 1), targetType!, valueType, stmt.span);
    else if (isValueType(targetType!)) this.expectType(stmt.value, valueType, targetType);
    return diverges || valueType === 'never';
  }

  private checkLoopBody(body: Block): { broken: boolean } {
    const loop = { broken: false };
    this.loops.push(loop);
    this.checkBlock(body, false);
    this.loops.pop();
    return loop;
  }

  // ---------------------------------------------------------------- expressions

  /** Checks an expression that must produce a value (not `void`). */
  private checkValue(expr: Expr): Type {
    const type = this.checkExpr(expr, true);
    if (type === 'void') {
      const hint = expr.kind === 'If' ? 'an `if` without `else` has no value' : undefined;
      this.error(`expected a value, but this expression produces nothing`, expr.span, hint);
      expr.type = 'error';
      return 'error';
    }
    return type;
  }

  private expectType(expr: Expr, actual: Type, expected: ValueType): void {
    if (!fits(actual, expected)) {
      this.error(`mismatched types: expected ${fmt(expected)}, found ${fmt(actual)}`, expr.span, conversionHint(actual, expected));
    }
  }

  private expectCondition(expr: Expr, construct: string): void {
    const type = this.checkValue(expr);
    if (!fits(type, 'bool')) {
      const hint = type === 'int' ? 'Kiwi has no truthiness; compare explicitly, e.g. `x != 0`' : undefined;
      this.error(`\`${construct}\` condition must be \`bool\`, found ${fmt(type)}`, expr.span, hint);
    }
  }

  private checkExpr(expr: Expr, needsValue: boolean): Type {
    const type = this.inferExpr(expr, needsValue);
    expr.type = type;
    return type;
  }

  private inferExpr(expr: Expr, needsValue: boolean): Type {
    switch (expr.kind) {
      case 'Int':
        return 'int';
      case 'Float':
        return 'float';
      case 'Bool':
        return 'bool';
      case 'Ident': {
        const symbol = this.lookup(expr.name);
        if (!symbol) {
          this.unknownVariable(expr.name, expr.span);
          return 'error';
        }
        expr.symbol = symbol;
        return symbol.type;
      }
      case 'Unary': {
        const operand = this.checkValue(expr.operand);
        if (operand === 'error' || operand === 'never') return operand;
        if (expr.op === '-') {
          if (operand === 'int' || operand === 'float') return operand;
          this.error(`cannot negate a value of type ${fmt(operand)}`, expr.span);
          return 'error';
        }
        if (operand === 'bool') return 'bool';
        this.error(`\`!\` expects \`bool\`, found ${fmt(operand)}`, expr.span, operand === 'int' ? 'compare explicitly, e.g. `x == 0`' : undefined);
        return 'error';
      }
      case 'Binary': {
        const left = this.checkValue(expr.left);
        const right = this.checkValue(expr.right);
        if (expr.op === '&&' || expr.op === '||') {
          for (const [side, t] of [[expr.left, left], [expr.right, right]] as const) {
            if (!fits(t, 'bool')) this.error(`\`${expr.op}\` expects \`bool\` operands, found ${fmt(t)}`, side.span);
          }
          return 'bool';
        }
        if (ARITHMETIC.has(expr.op)) return this.arithmeticResult(expr.op, left, right, expr.opSpan);
        if (left === 'error' || right === 'error' || left === 'never' || right === 'never') return 'bool';
        if (left !== right) {
          this.error(`cannot compare ${fmt(left)} with ${fmt(right)}`, expr.opSpan, conversionHint(right, left));
          return 'bool';
        }
        if (isArrayType(left) || (ORDERING.has(expr.op) && left === 'bool')) {
          this.error(`\`${expr.op}\` is not defined for ${fmt(left)}`, expr.opSpan);
        }
        return 'bool';
      }
      case 'Call':
        return this.checkCall(expr);
      case 'Cast': {
        const arg = this.checkValue(expr.arg);
        if (arg === 'bool' || isArrayType(arg)) {
          this.error(`cannot convert ${fmt(arg)} to ${fmt(expr.to)}`, expr.span, arg === 'bool' ? 'use `if b { 1 } else { 0 }`' : undefined);
        }
        return expr.to;
      }
      case 'If':
        return this.checkIf(expr, needsValue);
      case 'Array':
        return this.checkArray(expr);
      case 'Repeat':
        return this.checkRepeat(expr);
      case 'Index':
        return this.checkIndex(expr);
    }
  }

  private arithmeticResult(op: string, left: Type, right: Type, span: Span): Type {
    if (left === 'error' || right === 'error') return 'error';
    if (left === 'never') return right;
    if (right === 'never') return left;
    if (left !== right) {
      this.error(`mismatched types: \`${op}\` between ${fmt(left)} and ${fmt(right)}`, span, 'Kiwi never converts implicitly; use `float(x)` or `int(x)`');
      return 'error';
    }
    if (left === 'bool' || isArrayType(left)) {
      this.error(`\`${op}\` is not defined for ${fmt(left)}`, span);
      return 'error';
    }
    if (op === '%' && left === 'float') {
      this.error('`%` is only defined for `int`', span);
      return 'error';
    }
    return left;
  }

  private checkCall(call: CallExpr): Type {
    const argTypes = call.args.map((a) => this.checkValue(a));
    const arity = (n: number) => {
      if (call.args.length !== n) {
        this.error(`\`${call.callee}\` takes ${n} argument${n === 1 ? '' : 's'}, but ${call.args.length} ${call.args.length === 1 ? 'was' : 'were'} given`, call.span);
        return false;
      }
      return true;
    };

    switch (call.callee) {
      case 'print': {
        if (!arity(1)) return 'void';
        const t = argTypes[0]!;
        if (isScalarType(t)) {
          const target: HostImportName = `print_${t}`;
          call.target = target;
          this.usedImports.add(target);
        } else if (isArrayType(t)) {
          this.error(`cannot print a value of type ${fmt(t)}`, call.args[0]!.span, 'print the elements in a loop');
        }
        return 'void';
      }
      case 'putc':
        call.target = 'putc';
        this.usedImports.add('putc');
        if (arity(1)) this.expectType(call.args[0]!, argTypes[0]!, 'int');
        return 'void';
      case 'sqrt':
        if (arity(1)) this.expectType(call.args[0]!, argTypes[0]!, 'float');
        return 'float';
      case 'len': {
        this.usesArrays = true;
        const t = argTypes[0];
        if (arity(1) && !isArrayType(t) && t !== 'error' && t !== 'never') {
          this.error(`\`len\` expects an array, found ${fmt(t!)}`, call.args[0]!.span);
        }
        return 'int';
      }
    }

    const signature = this.signatures.get(call.callee);
    if (!signature) {
      const suggestion = closestName(call.callee, [...this.signatures.keys(), ...BUILTIN_FUNCTIONS]);
      this.error(`unknown function \`${call.callee}\``, call.calleeSpan, suggestion ? `did you mean \`${suggestion}\`?` : undefined);
      return 'error';
    }
    if (arity(signature.params.length)) {
      signature.params.forEach((expected, i) => this.expectType(call.args[i]!, argTypes[i]!, expected));
    }
    return signature.returns;
  }

  private useAllocator(): void {
    this.usesArrays = true;
    this.usedImports.add('length_error');
    this.usedImports.add('memory_error');
  }

  private elementOf(expr: Expr): ScalarType | 'never' | 'error' {
    const type = this.checkValue(expr);
    if (isArrayType(type)) {
      this.error('arrays cannot be nested', expr.span);
      return 'error';
    }
    return type as ScalarType | 'never' | 'error';
  }

  private checkArray(expr: ArrayExpr): Type {
    this.useAllocator();
    if (expr.elements.length === 0) {
      this.error('an empty array literal has no element type', expr.span, 'write `[0; 0]`, `[0.0; 0]` or `[false; 0]`');
      return 'error';
    }
    let element: ScalarType | undefined;
    let failed = false;
    for (const item of expr.elements) {
      const type = this.elementOf(item);
      if (type === 'error') failed = true;
      else if (element) this.expectType(item, type, element);
      else if (type !== 'never') element = type;
    }
    expr.temps = { pointer: this.hidden('array', 'int') };
    if (failed) return 'error';
    return element ? `[${element}]` : 'never';
  }

  private checkRepeat(expr: RepeatExpr): Type {
    this.useAllocator();
    const element = this.elementOf(expr.value);
    const length = this.checkValue(expr.length);
    if (!fits(length, 'int')) this.expectType(expr.length, length, 'int');
    if (element === 'error' || element === 'never') return element;
    expr.temps = {
      pointer: this.hidden('array', 'int'),
      value: this.hidden('array.value', element),
      length: this.hidden('array.length', 'int'),
      index: this.hidden('array.index', 'int'),
    };
    return `[${element}]`;
  }

  private checkIndex(expr: IndexExpr): Type {
    this.usesArrays = true;
    this.usedImports.add('index_error');
    const array = this.checkValue(expr.array);
    const index = this.checkValue(expr.index);
    if (!fits(index, 'int')) this.expectType(expr.index, index, 'int');
    if (isArrayType(array)) return elementType(array);
    if (array === 'never' || array === 'error') return array;
    this.error(`cannot index a value of type ${fmt(array)}`, expr.array.span);
    return 'error';
  }

  private checkIf(expr: IfExpr, needsValue: boolean): Type {
    this.expectCondition(expr.condition, 'if');
    const thenType = this.checkBlock(expr.then, needsValue);
    if (!expr.else) return 'void';
    const elseType = this.checkBlock(expr.else, needsValue);

    if (thenType === 'never') return elseType;
    if (elseType === 'never') return thenType;
    if (thenType === 'error' || elseType === 'error') return 'error';
    if (thenType === elseType) return thenType;
    if (isValueType(thenType) && isValueType(elseType)) {
      this.error(`\`if\` and \`else\` have incompatible types: ${fmt(thenType)} and ${fmt(elseType)}`, expr.else.tail?.span ?? expr.else.span);
      return 'error';
    }
    // One branch produces a value and the other does not: fine as a statement.
    if (needsValue) {
      const missing = isValueType(thenType) ? expr.else : expr.then;
      this.error('both branches of an `if` used as a value must produce a value', missing.span);
      return 'error';
    }
    return 'void';
  }
}

function conversionHint(actual: Type, expected: Type): string | undefined {
  if (actual === 'int' && expected === 'float') return 'convert with `float(...)`';
  if (actual === 'float' && expected === 'int') return 'convert with `int(...)` (truncates toward zero)';
  return undefined;
}
