import { useMemo, useState, type ReactNode } from 'react';
import type { Diagnostic, Node, Program, SectionInfo, Token } from '../core/index.ts';

const MAX_TOKENS = 2000;

export function TokensPanel({ tokens, onSelect }: { tokens: readonly Token[]; onSelect(start: number, end: number): void }) {
  const shown = tokens.slice(0, MAX_TOKENS);
  return (
    <div className="font-mono text-[12.5px]">
      <div className="sticky top-0 grid grid-cols-[4.5rem_5rem_1fr] gap-3 border-b border-line bg-surface px-4 py-2 text-[11px] uppercase tracking-wider text-muted">
        <span>pos</span>
        <span>kind</span>
        <span>text</span>
      </div>
      {shown.map((tok, i) => (
        <button
          key={i}
          type="button"
          onClick={() => onSelect(tok.span.start, tok.span.end)}
          className="grid w-full grid-cols-[4.5rem_5rem_1fr] gap-3 px-4 py-[3px] text-left hover:bg-white/[0.03]"
        >
          <span className="text-muted">
            {tok.span.line}:{tok.span.column}
          </span>
          <span className={TOKEN_COLORS[tok.kind]}>{tok.kind}</span>
          <span className="truncate">{tok.kind === 'eof' ? '' : tok.text}</span>
        </button>
      ))}
      {tokens.length > MAX_TOKENS && <p className="px-4 py-2 text-muted">… {tokens.length - MAX_TOKENS} more tokens</p>}
    </div>
  );
}

const TOKEN_COLORS: Record<Token['kind'], string> = {
  keyword: 'text-[#b4a9ff]',
  ident: 'text-fg',
  int: 'text-warn',
  float: 'text-warn',
  char: 'text-warn',
  punct: 'text-muted',
  eof: 'text-muted',
};

// ------------------------------------------------------------------ AST

const HIDDEN_KEYS = new Set(['kind', 'span', 'nameSpan', 'calleeSpan', 'opSpan', 'variableSpan', 'symbol', 'endSymbol', 'locals', 'type', 'address', 'temps', 'infinite']);

const isNode = (v: unknown): v is Node => typeof v === 'object' && v !== null && 'kind' in v;

function describeNode(node: Node): { props: [string, string][]; children: [string, Node][] } {
  const props: [string, string][] = [];
  const children: [string, Node][] = [];
  for (const [key, value] of Object.entries(node)) {
    if (HIDDEN_KEYS.has(key) || value === null || value === undefined) continue;
    if (isNode(value)) children.push([key, value]);
    else if (Array.isArray(value)) {
      value.forEach((item, i) => {
        if (isNode(item)) children.push([`${key}[${i}]`, item]);
        else if (typeof item === 'object' && item && 'name' in item && 'annotation' in item) {
          const p = item as { name: string; annotation: { name: string } };
          props.push([`${key}[${i}]`, `${p.name}: ${p.annotation.name}`]);
        }
      });
    } else if (typeof value === 'object' && 'name' in value) {
      props.push([key, String((value as { name: string }).name)]);
    } else {
      props.push([key, JSON.stringify(value)]);
    }
  }
  return { props, children };
}

function AstNode({ label, node, depth, onSelect }: { label: string; node: Node; depth: number; onSelect(start: number, end: number): void }) {
  const [open, setOpen] = useState(depth < 4);
  const { props, children } = describeNode(node);
  const type = 'type' in node && node.type ? node.type : null;
  const span = 'span' in node ? node.span : null;

  return (
    <div className="leading-6">
      <div className="flex items-baseline gap-2">
        <button
          type="button"
          aria-label={open ? 'Collapse' : 'Expand'}
          onClick={() => setOpen(!open)}
          className={`w-4 shrink-0 text-muted ${children.length ? 'hover:text-fg' : 'invisible'}`}
        >
          {open ? '▾' : '▸'}
        </button>
        <button type="button" className="text-left" onClick={() => span && onSelect(span.start, span.end)}>
          {label && <span className="text-muted">{label}: </span>}
          <span className="font-medium text-accent">{node.kind}</span>
          {props.map(([k, v]) => (
            <span key={k} className="ml-2">
              <span className="text-muted">{k}=</span>
              <span className="text-warn">{v}</span>
            </span>
          ))}
          {type && <span className="ml-2 text-[#7fd4c1]">: {type}</span>}
        </button>
      </div>
      {open && children.length > 0 && (
        <div className="ml-[7px] border-l border-line pl-3">
          {children.map(([key, child]) => (
            <AstNode key={key} label={key} node={child} depth={depth + 1} onSelect={onSelect} />
          ))}
        </div>
      )}
    </div>
  );
}

export function AstPanel({ ast, onSelect }: { ast: Program | null; onSelect(start: number, end: number): void }) {
  if (!ast) return <Empty>Nothing parsed yet.</Empty>;
  return (
    <div className="px-3 py-3 font-mono text-[12.5px]">
      <p className="mb-2 px-1 font-sans text-xs text-muted">Types (after the colon) are filled in by the checker. Click a node to select its source.</p>
      <AstNode label="" node={ast} depth={0} onSelect={onSelect} />
    </div>
  );
}

// ------------------------------------------------------------------ WAT

