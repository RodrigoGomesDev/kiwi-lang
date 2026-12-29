import { arrayHelpers, HEADER_BYTES, MAX_PAGES, type Helper, type HelperName } from './arrayRuntime.ts';
import type { ArrayExpr, AssignStmt, BinaryExpr, Block, Expr, FnDecl, IndexExpr, Program, RepeatExpr, Stmt } from './ast.ts';
import { HOST_IMPORTS, HOST_MODULE, type HostImportName } from './builtins.ts';
import type { CheckResult } from './checker.ts';
import { elementType, isArrayType, isValueType, type ScalarType, type Type, type ValueType } from './types.ts';
import { ByteWriter } from './wasm/encoding.ts';
import {
  BLOCK_VOID,
  EXTERNAL_FUNC,
  FC_I32_TRUNC_SAT_F64_S,
  FUNC_TYPE,
  MAGIC,
  Op,
  SectionId,
  ValType,
  VERSION,
} from './wasm/opcodes.ts';

const valType = (t: ValueType): number => (t === 'float' ? ValType.f64 : ValType.i32);

/**
 * Lowers a type-checked program to a WebAssembly binary module.
 *
 * Layout: header, then type, import, function, memory and global (only for
 * programs with arrays), export and code sections,
 * followed by a `name` custom section so tools (and our own disassembler)
 * can show source-level function and local names.
 */
export function generate(program: Program, checked: CheckResult): Uint8Array {
  const imports = checked.imports;
  // Imports and user functions are separate namespaces: a program may define its own `print_int`.
  const importIndex = new Map<string, number>();
  imports.forEach((name, i) => importIndex.set(name, i));
  const functionIndex = new Map<string, number>();
  program.functions.forEach((fn, i) => functionIndex.set(fn.name, imports.length + i));
  const helpers = checked.usesArrays ? arrayHelpers(imports) : [];
  const helperIndex = new Map<HelperName, number>(helpers.map((h, i) => [h.name, imports.length + program.functions.length + i]));

  const types = new TypeTable();
  const importTypes = imports.map((name) => types.index(HOST_IMPORTS[name], 'void'));
  const fnTypes = program.functions.map((fn) =>
    types.index(
      fn.params.map((p) => p.annotation.name),
      fn.returnType?.name ?? 'void',
    ),
  );

  const helperTypes = helpers.map((h) => types.index(h.params, 'int'));

  const out = new ByteWriter().bytes(MAGIC).bytes(VERSION);

  out.byte(SectionId.Type).sized(types.encode());

  const importSection = new ByteWriter().u32(imports.length);
  imports.forEach((name, i) => importSection.name(HOST_MODULE).name(name).byte(EXTERNAL_FUNC).u32(importTypes[i]!));
  out.byte(SectionId.Import).sized(importSection);

  const functionSection = new ByteWriter().u32(fnTypes.length + helpers.length);
  for (const t of [...fnTypes, ...helperTypes]) functionSection.u32(t);
  out.byte(SectionId.Function).sized(functionSection);

  if (checked.usesArrays) {
    // One memory with limits (min 1 page, max MAX_PAGES), and the mutable i32 heap pointer.
    out.byte(SectionId.Memory).sized(new ByteWriter().u32(1).byte(1).u32(1).u32(MAX_PAGES));
    out.byte(SectionId.Global).sized(new ByteWriter().u32(1).byte(ValType.i32).byte(1).byte(Op.i32_const).i32(0).byte(Op.end));
  }

  const exportSection = new ByteWriter().u32(program.functions.length);
  for (const fn of program.functions) exportSection.name(fn.name).byte(EXTERNAL_FUNC).u32(functionIndex.get(fn.name)!);
  out.byte(SectionId.Export).sized(exportSection);

  const codeSection = new ByteWriter().u32(program.functions.length + helpers.length);
  for (const fn of program.functions) codeSection.sized(new FunctionEmitter(fn, functionIndex, importIndex, helperIndex).emit());
  for (const helper of helpers) codeSection.sized(helper.body(importIndex));
  out.byte(SectionId.Code).sized(codeSection);

  out.byte(SectionId.Custom).sized(nameSection(program, imports, helpers));
  return out.toBytes();
}

