export const MAGIC = [0x00, 0x61, 0x73, 0x6d] as const;
export const VERSION = [0x01, 0x00, 0x00, 0x00] as const;

export const SectionId = {
  Custom: 0,
  Type: 1,
  Import: 2,
  Function: 3,
  Export: 7,
  Code: 10,
} as const;

export const SECTION_NAMES: Record<number, string> = {
  0: 'custom',
  1: 'type',
  2: 'import',
  3: 'function',
  4: 'table',
  5: 'memory',
  6: 'global',
  7: 'export',
  8: 'start',
  9: 'element',
  10: 'code',
  11: 'data',
  12: 'datacount',
};

export const ValType = {
  i32: 0x7f,
  f64: 0x7c,
} as const;

export const FUNC_TYPE = 0x60;
export const BLOCK_VOID = 0x40;
export const EXTERNAL_FUNC = 0x00;

export const Op = {
  unreachable: 0x00,
  block: 0x02,
  loop: 0x03,
  if: 0x04,
  else: 0x05,
  end: 0x0b,
  br: 0x0c,
  br_if: 0x0d,
  return: 0x0f,
  call: 0x10,
  drop: 0x1a,
  local_get: 0x20,
  local_set: 0x21,
  local_tee: 0x22,
  i32_const: 0x41,
  f64_const: 0x44,
  i32_eqz: 0x45,
  i32_eq: 0x46,
  i32_ne: 0x47,
  i32_lt_s: 0x48,
  i32_gt_s: 0x4a,
  i32_le_s: 0x4c,
  i32_ge_s: 0x4e,
  f64_eq: 0x61,
  f64_ne: 0x62,
  f64_lt: 0x63,
  f64_gt: 0x64,
  f64_le: 0x65,
  f64_ge: 0x66,
  i32_add: 0x6a,
  i32_sub: 0x6b,
  i32_mul: 0x6c,
  i32_div_s: 0x6d,
  i32_rem_s: 0x6f,
  f64_neg: 0x9a,
  f64_sqrt: 0x9f,
  f64_add: 0xa0,
  f64_sub: 0xa1,
  f64_mul: 0xa2,
  f64_div: 0xa3,
  f64_convert_i32_s: 0xb7,
  prefix_fc: 0xfc,
} as const;

/** Sub-opcode under the 0xFC prefix: saturating conversion never traps on NaN or overflow. */
export const FC_I32_TRUNC_SAT_F64_S = 0x02;

export type Immediate = 'none' | 'blocktype' | 'label' | 'func' | 'local' | 'i32' | 'f64';

/** Text names and immediate kinds, shared with the disassembler. */
export const OPCODE_INFO: Record<number, { name: string; immediate: Immediate }> = {
  0x00: { name: 'unreachable', immediate: 'none' },
  0x01: { name: 'nop', immediate: 'none' },
  0x02: { name: 'block', immediate: 'blocktype' },
  0x03: { name: 'loop', immediate: 'blocktype' },
  0x04: { name: 'if', immediate: 'blocktype' },
  0x05: { name: 'else', immediate: 'none' },
  0x0b: { name: 'end', immediate: 'none' },
  0x0c: { name: 'br', immediate: 'label' },
  0x0d: { name: 'br_if', immediate: 'label' },
  0x0f: { name: 'return', immediate: 'none' },
  0x10: { name: 'call', immediate: 'func' },
  0x1a: { name: 'drop', immediate: 'none' },
  0x20: { name: 'local.get', immediate: 'local' },
  0x21: { name: 'local.set', immediate: 'local' },
  0x22: { name: 'local.tee', immediate: 'local' },
  0x41: { name: 'i32.const', immediate: 'i32' },
  0x44: { name: 'f64.const', immediate: 'f64' },
  0x45: { name: 'i32.eqz', immediate: 'none' },
  0x46: { name: 'i32.eq', immediate: 'none' },
  0x47: { name: 'i32.ne', immediate: 'none' },
  0x48: { name: 'i32.lt_s', immediate: 'none' },
  0x4a: { name: 'i32.gt_s', immediate: 'none' },
  0x4c: { name: 'i32.le_s', immediate: 'none' },
  0x4e: { name: 'i32.ge_s', immediate: 'none' },
  0x61: { name: 'f64.eq', immediate: 'none' },
  0x62: { name: 'f64.ne', immediate: 'none' },
  0x63: { name: 'f64.lt', immediate: 'none' },
  0x64: { name: 'f64.gt', immediate: 'none' },
  0x65: { name: 'f64.le', immediate: 'none' },
  0x66: { name: 'f64.ge', immediate: 'none' },
  0x6a: { name: 'i32.add', immediate: 'none' },
  0x6b: { name: 'i32.sub', immediate: 'none' },
  0x6c: { name: 'i32.mul', immediate: 'none' },
  0x6d: { name: 'i32.div_s', immediate: 'none' },
  0x6f: { name: 'i32.rem_s', immediate: 'none' },
  0x9a: { name: 'f64.neg', immediate: 'none' },
  0x9f: { name: 'f64.sqrt', immediate: 'none' },
  0xa0: { name: 'f64.add', immediate: 'none' },
  0xa1: { name: 'f64.sub', immediate: 'none' },
  0xa2: { name: 'f64.mul', immediate: 'none' },
  0xa3: { name: 'f64.div', immediate: 'none' },
  0xb7: { name: 'f64.convert_i32_s', immediate: 'none' },
};

export const FC_OPCODE_NAMES: Record<number, string> = {
  0x02: 'i32.trunc_sat_f64_s',
};
