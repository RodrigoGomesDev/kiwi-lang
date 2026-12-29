import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { compile, disassemble, EXAMPLES, listSections } from '../core/index.ts';
import { Editor, type EditorHandle } from './Editor.tsx';
import { AstPanel, BinaryPanel, Empty, Problems, TokensPanel, WatPanel } from './panels.tsx';
import { runInWorker, type RunHandle, type RunOutcome } from './runner.ts';

const TABS = ['Output', 'Tokens', 'AST', 'WAT', 'Binary'] as const;
type Tab = (typeof TABS)[number];

const STORAGE_KEY = 'kiwi-lang:source';

type RunState = { status: 'idle' } | { status: 'running' } | RunOutcome;

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

/** Storage throws when the browser blocks it; the playground then just forgets the program. */
function readSaved(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

function writeSaved(source: string): void {
  try {
    localStorage.setItem(STORAGE_KEY, source);
  } catch {
    // Blocked or full.
  }
}

function initialSource(): { exampleId: string; source: string } {
  const saved = readSaved();
  if (saved) {
    const match = EXAMPLES.find((e) => e.source === saved);
    return { exampleId: match?.id ?? '', source: saved };
  }
  return { exampleId: EXAMPLES[0]!.id, source: EXAMPLES[0]!.source };
}

export function App() {
  const [initial] = useState(initialSource);
  const [source, setSource] = useState(initial.source);
  const [exampleId, setExampleId] = useState(initial.exampleId);
  const [tab, setTab] = useState<Tab>('Output');
  const [output, setOutput] = useState('');
  const [run, setRun] = useState<RunState>({ status: 'idle' });
  const editor = useRef<EditorHandle>(null);
  const active = useRef<RunHandle | null>(null);
  const inspector = useRef<HTMLElement>(null);

  const deferredSource = useDeferredValue(source);
  const result = useMemo(() => compile(deferredSource), [deferredSource]);
  const wat = useMemo(() => (result.wasm ? disassemble(result.wasm) : null), [result]);
  const sections = useMemo(() => (result.wasm ? listSections(result.wasm) : []), [result]);

  useEffect(() => {
    const id = setTimeout(() => writeSaved(source), 300);
    return () => clearTimeout(id);
  }, [source]);

  const execute = useCallback(() => {
    active.current?.cancel();
    setTab('Output');
    // Stacked layout: the console is below the editor, out of sight.
    inspector.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    const compiled = compile(source);
    if (!compiled.wasm) {
      setOutput('');
      setRun({ status: 'error', message: `${compiled.diagnostics.length} compile error${compiled.diagnostics.length === 1 ? '' : 's'}` });
      return;
    }
    setOutput('');
    setRun({ status: 'running' });
    const handle = runInWorker(compiled.wasm, (text) => setOutput((prev) => prev + text));
    active.current = handle;
    void handle.result.then((outcome) => {
      if (active.current !== handle) return;
      active.current = null;
      if (outcome.status !== 'cancelled') setRun(outcome);
    });
  }, [source]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // The editor handles the shortcut itself and marks the event.
      if (!e.defaultPrevented && (e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        e.preventDefault();
        execute();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [execute]);

  useEffect(() => () => active.current?.cancel(), []);

  const loadExample = (id: string) => {
    const example = EXAMPLES.find((e) => e.id === id);
    if (!example) return;
    // Output still arriving from the previous program must not land under this one.
    active.current?.cancel();
    active.current = null;
    setExampleId(id);
    editor.current?.setValue(example.source);
    setOutput('');
    setRun({ status: 'idle' });
  };

  const select = useCallback((start: number, end: number) => editor.current?.select(start, end), []);
  const errorCount = result.diagnostics.length;

  return (
    <div className="flex min-h-full flex-col lg:h-full">
      <header className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-b border-line px-4 py-3 sm:px-6">
        <div className="flex min-w-0 items-center gap-3">
          <Logo />
          <div className="min-w-0">
            <h1 className="text-[15px] font-semibold tracking-tight">Kiwi</h1>
            <p className="text-xs text-muted sm:text-[13px]">A tiny statically typed language that compiles to WebAssembly, right in your browser.</p>
          </div>
        </div>
        <nav className="flex items-center gap-1 text-sm">
          <a className="rounded-lg px-3 py-1.5 text-muted transition hover:bg-surface hover:text-fg" href="https://github.com/RodrigoGomesDev/kiwi-lang" target="_blank" rel="noreferrer">
            GitHub
          </a>
          <a className="rounded-lg px-3 py-1.5 text-muted transition hover:bg-surface hover:text-fg" href="https://rodrigogomesdev-com.vercel.app" target="_blank" rel="noreferrer">
            Author
          </a>
        </nav>
      </header>

      <main className="grid flex-1 grid-cols-1 gap-3 p-3 sm:gap-4 sm:p-4 lg:min-h-0 lg:grid-cols-2">
        <section className="flex min-h-[60vh] flex-col overflow-hidden rounded-xl border border-line bg-surface lg:min-h-0">
          <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2">
            <label className="sr-only" htmlFor="example">
              Example program
            </label>
            <select
              id="example"
              value={exampleId}
              onChange={(e) => loadExample(e.target.value)}
              className="h-8 rounded-lg border border-line bg-surface-2 px-2.5 text-[13px] text-fg outline-none focus:border-accent"
            >
              {exampleId === '' && <option value="">Your program</option>}
              {EXAMPLES.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.title}
                </option>
              ))}
            </select>
            <span className="ml-auto hidden text-xs text-muted sm:inline">
              <kbd className="rounded border border-line px-1.5 py-0.5 font-mono text-[11px]">{isMac ? '⌘' : 'Ctrl'}</kbd>{' '}
              <kbd className="rounded border border-line px-1.5 py-0.5 font-mono text-[11px]">Enter</kbd>
            </span>
            <button
              type="button"
              onClick={execute}
              className="ml-auto inline-flex h-8 items-center gap-2 rounded-lg bg-accent px-4 text-[13px] font-semibold text-[#0b0b0d] transition hover:brightness-110 active:brightness-95 sm:ml-0"
            >
              <svg width="10" height="12" viewBox="0 0 10 12" aria-hidden="true">
                <path d="M0 0l10 6-10 6z" fill="currentColor" />
              </svg>
              Run
            </button>
          </div>
          <div className="min-h-0 flex-1">
            <Editor
              ref={editor}
              initialValue={initial.source}
              diagnostics={result.diagnostics}
              onChange={(value) => {
                setSource(value);
                setExampleId((current) => (EXAMPLES.find((e) => e.id === current)?.source === value ? current : ''));
              }}
              onRun={execute}
            />
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-line px-3 py-2 font-mono text-[11.5px] text-muted">
            {errorCount > 0 ? (
              <span className="text-danger">
                {errorCount} error{errorCount === 1 ? '' : 's'}
              </span>
            ) : (
              <span className="text-ok">ok</span>
            )}
            <span>compiled in {result.timings.total.toFixed(2)} ms</span>
            {result.wasm && <span>{result.wasm.length} bytes of wasm</span>}
            <span className="hidden sm:inline">{result.tokens.length} tokens</span>
          </div>
        </section>

        <section ref={inspector} className="flex min-h-[50vh] flex-col overflow-hidden rounded-xl border border-line bg-surface lg:min-h-0">
          <div role="tablist" className="flex gap-1 overflow-x-auto border-b border-line px-2 py-2">
            {TABS.map((name) => (
              <button
                key={name}
                role="tab"
                type="button"
                aria-selected={tab === name}
                onClick={() => setTab(name)}
                className={`h-8 shrink-0 rounded-lg px-3 text-[13px] font-medium transition ${
                  tab === name ? 'bg-surface-2 text-fg shadow-[inset_0_0_0_1px_#26262c]' : 'text-muted hover:text-fg'
                }`}
              >
                {name}
                {name === 'Output' && errorCount > 0 && (
                  <span className="ml-1.5 rounded-full bg-danger/15 px-1.5 text-[11px] text-danger">{errorCount}</span>
                )}
              </button>
            ))}
          </div>
          <div className="min-h-0 flex-1 overflow-auto">
            {tab === 'Output' && <OutputView output={output} run={run} diagnostics={result.diagnostics} onSelect={select} />}
            {tab === 'Tokens' && <TokensPanel tokens={result.tokens} onSelect={select} />}
            {tab === 'AST' && <AstPanel ast={result.ast} onSelect={select} />}
            {tab === 'WAT' && <WatPanel wat={wat} size={result.wasm?.length ?? 0} />}
            {tab === 'Binary' && <BinaryPanel bytes={result.wasm} sections={sections} />}
          </div>
        </section>
      </main>
    </div>
  );
}

