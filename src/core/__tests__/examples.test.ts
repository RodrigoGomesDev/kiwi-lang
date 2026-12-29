import { describe, expect, it } from 'vitest';
import { compile, EXAMPLES, runModule } from '../index.ts';

const outputOf = async (id: string) => {
  const result = compile(EXAMPLES.find((e) => e.id === id)!.source);
  return (await runModule(result.wasm!)).output;
};

describe('bundled examples', () => {
  for (const example of EXAMPLES.filter((e) => e.id !== 'errors')) {
    it(`${example.title} compiles and runs`, async () => {
      const result = compile(example.source);
      expect(result.diagnostics).toEqual([]);
      const { output } = await runModule(result.wasm!);
      expect(output.length).toBeGreaterThan(0);
    });
  }

  it('the type-errors example reports several diagnostics', () => {
    const example = EXAMPLES.find((e) => e.id === 'errors')!;
    expect(compile(example.source).diagnostics.length).toBeGreaterThanOrEqual(4);
  });

  it('fibonacci prints the expected sequence', async () => {
    expect((await outputOf('fibonacci')).trim().split('\n')).toEqual([
      ...'0 1 1 2 3 5 8 13 21 34 55 89 144 233 377'.split(' '),
      '102334155',
    ]);
  });

  it('primes finds 25 primes below 100', async () => {
    const lines = (await outputOf('primes')).trim().split('\n');
    expect(lines.at(-1)).toBe('25');
    expect(lines.slice(0, 5)).toEqual(['2', '3', '5', '7', '11']);
  });

  it('fizzbuzz spells the words with putc', async () => {
    expect((await outputOf('fizzbuzz')).split('\n').slice(0, 15)).toEqual([
      '1', '2', 'Fizz', '4', 'Buzz', 'Fizz', '7', '8', 'Fizz', 'Buzz', '11', 'Fizz', '13', '14', 'FizzBuzz',
    ]);
  });

  it('collatz finds the longest chain below 10000', async () => {
    expect((await outputOf('collatz')).trim().split('\n')).toEqual(['6171', '261']);
  });

  it('sieve counts the primes below 100000', async () => {
    expect(await outputOf('sieve')).toBe('9592\n');
  });

  it('sorting prints its 16 numbers in order', async () => {
    const numbers = (await outputOf('sorting')).trim().split('\n').map(Number);
    expect(numbers).toHaveLength(16);
    expect(numbers).toEqual([...numbers].sort((a, b) => a - b));
  });

  it('mandelbrot draws a 64x24 picture', async () => {
    const output = await outputOf('mandelbrot');
    const rows = output.split('\n').filter(Boolean);
    expect(rows).toHaveLength(24);
    expect(rows.every((r) => r.length === 64)).toBe(true);
    expect(output).toContain('@');
  });
});
