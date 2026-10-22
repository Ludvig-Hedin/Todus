// Throwaway Worker used only to prove the kill switch on real infrastructure: it has a custom
// domain, a workers.dev URL, a cron, a queue consumer, a secret and a Durable Object whose alarm
// re-arms itself every 2 seconds (a runaway loop), like the worst case in the real servers.
import { DurableObject } from 'cloudflare:workers';

export class Runaway extends DurableObject {
  async fetch(request: Request) {
    const url = new URL(request.url);
    if (url.pathname === '/arm') await this.ctx.storage.setAlarm(Date.now() + 2000);
    const count = (await this.ctx.storage.get<number>('count')) ?? 0;
    return new Response(JSON.stringify({ count, alarm: await this.ctx.storage.getAlarm() }));
  }
  async alarm() {
    const count = ((await this.ctx.storage.get<number>('count')) ?? 0) + 1;
    await this.ctx.storage.put('count', count);
    await this.ctx.storage.setAlarm(Date.now() + 2000);
  }
}

export default {
  async fetch(request: Request, env: { RUNAWAY: DurableObjectNamespace; CANARY_SECRET?: string }) {
    const url = new URL(request.url);
    if (url.pathname === '/arm' || url.pathname === '/count') {
      return env.RUNAWAY.get(env.RUNAWAY.idFromName('one')).fetch(request);
    }
    return new Response(`canary ok secret=${env.CANARY_SECRET ? 'set' : 'missing'}`);
  },
  async scheduled() {
    console.log('canary cron');
  },
  async queue(batch: { messages: { ack(): void }[] }) {
    for (const m of batch.messages) m.ack();
  },
};
