import { connection } from '../db/schema';
import { eq } from 'drizzle-orm';
import { createDb } from '../db';
import { env } from '../env';

/** Background jobs must bill the mailbox owner, never an anonymous model call. */
export async function getAiConnectionOwner(connectionId: string): Promise<string> {
  const { db, conn } = createDb(env.HYPERDRIVE.connectionString);
  try {
    const row = await db.query.connection.findFirst({
      where: eq(connection.id, connectionId),
      columns: { userId: true },
    });
    if (!row?.userId) throw new Error('AI mailbox owner is unavailable.');
    return row.userId;
  } finally {
    await conn.end();
  }
}
