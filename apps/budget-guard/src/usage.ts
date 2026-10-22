// Reads account-wide usage from the Cloudflare GraphQL Analytics API.
// Every dataset is queried for the whole account, so other Workers on the same bill count too.
//
// The API allows 300 dataset reads ("nodes") per 5 minutes per user or token. One run reads
// 19 nodes in two HTTP requests: running sums are grouped by hour over the trailing 31 days, so
// the same rows give both the 31-day total and the most recent hours.

import { kvMeter, LOG_EVENTS_PER_REQUEST, r2Class, type MeterKey, type Snapshot, type Usage } from './meters';

const GRAPHQL_URL = 'https://api.cloudflare.com/client/v4/graphql';
export const WINDOW_DAYS = 31;
/** Hours counted as "recent" for the burst rule: the current partial hour plus the one before. */
const RECENT_HOURS = 2;

type Fetch = typeof fetch;

const H = 'datetimeHour';
export const SUMS = `
  w: workersInvocationsAdaptive(limit: 1000, filter: $f) { sum { requests cpuTimeUs } dimensions { ${H} } }
  pf: pagesFunctionsInvocationsAdaptiveGroups(limit: 1000, filter: $f) { sum { requests } dimensions { ${H} } }
  doi: durableObjectsInvocationsAdaptiveGroups(limit: 1000, filter: $f) { sum { requests } dimensions { ${H} } }
  dop: durableObjectsPeriodicGroups(limit: 1000, filter: $f) {
    sum { duration rowsRead rowsWritten storageReadUnits storageWriteUnits storageDeletes } dimensions { ${H} }
  }
  kv: kvOperationsAdaptiveGroups(limit: 10000, filter: $f) { sum { requests } dimensions { ${H} actionType } }
  r2: r2OperationsAdaptiveGroups(limit: 10000, filter: $f) { sum { requests } dimensions { ${H} actionType } }
  q: queueMessageOperationsAdaptiveGroups(limit: 1000, filter: $f) { sum { billableOperations } dimensions { ${H} } }
  vq: vectorizeV2QueriesAdaptiveGroups(limit: 1000, filter: $f) { sum { queriedVectorDimensions } dimensions { ${H} } }
  d1: d1AnalyticsAdaptiveGroups(limit: 1000, filter: $f) { sum { rowsRead rowsWritten } dimensions { ${H} } }
  wf: workflowsAdaptiveGroups(limit: 1000, filter: $f) { sum { cpuTime stepCount } dimensions { ${H} } }
  br: browserRenderingBrowserTimeUsageAdaptiveGroups(limit: 1000, filter: $f) { sum { totalSessionDurationMs } dimensions { ${H} } }
  ct: containersUsageAdaptiveGroups(limit: 1000, filter: $f) { sum { cpuTimeSec } dimensions { ${H} } }
  ai: aiInferenceAdaptiveGroups(limit: 1000, filter: $f) { sum { totalNeurons } dimensions { ${H} } }
`;

// Storage levels: newest sample per bucket / namespace / index within the last day.
export const LEVELS = `
  r2s: r2StorageAdaptiveGroups(limit: 5000, filter: $f, orderBy: [datetime_DESC]) {
    max { payloadSize metadataSize } dimensions { bucketName datetime }
  }
  kvs: kvStorageAdaptiveGroups(limit: 5000, filter: $f, orderBy: [datetime_DESC]) {
    max { byteCount } dimensions { namespaceId datetime }
  }
  dos: durableObjectsStorageGroups(limit: 5000, filter: $f, orderBy: [datetime_DESC]) {
    max { storedBytes } dimensions { datetime }
  }
  dosql: durableObjectsSqlStorageGroups(limit: 5000, filter: $f, orderBy: [datetime_DESC]) {
    max { storedBytes } dimensions { namespaceId datetime }
  }
  vs: vectorizeV2StorageAdaptiveGroups(limit: 5000, filter: $f, orderBy: [datetime_DESC]) {
    max { storedVectorDimensions } dimensions { indexName datetime }
  }
  d1s: d1StorageAdaptiveGroups(limit: 5000, filter: $f, orderBy: [datetime_DESC]) {
    max { databaseSizeBytes } dimensions { databaseId datetime }
  }
`;

