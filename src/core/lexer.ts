import type { Diagnostic, Span } from './diagnostics.ts';
import { KEYWORDS, PUNCTUATORS, type Token } from './tokens.ts';

const keywordSet: ReadonlySet<string> = new Set(KEYWORDS);

const ESCAPES: Record<string, number> = {
  n: 10,
  t: 9,
  r: 13,
  '0': 0,
  '\\': 92,
  "'": 39,
};

export interface LexResult {
  tokens: Token[];
  diagnostics: Diagnostic[];
}

const isDigit = (c: string) => c >= '0' && c <= '9';
const isIdentStart = (c: string) => (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c === '_';
const isIdentPart = (c: string) => isIdentStart(c) || isDigit(c);

export function lex(source: string): LexResult {
  const tokens: Token[] = [];
  const diagnostics: Diagnostic[] = [];
  let pos = 0;
  let line = 1;
  let lineStart = 0;

  const peek = (offset = 0) => source[pos + offset] ?? '';
  const spanAt = (start: number, startLine: number, startCol: number): Span => ({
    start,
    end: pos,
    line: startLine,
    column: startCol,
  });
  const error = (message: string, span: Span, hint?: string) =>
    diagnostics.push({ phase: 'lexer', message, span, ...(hint ? { hint } : {}) });

  while (pos < source.length) {
    const c = peek();

    if (c === '\n') {
      pos++;
      line++;
      lineStart = pos;
      continue;
    }
    if (c === ' ' || c === '\t' || c === '\r') {
      pos++;
      continue;
    }

    const start = pos;
    const startLine = line;
    const startCol = pos - lineStart + 1;

    if (c === '/' && peek(1) === '/') {
      while (pos < source.length && peek() !== '\n') pos++;
      continue;
    }
    if (c === '/' && peek(1) === '*') {
      pos += 2;
      let closed = false;
      while (pos < source.length) {
        if (peek() === '*' && peek(1) === '/') {
          pos += 2;
          closed = true;
          break;
        }
        if (peek() === '\n') {
          line++;
          lineStart = pos + 1;
        }
        pos++;
      }
      if (!closed) {
        error('unterminated block comment', { start, end: start + 2, line: startLine, column: startCol });
      }
      continue;
    }

    if (isDigit(c)) {
      while (isDigit(peek()) || peek() === '_') pos++;
      let isFloat = false;
      // `1..5` is a range, not the float `1.` followed by `.5`.
      if (peek() === '.' && isDigit(peek(1))) {
        isFloat = true;
        pos++;
        while (isDigit(peek()) || peek() === '_') pos++;
      }
      if ((peek() === 'e' || peek() === 'E') && (isDigit(peek(1)) || ((peek(1) === '+' || peek(1) === '-') && isDigit(peek(2))))) {
        isFloat = true;
        pos += 2;
        while (isDigit(peek())) pos++;
      }
      const text = source.slice(start, pos);
      const span = spanAt(start, startLine, startCol);
      const value = Number(text.replace(/_/g, ''));
      if (isIdentStart(peek())) {
        while (isIdentPart(peek())) pos++;
        error(`invalid number literal \`${source.slice(start, pos)}\``, spanAt(start, startLine, startCol));
        continue;
      }
      if (isFloat) {
        if (!Number.isFinite(value)) error(`float literal \`${text}\` is out of range`, span);
        tokens.push({ kind: 'float', text, value, span });
      } else {
        if (value > 2147483648) {
          error(`integer literal \`${text}\` does not fit in 32 bits`, span, 'int is a signed 32-bit integer');
        }
        tokens.push({ kind: 'int', text, value: value | 0, span });
      }
      continue;
    }

    if (isIdentStart(c)) {
      while (isIdentPart(peek())) pos++;
      const text = source.slice(start, pos);
      tokens.push({ kind: keywordSet.has(text) ? 'keyword' : 'ident', text, span: spanAt(start, startLine, startCol) });
      continue;
    }

    if (c === "'") {
      pos++;
      let value: number | undefined;
      if (peek() === '\\') {
        const esc = peek(1);
        pos += 2;
        value = ESCAPES[esc];
        if (value === undefined) {
          error(`unknown escape sequence \`\\${esc}\``, spanAt(start, startLine, startCol), "supported escapes: \\n \\t \\r \\0 \\\\ \\'");
          value = 0;
        }
      } else if (peek() !== "'" && peek() !== '\n' && peek() !== '') {
        value = source.codePointAt(pos)!;
        pos += value > 0xffff ? 2 : 1;
      }
      if (peek() !== "'" || value === undefined) {
        while (pos < source.length && peek() !== "'" && peek() !== '\n') pos++;
        if (peek() === "'") pos++;
        error('invalid character literal', spanAt(start, startLine, startCol), "a character literal holds exactly one character, e.g. 'a'");
        continue;
      }
      pos++;
      tokens.push({ kind: 'char', text: source.slice(start, pos), value, span: spanAt(start, startLine, startCol) });
      continue;
    }

    const punct = PUNCTUATORS.find((p) => source.startsWith(p, pos));
    if (punct) {
      pos += punct.length;
      tokens.push({ kind: 'punct', text: punct, span: spanAt(start, startLine, startCol) });
      continue;
    }

    const found = String.fromCodePoint(source.codePointAt(pos)!);
    pos += found.length;
    const hint = c === '"' ? 'Kiwi has no string type; use putc with character literals' : undefined;
    error(`unexpected character \`${found}\``, spanAt(start, startLine, startCol), hint);
  }

  tokens.push({ kind: 'eof', text: '', span: { start: pos, end: pos, line, column: pos - lineStart + 1 } });
  return { tokens, diagnostics };
}