function OutputView({
  output,
  run,
  diagnostics,
  onSelect,
}: {
  output: string;
  run: RunState;
  diagnostics: Parameters<typeof Problems>[0]['diagnostics'];
  onSelect(start: number, end: number): void;
}) {
  return (
    <div className="flex min-h-full flex-col">
      {diagnostics.length > 0 && (
        <div className="border-b border-line">
          <p className="px-4 pt-3 text-[11px] font-medium uppercase tracking-wider text-muted">Problems</p>
          <Problems diagnostics={diagnostics} onSelect={onSelect} />
        </div>
      )}
      <div className="flex items-center justify-between px-4 pt-3 text-[11px] font-medium uppercase tracking-wider text-muted">
        <span>Console</span>
        <RunStatus run={run} />
      </div>
      {output ? (
        <pre className="flex-1 px-4 py-3 font-mono text-[13px] leading-[1.55] whitespace-pre text-fg">{output}</pre>
      ) : (
        run.status !== 'error' &&
        run.status !== 'timeout' && (
          <Empty>{run.status === 'running' ? 'Running…' : run.status === 'done' ? 'The program printed nothing.' : 'Press Run to execute main().'}</Empty>
        )
      )}
      {(run.status === 'error' || run.status === 'timeout') && <p className="px-4 pb-4 font-mono text-[13px] text-danger">{run.message}</p>}
    </div>
  );
}

function RunStatus({ run }: { run: RunState }) {
  switch (run.status) {
    case 'running':
      return <span className="normal-case tracking-normal text-accent">running…</span>;
    case 'done':
      return <span className="font-mono normal-case tracking-normal text-ok">exited in {run.durationMs.toFixed(2)} ms</span>;
    case 'error':
    case 'timeout':
      return <span className="normal-case tracking-normal text-danger">{run.status === 'timeout' ? 'timed out' : 'failed'}</span>;
    default:
      return null;
  }
}

function Logo() {
  return (
    <svg width="30" height="30" viewBox="0 0 32 32" aria-hidden="true" className="shrink-0">
      <rect width="32" height="32" rx="8" fill="#141418" stroke="#26262c" />
      <circle cx="16" cy="16" r="8.5" fill="none" stroke="#8b7bff" strokeWidth="2.5" />
      <circle cx="16" cy="16" r="2.75" fill="#ececef" />
    </svg>
  );
}