class TypeTable {
  private readonly keys = new Map<string, number>();
  private readonly entries: { params: readonly ValueType[]; result: ValueType | 'void' }[] = [];

  index(params: readonly ValueType[], result: ValueType | 'void'): number {
    const key = `${params.join(',')}->${result}`;
    let idx = this.keys.get(key);
    if (idx === undefined) {
      idx = this.entries.length;
      this.keys.set(key, idx);
      this.entries.push({ params, result });
    }
    return idx;
  }

  encode(): ByteWriter {
    const w = new ByteWriter().u32(this.entries.length);
    for (const { params, result } of this.entries) {
      w.byte(FUNC_TYPE).u32(params.length);
      for (const p of params) w.byte(valType(p));
      if (result === 'void') w.u32(0);
      else w.u32(1).byte(valType(result));
    }
    return w;
  }
}

function nameSection(program: Program, imports: readonly HostImportName[], helpers: readonly Helper[]): ByteWriter {
  const section = new ByteWriter().name('name');

  const functionNames = new ByteWriter().u32(imports.length + program.functions.length + helpers.length);
  const userNames = new Set(program.functions.map((fn) => fn.name));
  imports.forEach((name, i) => functionNames.u32(i).name(userNames.has(name) ? `${HOST_MODULE}.${name}` : name));
  program.functions.forEach((fn, i) => functionNames.u32(imports.length + i).name(fn.name));
  const helperStart = imports.length + program.functions.length;
  helpers.forEach((h, i) => functionNames.u32(helperStart + i).name(h.name));
  section.byte(1).sized(functionNames);

  const localNames = new ByteWriter().u32(program.functions.length + helpers.length);
  program.functions.forEach((fn, i) => {
    const locals = fn.locals ?? [];
    localNames.u32(imports.length + i).u32(locals.length);
    for (const local of locals) localNames.u32(local.index).name(local.name);
  });
  helpers.forEach((h, i) => {
    localNames.u32(helperStart + i).u32(h.localNames.length);
    h.localNames.forEach((name, k) => localNames.u32(k).name(name));
  });
  section.byte(2).sized(localNames);
  return section;
}

type Frame = 'break' | 'continue' | 'other';

class FunctionEmitter {
  private readonly code = new ByteWriter();
  private readonly frames: Frame[] = [];

  constructor(
    private readonly fn: FnDecl,
    private readonly functionIndex: ReadonlyMap<string, number>,
    private readonly importIndex: ReadonlyMap<string, number>,
    private readonly helperIndex: ReadonlyMap<HelperName, number>,
  ) {}

  emit(): ByteWriter {
    const body = new ByteWriter();
    const locals = (this.fn.locals ?? []).slice(this.fn.params.length);

    // Locals are declared as run-length groups of identical types.
    const groups: { count: number; type: ValueType }[] = [];
    for (const local of locals) {
      const last = groups[groups.length - 1];
      if (last && last.type === local.type) last.count++;
      else groups.push({ count: 1, type: local.type });
    }
    body.u32(groups.length);
    for (const g of groups) body.u32(g.count).byte(valType(g.type));

    this.block(this.fn.body, this.fn.returnType !== null);
    this.code.byte(Op.end);
    return body.bytes(this.code.toBytes());
  }

  // ---------------------------------------------------------------- statements

  // `block`, `stmt` and `expr` return false when control cannot pass the code
  // they emitted. Nothing more is emitted after that point: wasm type-checks
  // unreachable instructions too, and dead Kiwi code need not be well typed.

  private block(block: Block, wantValue: boolean): boolean {
    for (const stmt of block.stmts) {
      if (!this.stmt(stmt)) return false;
    }
    if (block.tail) {
      if (!this.expr(block.tail)) return false;
      if (!wantValue && isValueType(block.tail.type)) this.code.byte(Op.drop);
    }
    return true;
  }

