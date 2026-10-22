import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { stubSource } from '../src/stub';

const config = new Function(`return (${readFileSync(join(import.meta.dir, '../wrangler.jsonc'), 'utf8')})`)();

describe('wrangler config', () => {
  test('the real guard has no kill scope, no public URL and runs every minute', () => {
    expect(config.vars.KILL_ONLY).toBeUndefined();
    expect(config.workers_dev).toBe(false);
    expect(config.preview_urls).toBe(false);
    expect(config.triggers.crons).toEqual(['* * * * *']);
  });

  test('the test guard is scoped to the canary', () => {
    expect(config.env.test.vars.KILL_ONLY).toBe('budget-guard-canary');
  });
});

describe('stub', () => {
  test('exports each class once and skips names that are not identifiers', () => {
    const src = stubSource(['A', 'A', 'bad-name'], ['W', 'A']);
    expect(src.match(/export class A /g)).toHaveLength(1);
    expect(src).toContain('export class W extends WorkflowEntrypoint');
    expect(src).not.toContain('bad-name');
  });

  test('is valid JavaScript once the runtime import is replaced', () => {
    const src = stubSource(['ZeroAgent'], ['SyncWorkflow'])
      .replace(/^import .*$/m, 'class DurableObject {} class WorkflowEntrypoint {}')
      .replace(/export default/, 'const handlers =')
      .replace(/export class/g, 'class');
    expect(() => new Function(src)).not.toThrow();
  });
});
