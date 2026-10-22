// The "off" version of a Worker. Uploading it replaces the running code without touching any
// data: every Durable Object class and Workflow class keeps its name, so storage stays bound,
// but nothing does work any more. A new deployment also restarts every Durable Object, which
// drops open WebSockets and stops in-flight loops. Restore deploys the saved real version.

export const STUB_TAG = 'budget-guard-stub';
export const STUB_MESSAGE = 'Paused by the budget guard';

const IDENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

export function stubSource(durableObjectClasses: string[], workflowClasses: string[]): string {
  const doClasses = [...new Set(durableObjectClasses)].filter((c) => IDENT.test(c));
  const wfClasses = [...new Set(workflowClasses)].filter((c) => IDENT.test(c) && !doClasses.includes(c));
  const lines = [
    `import { DurableObject, WorkflowEntrypoint } from 'cloudflare:workers';`,
    `const off = () => new Response(${JSON.stringify(STUB_MESSAGE)}, { status: 503 });`,
    `const DAY = 86400000;`,
    `export default {`,
    `  fetch: off,`,
    `  scheduled() {},`,
    `  queue(batch) { batch.retryAll({ delaySeconds: 3600 }); },`,
    `  email(message) { message.setReject(${JSON.stringify(STUB_MESSAGE)}); },`,
    `};`,
  ];
  for (const name of doClasses) {
    lines.push(
      `export class ${name} extends DurableObject {`,
      `  fetch() { return off(); }`,
      // Keep one alarm a day instead of the real cadence, so the real code's schedule picks up
      // again after a restore and no stored alarm is lost.
      `  async alarm() { await this.ctx.storage.setAlarm(Date.now() + DAY); }`,
      `  webSocketMessage(ws) { ws.close(1012, 'paused'); }`,
      `}`,
    );
  }
  for (const name of wfClasses) {
    lines.push(`export class ${name} extends WorkflowEntrypoint {`, `  async run() { throw new Error('paused'); }`, `}`);
  }
  return lines.join('\n') + '\n';
}

export function stubUpload(source: string, compatibilityDate = '2026-10-01'): FormData {
  const form = new FormData();
  form.append(
    'metadata',
    new Blob(
      [
        JSON.stringify({
          main_module: 'stub.mjs',
          compatibility_date: compatibilityDate,
          annotations: { 'workers/message': STUB_MESSAGE, 'workers/tag': STUB_TAG },
          // Keep secrets and plain vars attached, so the saved real version is not the only copy.
          keep_bindings: ['secret_text', 'plain_text', 'secret_key'],
        }),
      ],
      { type: 'application/json' },
    ),
  );
  form.append('stub.mjs', new Blob([source], { type: 'application/javascript+module' }), 'stub.mjs');
  return form;
}