  private stmt(stmt: Stmt): boolean {
    const c = this.code;
    switch (stmt.kind) {
      case 'Let':
        if (!this.expr(stmt.init)) return false;
        c.byte(Op.local_set).u32(stmt.symbol!.index);
        return true;
      case 'Assign': {
        if (stmt.target.kind === 'Index') return this.assignElement(stmt, stmt.target);
        const symbol = stmt.target.symbol!;
        if (stmt.op !== '=') c.byte(Op.local_get).u32(symbol.index);
        if (!this.expr(stmt.value)) return false;
        if (stmt.op !== '=') this.arithmetic(stmt.op.slice(0, 1), symbol.type);
        c.byte(Op.local_set).u32(symbol.index);
        return true;
      }
      case 'ExprStmt':
        if (!this.expr(stmt.expr)) return false;
        if (isValueType(stmt.expr.type)) c.byte(Op.drop);
        return true;
      case 'Return':
        if (stmt.value && !this.expr(stmt.value)) return false;
        c.byte(Op.return);
        return false;
      case 'Break':
        c.byte(Op.br).u32(this.depthOf('break'));
        return false;
      case 'Continue':
        c.byte(Op.br).u32(this.depthOf('continue'));
        return false;
      case 'While':
        return this.loop({
          infinite: stmt.infinite === true,
          test: () => {
            if (stmt.infinite) return true;
            if (!this.expr(stmt.condition)) return false;
            c.byte(Op.i32_eqz).byte(Op.br_if).u32(1);
            return true;
          },
          body: stmt.body,
        });
      case 'For': {
        const i = stmt.symbol!.index;
        const end = stmt.endSymbol!.index;
        if (!this.expr(stmt.start)) return false;
        c.byte(Op.local_set).u32(i);
        if (!this.expr(stmt.end)) return false;
        c.byte(Op.local_set).u32(end);
        return this.loop({
          test: () => {
            c.byte(Op.local_get).u32(i).byte(Op.local_get).u32(end);
            c.byte(stmt.inclusive ? Op.i32_gt_s : Op.i32_ge_s).byte(Op.br_if).u32(1);
            return true;
          },
          body: stmt.body,
          step: () => {
            // Leave before incrementing past the last value: it would wrap at the largest int.
            if (stmt.inclusive) c.byte(Op.local_get).u32(i).byte(Op.local_get).u32(end).byte(Op.i32_eq).byte(Op.br_if).u32(1);
            c.byte(Op.local_get).u32(i).byte(Op.i32_const).i32(1).byte(Op.i32_add).byte(Op.local_set).u32(i);
          },
        });
      }
    }
  }

  /**
   * block $break
   *   loop $top
   *     <exit test: br_if $break>
   *     block $continue
   *       <body>
   *     end
   *     <step>
   *     br $top
   *   end
   * end
   */
  private loop({ test, body, step, infinite = false }: { test: () => boolean; body: Block; step?: () => void; infinite?: boolean }): boolean {
    const c = this.code;
    this.open(Op.block, 'other');
    const exit = this.frames.length - 1;
    this.open(Op.loop, 'other');
    // The frame only becomes a `break` target after the condition, so a `break`
    // inside the condition leaves the enclosing loop, as the checker assumes.
    const testCompletes = test();
    this.frames[exit] = 'break';
    if (testCompletes) {
      this.open(Op.block, 'continue');
      this.block(body, false);
      this.close();
      step?.();
      c.byte(Op.br).u32(0);
    }
    this.close();
    this.close();
    if (testCompletes && !infinite) return true;
    c.byte(Op.unreachable);
    return false;
  }

  private open(op: number, frame: Frame, result?: Type): void {
    this.code.byte(op).byte(isValueType(result) ? valType(result) : BLOCK_VOID);
    this.frames.push(frame);
  }

  private close(): void {
    this.code.byte(Op.end);
    this.frames.pop();
  }

  private depthOf(frame: Frame): number {
    const idx = this.frames.lastIndexOf(frame);
    if (idx < 0) throw new Error(`internal: no enclosing ${frame} frame`);
    return this.frames.length - 1 - idx;
  }

  // ---------------------------------------------------------------- expressions

