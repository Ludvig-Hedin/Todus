// Prints the guard's current view of account usage and whether it would trip.
// Usage: bun apps/budget-guard/scripts/report.ts

import { decide, METERS, AI_DAILY_FREE_NEURONS, type MeterKey } from '../src/meters';
import { readSnapshot } from '../src/usage';
import { ACCOUNT_ID, localToken } from './token';

const snapshot = await readSnapshot(fetch, localToken(), ACCOUNT_ID);
const decision = decide(snapshot);

const rows = (Object.keys(METERS) as MeterKey[]).map((key) => {
  const value = snapshot.window[key] ?? 0;
  return {
    meter: key,
    last31d: Number(value.toFixed(3)),
    lastHour: Number((snapshot.hour[key] ?? 0).toFixed(3)),
    ofAllowance: `${((value / METERS[key].included) * 100).toFixed(2)}%`,
  };
});
console.table(rows);
console.log('Workers AI neurons per day (max):', Math.max(0, ...snapshot.aiNeuronsByDay), `/ ${AI_DAILY_FREE_NEURONS}`);
console.log('Estimated charge above plan: $' + decision.overageUsd.toFixed(4));
console.log('Worst meter:', decision.worstFraction.key, `${(decision.worstFraction.fraction * 100).toFixed(2)}%`);
console.log(decision.trip ? `WOULD TRIP: ${decision.reasons.join(' | ')}` : 'OK: would not trip');
