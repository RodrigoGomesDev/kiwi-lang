import { HighlightStyle, StreamLanguage, syntaxHighlighting } from '@codemirror/language';
import { EditorView } from '@codemirror/view';
import { tags as t } from '@lezer/highlight';

const KEYWORDS = new Set(['fn', 'let', 'var', 'if', 'else', 'while', 'for', 'in', 'return', 'break', 'continue']);
const TYPES = new Set(['int', 'float', 'bool']);
const ATOMS = new Set(['true', 'false']);
const BUILTINS = new Set(['print', 'putc', 'sqrt', 'len']);

interface State {
  inComment: boolean;
  afterFn: boolean;
}

/** A small stream tokenizer: enough for highlighting, independent of the real lexer. */
export const kiwiLanguage = StreamLanguage.define<State>({
  name: 'kiwi',
  startState: () => ({ inComment: false, afterFn: false }),
  token(stream, state) {
    if (state.inComment) {
      if (stream.skipTo('*/')) {
        stream.next();
        stream.next();
        state.inComment = false;
      } else {
        stream.skipToEnd();
      }
      return 'blockComment';
    }
    if (stream.eatSpace()) return null;
    if (stream.match('//')) {
      stream.skipToEnd();
      return 'lineComment';
    }
    if (stream.match('/*')) {
      state.inComment = true;
      return 'blockComment';
    }
    if (stream.match(/^'(\\.|[^'\\])'/)) return 'character';
    if (stream.match(/^\d[\d_]*(\.\d+)?([eE][+-]?\d+)?/)) return 'number';
    if (stream.match(/^[A-Za-z_]\w*/)) {
      const word = stream.current();
      if (state.afterFn) {
        state.afterFn = false;
        return 'definition';
      }
      if (word === 'fn') {
        state.afterFn = true;
        return 'keyword';
      }
      if (KEYWORDS.has(word)) return 'keyword';
      if (TYPES.has(word)) return 'typeName';
      if (ATOMS.has(word)) return 'atom';
      if (BUILTINS.has(word)) return 'standard';
      if (stream.match(/^\s*\(/, false)) return 'function';
      return 'variableName';
    }
    if (stream.match(/^(->|\.\.=?|[=!<>]=|&&|\|\||[-+*/%]=?|[=<>!])/)) return 'operator';
    stream.next();
    return 'punctuation';
  },
  languageData: { commentTokens: { line: '//', block: { open: '/*', close: '*/' } } },
  tokenTable: {
    definition: t.definition(t.function(t.variableName)),
    function: t.function(t.variableName),
    standard: t.standard(t.function(t.variableName)),
  },
});

const highlight = HighlightStyle.define([
  { tag: t.keyword, color: '#b4a9ff' },
  { tag: t.typeName, color: '#7fd4c1' },
  { tag: [t.number, t.atom, t.character], color: '#f0b860' },
  { tag: [t.lineComment, t.blockComment], color: '#6b6b75', fontStyle: 'italic' },
  { tag: t.definition(t.function(t.variableName)), color: '#ececef', fontWeight: '600' },
  { tag: t.function(t.variableName), color: '#8fc3ff' },
  { tag: t.standard(t.function(t.variableName)), color: '#ff9bd2' },
  { tag: t.operator, color: '#c7c7ce' },
  { tag: t.punctuation, color: '#9a9aa3' },
  { tag: t.variableName, color: '#ececef' },
]);

export const kiwiTheme = [
  EditorView.theme(
    {
      '&': { backgroundColor: 'transparent', color: '#ececef', fontSize: '13.5px' },
      '.cm-content': { fontFamily: 'var(--font-mono)', caretColor: '#8b7bff', padding: '12px 0' },
      '.cm-scroller': { fontFamily: 'var(--font-mono)', lineHeight: '1.65' },
      '.cm-gutters': { backgroundColor: 'transparent', color: '#4c4c56', border: 'none', paddingLeft: '6px' },
      '.cm-activeLineGutter': { backgroundColor: 'transparent', color: '#9a9aa3' },
      '.cm-activeLine': { backgroundColor: 'rgba(255,255,255,0.025)' },
      '.cm-cursor, .cm-dropCursor': { borderLeftColor: '#8b7bff', borderLeftWidth: '2px' },
      '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection': {
        backgroundColor: 'rgba(139,123,255,0.28) !important',
      },
      '.cm-matchingBracket': { backgroundColor: 'rgba(139,123,255,0.18)', outline: 'none' },
      '.cm-tooltip': { backgroundColor: '#1a1a20', border: '1px solid #26262c', borderRadius: '10px', color: '#ececef' },
      '.cm-diagnostic': { fontFamily: 'var(--font-sans)', fontSize: '12.5px', padding: '6px 10px' },
      '.cm-diagnostic-error': { borderLeft: '3px solid #ff6b81' },
      '.cm-lintRange-error': {
        backgroundImage: 'none',
        textDecoration: 'underline wavy #ff6b81',
        textDecorationThickness: '1px',
        textUnderlineOffset: '3px',
      },
      '.cm-lint-marker-error': { content: 'none' },
    },
    { dark: true },
  ),
  syntaxHighlighting(highlight),
];
