export type DeliveryStatus = 'pending' | 'sending' | 'sent' | 'cancelled' | 'needs_review';
export type DeliveryRecord = {
  messageId: string;
  fingerprint: string;
  status: DeliveryStatus;
  subject: string;
  recipients: string[];
  sendAt: number;
  scheduleKey: string | null;
  createdAt: number;
  updatedAt: number;
};

export async function deliveryFingerprint(value: unknown) {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export class MailDeliveryStore {
  constructor(private storage: DurableObjectStorage) {}

  async prepare(input: Omit<DeliveryRecord, 'status' | 'createdAt' | 'updatedAt'>) {
    return this.storage.transaction(async (txn) => {
      const key = `delivery:${input.messageId}`;
      const existing = await txn.get<DeliveryRecord>(key);
      if (existing) {
        if (
          existing.fingerprint !== input.fingerprint ||
          existing.scheduleKey !== input.scheduleKey
        ) {
          throw new Error(
            'This send attempt has different content. Check Outbox and Sent before sending another message.',
          );
        }
        return existing;
      }
      const now = Date.now();
      const record: DeliveryRecord = {
        ...input,
        status: 'pending',
        createdAt: now,
        updatedAt: now,
      };
      await txn.put(key, record);
      await txn.put(`outbox:${String(now).padStart(16, '0')}:${input.messageId}`, input.messageId);
      return record;
    });
  }

  async get(messageId: string) {
    const record = await this.storage.get<DeliveryRecord>(`delivery:${messageId}`);
    // A process can stop after the provider accepted the request. Never resend on a lease timeout.
    if (record?.status === 'sending' && Date.now() - record.updatedAt > 120_000) {
      return { ...record, status: 'needs_review' as const };
    }
    return record ?? null;
  }

  async list(before?: string) {
    const index = await this.storage.list<string>({
      prefix: 'outbox:',
      reverse: true,
      limit: 51,
      ...(before ? { end: before } : {}),
    });
    const entries = [...index.entries()];
    const records = await Promise.all(entries.slice(0, 50).map(([, id]) => this.get(id)));
    return {
      deliveries: records.filter((record): record is DeliveryRecord => record !== null),
      nextCursor: entries.length > 50 ? entries[49][0] : null,
    };
  }

  async cancel(messageId: string) {
    return this.storage.transaction(async (txn) => {
      const key = `delivery:${messageId}`;
      const record = await txn.get<DeliveryRecord>(key);
      if (!record)
        return {
          success: false as const,
          error: 'Cancellation could not be confirmed. Check Sent.',
        };
      if (record.status === 'cancelled') return { success: true as const };
      if (record.status !== 'pending') {
        return {
          success: false as const,
          error: 'Sending has started. This email cannot be cancelled.',
        };
      }
      await txn.put(key, { ...record, status: 'cancelled', updatedAt: Date.now() });
      return { success: true as const };
    });
  }

  async deliver(messageId: string, fingerprint: string, send: () => Promise<unknown>) {
    const reserved = await this.storage.transaction(async (txn) => {
      const key = `delivery:${messageId}`;
      const record = await txn.get<DeliveryRecord>(key);
      if (!record || record.fingerprint !== fingerprint)
        throw new Error('The saved send request does not match.');
      if (record.status !== 'pending' || Date.now() < record.sendAt)
        return { record, start: false };
      const sending: DeliveryRecord = { ...record, status: 'sending', updatedAt: Date.now() };
      await txn.put(key, sending);
      return { record: sending, start: true };
    });
    if (!reserved.start) return (await this.get(messageId))!;
    let status: DeliveryStatus;
    try {
      // Provider I/O stays outside a transaction, whose callback can run more than once.
      await send();
      status = 'sent';
    } catch {
      // The provider may have received the email before the connection failed.
      status = 'needs_review';
    }
    const result = { ...reserved.record, status, updatedAt: Date.now() };
    await this.storage.put(`delivery:${messageId}`, result);
    return result;
  }
}
