import type { ValueType } from './types.ts';

/** Functions the compiled module imports from the host, all under the `env` module. */
export const HOST_IMPORTS = {
  print_int: ['int'],
  print_float: ['float'],
  print_bool: ['bool'],
  putc: ['int'],
} as const satisfies Record<string, readonly ValueType[]>;

export type HostImportName = keyof typeof HOST_IMPORTS;

export const HOST_MODULE = 'env';

/** Names reserved by built-in functions; user functions may not reuse them. */
export const BUILTIN_FUNCTIONS = ['print', 'putc', 'sqrt'] as const;