/** Number of dataset reads one run costs against the GraphQL quota. */
export const NODES_PER_RUN = (SUMS.match(/:\s*\w+\(/g) ?? []).length + (LEVELS.match(/:\s*\w+\(/g) ?? []).length;

// GraphQL filter input types differ per dataset, so the filter is inlined instead of typed.
function inline(body: string, from: Date, to: Date): string {
  const f = `{ datetime_geq: "${from.toISOString()}", datetime_leq: "${to.toISOString()}" }`;
  return body.replaceAll('$f', f);
}

export class UsageReadError extends Error {
  constructor(
    message: string,
    /** Rate limits and 5xx are expected to clear on their own. */
    readonly transient = false,
  ) {
    super(message);
  }
}

async function gql(fetchFn: Fetch, token: string, accountId: string, body: string): Promise<Record<string, any>> {
  const res = await fetchFn(GRAPHQL_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      query: `query ($a: String!) { viewer { accounts(filter: { accountTag: $a }) { ${body} } } }`,
      variables: { a: accountId },
    }),
  });
  if (!res.ok) throw new UsageReadError(`GraphQL HTTP ${res.status}`, res.status === 429 || res.status >= 500);
  const json = (await res.json()) as any;
  if (json.errors?.length) {
    const message = json.errors.map((e: any) => e.message).join('; ');
    throw new UsageReadError(`GraphQL: ${message}`, /rate limit/i.test(message));
  }
  const account = json.data?.viewer?.accounts?.[0];
  if (!account) throw new UsageReadError('GraphQL: account missing from response');
  return account;
}

function num(value: unknown, what: string): number {
  if (value === undefined || value === null) return 0;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) throw new UsageReadError(`GraphQL: bad number for ${what}: ${value}`);
  return n;
}

/** Row limit per alias, read from the query text. A full page means rows were cut off. */
const LIMITS: Record<string, number> = Object.fromEntries(
  [...(SUMS + LEVELS).matchAll(/(\w+):\s*\w+\(limit:\s*(\d+)/g)].map((m) => [m[1], Number(m[2])]),
);

function rowsOf(account: Record<string, any>, alias: string): any[] {
  const rows = account[alias];
  if (!Array.isArray(rows)) throw new UsageReadError(`GraphQL: ${alias} missing`);
  if (rows.length >= (LIMITS[alias] ?? Infinity)) {
    throw new UsageReadError(`GraphQL: ${alias} hit its ${LIMITS[alias]} row limit, totals would be too low`);
  }
  return rows;
}

export interface Sums {
  window: Usage;
  recent: Usage;
  aiNeuronsByDay: number[];
  aiNeuronsRecent: number;
}

/** Turns hour-grouped rows into 31-day totals plus totals for the most recent hours. */
export function parseSums(account: Record<string, any>, now: Date): Sums {
  const window: Usage = {};
  const recent: Usage = {};
  const recentFrom = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), now.getUTCHours()) -
    (RECENT_HOURS - 1) * 3_600_000;

  const isRecent = (row: any) => {
    const t = Date.parse(row.dimensions?.[H] ?? '');
    // A row without a readable hour counts as recent, so it can only make the guard stricter.
    return !Number.isFinite(t) || t >= recentFrom;
  };
  const add = (row: any, key: MeterKey, value: number) => {
    window[key] = (window[key] ?? 0) + value;
    if (isRecent(row)) recent[key] = (recent[key] ?? 0) + value;
  };

  // The guard's own cron runs every minute, so the account always has Worker invocations in
  // the last hours. None at all means analytics are stale or broken, not that usage is zero.
  const freshFrom = recentFrom - 2 * 3_600_000;
  if (!rowsOf(account, 'w').some((row) => Date.parse(row.dimensions?.[H] ?? '') >= freshFrom)) {
    throw new UsageReadError('GraphQL: no Worker invocations in the last hours, analytics look stale', true);
  }

  for (const row of rowsOf(account, 'w')) {
    const requests = num(row.sum?.requests, 'workers requests');
    add(row, 'workers_requests', requests);
    add(row, 'workers_logs_events', requests * LOG_EVENTS_PER_REQUEST);
    add(row, 'workers_cpu_ms', num(row.sum?.cpuTimeUs, 'workers cpu') / 1000);
  }
  for (const row of rowsOf(account, 'pf')) {
    const requests = num(row.sum?.requests, 'pages requests');
    add(row, 'workers_requests', requests);
    add(row, 'workers_logs_events', requests * LOG_EVENTS_PER_REQUEST);
  }
  for (const row of rowsOf(account, 'doi')) add(row, 'do_requests', num(row.sum?.requests, 'do requests'));
  for (const row of rowsOf(account, 'dop')) {
    add(row, 'do_duration_gbs', num(row.sum?.duration, 'do duration'));
    add(row, 'do_rows_read', num(row.sum?.rowsRead, 'do rows read'));
    add(row, 'do_rows_written', num(row.sum?.rowsWritten, 'do rows written'));
    add(row, 'do_kv_read_units', num(row.sum?.storageReadUnits, 'do read units'));
    add(row, 'do_kv_write_units', num(row.sum?.storageWriteUnits, 'do write units'));
    add(row, 'do_kv_deletes', num(row.sum?.storageDeletes, 'do deletes'));
  }
  for (const row of rowsOf(account, 'kv')) {
    add(row, kvMeter(String(row.dimensions?.actionType ?? '')), num(row.sum?.requests, 'kv requests'));
  }
  for (const row of rowsOf(account, 'r2')) {
    const cls = r2Class(String(row.dimensions?.actionType ?? ''));
    const n = num(row.sum?.requests, 'r2 requests');
    if (cls === 'a') add(row, 'r2_class_a', n);
    if (cls === 'b') add(row, 'r2_class_b', n);
  }
  for (const row of rowsOf(account, 'q')) add(row, 'queue_ops', num(row.sum?.billableOperations, 'queue ops'));
  for (const row of rowsOf(account, 'vq')) {
    add(row, 'vectorize_queried_dims', num(row.sum?.queriedVectorDimensions, 'vectorize'));
  }
  for (const row of rowsOf(account, 'd1')) {
    add(row, 'd1_rows_read', num(row.sum?.rowsRead, 'd1 rows read'));
    add(row, 'd1_rows_written', num(row.sum?.rowsWritten, 'd1 rows written'));
  }
  for (const row of rowsOf(account, 'wf')) {
    // Workflows cpuTime is reported in microseconds like the other CPU fields.
    add(row, 'workflows_cpu_ms', num(row.sum?.cpuTime, 'workflows cpu') / 1000);
    add(row, 'workflows_steps', num(row.sum?.stepCount, 'workflows steps'));
  }
  for (const row of rowsOf(account, 'br')) {
    add(row, 'browser_hours', num(row.sum?.totalSessionDurationMs, 'browser') / 3_600_000);
  }
  for (const row of rowsOf(account, 'ct')) add(row, 'containers_vcpu_s', num(row.sum?.cpuTimeSec, 'containers'));

  const byDay = new Map<string, number>();
  let aiNeuronsRecent = 0;
  for (const row of rowsOf(account, 'ai')) {
    const neurons = num(row.sum?.totalNeurons, 'ai neurons');
    const day = String(row.dimensions?.[H] ?? '').slice(0, 10) || 'unknown';
    byDay.set(day, (byDay.get(day) ?? 0) + neurons);
    if (isRecent(row)) aiNeuronsRecent += neurons;
  }

  return { window, recent, aiNeuronsByDay: [...byDay.values()], aiNeuronsRecent };
}

