import { ByteReader } from './wasm/encoding.ts';
import { BLOCK_VOID, FC_OPCODE_NAMES, MAGIC, OPCODE_INFO, SECTION_NAMES, SectionId, ValType, VERSION } from './wasm/opcodes.ts';

export interface SectionInfo {
  id: number;
  name: string;
  /** Offset of the section id byte. */
  offset: number;
  /** Total bytes including id and size prefix. */
  size: number;
}

interface FuncType {
  params: string[];
  results: string[];
}

const VALTYPE_NAMES: Record<number, string> = { [ValType.i32]: 'i32', [ValType.f64]: 'f64' };

function valtype(byte: number): string {
  const name = VALTYPE_NAMES[byte];
  if (!name) throw new Error(`unsupported value type 0x${byte.toString(16)}`);
  return name;
}

/** Lists the sections of a module with their byte ranges. */
export function listSections(bytes: Uint8Array): SectionInfo[] {
  const r = new ByteReader(bytes);
  readHeader(r);
  const sections: SectionInfo[] = [];
  while (!r.done) {
    const offset = r.offset;
    const id = r.byte();
    const size = r.u32();
    r.offset += size;
    let name = SECTION_NAMES[id] ?? `unknown(${id})`;
    if (id === SectionId.Custom) {
      const inner = new ByteReader(bytes);
      inner.offset = r.offset - size;
      name = `custom "${inner.name()}"`;
    }
    sections.push({ id, name, offset, size: r.offset - offset });
  }
  return sections;
}

function readHeader(r: ByteReader): void {
  const expected = [...MAGIC, ...VERSION];
  for (const b of expected) {
    if (r.byte() !== b) throw new Error('not a WebAssembly module (bad magic or version)');
  }
}

/**
 * Decodes a module produced by the Kiwi compiler back into WebAssembly text
 * format. It reads the binary, not compiler state, so it doubles as a check
 * that what we emitted is what we meant.
 */
export function disassemble(bytes: Uint8Array): string {
  const r = new ByteReader(bytes);
  readHeader(r);

  const types: FuncType[] = [];
  const imports: { module: string; name: string; type: number }[] = [];
  const functionTypes: number[] = [];
  const exports = new Map<number, string[]>();
  const memories: string[] = [];
  const globals: string[] = [];
  const bodies: { locals: string[]; code: Uint8Array }[] = [];
  const functionNames = new Map<number, string>();
  const localNames = new Map<number, Map<number, string>>();

  while (!r.done) {
    const id = r.byte();
    const size = r.u32();
    const end = r.offset + size;
    switch (id) {
      case SectionId.Type:
        for (let n = r.u32(); n > 0; n--) {
          if (r.byte() !== 0x60) throw new Error('expected func type');
          const params = Array.from({ length: r.u32() }, () => valtype(r.byte()));
          const results = Array.from({ length: r.u32() }, () => valtype(r.byte()));
          types.push({ params, results });
        }
        break;
      case SectionId.Import:
        for (let n = r.u32(); n > 0; n--) {
          const module = r.name();
          const name = r.name();
          if (r.byte() !== 0x00) throw new Error('only function imports are supported');
          imports.push({ module, name, type: r.u32() });
        }
        break;
      case SectionId.Function:
        for (let n = r.u32(); n > 0; n--) functionTypes.push(r.u32());
        break;
      case SectionId.Memory:
        for (let n = r.u32(); n > 0; n--) {
          const hasMax = r.byte() === 1;
          const min = r.u32();
          memories.push(hasMax ? `${min} ${r.u32()}` : `${min}`);
        }
        break;
      case SectionId.Global:
        for (let n = r.u32(); n > 0; n--) {
          const type = valtype(r.byte());
          const mutable = r.byte() === 1;
          // Only constant i32 initializers are ever emitted.
          if (r.byte() !== 0x41) throw new Error('unsupported global initializer');
          const value = r.i32();
          r.byte();
          globals.push(`${mutable ? `(mut ${type})` : type} (${type}.const ${value})`);
        }
        break;
      case SectionId.Export:
        for (let n = r.u32(); n > 0; n--) {
          const name = r.name();
          r.byte();
          const idx = r.u32();
          exports.set(idx, [...(exports.get(idx) ?? []), name]);
        }
        break;
      case SectionId.Code:
        for (let n = r.u32(); n > 0; n--) {
          const bodySize = r.u32();
          const bodyEnd = r.offset + bodySize;
          const locals: string[] = [];
          for (let g = r.u32(); g > 0; g--) {
            const count = r.u32();
            const type = valtype(r.byte());
            for (let k = 0; k < count; k++) locals.push(type);
          }
          bodies.push({ locals, code: bytes.subarray(r.offset, bodyEnd) });
          r.offset = bodyEnd;
        }
        break;
      case SectionId.Custom:
        if (r.name() === 'name') readNameSection(r, end, functionNames, localNames);
        break;
    }
    r.offset = end;
  }

  const fnName = (idx: number) => `$${functionNames.get(idx) ?? `f${idx}`}`;
  const lines: string[] = ['(module'];

  types.forEach((t, i) => lines.push(`  (type (;${i};) (func${signature(t)}))`));
  imports.forEach((imp, i) => {
    lines.push(`  (import "${imp.module}" "${imp.name}" (func ${fnName(i)} (type ${imp.type})${signature(types[imp.type]!)}))`);
  });

  memories.forEach((m, i) => lines.push(`  (memory (;${i};) ${m})`));
  globals.forEach((g, i) => lines.push(`  (global (;${i};) ${g})`));

  bodies.forEach((body, i) => {
    const idx = imports.length + i;
    const type = types[functionTypes[i]!]!;
    const names = localNames.get(idx) ?? new Map<number, string>();
    const localName = (l: number) => `$${names.get(l) ?? `l${l}`}`;
    const exportClause = (exports.get(idx) ?? []).map((e) => ` (export "${e}")`).join('');
    const params = type.params.map((p, k) => ` (param ${localName(k)} ${p})`).join('');
    const results = type.results.map((res) => ` (result ${res})`).join('');
    lines.push('');
    lines.push(`  (func ${fnName(idx)}${exportClause}${params}${results}`);
    body.locals.forEach((l, k) => lines.push(`    (local ${localName(type.params.length + k)} ${l})`));
    lines.push(...instructions(body.code, fnName, localName));
    lines.push('  )');
  });

  lines.push(')');
  return lines.join('\n');
}

