// Cost firewall decision engine. Pure: snapshot + attribution + inventory in, decision out.
//
// Owner decision, 2026-10-24: target at most $25 a billing month in total, including the $5
// Workers Paid subscription. Cloudflare has no hard cap, so every figure here is an ESTIMATE from
// usage analytics (the billing API is not readable with this token). The stages are operational
// triggers, not a guarantee.

import { CUT_RANK, type CutLevel } from './actions';
import type { Inventory, WorkerInfo } from './inventory';
import { costOf, METERS, SERVICE_OF, type Cost, type MeterKey, type Service, type Snapshot, type Usage } from './meters';
import { assess } from './monitor';
import type { Plan } from './plan';
import type { Attribution } from './usage';

export const STAGES = [
  { usd: 0, name: 'normal' },
  { usd: 10, name: 'warning' },
  { usd: 15, name: 'restrict' },
  { usd: 18, name: 'stop-nonessential' },
  { usd: 20, name: 'emergency' },
  { usd: 22, name: 'comprehensive' },
  { usd: 25, name: 'ceiling' },
] as const;
export type StageIndex = 0 | 1 | 2 | 3 | 4 | 5 | 6;

/** What each stage cuts, per priority. Higher stages include everything below them. */
const STAGE_CUTS: Record<StageIndex, Partial<Record<1 | 2 | 3, CutLevel>>> = {
  0: {},
  1: {},
  2: { 1: 'background', 2: 'background' },
  3: { 1: 'ingress', 2: 'ingress' },
  4: { 1: 'stub', 2: 'stub', 3: 'background' },
  5: { 1: 'stub', 2: 'stub', 3: 'ingress' },
  6: { 1: 'stub', 2: 'stub', 3: 'stub' },
};

export interface FirewallConfig {
  plan: Plan;
  /** Fixed monthly fees in USD (Workers Paid: 5). */
  fixedUsd: number;
  /** Day of the month the billing period starts (UTC). */
  billingAnchorDay: number;
  /** Overage budget per service in USD for one billing period. */
  serviceBudgets: Partial<Record<Service, number>>;
  /** Cost growth per hour that counts as extreme and is acted on without a second reading. */
  extremeUsdPerHour: number;
  /** Anomaly: projected extra cost to the end of the period attributable to one Worker. */
  anomalyUsd: number;
  /** Anomaly: requests per hour must also be at least this, and this many times the baseline. */
  anomalyMinRequestsPerHour: number;
  anomalyFactor: number;
}

export const DEFAULT_SERVICE_BUDGETS: Partial<Record<Service, number>> = {
  workers: 4,
  durable_objects: 4,
  kv: 2,
  d1: 2,
  r2: 3,
  queues: 1,
  workflows: 1,
  ai: 2,
  vectorize: 0.5,
  browser: 0.5,
  containers: 0,
};

export const DEFAULT_FIREWALL: FirewallConfig = {
  plan: 'paid',
  fixedUsd: 5,
  billingAnchorDay: 24,
  serviceBudgets: DEFAULT_SERVICE_BUDGETS,
  extremeUsdPerHour: 1,
  anomalyUsd: 2,
  anomalyMinRequestsPerHour: 50_000,
  anomalyFactor: 20,
};

export function periodStart(now: Date, anchorDay: number): Date {
  const clamp = (y: number, m: number) => Math.min(anchorDay, new Date(Date.UTC(y, m + 1, 0)).getUTCDate());
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth();
  const thisMonth = new Date(Date.UTC(y, m, clamp(y, m)));
  if (thisMonth.getTime() <= now.getTime()) return thisMonth;
  return new Date(Date.UTC(y, m - 1, clamp(y, m - 1)));
}

export function periodEnd(start: Date, anchorDay: number): Date {
  const y = start.getUTCFullYear();
  const m = start.getUTCMonth() + 1;
  const day = Math.min(anchorDay, new Date(Date.UTC(y, m + 1, 0)).getUTCDate());
  return new Date(Date.UTC(y, m, day));
}

export const stageFor = (usd: number): StageIndex => {
  let s: StageIndex = 0;
  STAGES.forEach((st, i) => {
    if (usd >= st.usd) s = i as StageIndex;
  });
  return s;
};