/** Sum the newest sample per key, so each bucket / namespace / index is counted once. */
function latestPerKey(rows: any[], keyField: string | null, valueOf: (row: any) => number): number {
  const seen = new Set<string>();
  let total = 0;
  for (const row of rows) {
    const key = keyField ? String(row.dimensions?.[keyField] ?? '') : 'all';
    if (seen.has(key)) continue;
    seen.add(key);
    total += valueOf(row);
  }
  return total;
}

const GB = 1e9;

export function parseLevels(account: Record<string, any>): Usage {
  return {
    r2_storage_gb:
      latestPerKey(rowsOf(account, 'r2s'), 'bucketName', (r) =>
        num(r.max?.payloadSize, 'r2 payload') + num(r.max?.metadataSize, 'r2 metadata'),
      ) / GB,
    kv_storage_gb: latestPerKey(rowsOf(account, 'kvs'), 'namespaceId', (r) => num(r.max?.byteCount, 'kv bytes')) / GB,
    do_kv_storage_gb: latestPerKey(rowsOf(account, 'dos'), null, (r) => num(r.max?.storedBytes, 'do bytes')) / GB,
    do_sql_storage_gb:
      latestPerKey(rowsOf(account, 'dosql'), 'namespaceId', (r) => num(r.max?.storedBytes, 'do sql bytes')) / GB,
    vectorize_stored_dims: latestPerKey(rowsOf(account, 'vs'), 'indexName', (r) =>
      num(r.max?.storedVectorDimensions, 'vectorize dims'),
    ),
    d1_storage_gb:
      latestPerKey(rowsOf(account, 'd1s'), 'databaseId', (r) => num(r.max?.databaseSizeBytes, 'd1 bytes')) / GB,
  };
}

export async function readSnapshot(fetchFn: Fetch, token: string, accountId: string, now = new Date()): Promise<Snapshot> {
  const windowStart = new Date(now.getTime() - WINDOW_DAYS * 86_400_000);
  const dayStart = new Date(now.getTime() - 86_400_000);

  const [sumsAccount, levelsAccount] = await Promise.all([
    gql(fetchFn, token, accountId, inline(SUMS, windowStart, now)),
    gql(fetchFn, token, accountId, inline(LEVELS, dayStart, now)),
  ]);

  const sums = parseSums(sumsAccount, now);
  return {
    window: { ...sums.window, ...parseLevels(levelsAccount) },
    hour: sums.recent,
    aiNeuronsByDay: sums.aiNeuronsByDay,
    aiNeuronsHour: sums.aiNeuronsRecent,
  };
}
