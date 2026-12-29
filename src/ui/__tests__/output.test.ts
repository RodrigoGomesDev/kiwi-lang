import { describe, expect, it } from 'vitest';
import { createBatcher } from '../output.ts';

describe('worker output batching', () => {
  it('delivers early output at once, so a later infinite loop cannot swallow it', () => {
    const posted: string[] = [];
    const batcher = createBatcher((text) => posted.push(text), () => 0);
    batcher.write('1\n');
    batcher.write('2');
    expect(posted).toEqual(['1\n', '2']);
  });

  it('delivers the truncation notice of a program that never returns', () => {
    let shown = '';
    const batcher = createBatcher((text) => (shown += text), () => 0);
    for (let i = 0; i < 3000; i++) batcher.write('x');
    batcher.write('… output truncated', true);
    expect(shown).toBe(`${'x'.repeat(3000)}… output truncated`);
  });

  it('batches heavy output', () => {
    const posted: string[] = [];
    const batcher = createBatcher((text) => posted.push(text), () => 0);
    for (let i = 0; i < 100_000; i++) batcher.write('x');
    batcher.flush();
    expect(posted.join('')).toHaveLength(100_000);
    expect(posted.length).toBeLessThan(2100);
  });

  it('flushes pending text once enough time has passed', () => {
    const posted: string[] = [];
    let now = 0;
    const batcher = createBatcher((text) => posted.push(text), () => now);
    for (let i = 0; i < 3000; i++) batcher.write('x');
    const before = posted.join('').length;
    now = 500;
    batcher.write('y');
    expect(before).toBeLessThan(3000);
    expect(posted.join('')).toHaveLength(3001);
  });
});
