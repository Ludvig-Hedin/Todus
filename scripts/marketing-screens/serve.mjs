/**
 * A tiny stand-in backend with the invented content, for pictures of the native
 * apps: `node scripts/marketing-screens/serve.mjs [port]`, then point a simulator
 * build's BACKEND_URL at it. Dates are moved so that the invented day is today.
 */
import { API, NOW, USER } from './demo-data.mjs';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';

const require = createRequire(new URL('../../apps/web/package.json', import.meta.url));
const superjson = (await import(require.resolve('superjson'))).default;
const port = Number(process.argv[2] ?? 8799);

const noon = (d) => new Date(new Date(d).setHours(12, 0, 0, 0)).getTime();
const days = Math.round((noon(Date.now()) - noon(NOW)) / 864e5);
const shift = (value) =>
  JSON.parse(JSON.stringify(value), (key, v) => {
    if (typeof v !== 'string' || !/^\d{4}-\d\d-\d\d(T|$)/.test(v)) return v;
    const moved = new Date(Date.parse(v) + days * 864e5).toISOString();
    return v.length === 10 ? moved.slice(0, 10) : moved;
  });

// The native apps want real ids, and read the first words of an email from `title`. Their task
// list opens on what has no folder yet, so a few tasks are left without one.
const uuid = (id) => `00000000-0000-4000-8000-${id.replace('t', 'a').padStart(12, '0')}`;
const native = (path, value) => {
  if (path === 'tasks.list')
    return {
      tasks: value.tasks.map((t) => ({
        ...t,
        id: uuid(t.id),
        folderId:
          t.folderId === 'f1' && t.status !== 'done' ? null : t.folderId && uuid(t.folderId),
      })),
    };
  if (path === 'folders.summary')
    return JSON.parse(JSON.stringify(value).replace(/"(f\d)"/g, (_, id) => `"${uuid(id)}"`));
  if (path === 'folders.list')
    return { folders: value.folders.map((f) => ({ ...f, id: uuid(f.id) })) };
  if (path === 'mail.get') {
    const plain = (m) => ({
      ...m,
      title: (m.decodedBody ?? '')
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim(),
    });
    return { ...value, messages: value.messages.map(plain), latest: plain(value.latest) };
  }
  return value;
};
API['tasks.deleted'] = () => ({ deletions: [] });

createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  let text = '';
  for await (const part of req) text += part;
  const send = (body) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  if (url.pathname.endsWith('/get-session'))
    return send({
      user: { ...USER, emailVerified: true, createdAt: NOW, updatedAt: NOW },
      session: {
        id: 's',
        userId: USER.id,
        token: 't',
        expiresAt: '2030-01-01T00:00:00Z',
        createdAt: NOW,
        updatedAt: NOW,
      },
    });
  if (!url.pathname.startsWith('/api/trpc/')) {
    console.log('other', req.method, url.pathname);
    return send({});
  }
  const paths = decodeURIComponent(url.pathname.slice('/api/trpc/'.length)).split(',');
  let body = {};
  try {
    body = JSON.parse(text || url.searchParams.get('input') || '{}');
  } catch {}
  const batch = url.searchParams.has('batch');
  // Personal addresses keep their initials in the app. Gmail has no addresses with
  // a hyphen, so these can never belong to anyone.
  const tidy = (v) =>
    JSON.parse(JSON.stringify(v ?? null).replace(/([a-z]+)@todus\.app/g, 'demo-$1@gmail.com'));
  const answers = paths.map((path, i) => {
    const fn = API[path];
    console.log(fn ? 'ok' : 'MISSING', path);
    const raw = batch ? body?.[i] : body;
    return {
      result: {
        data: superjson.serialize(
          fn ? tidy(shift(native(path, fn(raw?.json ?? undefined) ?? null))) : null,
        ),
      },
    };
  });
  send(batch ? answers : answers[0]);
}).listen(port, () => console.log(`on ${port}, moved ${days} days`));