function signature(t: FuncType): string {
  const params = t.params.length ? ` (param ${t.params.join(' ')})` : '';
  const results = t.results.length ? ` (result ${t.results.join(' ')})` : '';
  return params + results;
}

function readNameSection(
  r: ByteReader,
  end: number,
  functionNames: Map<number, string>,
  localNames: Map<number, Map<number, string>>,
): void {
  while (r.offset < end) {
    const sub = r.byte();
    const size = r.u32();
    const subEnd = r.offset + size;
    if (sub === 1) {
      for (let n = r.u32(); n > 0; n--) {
        const idx = r.u32();
        functionNames.set(idx, r.name());
      }
    } else if (sub === 2) {
      for (let n = r.u32(); n > 0; n--) {
        const fn = r.u32();
        const map = new Map<number, string>();
        for (let k = r.u32(); k > 0; k--) {
          const idx = r.u32();
          map.set(idx, r.name());
        }
        localNames.set(fn, map);
      }
    }
    r.offset = subEnd;
  }
}

function instructions(code: Uint8Array, fnName: (i: number) => string, localName: (i: number) => string): string[] {
  const r = new ByteReader(code);
  const lines: string[] = [];
  let depth = 2;
  while (!r.done) {
    const op = r.byte();
    if (op === 0xfc) {
      const sub = r.u32();
      lines.push(`${'  '.repeat(depth)}${FC_OPCODE_NAMES[sub] ?? `0xfc ${sub}`}`);
      continue;
    }
    const info = OPCODE_INFO[op];
    if (!info) throw new Error(`unknown opcode 0x${op.toString(16)}`);
    // The function body's final `end` closes the func itself.
    if (op === 0x0b && r.done) break;
    if (op === 0x0b || op === 0x05) depth--;
    let text = info.name;
    switch (info.immediate) {
      case 'blocktype': {
        const bt = r.byte();
        if (bt !== BLOCK_VOID) text += ` (result ${valtype(bt)})`;
        break;
      }
      case 'label':
        text += ` ${r.u32()}`;
        break;
      case 'func':
        text += ` ${fnName(r.u32())}`;
        break;
      case 'local':
        text += ` ${localName(r.u32())}`;
        break;
      case 'global':
        text += ` ${r.u32()}`;
        break;
      case 'memory':
        r.byte();
        break;
      case 'memarg': {
        // The alignment is always the natural one, which the text format leaves implicit.
        r.u32();
        const offset = r.u32();
        if (offset) text += ` offset=${offset}`;
        break;
      }
      case 'i32':
        text += ` ${r.i32()}`;
        break;
      case 'f64':
        text += ` ${formatF64(r.f64())}`;
        break;
      case 'none':
        break;
    }
    lines.push(`${'  '.repeat(depth)}${text}`);
    if (info.immediate === 'blocktype' || op === 0x05) depth++;
  }
  return lines;
}

function formatF64(v: number): string {
  if (Number.isNaN(v)) return 'nan';
  if (!Number.isFinite(v)) return v > 0 ? 'inf' : '-inf';
  if (Object.is(v, -0)) return '-0.0';
  return Number.isInteger(v) && Math.abs(v) < 1e21 ? v.toFixed(1) : String(v);
}
