import { createClient } from 'dormroom';
import { env } from '../env';
export { deliveryFingerprint } from './mail-delivery-store';

/** Delivery decisions always use one fixed instance, independent of mail shard selection. */
export async function getDeliveryClient(connectionId: string, ctx: ExecutionContext) {
  const client = createClient({
    doNamespace: env.ZERO_DRIVER,
    configs: [{ name: `connection:${connectionId}:delivery:v1` }],
    ctx,
  });
  await client.stub.setName(connectionId);
  return client.stub;
}
