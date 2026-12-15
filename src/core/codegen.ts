import type { BinaryExpr, Block, Expr, FnDecl, Program, Stmt } from './ast.ts';
import { HOST_IMPORTS, HOST_MODULE, type HostImportName } from './builtins.ts';
import type { CheckResult } from './checker.ts';
import { isValueType, type Type, type ValueType } from './types.ts';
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
 * Layout: header, then type, import, function, export and code sections,
 * followed by a `name` custom section so tools (and our own disassembler)
 * can show source-level function and local names.
 */
export function generate(program: Program, checked: CheckResult): Uint8Array {
  const imports = checked.imports;
  const functionIndex = new Map<string, number>();
  imports.forEach((name, i) => functionIndex.set(name, i));
  program.functions.forEach((fn, i) => functionIndex.set(fn.name, imports.length + i));

  const types = new TypeTable();
  const importTypes = imports.map((name) => types.index(HOST_IMPORTS[name], 'void'));
  const fnTypes = program.functions.map((fn) =>
    types.index(
      fn.params.map((p) => p.annotation.name),
      fn.returnType?.name ?? 'void',
    ),
  );

  const out = new ByteWriter().bytes(MAGIC).bytes(VERSION);

  out.byte(SectionId.Type).sized(types.encode());

  const importSection = new ByteWriter().u32(imports.length);
  imports.forEach((name, i) => importSection.name(HOST_MODULE).name(name).byte(EXTERNAL_FUNC).u32(importTypes[i]!));
  out.byte(SectionId.Import).sized(importSection);

  const functionSection = new ByteWriter().u32(fnTypes.length);
  for (const t of fnTypes) functionSection.u32(t);
  out.byte(SectionId.Function).sized(functionSection);

  const exportSection = new ByteWriter().u32(program.functions.length);
  for (const fn of program.functions) exportSection.name(fn.name).byte(EXTERNAL_FUNC).u32(functionIndex.get(fn.name)!);
  out.byte(SectionId.Export).sized(exportSection);

  const codeSection = new ByteWriter().u32(program.functions.length);
  for (const fn of program.functions) codeSection.sized(new FunctionEmitter(fn, functionIndex).emit());
  out.byte(SectionId.Code).sized(codeSection);

  out.byte(SectionId.Custom).sized(nameSection(program, imports));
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

function nameSection(program: Program, imports: readonly HostImportName[]): ByteWriter {
  const section = new ByteWriter().name('name');

  const functionNames = new ByteWriter().u32(imports.length + program.functions.length);
  imports.forEach((name, i) => functionNames.u32(i).name(name));
  program.functions.forEach((fn, i) => functionNames.u32(imports.length + i).name(fn.name));
  section.byte(1).sized(functionNames);

  const localNames = new ByteWriter().u32(program.functions.length);
  program.functions.forEach((fn, i) => {
    const locals = fn.locals ?? [];
    localNames.u32(imports.length + i).u32(locals.length);
    for (const local of locals) localNames.u32(local.index).name(local.name);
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

  private block(block: Block, wantValue: boolean): void {
    for (const stmt of block.stmts) this.stmt(stmt);
    if (block.tail) {
      this.expr(block.tail);
      if (!wantValue && isValueType(block.tail.type)) this.code.byte(Op.drop);
    }
  }

  private stmt(stmt: Stmt): void {
    const c = this.code;
    switch (stmt.kind) {
      case 'Let':
        this.expr(stmt.init);
        c.byte(Op.local_set).u32(stmt.symbol!.index);
        return;
      case 'Assign': {
        const symbol = stmt.target.symbol!;
        if (stmt.op === '=') {
          this.expr(stmt.value);
        } else {
          c.byte(Op.local_get).u32(symbol.index);
          this.expr(stmt.value);
          this.arithmetic(stmt.op.slice(0, 1), symbol.type);
        }
        c.byte(Op.local_set).u32(symbol.index);
        return;
      }
      case 'ExprStmt':
        this.expr(stmt.expr);
        if (isValueType(stmt.expr.type)) c.byte(Op.drop);
        return;
      case 'Return':
        if (stmt.value) this.expr(stmt.value);
        c.byte(Op.return);
        return;
      case 'Break':
        c.byte(Op.br).u32(this.depthOf('break'));
        return;
      case 'Continue':
        c.byte(Op.br).u32(this.depthOf('continue'));
        return;
      case 'While':
        this.loop(() => {
          this.expr(stmt.condition);
          c.byte(Op.i32_eqz).byte(Op.br_if).u32(1);
        }, stmt.body);
        return;
      case 'For': {
        const i = stmt.symbol!.index;
        const end = stmt.endSymbol!.index;
        this.expr(stmt.start);
        c.byte(Op.local_set).u32(i);
        this.expr(stmt.end);
        c.byte(Op.local_set).u32(end);
        this.loop(
          () => {
            c.byte(Op.local_get).u32(i).byte(Op.local_get).u32(end);
            c.byte(stmt.inclusive ? Op.i32_gt_s : Op.i32_ge_s).byte(Op.br_if).u32(1);
          },
          stmt.body,
          () => {
            c.byte(Op.local_get).u32(i).byte(Op.i32_const).i32(1).byte(Op.i32_add).byte(Op.local_set).u32(i);
          },
        );
        return;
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
  private loop(exitTest: () => void, body: Block, step?: () => void): void {
    const c = this.code;
    this.open(Op.block, 'break');
    this.open(Op.loop, 'other');
    exitTest();
    this.open(Op.block, 'continue');
    this.block(body, false);
    this.close();
    step?.();
    c.byte(Op.br).u32(0);
    this.close();
    this.close();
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

  private expr(expr: Expr): void {
    this.exprInner(expr);
    // Makes the operand stack polymorphic so the surrounding code validates.
    if (expr.type === 'never') this.code.byte(Op.unreachable);
  }

  private exprInner(expr: Expr): void {
    const c = this.code;
    switch (expr.kind) {
      case 'Int':
        c.byte(Op.i32_const).i32(expr.value);
        return;
      case 'Float':
        c.byte(Op.f64_const).f64(expr.value);
        return;
      case 'Bool':
        c.byte(Op.i32_const).i32(expr.value ? 1 : 0);
        return;
      case 'Ident':
        c.byte(Op.local_get).u32(expr.symbol!.index);
        return;
      case 'Unary':
        if (expr.op === '!') {
          this.expr(expr.operand);
          c.byte(Op.i32_eqz);
        } else if (expr.type === 'float') {
          this.expr(expr.operand);
          c.byte(Op.f64_neg);
        } else {
          c.byte(Op.i32_const).i32(0);
          this.expr(expr.operand);
          c.byte(Op.i32_sub);
        }
        return;
      case 'Binary':
        this.binary(expr);
        return;
      case 'Call':
        for (const arg of expr.args) this.expr(arg);
        if (expr.callee === 'sqrt') {
          c.byte(Op.f64_sqrt);
          return;
        }
        c.byte(Op.call).u32(this.functionIndex.get(expr.target ?? expr.callee)!);
        return;
      case 'Cast':
        this.expr(expr.arg);
        if (expr.to === 'float' && expr.arg.type === 'int') c.byte(Op.f64_convert_i32_s);
        if (expr.to === 'int' && expr.arg.type === 'float') c.byte(Op.prefix_fc).u32(FC_I32_TRUNC_SAT_F64_S);
        return;
      case 'If': {
        const wantValue = isValueType(expr.type);
        this.expr(expr.condition);
        this.open(Op.if, 'other', expr.type);
        this.block(expr.then, wantValue);
        if (expr.else) {
          c.byte(Op.else);
          this.block(expr.else, wantValue);
        }
        this.close();
        return;
      }
    }
  }

  private binary(expr: BinaryExpr): void {
    const c = this.code;
    if (expr.op === '&&' || expr.op === '||') {
      // Short-circuit: the right operand only runs when it can change the result.
      this.expr(expr.left);
      this.open(Op.if, 'other', 'bool');
      if (expr.op === '&&') {
        this.expr(expr.right);
        c.byte(Op.else).byte(Op.i32_const).i32(0);
      } else {
        c.byte(Op.i32_const).i32(1).byte(Op.else);
        this.expr(expr.right);
      }
      this.close();
      return;
    }

    this.expr(expr.left);
    this.expr(expr.right);
    const operand: ValueType = isValueType(expr.left.type) ? expr.left.type : isValueType(expr.right.type) ? expr.right.type : 'int';
    const isFloat = operand === 'float';
    switch (expr.op) {
      case '==':
        c.byte(isFloat ? Op.f64_eq : Op.i32_eq);
        return;
      case '!=':
        c.byte(isFloat ? Op.f64_ne : Op.i32_ne);
        return;
      case '<':
        c.byte(isFloat ? Op.f64_lt : Op.i32_lt_s);
        return;
      case '<=':
        c.byte(isFloat ? Op.f64_le : Op.i32_le_s);
        return;
      case '>':
        c.byte(isFloat ? Op.f64_gt : Op.i32_gt_s);
        return;
      case '>=':
        c.byte(isFloat ? Op.f64_ge : Op.i32_ge_s);
        return;
      default:
        this.arithmetic(expr.op, operand);
    }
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