  private expr(expr: Expr): boolean {
    const c = this.code;
    switch (expr.kind) {
      case 'Int':
        c.byte(Op.i32_const).i32(expr.value);
        return true;
      case 'Float':
        c.byte(Op.f64_const).f64(expr.value);
        return true;
      case 'Bool':
        c.byte(Op.i32_const).i32(expr.value ? 1 : 0);
        return true;
      case 'Ident':
        c.byte(Op.local_get).u32(expr.symbol!.index);
        return true;
      case 'Unary':
        if (expr.op === '-' && expr.type !== 'float') c.byte(Op.i32_const).i32(0);
        if (!this.expr(expr.operand)) return false;
        if (expr.op === '!') c.byte(Op.i32_eqz);
        else c.byte(expr.type === 'float' ? Op.f64_neg : Op.i32_sub);
        return true;
      case 'Binary':
        return this.binary(expr);
      case 'Call':
        for (const arg of expr.args) {
          if (!this.expr(arg)) return false;
        }
        if (expr.callee === 'sqrt') c.byte(Op.f64_sqrt);
        else if (expr.callee === 'len') c.byte(Op.i32_load).u32(2).u32(0);
        else c.byte(Op.call).u32(expr.target ? this.importIndex.get(expr.target)! : this.functionIndex.get(expr.callee)!);
        return true;
      case 'Cast':
        if (!this.expr(expr.arg)) return false;
        if (expr.to === 'float' && expr.arg.type === 'int') c.byte(Op.f64_convert_i32_s);
        if (expr.to === 'int' && expr.arg.type === 'float') c.byte(Op.prefix_fc).u32(FC_I32_TRUNC_SAT_F64_S);
        return true;
      case 'If': {
        const wantValue = isValueType(expr.type);
        if (!this.expr(expr.condition)) return false;
        this.open(Op.if, 'other', expr.type);
        let completes = this.block(expr.then, wantValue);
        if (expr.else) {
          c.byte(Op.else);
          const elseCompletes = this.block(expr.else, wantValue);
          completes ||= elseCompletes;
        } else {
          completes = true;
        }
        this.close();
        if (!completes) c.byte(Op.unreachable);
        return completes;
      }
      case 'Array':
        return this.arrayLiteral(expr);
      case 'Repeat':
        return this.repeat(expr);
      case 'Index':
        if (!this.address(expr)) return false;
        this.load(expr.type as ScalarType);
        return true;
    }
  }

  // ---------------------------------------------------------------- arrays

  private address(expr: IndexExpr): boolean {
    if (!this.expr(expr.array) || !this.expr(expr.index)) return false;
    const size = expr.type === 'float' ? 8 : 4;
    this.code.byte(Op.i32_const).i32(expr.span.line).byte(Op.call).u32(this.helperIndex.get(`array.at${size}`)!);
    return true;
  }

  private load(type: ScalarType, offset = 0): void {
    const [op, align] = type === 'float' ? [Op.f64_load, 3] : [Op.i32_load, 2];
    this.code.byte(op).u32(align).u32(offset);
  }

  private store(type: ScalarType, offset = 0): void {
    const [op, align] = type === 'float' ? [Op.f64_store, 3] : [Op.i32_store, 2];
    this.code.byte(op).u32(align).u32(offset);
  }

  private assignElement(stmt: AssignStmt, target: IndexExpr): boolean {
    const c = this.code;
    if (!this.address(target)) return false;
    const type = target.type as ScalarType;
    if (stmt.op !== '=') {
      const address = stmt.address!.index;
      c.byte(Op.local_tee).u32(address).byte(Op.local_get).u32(address);
      this.load(type);
    }
    if (!this.expr(stmt.value)) return false;
    if (stmt.op !== '=') this.arithmetic(stmt.op.slice(0, 1), type);
    this.store(type);
    return true;
  }

  private allocate(size: number, line: number): void {
    this.code.byte(Op.i32_const).i32(size).byte(Op.i32_const).i32(line).byte(Op.call).u32(this.helperIndex.get('array.alloc')!);
  }

