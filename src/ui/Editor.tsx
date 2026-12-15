import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { bracketMatching, indentOnInput } from '@codemirror/language';
import { lintGutter, setDiagnostics, type Diagnostic as CmDiagnostic } from '@codemirror/lint';
import { EditorState, Prec } from '@codemirror/state';
import {
  EditorView,
  drawSelection,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from '@codemirror/view';
import { useEffect, useImperativeHandle, useRef, type Ref } from 'react';
import type { Diagnostic } from '../core/index.ts';
import { kiwiLanguage, kiwiTheme } from './kiwiLanguage.ts';

export interface EditorHandle {
  select(start: number, end: number): void;
  setValue(text: string): void;
}

interface EditorProps {
  initialValue: string;
  diagnostics: readonly Diagnostic[];
  onChange(value: string): void;
  onRun(): void;
  ref?: Ref<EditorHandle>;
}

export function Editor({ initialValue, diagnostics, onChange, onRun, ref }: EditorProps) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  // Keep the latest callbacks without recreating the editor.
  const callbacks = useRef({ onChange, onRun });
  useEffect(() => {
    callbacks.current = { onChange, onRun };
  });

  useEffect(() => {
    const editor = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: initialValue,
        extensions: [
          lineNumbers(),
          highlightActiveLineGutter(),
          highlightActiveLine(),
          history(),
          drawSelection(),
          indentOnInput(),
          bracketMatching(),
          lintGutter(),
          kiwiLanguage,
          kiwiTheme,
          EditorState.tabSize.of(2),
          Prec.highest(
            keymap.of([
              {
                key: 'Mod-Enter',
                run: () => {
                  callbacks.current.onRun();
                  return true;
                },
              },
            ]),
          ),
          keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
          EditorView.contentAttributes.of({ 'aria-label': 'Kiwi source code' }),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) callbacks.current.onChange(update.state.doc.toString());
          }),
        ],
      }),
    });
    view.current = editor;
    return () => {
      editor.destroy();
      view.current = null;
    };
    // The editor owns its document after mount; later `initialValue` changes go through setValue.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const editor = view.current;
    if (!editor) return;
    const length = editor.state.doc.length;
    const mapped: CmDiagnostic[] = diagnostics.map((d) => {
      const from = Math.min(d.span.start, length);
      return {
        from,
        to: Math.min(Math.max(d.span.end, from + 1), length),
        severity: 'error',
        message: d.hint ? `${d.message}\nhint: ${d.hint}` : d.message,
      };
    });
    editor.dispatch(setDiagnostics(editor.state, mapped));
  }, [diagnostics]);

  useImperativeHandle(ref, () => ({
    select(start, end) {
      const editor = view.current;
      if (!editor) return;
      const length = editor.state.doc.length;
      editor.dispatch({
        selection: { anchor: Math.min(start, length), head: Math.min(end, length) },
        scrollIntoView: true,
      });
      editor.focus();
    },
    setValue(text) {
      const editor = view.current;
      if (!editor) return;
      editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: text } });
    },
  }));

  return <div ref={host} className="h-full min-h-0 overflow-hidden" />;
}
