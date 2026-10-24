// Small KV helper for local scripts, through the Cloudflare REST API.
import { CloudflareApi } from '../src/actions';
import { ACCOUNT_ID, localToken } from './token';

export const NAMESPACES: Record<string, string> = {
  production: '4b0c88cdf5354e52a3f9599392b83608',
  test: '225db1486d444278814252e77dc465ec',
};

export function kvClient(ns: string, token = localToken()) {
  const base = `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/storage/kv/namespaces/${ns}`;
  const url = (key: string) => `${base}/values/${encodeURIComponent(key)}`;
  const api = new CloudflareApi(fetch, token, ACCOUNT_ID, 10_000);
  return {
    async get(key: string): Promise<string | null> {
      const res = await fetch(url(key), { headers: { Authorization: `Bearer ${token}` } });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`KV read ${key}: ${res.status}`);
      return res.text();
    },
    async put(key: string, value: string): Promise<void> {
      const res = await fetch(url(key), { method: 'PUT', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'text/plain' }, body: value });
      if (!res.ok) throw new Error(`KV write ${key}: ${res.status}`);
    },
    async delete(key: string): Promise<void> {
      await fetch(url(key), { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } });
    },
    async keys(prefix: string): Promise<string[]> {
      return (await api.call<any[]>('GET', `/accounts/${ACCOUNT_ID}/storage/kv/namespaces/${ns}/keys?prefix=${encodeURIComponent(prefix)}`)).map((k) => String(k.name));
    },
  };
}
