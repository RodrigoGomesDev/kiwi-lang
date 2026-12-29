# Kiwi

[![CI](https://github.com/RodrigoGomesDev/kiwi-lang/actions/workflows/ci.yml/badge.svg)](https://github.com/RodrigoGomesDev/kiwi-lang/actions/workflows/ci.yml)

**Kiwi is a tiny statically typed language with a compiler written from scratch in TypeScript that emits WebAssembly bytes directly.** No wabt, no binaryen, no LLVM: the compiler writes the module itself (LEB128 integers, sections, opcodes) and the browser runs it.

**Live playground:** https://rodrigogomesdev.github.io/kiwi-lang/

![Kiwi playground running the Mandelbrot example](docs/screenshot.png)

```kiwi
fn fib(n: int) -> int {
  if n < 2 { n } else { fib(n - 1) + fib(n - 2) }
}

fn main() {
  for i in 0..15 {
    print(fib(i));
  }
}
```

## Features

- **A small, coherent language:** `int` (i32), `float` (f64), `bool` and arrays of them in linear memory, bounds checked; immutable `let` and mutable `var`; type inference for locals; recursion; `if`/`else` as both a statement and an expression; `while`; `for i in a..b` and `a..=b`; `break`, `continue`, `return`; short-circuit `&&` and `||`.
- **A real compiler pipeline:** a hand-written lexer, a recursive-descent parser with Pratt precedence climbing, a type checker, and a code generator that writes the wasm binary format byte by byte.
- **Useful diagnostics:** every error has a line, a column and a caret. The parser recovers after a syntax error and the checker keeps going after a type error, so you see several problems at once, with hints like `did you mean \`count\`?` and `convert with \`float(...)\``.
- **A disassembler written for this project:** the WAT view comes from decoding the binary the compiler just produced, not from compiler state. Function and local names come from the module's `name` section.
- **A playground:** CodeMirror 6 with a custom Kiwi mode and inline error squiggles; tabs for program output, tokens, the typed AST, WAT, and a section-by-section hex view; compile time and module size update as you type. Programs run in a Web Worker with a 5 s time limit, so an infinite loop cannot freeze the page; output is capped at 200,000 characters. Press Ctrl/Cmd+Enter to run.
- **Well tested:** 192 Vitest tests cover the lexer, the parser, type errors, LEB128 encoding, the disassembler, and end-to-end runs that compile programs, instantiate them with `WebAssembly.instantiate` and check what they print.

## How it works

```
 source ──► lexer ──► tokens ──► parser ──► AST ──► checker ──► typed AST ──► codegen ──► .wasm bytes
             │                    │                   │                                     │
             └──── diagnostics ◄──┴───────────────────┘                     disassembler ◄──┘──► WAT text
```

| Stage | File | Notes |
| --- | --- | --- |
| Lexer | `src/core/lexer.ts` | Greedy punctuation matching; char literals such as `'a'` become ints; reports bad characters and keeps going. |
| Parser | `src/core/parser.ts` | Recursive descent for statements and Pratt parsing for expressions. Panic-mode recovery skips to the next statement after an error. |
| Checker | `src/core/checker.ts` | Two passes: collect every function signature (so order does not matter and mutual recursion works), then check bodies. Annotates the AST in place with types and local slots. Uses `never` for diverging code and `error` to suppress cascading errors. |
| Codegen | `src/core/codegen.ts` | Walks the typed AST and writes wasm instructions. Loops become `block`/`loop`/`block` so `break` and `continue` are plain `br`s. |
| Array runtime | `src/core/arrayRuntime.ts` | Bump allocator and bounds-checked element addressing, written as wasm instructions and linked into programs that use arrays. |
| Encoding | `src/core/wasm/encoding.ts` | `ByteWriter`/`ByteReader` with signed and unsigned LEB128, f64 and length-prefixed names. |
| Disassembler | `src/core/disassembler.ts` | Decodes the module back into WAT and lists sections with their offsets. |
| Runtime | `src/core/runtime.ts` | Host imports (`print_*`, `putc`, array errors), running `main`, and readable messages for traps. |

### Module layout

Each compiled program is a standard WebAssembly 1.0 module:

```
00 61 73 6d 01 00 00 00     magic "\0asm" + version 1
01 …  type section          one entry per distinct signature, e.g. (i32) -> i32
02 …  import section        only the host functions the program uses: env.print_int, env.print_float, env.print_bool, env.putc
03 …  function section      the type index of each function
05 …  memory section        only with arrays: 1 page, growable to 64 MiB
06 …  global section        only with arrays: the heap pointer
07 …  export section        every function is exported by name, so the host can call fib(10) directly
0a …  code section          locals (grouped by type) + instruction bytes for each function
00 …  custom "name"         function and local names, for debuggers and for the WAT view
```

Some lowering choices:

- `a && b` becomes `a; if (result i32) b else i32.const 0 end`, so the right side only runs when it is needed.
- `for i in a..b` saves the upper bound in a hidden local, so `b` is evaluated only once.
- `int(x)` uses `i32.trunc_sat_f64_s`, so NaN and out-of-range values clamp instead of trapping.
- Nothing is emitted after a point control cannot pass, and an `if` or loop that never completes is followed by `unreachable`, so dead code cannot make the module invalid.
- An array is a pointer to `[length, padding, elements...]`. `array.alloc` bumps a global pointer and grows memory on demand; nothing is freed.

## Language guide

```kiwi
// Line comments and /* block comments */.

fn add(a: int, b: int) -> int {   // parameter and return types are explicit
  a + b                           // the last expression of a block is its value
}

fn greet() {                      // no "->" means the function returns nothing
  putc('h'); putc('i'); putc('\n');
}

fn main() {                       // execution starts here
  let x = 10;                     // immutable, type inferred as int
  var total: float = 0.0;         // mutable, with an optional type annotation
  total += float(x) / 4.0;        // no implicit conversions: use float(...) and int(...)

  let parity = if x % 2 == 0 { 0 } else { 1 };   // if is an expression

  for i in 0..5 { print(i); }     // 0, 1, 2, 3, 4
  for i in 1..=3 { print(i); }    // 1, 2, 3

  var n = 0;
  while true {
    n += 1;
    if n == 2 { continue; }
    if n > 4 { break; }
    print(n);
  }

  print(total);                   // 2.5
  print(add(parity, 1) > 1);      // true
  print(sqrt(2.0));

  let squares = [0; 8];           // [value; length], the length may be computed at run time
  for i in 0..len(squares) { squares[i] = i * i; }
  let odd = [1, 3, 5];
  odd[0] += squares[7];
  print(odd[0]);                  // 50
}
```

| Category | Syntax |
| --- | --- |
| Types | `int` (32-bit signed, wraps on overflow), `float` (64-bit), `bool`, and the arrays `[int]`, `[float]`, `[bool]` |
| Literals | `42`, `1_000`, `3.14`, `1e-3`, `true`, `'a'` (an `int` holding the character code; escapes `\n \t \r \0 \\ \'`) |
| Arithmetic | `+ - * /` for both number types, `%` for `int` only, unary `-` |
| Comparison | `== !=` for `int`, `float` and `bool`; `< <= > >=` for numbers |
| Logic | `&& \|\|` (short-circuit), `!` |
| Precedence (low to high) | `\|\|` · `&&` · `== !=` · `< <= > >=` · `+ -` · `* / %` · unary `- !` · calls and indexing |
| Arrays | `[a, b, c]`, `[value; length]`, `a[i]`, `len(a)` |
| Assignment | `x = e;` and `+= -= *= /= %=`, on `var` bindings and array elements |
| Built-ins | `print(int \| float \| bool)`, `putc(int)`, `len(array) -> int`, `sqrt(float) -> float`, `int(float)`, `float(int)` |

Rules worth knowing:

- Conditions must be `bool`; there is no truthiness.
- A function with a return type must return on every path. Ending the body with an expression counts as returning it, and `while true` without a `break` never falls through.
- An `if` that starts a statement and has no value in either branch ends there: a following `-x` or `[...]` is a new statement.
- Arrays are references of fixed length: passing or assigning one shares its elements, which stay mutable through a `let` binding. They cannot be nested, printed or compared.
- Variables are block-scoped and may shadow outer ones. `let x = x + 1;` uses the outer `x` on the right-hand side.
- Integer division by zero, `-2147483648 / -1`, an index out of bounds, an impossible array length (above 4,194,304 or negative), running out of memory and very deep recursion stop the program with a runtime error.

## Using the compiler from code

`src/core` has no DOM or React imports, so it runs in Node, workers or the browser.

```ts
import { compile, formatDiagnostic, runModule, disassemble } from './src/core';

const source = 'fn main() { print(6 * 7); }';
const result = compile(source);   // never throws: { ok, diagnostics, tokens, ast, wasm, timings }

if (!result.wasm) {
  for (const d of result.diagnostics) console.error(formatDiagnostic(source, d));
} else {
  console.log(disassemble(result.wasm));
  const { output } = await runModule(result.wasm);   // "42\n"
}
```

## Running locally

Requires Node 22.12 or newer.

```bash
npm ci
npm run dev        # playground at http://localhost:5173/kiwi-lang/
npm run build      # production build in dist/
npm run preview    # serve the production build
```

## Testing and checks

```bash
npm test           # Vitest: lexer, parser, checker, encoding, disassembler, end-to-end runs
npm run lint       # ESLint (flat config, typescript-eslint); also keeps src/core free of UI imports
npm run typecheck  # tsc in strict mode
```

CI runs all of these plus the build on every push and pull request. Pushes to `main` deploy to GitHub Pages.

## Project structure

```
src/
  core/            the compiler: pure TypeScript, public API in index.ts
    wasm/          byte encoding and opcode tables
    __tests__/     Vitest suites
  ui/              React playground: editor, panels, worker-based runner
```

## Limitations and next steps

- **No strings or structs.** Text output goes through `putc`; string literals in a data segment would be the next step.
- **Arrays are never freed.** A bump allocator is enough for programs that run for seconds, but not for long-lived ones.
- **No globals or constants at the top level.** Everything lives inside functions.
- **No optimization passes.** Constant folding only covers negative literals; a small peephole pass (for example `local.set` + `local.get` → `local.tee`) would shrink the output.
- **Statement-only loops.** `while` and `for` produce no value, and there is no `loop { ... }` with `break value`.
- **Nesting is limited** to 1,000 levels, counting each operator of a chain such as `a + b + c`.
- Run time is capped at 5 seconds in the playground.

## License

[MIT](LICENSE) © 2026 Rodrigo Gomes
