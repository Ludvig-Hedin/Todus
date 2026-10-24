// Independent watchdog. Runs on the owner's Mac (launchd, every 15 minutes), outside the
// Cloudflare account it watches, so it still works if the guard Worker stops running.
//
// It checks that the guard's heartbeat is recent, reads usage itself, applies the same firewall
// rules, and notifies through macOS notifications (an independent channel from the guard's
// email). It only cuts when WATCHDOG_ENFORCE=on AND the guard is silent AND the confirmed stage
// is emergency ($20) or higher. Default: notify only.
//
//   bun apps/budget-guard/scripts/watchdog.ts            # one check
//   scripts/install-watchdog.sh                          # run every 15 minutes via launchd
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { CloudflareApi, killAll } from '../src/actions';
import { decide, periodStart, STAGES } from '../src/firewall';
import { buildInventory } from '../src/inventory';
import { firewallConfig, HEARTBEAT_MS, persistVerified } from '../src/index';
import { readAll } from '../src/usage';
import { kvClient, NAMESPACES } from './kv';
import { ACCOUNT_ID, localToken } from './token';

const LOG = join(homedir(), 'Library/Logs/cf-budget-watchdog.log');
const MEMO = join(homedir(), '.cf-budget-watchdog.json');
const REPEAT_MS = 6 * 3_600_000;
const now = new Date();
const memo: Record<string, string> = existsSync(MEMO) ? JSON.parse(readFileSync(MEMO, 'utf8')) : {};
const log = (line: string) => appendFileSync(LOG, `${now.toISOString()} ${line}\n`);

function notify(key: string, title: string, text: string) {
  log(`${title}: ${text}`);
  if (memo[key] && now.getTime() - Date.parse(memo[key]) < REPEAT_MS) return;
  memo[key] = now.toISOString();
  const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  try {
    execFileSync('osascript', ['-e', `display notification "${esc(text)}" with title "${esc(title)}" sound name "Sosumi"`]);
  } catch {
    /* logged above */
  }
}

// Wrangler refreshes its OAuth token when it runs; the token never leaves this Mac.
try {
  execFileSync('node', [join(import.meta.dir, '../../../node_modules/wrangler/bin/wrangler.js'), 'whoami'], { stdio: 'ignore', timeout: 60_000 });
} catch {
  /* an expired token shows up below as an API error */
}

try {
  const token = localToken();
  const kv = kvClient(NAMESPACES.production, token);
  const state = JSON.parse((await kv.get('monitor/state')) ?? 'null');
  const silentFor = state?.writtenAt ? now.getTime() - Date.parse(state.writtenAt) : Infinity;
  const guardSilent = silentFor > HEARTBEAT_MS + 15 * 60_000;
  if (guardSilent) notify('silent', 'Cloudflare budget guard is silent', `No heartbeat for ${Math.round(silentFor / 60_000)} min. Check the todus-budget-guard Worker.`);
  else if (state?.status === 'degraded') notify('degraded', 'Cloudflare budget guard degraded', `Cannot read usage: ${state.lastError ?? 'unknown'}`);

  const config = new Function(`return (${readFileSync(join(import.meta.dir, '../wrangler.jsonc'), 'utf8')})`)();
  const cfg = firewallConfig({ ...config.vars } as any);
  const read = await readAll(fetch, token, ACCOUNT_ID, now, { windowStart: cfg.plan === 'paid' ? periodStart(now, cfg.billingAnchorDay) : undefined });
  const api = new CloudflareApi(fetch, token, ACCOUNT_ID, 10_000);
  const inv = await buildInventory(api, now);
  const approval = JSON.parse((await kv.get('enforcement/approval')) ?? 'null');
  const trackers = memo.trackers ? JSON.parse(memo.trackers) : {};
  const d = decide(read.snapshot, read.attribution, inv, cfg, trackers, approval);
  memo.trackers = JSON.stringify(d.trackers);
  const e = d.estimate;
  log(`estimate $${e.totalUsd.toFixed(2)} next-hour $${e.nextHourUsd.toFixed(2)} stage ${STAGES[d.stage].name} acting ${STAGES[d.actingStage].name} guard ${guardSilent ? 'SILENT' : 'ok'}`);
  if (d.stage >= 1 || d.velocityStage >= 1 || d.offenders.length) {
    notify(`stage:${e.periodStart}:${Math.max(d.stage, d.velocityStage)}`, `Cloudflare about $${e.totalUsd.toFixed(2)} this month`, `In 1 h: $${e.nextHourUsd.toFixed(2)}. Stage ${STAGES[Math.max(d.stage, d.velocityStage)].name}. ${d.offenders.map((o) => o.worker).join(', ')}`);
  }

  const targets = Object.fromEntries(Object.entries(d.targets).map(([w, t]) => [w, t.level]));
  if (guardSilent && d.actingStage >= 4 && Object.keys(targets).length) {
    if (process.env.WATCHDOG_ENFORCE === 'on') {
      const r = await killAll(api, (saved) => persistVerified(kv as any, saved, now), targets, { stubAllowed: process.env.WATCHDOG_STUB === 'on' });
      notify(`cut:${now.toISOString().slice(0, 13)}`, 'Watchdog cut Cloudflare Workers', `${r.actions.length} actions, ${r.errors.length} errors. Guard was silent.`);
    } else {
      notify('would-cut', 'Watchdog: guard silent in an emergency', `Would cut ${Object.keys(targets).length} Workers. Enforcement is off on this Mac.`);
    }
  }
} catch (error) {
  notify('error', 'Cloudflare watchdog could not check', (error as Error).message.slice(0, 180));
}
writeFileSync(MEMO, JSON.stringify(memo));