/** Paid bills every meter; Free bills R2 only. */
export const billableOn = (plan: Plan) => (key: MeterKey) => plan === 'paid' || key.startsWith('r2_');

function add(usage: Usage, rate: Usage, hours: number): Usage {
  const out: Usage = { ...usage };
  for (const key of Object.keys(rate) as MeterKey[]) {
    if (METERS[key].level) continue;
    out[key] = (out[key] ?? 0) + (rate[key] ?? 0) * hours;
  }
  return out;
}

export interface Estimate {
  periodStart: string;
  periodEnd: string;
  /** Fixed fees plus estimated overage so far this period. */
  totalUsd: number;
  /** The same in one hour at the current rate. */
  nextHourUsd: number;
  /** The same at the end of the period at the current rate. */
  periodEndUsd: number;
  /** Cost growth per hour at the current rate. */
  usdPerHour: number;
  now: Cost;
  nextHour: Cost;
  atPeriodEnd: Cost;
}

export function estimate(snapshot: Snapshot, cfg: FirewallConfig): Estimate {
  const now = new Date(snapshot.at);
  const start = periodStart(now, cfg.billingAnchorDay);
  const end = periodEnd(start, cfg.billingAnchorDay);
  const hoursLeft = Math.max(0, (end.getTime() - now.getTime()) / 3_600_000);
  const span = snapshot.hourSpan > 0 ? snapshot.hourSpan : 1;
  const rate: Usage = {};
  for (const key of Object.keys(snapshot.hour) as MeterKey[]) rate[key] = (snapshot.hour[key] ?? 0) / span;
  const aiRate = snapshot.aiNeuronsHour / span;
  const billable = billableOn(cfg.plan);
  const ai = cfg.plan === 'paid';

  const today = now.toISOString().slice(0, 10);
  // aiNeuronsByDay has no day labels; the largest day is the conservative choice for "today".
  const aiDays = [...snapshot.aiNeuronsByDay];
  const todayIndex = aiDays.length ? aiDays.indexOf(Math.max(...aiDays)) : -1;
  const aiNextHour = aiDays.length ? aiDays.map((n, i) => (i === todayIndex ? n + aiRate : n)) : [aiRate];
  const aiPeriodEnd = [...aiNextHour, ...Array.from({ length: Math.ceil(hoursLeft / 24) }, () => aiRate * 24)];
  void today;

  const costNow = costOf(snapshot.window, snapshot.aiNeuronsByDay, billable, ai);
  const costNextHour = costOf(add(snapshot.window, rate, 1), aiNextHour, billable, ai);
  const costEnd = costOf(add(snapshot.window, rate, hoursLeft), aiPeriodEnd, billable, ai);
  return {
    periodStart: start.toISOString(),
    periodEnd: end.toISOString(),
    totalUsd: cfg.fixedUsd + costNow.total,
    nextHourUsd: cfg.fixedUsd + costNextHour.total,
    periodEndUsd: cfg.fixedUsd + costEnd.total,
    usdPerHour: costNextHour.total - costNow.total,
    now: costNow,
    nextHour: costNextHour,
    atPeriodEnd: costEnd,
  };
}

// ---------------------------------------------------------------------------------------------
// Attribution: which Worker drives each service

/** Recent-hours usage per Worker, mapped from resource ids through the inventory bindings. */
export function usageByWorker(attr: Attribution, inv: Inventory): Record<string, Usage> {
  const out: Record<string, Usage> = {};
  const addTo = (w: string, u: Usage | undefined) => {
    if (!u) return;
    const t = (out[w] ??= {});
    for (const [k, v] of Object.entries(u) as [MeterKey, number][]) t[k] = (t[k] ?? 0) + v;
  };
  for (const [script, u] of Object.entries(attr.scripts)) addTo(script, u);
  for (const w of Object.values(inv.workers)) {
    for (const id of w.kv) addTo(w.name, attr.kvNamespaces[id]);
    for (const id of w.d1) addTo(w.name, attr.d1Databases[id]);
    for (const b of w.r2) addTo(w.name, attr.r2Buckets[b]);
    for (const id of w.doNamespaces) addTo(w.name, attr.doNamespaces[id]);
    for (const id of w.queuesConsumed) addTo(w.name, attr.queues[id]);
    for (const name of w.workflows) addTo(w.name, attr.workflows[name]);
  }
  return out;
}