function WatLine({ line }: { line: string }) {
  const parts = line.split(/(\$[\w.]+|"[^"]*"|\(;\d+;\)|-?\b\d+(?:\.\d+)?\b|\(|\))/g);
  return (
    <div className="whitespace-pre">
      {parts.map((part, i) => {
        if (!part) return null;
        let cls = '';
        if (part.startsWith('$')) cls = 'text-[#8fc3ff]';
        else if (part.startsWith('"')) cls = 'text-ok';
        else if (part.startsWith('(;')) cls = 'text-[#5c5c66]';
        else if (part === '(' || part === ')') cls = 'text-[#5c5c66]';
        else if (/^-?\d/.test(part)) cls = 'text-warn';
        else if (/\b(module|func|type|import|export|param|result|local)\b/.test(part)) cls = 'text-[#b4a9ff]';
        return (
          <span key={i} className={cls}>
            {part}
          </span>
        );
      })}
    </div>
  );
}

export function WatPanel({ wat, size }: { wat: string | null; size: number }) {
  if (!wat) return <Empty>Fix the errors to see the compiled module.</Empty>;
  const lines = wat.split('\n');
  return (
    <div className="px-4 py-3 font-mono text-[12.5px] leading-[1.6]">
      <p className="mb-3 font-sans text-xs text-muted">
        Decoded from the {size}-byte binary by Kiwi&apos;s own disassembler; names come from the module&apos;s <code className="font-mono">name</code> section.
      </p>
      {lines.map((line, i) => (
        <WatLine key={i} line={line} />
      ))}
    </div>
  );
}

// ------------------------------------------------------------------ Binary

const SECTION_COLORS = ['#8b7bff', '#7fd4c1', '#f0b860', '#8fc3ff', '#ff9bd2', '#5fd39a', '#c7c7ce'];

export function BinaryPanel({ bytes, sections }: { bytes: Uint8Array | null; sections: readonly SectionInfo[] }) {
  const colorAt = useMemo(() => {
    const colors = new Array<string>(bytes?.length ?? 0).fill('#6b6b75');
    sections.forEach((s, i) => colors.fill(SECTION_COLORS[i % SECTION_COLORS.length]!, s.offset, s.offset + s.size));
    return colors;
  }, [bytes, sections]);

  if (!bytes) return <Empty>Fix the errors to see the compiled module.</Empty>;
  const all = [{ name: 'header', offset: 0, size: 8, id: -1 }, ...sections];
  const rows: number[] = [];
  for (let offset = 0; offset < bytes.length; offset += 16) rows.push(offset);

  return (
    <div className="px-4 py-3">
      <div className="mb-3 flex h-2.5 overflow-hidden rounded-full bg-line">
        {all.map((s, i) => (
          <div
            key={s.offset}
            title={`${s.name}: ${s.size} bytes`}
            style={{ width: `${(s.size / bytes.length) * 100}%`, background: i === 0 ? '#6b6b75' : SECTION_COLORS[(i - 1) % SECTION_COLORS.length] }}
          />
        ))}
      </div>
      <table className="mb-4 w-full text-left text-[12.5px]">
        <thead className="text-[11px] uppercase tracking-wider text-muted">
          <tr>
            <th className="py-1 font-medium">section</th>
            <th className="py-1 font-medium">offset</th>
            <th className="py-1 text-right font-medium">bytes</th>
          </tr>
        </thead>
        <tbody className="font-mono">
          {all.map((s, i) => (
            <tr key={s.offset} className="border-t border-line">
              <td className="py-1">
                <span
                  className="mr-2 inline-block size-2 rounded-full"
                  style={{ background: i === 0 ? '#6b6b75' : SECTION_COLORS[(i - 1) % SECTION_COLORS.length] }}
                />
                {s.name}
              </td>
              <td className="py-1 text-muted">0x{s.offset.toString(16).padStart(4, '0')}</td>
              <td className="py-1 text-right">{s.size}</td>
            </tr>
          ))}
          <tr className="border-t border-line font-semibold">
            <td className="py-1 font-sans">total</td>
            <td />
            <td className="py-1 text-right">{bytes.length}</td>
          </tr>
        </tbody>
      </table>
      <div className="overflow-x-auto font-mono text-[12px] leading-[1.7]">
        {rows.map((offset) => (
          <div key={offset} className="flex gap-4 whitespace-pre">
            <span className="text-[#5c5c66]">{offset.toString(16).padStart(6, '0')}</span>
            <span>
              {Array.from(bytes.subarray(offset, offset + 16)).map((b, i) => (
                <span key={i} style={{ color: colorAt[offset + i] }}>
                  {b.toString(16).padStart(2, '0')}
                  {i === 7 ? '  ' : ' '}
                </span>
              ))}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ Problems

export function Problems({ diagnostics, onSelect }: { diagnostics: readonly Diagnostic[]; onSelect(start: number, end: number): void }) {
  return (
    <ul className="divide-y divide-line">
      {diagnostics.map((d, i) => (
        <li key={i}>
          <button type="button" onClick={() => onSelect(d.span.start, d.span.end)} className="w-full px-4 py-2.5 text-left hover:bg-white/[0.03]">
            <div className="flex items-baseline gap-3 text-[13px]">
              <span className="shrink-0 font-mono text-xs text-muted">
                {d.span.line}:{d.span.column}
              </span>
              <span className="text-danger">{d.message}</span>
            </div>
            {d.hint && <div className="mt-0.5 pl-[3.25rem] text-xs text-muted">hint: {d.hint}</div>}
          </button>
        </li>
      ))}
    </ul>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="flex h-full min-h-40 items-center justify-center px-6 text-center text-sm text-muted">{children}</div>;
}
