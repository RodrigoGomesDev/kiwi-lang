export type ScalarType = 'int' | 'float' | 'bool';
/** A reference to a fixed-length array in linear memory. */
export type ArrayType = `[${ScalarType}]`;
/** Value types a Kiwi expression can have. */
export type ValueType = ScalarType | ArrayType;

/**
 * `void` — produces nothing (e.g. a call to `print`).
 * `never` — control never reaches the end (e.g. a block ending in `return`).
 * `error` — already reported; suppresses cascading diagnostics.
 */
export type Type = ValueType | 'void' | 'never' | 'error';

export const isScalarType = (t: Type | undefined): t is ScalarType => t === 'int' || t === 'float' || t === 'bool';
export const isArrayType = (t: Type | undefined): t is ArrayType => t !== undefined && t.startsWith('[');
export const isValueType = (t: Type | undefined): t is ValueType => isScalarType(t) || isArrayType(t);
export const elementType = (t: ArrayType): ScalarType => t.slice(1, -1) as ScalarType;