/** Share of a service's recent cost driven by each Worker, weighted by list price. */
export function serviceShares(byWorker: Record<string, Usage>, inv: Inventory): Partial<Record<Service, Record<string, number>>> {
  const totals: Partial<Record<Service, number>> = {};
  const per: Partial<Record<Service, Record<string, number>>> = {};
  for (const [w, u] of Object.entries(byWorker)) {
    for (const [k, v] of Object.entries(u) as [MeterKey, number][]) {
      const s = SERVICE_OF[k];
      const weight = v * METERS[k].pricePerUnit;
      totals[s] = (totals[s] ?? 0) + weight;
      (per[s] ??= {})[w] = (per[s]![w] ?? 0) + weight;
    }
  }
  const shares: Partial<Record<Service, Record<string, number>>> = {};
  for (const [s, ws] of Object.entries(per) as [Service, Record<string, number>][]) {
    const t = totals[s] ?? 0;
    if (t <= 0) continue;
    shares[s] = Object.fromEntries(Object.entries(ws).map(([w, x]) => [w, x / t]));
  }
  // Services without per-resource analytics: shared equally by the Workers bound to them.
  const bound = (pick: (w: WorkerInfo) => boolean) => Object.values(inv.workers).filter(pick).map((w) => w.name);
  for (const [s, pick] of [
    ['ai', (w: WorkerInfo) => w.ai],
    ['browser', (w: WorkerInfo) => w.browser],
    ['vectorize', (w: WorkerInfo) => w.vectorize],
  ] as const) {
    const names = bound(pick);
    if (names.length && !shares[s]) shares[s] = Object.fromEntries(names.map((n) => [n, 1 / names.length]));
  }
  return shares;
}

// ---------------------------------------------------------------------------------------------
// The decision

export interface Offender {
  worker: string;
  service: Service;
  share: number;
  /** Cost growth per hour attributed to this Worker. */
  usdPerHour: number;
  extreme: boolean;
  reason: string;
}

export interface Anomaly {
  worker: string;
  requestsPerHour: number;
  baselinePerHour: number;
  projectedUsd: number;
}

export interface UsedUp {
  key: string;
  label: string;
  service: Service;
  fraction: number;
  workers: string[];
}

/** Workers that use a service, from their bindings. Requests and CPU have no binding to go by. */
const BOUND: Partial<Record<Service, (w: WorkerInfo) => boolean>> = {
  r2: (w) => w.r2.length > 0,
  kv: (w) => w.kv.length > 0,
  d1: (w) => w.d1.length > 0,
  durable_objects: (w) => w.doNamespaces.length > 0,
  queues: (w) => w.queuesConsumed.length > 0,
  workflows: (w) => w.workflows.length > 0,
  ai: (w) => w.ai,
  browser: (w) => w.browser,
  vectorize: (w) => w.vectorize,
};

/**
 * Hard stop at 100% (owner decision 2026-12-02): every billable included amount that is used up
 * cuts the Workers that use that service. Recent users come first; when nothing used the service
 * in the last hours (for example stored data), every Worker bound to it. Projections never count.
 */
export function usedUpMeters(snapshot: Snapshot, attribution: Attribution, inventory: Inventory, plan: Plan): UsedUp[] {
  let findings;
  try {
    findings = assess(snapshot, plan).findings;
  } catch {
    return []; // a broken reading never causes a cut
  }
  const shares = serviceShares(usageByWorker(attribution, inventory), inventory);
  const out: UsedUp[] = [];
  for (const f of findings) {
    if (!f.billable || !(f.fraction >= 1)) continue;
    const service: Service = f.key === 'ai_neurons' ? 'ai' : SERVICE_OF[f.key as MeterKey];
    let workers = Object.entries(shares[service] ?? {}).filter(([, x]) => x > 0).map(([w]) => w);
    const bound = BOUND[service];
    if (!workers.length && bound) workers = Object.values(inventory.workers).filter(bound).map((w) => w.name);
    workers = workers.filter((w) => inventory.workers[w] && inventory.workers[w].priority !== 4).sort();
    out.push({ key: f.key, label: f.label, service, fraction: f.fraction, workers });
  }
  return out;
}

