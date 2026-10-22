import { currentAiUserId } from './ai-spend';
import { env } from '../env';

type Item = Record<string, unknown>;
const key = (userId: string, model: string, callId: string) =>
  `ai-response:${encodeURIComponent(userId)}:${encodeURIComponent(model)}:${encodeURIComponent(callId)}`;

/** Opaque reasoning stays server-side and can only be replayed by its owner. */
export async function restoreResponseState(
  input: unknown,
  model: string,
  owner?: string,
): Promise<unknown> {
  if (!Array.isArray(input)) return input;
  const userId = currentAiUserId(owner);
  const guard = env.AI_SPEND_GUARD.get(env.AI_SPEND_GUARD.idFromName('app'));
  const restored: Item[] = [];
  const emitted = new Set<string>();
  const lastUser = input.findLastIndex((item: Item) => item.role === 'user');
  for (const [index, item] of (input as Item[]).entries()) {
    if (item.type === 'function_call' && typeof item.call_id === 'string') {
      const stored = (await guard.getResponseState(key(userId, model, item.call_id))) as
        | Item[]
        | null;
      if (stored) {
        for (const output of stored) {
          const id = String(output.id ?? output.call_id ?? JSON.stringify(output));
          if (!emitted.has(id)) {
            restored.push(output);
            emitted.add(id);
          }
        }
        continue;
      }
      if (index > lastUser) throw new Error('AI_RESPONSE_STATE_EXPIRED');
    }
    if (item.type === 'function_call' && emitted.has(String(item.call_id))) continue;
    restored.push(item);
  }
  return restored;
}

export async function saveResponseState(
  items: Item[],
  model: string,
  owner?: string,
): Promise<void> {
  const calls = items.filter(
    (item) => item.type === 'function_call' && typeof item.call_id === 'string',
  );
  if (calls.length === 0) return;
  const userId = currentAiUserId(owner);
  const serialized = JSON.stringify(items);
  if (serialized.length > 120_000) throw new Error('AI_RESPONSE_STATE_LIMIT');
  const guard = env.AI_SPEND_GUARD.get(env.AI_SPEND_GUARD.idFromName('app'));
  await Promise.all(
    calls.map((item) => guard.putResponseState(key(userId, model, item.call_id as string), items)),
  );
}
