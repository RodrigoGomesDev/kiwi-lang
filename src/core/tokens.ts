import type { Span } from './diagnostics.ts';

export const KEYWORDS = [
  'fn',
  'let',
  'var',
  'if',
  'else',
  'while',
  'for',
  'in',
  'return',
  'break',
  'continue',
  'true',
  'false',
  'int',
  'float',
  'bool',
] as const;

export type Keyword = (typeof KEYWORDS)[number];

export const PUNCTUATORS = [
  // Longest first so the lexer can match greedily.
  '..=',
  '->',
  '..',
  '==',
  '!=',
  '<=',
  '>=',
  '&&',
  '||',
  '+=',
  '-=',
  '*=',
  '/=',
  '%=',
  '(',
  ')',
  '{',
  '}',
  '[',
  ']',
  ',',
  ';',
  ':',
  '+',
  '-',
  '*',
  '/',
  '%',
  '=',
  '<',
  '>',
  '!',
] as const;

export type Punctuator = (typeof PUNCTUATORS)[number];

export type TokenKind = 'int' | 'float' | 'char' | 'ident' | 'keyword' | 'punct' | 'eof';

export interface Token {
  kind: TokenKind;
  /** Exact source text. For `char` tokens this includes the quotes. */
  text: string;
  /** Numeric value for `int`, `float` and `char` literals. */
  value?: number;
  span: Span;
}