export interface Trackers {
  /** The previous successful reading. */
  last?: {
    at: string;
    periodStart: string;
    stage: StageIndex;
    velocityStage: StageIndex;
    offenders: string[];
    /** Since when the estimate has been at or above each stage, without a break. */
    stageSince?: Record<string, string>;
    velocitySince?: Record<string, string>;
    /** Since when each Worker has been a cost driver, without a break. */
    offenderSince?: Record<string, string>;
  };
  /** Current targeted cut level per Worker and when it was set, for step-by-step escalation. */
  offenderLevels?: Record<string, { level: CutLevel; at: string }>;
}

export interface Approval {
  /** When the owner approved the restore. Targeted cuts set before this are cleared. */
  at: string;
  /** Billing period the approval applies to. */
  periodStart: string;
  /** The owner restored at this stage; only a higher stage acts again this period. */
  approvedStage: StageIndex;
  /** Workers exempt from targeted cuts until the given time. */
  exemptUntil?: Record<string, string>;
}

export interface Target {
  level: CutLevel;
  reasons: string[];
}

export interface Decision {
  estimate: Estimate;
  stage: StageIndex;
  velocityStage: StageIndex;
  /** The stage whose cuts apply this run after confirmation and approval. */
  actingStage: StageIndex;
  extreme: boolean;
  overBudget: Array<{ service: Service; usd: number; nextHourUsd: number; budget: number }>;
  offenders: Offender[];
  anomalies: Anomaly[];
  /** Billable included amounts at or over 100%, and the Workers cut for each (hard stop). */
  usedUp: UsedUp[];
  targets: Record<string, Target>;
  /** Cuts that wait for a second reading. */
  pending: string[];
  trackers: Trackers;
}

/** A second reading at least this much later confirms a stage or an offender. */
export const CONFIRM_MS = 4 * 60_000;
/**
 * A targeted cut escalates only after it has been in place this long and the Worker still
 * drives the cost. Attribution covers the last one to two hours, so a shorter wait would still
 * see the traffic from before the cut.
 */
export const ESCALATE_AFTER_MS = 2 * 3_600_000;

const raise = (targets: Record<string, Target>, worker: string, level: CutLevel, reason: string) => {
  const t = targets[worker];
  if (!t) targets[worker] = { level, reasons: [reason] };
  else {
    if (CUT_RANK[level] > CUT_RANK[t.level]) t.level = level;
    t.reasons.push(reason);
  }
};

const nextLevel = (l: CutLevel | undefined, first: CutLevel): CutLevel =>
  !l ? first : l === 'background' ? 'ingress' : 'stub';

