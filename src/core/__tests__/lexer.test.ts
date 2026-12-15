import { describe, expect, it } from 'vitest';
import { lex } from '../lexer.ts';

const kinds = (src: string) => lex(src).tokens.map((t) => `${t.kind}:${t.text}`);

describe('lexer', () => {
  it('tokenizes keywords, identifiers and punctuation', () => {
    expect(kinds('fn add(a: int) -> int { a }')).toEqual([
      'keyword:fn', 'ident:add', 'punct:(', 'ident:a', 'punct::', 'keyword:int', 'punct:)',
      'punct:->', 'keyword:int', 'punct:{', 'ident:a', 'punct:}', 'eof:',
    ]);
  });

  it('matches multi-character operators greedily', () => {
    expect(kinds('a<=b==c&&d||!e+=1..=2..3').filter((k) => k.startsWith('punct'))).toEqual([
      'punct:<=', 'punct:==', 'punct:&&', 'punct:||', 'punct:!', 'punct:+=', 'punct:..=', 'punct:..',
    ]);
  });

  it('distinguishes int and float literals', () => {
    const { tokens } = lex('42 3.14 1e3 2.5e-2 1_000');
    expect(tokens.slice(0, 5).map((t) => [t.kind, t.value])).toEqual([
      ['int', 42], ['float', 3.14], ['float', 1000], ['float', 0.025], ['int', 1000],
    ]);
  });

  it('lexes `0..10` as a range, not a float', () => {
    expect(kinds('0..10')).toEqual(['int:0', 'punct:..', 'int:10', 'eof:']);
  });

  it('turns character literals into their code points', () => {
    const { tokens, diagnostics } = lex(`'a' '\\n' '\\'' '@'`);
    expect(diagnostics).toEqual([]);
    expect(tokens.slice(0, 4).map((t) => t.value)).toEqual([97, 10, 39, 64]);
  });

  it('skips line and block comments', () => {
    expect(kinds('a // comment\n/* multi\nline */ b')).toEqual(['ident:a', 'ident:b', 'eof:']);
  });

  it('tracks line and column positions', () => {
    const { tokens } = lex('fn\n  main');
    expect(tokens[1]!.span).toMatchObject({ line: 2, column: 3, start: 5, end: 9 });
  });

  it('keeps line numbers correct after multi-line comments', () => {
    const { tokens } = lex('/*\n\n*/ x');
    expect(tokens[0]!.span.line).toBe(3);
  });

  it('reports unexpected characters and keeps going', () => {
    const { tokens, diagnostics } = lex('a $ b # c');
    expect(diagnostics.map((d) => d.message)).toEqual(['unexpected character `$`', 'unexpected character `#`']);
    expect(tokens.filter((t) => t.kind === 'ident')).toHaveLength(3);
  });

  it('explains that strings are not supported', () => {
    const { diagnostics } = lex('"hi"');
    expect(diagnostics[0]!.hint).toMatch(/no string type/);
  });

  it('reports unterminated block comments', () => {
    expect(lex('/* never closed').diagnostics[0]!.message).toBe('unterminated block comment');
  });

  it('rejects malformed character literals', () => {
    expect(lex("'ab'").diagnostics[0]!.message).toBe('invalid character literal');
    expect(lex("'\\q'").diagnostics[0]!.message).toMatch(/unknown escape/);
  });

  it('rejects integer literals that overflow 32 bits', () => {
    expect(lex('99999999999').diagnostics[0]!.message).toMatch(/does not fit in 32 bits/);
  });

  it('rejects identifiers glued to numbers', () => {
    expect(lex('12abc').diagnostics[0]!.message).toBe('invalid number literal `12abc`');
  });
});