  private arrayLiteral(expr: ArrayExpr): boolean {
    const c = this.code;
    const type = isArrayType(expr.type) ? elementType(expr.type) : 'int';
    const size = type === 'float' ? 8 : 4;
    const pointer = expr.temps!.pointer.index;
    c.byte(Op.i32_const).i32(expr.elements.length);
    this.allocate(size, expr.span.line);
    c.byte(Op.local_set).u32(pointer);
    for (const [i, element] of expr.elements.entries()) {
      c.byte(Op.local_get).u32(pointer);
      if (!this.expr(element)) return false;
      this.store(type, HEADER_BYTES + i * size);
    }
    c.byte(Op.local_get).u32(pointer);
    return true;
  }

  private repeat(expr: RepeatExpr): boolean {
    const c = this.code;
    if (!this.expr(expr.value)) return false;
    // Set by the checker whenever `value` can complete.
    const { pointer, value, length, index } = expr.temps!;
    const type = value.type as ScalarType;
    const size = type === 'float' ? 8 : 4;
    c.byte(Op.local_set).u32(value.index);
    if (!this.expr(expr.length)) return false;
    c.byte(Op.local_tee).u32(length.index);
    this.allocate(size, expr.span.line);
    c.byte(Op.local_set).u32(pointer.index);

    // The local may hold a count from a previous evaluation.
    c.byte(Op.i32_const).i32(0).byte(Op.local_set).u32(index.index);
    c.byte(Op.block).byte(BLOCK_VOID).byte(Op.loop).byte(BLOCK_VOID);
    c.byte(Op.local_get).u32(index.index).byte(Op.local_get).u32(length.index).byte(Op.i32_ge_s).byte(Op.br_if).u32(1);
    c.byte(Op.local_get).u32(pointer.index).byte(Op.local_get).u32(index.index).byte(Op.i32_const).i32(size).byte(Op.i32_mul).byte(Op.i32_add);
    c.byte(Op.local_get).u32(value.index);
    this.store(type, HEADER_BYTES);
    c.byte(Op.local_get).u32(index.index).byte(Op.i32_const).i32(1).byte(Op.i32_add).byte(Op.local_set).u32(index.index);
    c.byte(Op.br).u32(0).byte(Op.end).byte(Op.end);
    c.byte(Op.local_get).u32(pointer.index);
    return true;
  }

  private binary(expr: BinaryExpr): boolean {
    const c = this.code;
    if (!this.expr(expr.left)) return false;
    if (expr.op === '&&' || expr.op === '||') {
      // Short-circuit: the right operand only runs when it can change the result.
      this.open(Op.if, 'other', 'bool');
      if (expr.op === '&&') {
        this.expr(expr.right);
        c.byte(Op.else).byte(Op.i32_const).i32(0);
      } else {
        c.byte(Op.i32_const).i32(1).byte(Op.else);
        this.expr(expr.right);
      }
      this.close();
      return true;
    }

    if (!this.expr(expr.right)) return false;
    const operand: ValueType = isValueType(expr.left.type) ? expr.left.type : isValueType(expr.right.type) ? expr.right.type : 'int';
    const isFloat = operand === 'float';
    const comparisons: Partial<Record<BinaryExpr['op'], number>> = isFloat
      ? { '==': Op.f64_eq, '!=': Op.f64_ne, '<': Op.f64_lt, '<=': Op.f64_le, '>': Op.f64_gt, '>=': Op.f64_ge }
      : { '==': Op.i32_eq, '!=': Op.i32_ne, '<': Op.i32_lt_s, '<=': Op.i32_le_s, '>': Op.i32_gt_s, '>=': Op.i32_ge_s };
    const comparison = comparisons[expr.op];
    if (comparison === undefined) this.arithmetic(expr.op, operand);
    else c.byte(comparison);
    return true;
  }

  private arithmetic(op: string, type: ValueType): void {
    const isFloat = type === 'float';
    const table: Record<string, number> = isFloat
      ? { '+': Op.f64_add, '-': Op.f64_sub, '*': Op.f64_mul, '/': Op.f64_div }
      : { '+': Op.i32_add, '-': Op.i32_sub, '*': Op.i32_mul, '/': Op.i32_div_s, '%': Op.i32_rem_s };
    const opcode = table[op];
    if (opcode === undefined) throw new Error(`internal: no ${type} opcode for \`${op}\``);
    this.code.byte(opcode);
  }
}
