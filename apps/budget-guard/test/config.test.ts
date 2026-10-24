import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { stubSource } from '../src/stub';

const config = new Function(`return (${readFileSync(join(import.meta.dir, '../wrangler.jsonc'), 'utf8')})`)();

describe('wrangler config', () => {
  test('the real guard has no public URL, no test switches, and runs every 5 minutes on Paid', () => {
    expect(config.vars.PLAN).toBe('paid');
    expect(config.vars.FIXED_MONTHLY_USD).toBe('5');
    expect(config.vars.SCOPE_ONLY).toBeUndefined();
    expect(config.vars.ALLOW_TEST_OVERRIDES).toBeUndefined();
    expect(config.workers_dev).toBe(false);
    expect(config.preview_urls).toBe(false);
    expect(config.triggers.crons).toEqual(['*/5 * * * *']);
    expect(config.limits.cpu_ms).toBeGreaterThan(0);
  });

  test('the test guard can only reach the canary', () => {
    expect(config.env.test.vars.SCOPE_ONLY).toBe('budget-guard-canary');
    expect(config.env.test.kv_namespaces[0].id).not.toBe(config.kv_namespaces[0].id);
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
