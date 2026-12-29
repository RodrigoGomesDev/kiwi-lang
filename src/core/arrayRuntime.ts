/**
 * The part of an array program that is not written in Kiwi: a bump allocator and
 * bounds-checked element addressing, emitted as ordinary wasm functions.
 *
 * An array is a pointer to `[length: i32][padding: 4][elements...]`. Nothing is
 * freed: programs are short lived, and memory is capped at `MAX_PAGES`.
 */
import type { HostImportName } from './builtins.ts';
import type { ValueType } from './types.ts';
import { ByteWriter } from './wasm/encoding.ts';
import { BLOCK_VOID, Op, ValType } from './wasm/opcodes.ts';

export const HEADER_BYTES = 8;
export const MAX_LENGTH = 1 << 22;
/** 64 MiB. */
export const MAX_PAGES = 1024;

export type HelperName = 'array.alloc' | 'array.at4' | 'array.at8';

export interface Helper {
  name: HelperName;
  params: ValueType[];
  localNames: string[];
  body(importIndex: ReadonlyMap<string, number>): ByteWriter;
}

const report = (c: ByteWriter, imports: ReadonlyMap<string, number>, name: HostImportName) => c.byte(Op.call).u32(imports.get(name)!).byte(Op.unreachable);

/** `(length, elementSize, line) -> pointer`, with the length already stored. */
const alloc: Helper = {
  name: 'array.alloc',
  params: ['int', 'int', 'int'],
  localNames: ['length', 'size', 'line', 'end'],
  body(imports) {
    const [length, size, line, end] = [0, 1, 2, 3];
    const c = new ByteWriter().u32(1).u32(1).byte(ValType.i32);
    const get = (i: number) => c.byte(Op.local_get).u32(i);
    const int = (v: number) => c.byte(Op.i32_const).i32(v);
    const heap = () => c.byte(Op.global_get).u32(0);
    const memoryBytes = () => {
      c.byte(Op.memory_size).byte(0);
      int(16).byte(Op.i32_shl);
    };

    // Unsigned, so a negative length is rejected too.
    get(length);
    int(MAX_LENGTH).byte(Op.i32_gt_u).byte(Op.if).byte(BLOCK_VOID);
    get(length);
    get(line);
    report(c, imports, 'length_error').byte(Op.end);

    // end = heap + header + length * size, rounded up to 8
    heap();
    get(length);
    get(size).byte(Op.i32_mul);
    int(HEADER_BYTES + 7).byte(Op.i32_add);
    int(-8).byte(Op.i32_and).byte(Op.i32_add).byte(Op.local_set).u32(end);

    get(end);
    memoryBytes();
    c.byte(Op.i32_gt_u).byte(Op.if).byte(BLOCK_VOID);
    get(end);
    memoryBytes();
    c.byte(Op.i32_sub);
    int(0xffff).byte(Op.i32_add);
    int(16).byte(Op.i32_shr_u).byte(Op.memory_grow).byte(0);
    int(-1).byte(Op.i32_eq).byte(Op.if).byte(BLOCK_VOID);
    get(line);
    report(c, imports, 'memory_error').byte(Op.end).byte(Op.end);

    heap();
    get(length).byte(Op.i32_store).u32(2).u32(0);
    heap();
    get(end).byte(Op.global_set).u32(0);
    return c.byte(Op.end);
  },
};

/** `(pointer, index, line) -> address` of the element, or a trap. */
const elementAddress = (name: HelperName, size: number): Helper => ({
  name,
  params: ['int', 'int', 'int'],
  localNames: ['array', 'index', 'line'],
  body(imports) {
    const [array, index, line] = [0, 1, 2];
    const c = new ByteWriter().u32(0);
    const get = (i: number) => c.byte(Op.local_get).u32(i);
    const length = () => get(array).byte(Op.i32_load).u32(2).u32(0);

    get(index);
    length();
    c.byte(Op.i32_ge_u).byte(Op.if).byte(BLOCK_VOID);
    get(index);
    length();
    get(line);
    report(c, imports, 'index_error').byte(Op.end);

    get(array);
    c.byte(Op.i32_const).i32(HEADER_BYTES).byte(Op.i32_add);
    get(index);
    c.byte(Op.i32_const).i32(size).byte(Op.i32_mul).byte(Op.i32_add);
    return c.byte(Op.end);
  },
});

export function arrayHelpers(imports: readonly HostImportName[]): Helper[] {
  const helpers: Helper[] = [];
  if (imports.includes('length_error')) helpers.push(alloc);
  if (imports.includes('index_error')) helpers.push(elementAddress('array.at4', 4), elementAddress('array.at8', 8));
  return helpers;
}
