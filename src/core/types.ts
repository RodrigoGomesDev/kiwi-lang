/** Value types a Kiwi expression can have. */
export type ValueType = 'int' | 'float' | 'bool';

/**
 * `void` — produces nothing (e.g. a call to `print`).
 * `never` — control never reaches the end (e.g. a block ending in `return`).
 * `error` — already reported; suppresses cascading diagnostics.
 */
export type Type = ValueType | 'void' | 'never' | 'error';

export const isValueType = (t: Type | undefined): t is ValueType => t === 'int' || t === 'float' || t === 'bool';