export function decide(
  snapshot: Snapshot,
  attribution: Attribution,
  inventory: Inventory,
  cfg: FirewallConfig,
  trackers: Trackers,
  approval: Approval | null,
): Decision {
  const est = estimate(snapshot, cfg);
  const now = new Date(snapshot.at);
  const stage = stageFor(est.totalUsd);
  const velocityStage = stageFor(est.nextHourUsd);
  const extreme = est.usdPerHour >= cfg.extremeUsdPerHour;

  const prev = trackers.last && trackers.last.periodStart === est.periodStart ? trackers.last : undefined;
  const iso = now.toISOString();
  /** Keeps "since" times for every level reached now; drops the rest (a break restarts the clock). */
  const since = (old: Record<string, string> | undefined, level: number) => {
    const out: Record<string, string> = {};
    for (let k = 1; k <= level; k++) out[k] = old?.[k] ?? iso;
    return out;
  };
  const confirmedLevel = (map: Record<string, string>) => {
    let best = 0;
    for (const [k, t] of Object.entries(map)) if (now.getTime() - Date.parse(t) >= CONFIRM_MS) best = Math.max(best, Number(k));
    return best;
  };
  const stageSince = since(prev?.stageSince, stage);
  const velocitySince = since(prev?.velocitySince, velocityStage);
  // A stage acts once it has lasted CONFIRM_MS across readings, or at once when cost grows at
  // an extreme rate. Elapsed time, not run counts, so late or duplicate runs change nothing.
  let actingStage: StageIndex = extreme
    ? (Math.max(stage, velocityStage) as StageIndex)
    : (Math.max(confirmedLevel(stageSince), confirmedLevel(velocitySince)) as StageIndex);
  const approvedStage = approval && approval.periodStart === est.periodStart ? approval.approvedStage : -1;
  const pending: string[] = [];
  if (Math.max(stage, velocityStage) > actingStage) pending.push(`stage ${STAGES[Math.max(stage, velocityStage)].name} waits for a second reading`);
  if (actingStage <= approvedStage) actingStage = 0;

  const targets: Record<string, Target> = {};
  const workers = Object.values(inventory.workers);
  for (const w of workers) {
    if (w.priority === 4) continue;
    const level = STAGE_CUTS[actingStage][w.priority as 1 | 2 | 3];
    if (level) raise(targets, w.name, level, `stage ${STAGES[actingStage].name} ($${est.totalUsd.toFixed(2)} so far, $${est.nextHourUsd.toFixed(2)} in an hour)`);
  }

  // Per-service budgets and the Workers behind them.
  const byWorker = usageByWorker(attribution, inventory);
  const shares = serviceShares(byWorker, inventory);
  const overBudget: Decision['overBudget'] = [];
  const offenders: Offender[] = [];
  for (const [s, budget] of Object.entries(cfg.serviceBudgets) as [Service, number][]) {
    const usd = est.now.byService[s] ?? 0;
    const nextHourUsd = est.nextHour.byService[s] ?? 0;
    const growth = nextHourUsd - usd;
    const over = usd >= budget && usd > 0 ? true : nextHourUsd > budget;
    const extremeService = growth >= cfg.extremeUsdPerHour;
    if (!over && !extremeService) continue;
    overBudget.push({ service: s, usd, nextHourUsd, budget });
    const ranked = Object.entries(shares[s] ?? {})
      .filter(([, share]) => share >= 0.2)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3);
    for (const [worker, share] of ranked) {
      offenders.push({
        worker,
        service: s,
        share,
        usdPerHour: growth * share,
        extreme: growth * share >= cfg.extremeUsdPerHour,
        reason: `${s} $${usd.toFixed(2)} of a $${budget} budget, $${nextHourUsd.toFixed(2)} in an hour; ${worker} drives ${(share * 100).toFixed(0)}%`,
      });
    }
  }

  // Anomalies: a Worker far above its own baseline with a meaningful projected cost.
  const anomalies: Anomaly[] = [];
  const hoursLeft = Math.max(0, (Date.parse(est.periodEnd) - now.getTime()) / 3_600_000);
  const span = snapshot.hourSpan > 0 ? snapshot.hourSpan : 1;
  for (const w of workers) {
    const requestsPerHour = (attribution.scripts[w.name]?.workers_requests ?? 0) / span;
    if (requestsPerHour < cfg.anomalyMinRequestsPerHour) continue;
    const days = Object.entries(attribution.dailyRequests[w.name] ?? {}).filter(([d]) => d < now.toISOString().slice(0, 10));
    const baselinePerHour = days.length ? days.reduce((t, [, n]) => t + n, 0) / days.length / 24 : 0;
    if (baselinePerHour > 0 && requestsPerHour < cfg.anomalyFactor * baselinePerHour) continue;
    let projectedUsd = 0;
    for (const [s, ws] of Object.entries(shares) as [Service, Record<string, number>][]) {
      const extra = (est.atPeriodEnd.byService[s] ?? 0) - (est.now.byService[s] ?? 0);
      projectedUsd += extra * (ws[w.name] ?? 0);
    }
    // Requests alone are priced even inside the included amount, so a flood is never "free".
    projectedUsd = Math.max(projectedUsd, (requestsPerHour * hoursLeft * METERS.workers_requests.pricePerUnit));
    if (projectedUsd < cfg.anomalyUsd) continue;
    anomalies.push({ worker: w.name, requestsPerHour, baselinePerHour, projectedUsd });
  }

  // Targeted cuts: offenders first, regardless of priority, escalating one step per confirmed
  // reading. Anomalies count as offenders once their projected cost reaches $5.
  const offenderLevels: Record<string, { level: CutLevel; at: string }> = {};
  const candidates = new Map<string, { extreme: boolean; reason: string; anomalyOnly: boolean; usedUp?: boolean }>();
  for (const o of offenders) {
    const c = candidates.get(o.worker);
    candidates.set(o.worker, { extreme: (c?.extreme ?? false) || o.extreme, reason: c ? `${c.reason}; ${o.reason}` : o.reason, anomalyOnly: false, usedUp: c?.usedUp });
  }
  const usedUp = usedUpMeters(snapshot, attribution, inventory, cfg.plan);
  for (const u of usedUp) {
    const reason = `included amount used up: ${u.label} at ${(u.fraction * 100).toFixed(1)}%`;
    for (const worker of u.workers) {
      const c = candidates.get(worker);
      candidates.set(worker, { extreme: c?.extreme ?? false, reason: c ? `${c.reason}; ${reason}` : reason, anomalyOnly: false, usedUp: true });
    }
  }
  for (const a of anomalies) {
    if (a.projectedUsd < 5 || candidates.has(a.worker)) continue;
    candidates.set(a.worker, { extreme: false, anomalyOnly: true, reason: `anomaly: ${Math.round(a.requestsPerHour)} requests an hour vs ${Math.round(a.baselinePerHour)} usual, about $${a.projectedUsd.toFixed(2)} by period end` });
  }
  const offenderSince: Record<string, string> = {};
  for (const w of candidates.keys()) offenderSince[w] = prev?.offenderSince?.[w] ?? iso;
  for (const [worker, c] of candidates) {
    const info = inventory.workers[worker];
    if (!info || info.priority === 4) continue;
    const exempt = approval?.exemptUntil?.[worker];
    if (exempt && Date.parse(exempt) > now.getTime()) continue;
    const seenBefore = now.getTime() - Date.parse(offenderSince[worker]) >= CONFIRM_MS;
    const tracked = trackers.offenderLevels?.[worker];
    const current = tracked && !(approval && Date.parse(approval.at) > Date.parse(tracked.at)) ? tracked : undefined;
    // A used-up included amount is a hard stop: traffic and background work off at once, for
    // every priority (it still waits for the second reading, like every non-extreme cut).
    const first: CutLevel = info.priority === 3 && !c.usedUp ? (c.extreme ? 'ingress' : 'background') : 'ingress';
    if (!current && !c.extreme && !seenBefore) {
      pending.push(`${worker} waits for a second reading`);
      continue;
    }
    const escalate = current && now.getTime() - Date.parse(current.at) >= ESCALATE_AFTER_MS;
    let level = !current ? first : escalate ? nextLevel(current.level, first) : current.level;
    // Traffic alone (no service over budget) must not let anyone take an important app offline:
    // for priority 3 an anomaly only pauses background jobs. Budgets and dollar stages still apply.
    if (c.anomalyOnly && info.priority === 3) level = 'background';
    offenderLevels[worker] = { level, at: !current || level !== current.level ? now.toISOString() : current.at };
    raise(targets, worker, level, `offender: ${c.reason}`);
  }
  // A Worker that stopped driving cost keeps its cut (no automatic restore) but no longer escalates.
  for (const [worker, t] of Object.entries(trackers.offenderLevels ?? {})) {
    if (offenderLevels[worker]) continue;
    if (approval && Date.parse(approval.at) > Date.parse(t.at)) continue;
    offenderLevels[worker] = t;
    raise(targets, worker, t.level, 'earlier offender, kept until restored');
  }

  return {
    estimate: est,
    stage,
    velocityStage,
    actingStage,
    extreme,
    overBudget,
    offenders,
    anomalies,
    usedUp,
    targets,
    pending,
    trackers: {
      last: { at: snapshot.at, periodStart: est.periodStart, stage, velocityStage, offenders: [...candidates.keys()], stageSince, velocitySince, offenderSince },
      offenderLevels,
    },
  };
}
