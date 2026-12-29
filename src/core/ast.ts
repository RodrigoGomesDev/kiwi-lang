import type { Span } from './diagnostics.ts';
import type { Type, ValueType } from './types.ts';

/**
 * AST nodes are plain objects tagged by `kind`. The checker annotates them in
 * place (`type` on expressions, `symbol` on identifiers, `locals` on functions)
 * so codegen can walk a single tree.
 */

export interface Program {
  kind: 'Program';
  functions: FnDecl[];
  span: Span;
}

export interface TypeAnnotation {
  name: ValueType;
  span: Span;
}

export interface Param {
  name: string;
  annotation: TypeAnnotation;
  span: Span;
  symbol?: LocalSymbol;
}

export interface FnDecl {
  kind: 'Fn';
  name: string;
  nameSpan: Span;
  params: Param[];
  returnType: TypeAnnotation | null;
  body: Block;
  span: Span;
  /** Every local slot the function needs, parameters first. Filled by the checker. */
  locals?: LocalSymbol[];
}

export interface LocalSymbol {
  name: string;
  type: ValueType;
  mutable: boolean;
  /** Index into the wasm function's locals. */
  index: number;
}

export interface Block {
  kind: 'Block';
  stmts: Stmt[];
  /** Trailing expression without `;`; it becomes the block's value. */
  tail: Expr | null;
  span: Span;
  type?: Type;
}

export type Stmt = LetStmt | AssignStmt | ExprStmt | ReturnStmt | BreakStmt | ContinueStmt | WhileStmt | ForStmt;

export interface LetStmt {
  kind: 'Let';
  mutable: boolean;
  name: string;
  nameSpan: Span;
  annotation: TypeAnnotation | null;
  init: Expr;
  span: Span;
  symbol?: LocalSymbol;
}

export type AssignOp = '=' | '+=' | '-=' | '*=' | '/=' | '%=';

export interface AssignStmt {
  kind: 'Assign';
  target: Identifier | IndexExpr;
  op: AssignOp;
  value: Expr;
  span: Span;
  /** Hidden local holding the element address of a compound assignment. */
  address?: LocalSymbol;
}

export interface ExprStmt {
  kind: 'ExprStmt';
  expr: Expr;
  span: Span;
}

export interface ReturnStmt {
  kind: 'Return';
  value: Expr | null;
  span: Span;
}

export interface BreakStmt {
  kind: 'Break';
  span: Span;
}

export interface ContinueStmt {
  kind: 'Continue';
  span: Span;
}

export interface WhileStmt {
  kind: 'While';
  condition: Expr;
  body: Block;
  span: Span;
  /** `while true` with no `break`: set by the checker, control never gets past it. */
  infinite?: boolean;
}

export interface ForStmt {
  kind: 'For';
  variable: string;
  variableSpan: Span;
  start: Expr;
  end: Expr;
  inclusive: boolean;
  body: Block;
  span: Span;
  symbol?: LocalSymbol;
  /** Hidden local caching the upper bound, so it is evaluated once. */
  endSymbol?: LocalSymbol;
}

export type Expr = IntLiteral | FloatLiteral | BoolLiteral | Identifier | UnaryExpr | BinaryExpr | CallExpr | CastExpr | IfExpr | ArrayExpr | RepeatExpr | IndexExpr;

interface ExprBase {
  span: Span;
  type?: Type;
}

export interface IntLiteral extends ExprBase {
  kind: 'Int';
  value: number;
}

export interface FloatLiteral extends ExprBase {
  kind: 'Float';
  value: number;
}

export interface BoolLiteral extends ExprBase {
  kind: 'Bool';
  value: boolean;
}

export interface Identifier extends ExprBase {
  kind: 'Ident';
  name: string;
  symbol?: LocalSymbol;
}

export type UnaryOp = '-' | '!';

export interface UnaryExpr extends ExprBase {
  kind: 'Unary';
  op: UnaryOp;
  operand: Expr;
}

export type BinaryOp = '+' | '-' | '*' | '/' | '%' | '==' | '!=' | '<' | '<=' | '>' | '>=' | '&&' | '||';

export interface BinaryExpr extends ExprBase {
  kind: 'Binary';
  op: BinaryOp;
  left: Expr;
  right: Expr;
  opSpan: Span;
}

export interface CallExpr extends ExprBase {
  kind: 'Call';
  callee: string;
  calleeSpan: Span;
  args: Expr[];
  /** Resolved overload for built-ins such as `print`, e.g. `print_int`. */
  target?: string;
}

export interface CastExpr extends ExprBase {
  kind: 'Cast';
  to: 'int' | 'float';
  arg: Expr;
}

export interface IfExpr extends ExprBase {
  kind: 'If';
  condition: Expr;
  then: Block;
  /** `else if` chains are desugared into a block whose tail is another `IfExpr`. */
  else: Block | null;
}

export interface ArrayExpr extends ExprBase {
  kind: 'Array';
  elements: Expr[];
  /** Hidden locals used while the array is being filled. */
  temps?: { pointer: LocalSymbol };
}

/** `[value; length]` */
export interface RepeatExpr extends ExprBase {
  kind: 'Repeat';
  value: Expr;
  length: Expr;
  temps?: { pointer: LocalSymbol; value: LocalSymbol; length: LocalSymbol; index: LocalSymbol };
}

export interface IndexExpr extends ExprBase {
  kind: 'Index';
  array: Expr;
  index: Expr;
}

export type Node = Program | FnDecl | Block | Stmt | Expr;
