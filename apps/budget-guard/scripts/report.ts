// Operational summary: monitoring health, estimated bill, cost drivers, policy and enforcement.
// Usage: bun apps/budget-guard/scripts/report.ts
import { CloudflareApi } from '../src/actions';
import { decide, periodStart, STAGES } from '../src/firewall';
import { buildInventory, inventoryFindings } from '../src/inventory';
import { firewallConfig } from '../src/index';
import { assess, pct } from '../src/monitor';
import { parsePlan } from '../src/plan';
import { readAll } from '../src/usage';
import { kvClient, NAMESPACES } from './kv';
import { ACCOUNT_ID, localToken } from './token';

const token = localToken();
const config = new Function(`return (${await Bun.file(new URL('../wrangler.jsonc', import.meta.url)).text()})`)();
const env = { ...config.vars, STATE: null as any, CF_API_TOKEN: token };
const kv = kvClient(NAMESPACES.production, token);
const state = JSON.parse((await kv.get('monitor/state')) ?? 'null');
const enf = JSON.parse((await kv.get('enforcement/state')) ?? 'null');
const approval = JSON.parse((await kv.get('enforcement/approval')) ?? 'null');

console.log('== Monitoring');
console.log('Status:', state?.status ?? 'no state', '| last good reading:', state?.lastSuccessAt ?? '-', '| heartbeat:', state?.writtenAt ?? '-');
if (state?.lastError) console.log('Recent error:', state.lastError, 'since', state.failingSince);
if (state?.lastNotification) console.log('Last email:', state.lastNotification.at, state.lastNotification.subject, state.lastNotification.ok ? 'sent' : 'FAILED');

const cfg = firewallConfig(env);
const now = new Date();
const read = await readAll(fetch, token, ACCOUNT_ID, now, { windowStart: cfg.plan === 'paid' ? periodStart(now, cfg.billingAnchorDay) : undefined });
const inv = await buildInventory(new CloudflareApi(fetch, token, ACCOUNT_ID, 10_000), now);
const d = decide(read.snapshot, read.attribution, inv, cfg, state?.trackers ?? {}, approval);
const e = d.estimate;
console.log(`\n== Estimated bill (${cfg.plan}, ${e.periodStart.slice(0, 10)} to ${e.periodEnd.slice(0, 10)}; ESTIMATE from analytics)`);
console.log(`So far $${e.totalUsd.toFixed(2)} (fixed $${cfg.fixedUsd}) | in 1 h $${e.nextHourUsd.toFixed(2)} | period end $${e.periodEndUsd.toFixed(2)} | $${e.usdPerHour.toFixed(4)}/h`);
console.log('By service now:', JSON.stringify(e.now.byService), '| at period end:', JSON.stringify(e.atPeriodEnd.byService));
console.log(`Stage: ${STAGES[d.stage].name} | in 1 h: ${STAGES[d.velocityStage].name} | acting: ${STAGES[d.actingStage].name}`);
console.log('Offenders:', d.offenders.map((o) => `${o.worker} (${o.service})`).join(', ') || 'none', '| anomalies:', d.anomalies.map((a) => a.worker).join(', ') || 'none');
console.log('Would cut now:', Object.entries(d.targets).map(([w, t]) => `${w}:${t.level}`).join(', ') || 'nothing', d.pending.length ? `| pending: ${d.pending.join('; ')}` : '');

const a = assess(read.snapshot, parsePlan(env.PLAN));
console.log('\n== Included amounts');
console.table([...a.findings].sort((x, y) => y.fraction - x.fraction).slice(0, 10).map((f) => ({ meter: f.label, used: Number(f.value.toPrecision(5)), included: f.limit, share: pct(f.fraction), level: f.level })));

const f = inventoryFindings(inv);
console.log('\n== Inventory');
console.table(Object.values(inv.workers).sort((x, y) => x.priority - y.priority || x.name.localeCompare(y.name)).map((w) => ({ worker: w.name, priority: w.priority, registered: w.registered, cpuLimitMs: w.cpuLimitMs ?? '-', settingsLocked: w.latestIsDeployed === false, crons: '', kv: w.kv.length, d1: w.d1.length, r2: w.r2.join(','), do: w.doNamespaces.length, ai: w.ai })));
console.log('Unregistered:', f.unregistered.join(', ') || 'none', '| no CPU limit:', f.noCpuLimit.join(', ') || 'none');

console.log('\n== Enforcement');
console.log('Switch:', env.ENFORCEMENT === 'on' ? 'ON' : 'off', '| code swap:', env.ENFORCEMENT_STUB === 'on' ? 'ON' : 'off');
console.log('Cut now:', JSON.stringify(enf?.cuts ?? {}));
console.log('Approval:', JSON.stringify(approval));
