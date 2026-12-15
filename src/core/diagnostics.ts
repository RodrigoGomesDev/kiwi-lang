/** A half-open range `[start, end)` into the source, plus the 1-based position of `start`. */
export interface Span {
  start: number;
  end: number;
  line: number;
  column: number;
}

export type Phase = 'lexer' | 'parser' | 'checker';

export interface Diagnostic {
  phase: Phase;
  message: string;
  span: Span;
  hint?: string;
}

export function spanFrom(a: Span, b: Span): Span {
  return { start: a.start, end: b.end, line: a.line, column: a.column };
}

export class CompileError extends Error {
  constructor(readonly diagnostics: Diagnostic[]) {
    super(diagnostics.map((d) => d.message).join('\n'));
    this.name = 'CompileError';
  }
}

/**
 * Renders a diagnostic the way terminal compilers do:
 *
 *   error: unknown variable `cout`
 *    --> 3:9
 *     |
 *   3 |   print(cout);
 *     |         ^^^^
 *     = hint: did you mean `count`?
 */
export function formatDiagnostic(source: string, d: Diagnostic): string {
  const lines = source.split('\n');
  const lineText = (lines[d.span.line - 1] ?? '').replace(/\t/g, ' ');
  const gutter = String(d.span.line).length;
  const pad = ' '.repeat(gutter);
  const lineEnd = lineText.length + 1;
  const caretStart = d.span.column - 1;
  const width = Math.max(1, Math.min(d.span.end - d.span.start, lineEnd - caretStart));
  const out = [
    `error: ${d.message}`,
    `${pad}--> ${d.span.line}:${d.span.column}`,
    `${pad} |`,
    `${d.span.line} | ${lineText}`,
    `${pad} | ${' '.repeat(caretStart)}${'^'.repeat(width)}`,
  ];
  if (d.hint) out.push(`${pad} = hint: ${d.hint}`);
  return out.join('\n');
}

/** Edit distance counting adjacent transpositions as one edit, so `cuont` is one step from `count`. */
export function editDistance(a: string, b: string): number {
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) =>
    Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)),
  );
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let best = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        best = Math.min(best, d[i - 2]![j - 2]! + 1);
      }
      d[i]![j] = best;
    }
  }
  return d[a.length]![b.length]!;
}

export function closestName(name: string, candidates: Iterable<string>): string | undefined {
  let best: string | undefined;
  let bestDistance = Math.max(1, Math.floor(name.length / 3));
  for (const c of candidates) {
    const d = editDistance(name, c);
    if (c !== name && (d < bestDistance || (best === undefined && d === bestDistance))) {
      best = c;
      bestDistance = d;
    }
  }
  return best;
}
