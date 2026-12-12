/**
 * Real screenshots of the web app for the marketing site, filled with the
 * invented content in demo-data.mjs. Start the app first (apps/web, port 3000):
 *
 *   node scripts/marketing-screens/capture.mjs <out dir> [only,these,names]
 *
 * No backend, account or network is used: every API call is answered here.
 */
import { API, NOW, USER } from './demo-data.mjs';
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';

const require = createRequire(new URL('../../apps/web/package.json', import.meta.url));
const superjson = (await import(require.resolve('superjson'))).default;
const { chromium } = await import(process.env.PLAYWRIGHT ?? 'playwright-core');

const out = process.argv[2] ?? 'output/marketing/screens';
const only = process.argv[3]?.split(',');
mkdirSync(out, { recursive: true });

const SIZE = { width: 1280, height: 800 };
const SHOTS = [
  { name: 'home', url: '/mail/home' },
  {
    name: 'inbox',
    url: '/mail/inbox?threadId=kitchen',
    size: { width: 1440, height: 900 },
    reader: true,
  },
  {
    name: 'calendar',
    url: '/mail/calendar',
    storage: { 'calendar.viewMode': 'week' },
    scroll: true,
  },
  { name: 'tasks', url: '/mail/tasks', storage: { 'tasks.viewMode': 'board' } },
  { name: 'chat', url: '/mail/chat', chat: true },
  { name: 'docs', url: '/mail/docs/d1' },
  // The web app at phone width, shown in place of the wide screens on phones.
  ...[
    { name: 'phone-home', url: '/mail/home' },
    { name: 'phone-inbox', url: '/mail/inbox' },
    {
      name: 'phone-calendar',
      url: '/mail/calendar',
      storage: { 'calendar.viewMode': 'day' },
      scroll: true,
    },
    { name: 'phone-tasks', url: '/mail/tasks' },
    { name: 'phone-chat', url: '/mail/chat', chat: true },
    { name: 'phone-email', url: '/mail/inbox?threadId=kitchen' },
    { name: 'phone-docs', url: '/mail/docs/d1' },
    // Small cut-outs for the three steps. `clip` is [first text, last text, padding],
    // and a 0 last when the last text is on the page twice and the first one is meant.
    {
      name: 'cut-actions',
      url: '/mail/inbox?threadId=kitchen',
      clip: ['Detected actions', 'Confirm the electrician for Thursday at 10:00', 14, 0],
    },
    {
      name: 'cut-task',
      url: '/mail/tasks',
      clip: ['Answer Johan about oak or ash', 'Confirm the electrician for Thursday', 6],
    },
    {
      name: 'cut-reply',
      url: '/mail/chat',
      chat: true,
      clip: ['Here is a reply for Johan:', 'Here is a reply for Johan:', 0],
    },
  ].map((s) => ({ ...s, size: { width: 390, height: 780 }, phone: true })),
];

const browser = await chromium.launch({
  headless: true,
  executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
});
const missing = new Set();

for (const scheme of ['light', 'dark']) {
  for (const shot of SHOTS) {
    if (only && !only.includes(shot.name)) continue;
    const context = await browser.newContext({
      viewport: shot.size ?? SIZE,
      deviceScaleFactor: shot.phone ? 3 : 2,
      isMobile: !!shot.phone,
      hasTouch: !!shot.phone,
      colorScheme: scheme,
      timezoneId: 'Europe/Stockholm',
      locale: 'en-GB',
      reducedMotion: 'reduce',
    });
    await context.addInitScript(
      (items) => {
        for (const [k, v] of Object.entries(items)) localStorage.setItem(k, v);
      },
      { 'hasCompletedOnboarding:demo-user': 'true', hideUpgradeCard: 'true', ...shot.storage },
    );
    const page = await context.newPage();
    await page.clock.setFixedTime(NOW);
    await page.route(
      (url) => url.hostname !== 'localhost' && url.protocol.startsWith('http'),
      (route) => route.abort(),
    );
    await page.route('http://localhost:8787/**', async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      const headers = {
        'access-control-allow-origin': 'http://localhost:3000',
        'access-control-allow-credentials': 'true',
        'access-control-allow-headers': req.headers()['access-control-request-headers'] ?? '*',
        'access-control-allow-methods': '*',
      };
      const json = (body) =>
        route.fulfill({
          status: 200,
          headers,
          contentType: 'application/json',
          body: JSON.stringify(body),
        });
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
      if (url.pathname.endsWith('/get-session'))
        return json({
          user: { ...USER, image: null, emailVerified: true, createdAt: NOW, updatedAt: NOW },
          session: {
            id: 's',
            userId: USER.id,
            token: 't',
            expiresAt: '2030-01-01T00:00:00Z',
            createdAt: NOW,
            updatedAt: NOW,
          },
        });
      if (url.pathname.startsWith('/api/trpc/')) {
        const paths = decodeURIComponent(url.pathname.slice('/api/trpc/'.length)).split(',');
        let body = {};
        try {
          body = JSON.parse(req.postData() ?? url.searchParams.get('input') ?? '{}');
        } catch {}
        return json(
          paths.map((path, i) => {
            const fn = API[path];
            if (!fn) missing.add(path);
            const raw = body?.[i] ?? body;
            return {
              result: { data: superjson.serialize(fn ? fn(raw?.json ?? undefined) : null) },
            };
          }),
        );
      }
      if (url.pathname.includes('/autumn/'))
        return json({
          id: USER.id,
          products: [{ id: 'pro_monthly', name: 'Pro', status: 'active' }],
          features: {},
          invoices: [],
        });
      return json(null);
    });
    if (process.env.DEBUG)
      page.on(
        'console',
        (m) => m.type() === 'error' && console.log(shot.name, m.text().slice(0, 400)),
      );
    if (process.env.DEBUG)
      page.on('pageerror', (e) => console.log(shot.name, 'pageerror', e.message.slice(0, 300)));
    await page.goto('http://localhost:3000' + shot.url, { waitUntil: 'load' });
    await page.waitForTimeout(3500);
    if (shot.chat && shot.phone)
      await page
        .locator(
          'button:has(svg.lucide-panel-left), button[aria-label*="history" i], button[aria-label*="chats" i]',
        )
        .first()
        .click()
        .catch((e) => console.log(e.message.slice(0, 200)));
    if (shot.chat && shot.phone) await page.waitForTimeout(600);
    if (shot.chat)
      await page
        .getByText('What do I need to answer today?')
        [shot.phone ? 'last' : 'first']()
        .click({ timeout: 5000 })
        .catch((e) => console.log(e.message));
    await page.addStyleTag({
      content:
        'vite-error-overlay,[data-sonner-toaster]{display:none!important} *{caret-color:transparent!important}',
    });
    if (shot.reader)
      // Show the email itself; the actions found in it stay in view above.
      await page.evaluate(() => {
        const label = [...document.querySelectorAll('*')].find(
          (el) => !el.children.length && el.textContent.trim() === 'Detected actions',
        );
        let box = label?.parentElement;
        while (
          box &&
          !(
            box.scrollHeight > box.clientHeight + 40 &&
            /auto|scroll/.test(getComputedStyle(box).overflowY)
          )
        )
          box = box.parentElement;
        if (!box) return;
        box.scrollTop = 99999;
        // Not so far that the line above the actions is cut in half.
        const gap = label.getBoundingClientRect().top - box.getBoundingClientRect().top;
        if (gap < 16) box.scrollTop -= 16 - gap;
      });
    if (shot.scroll)
      // Open the week on working hours instead of midnight.
      await page.evaluate(() => {
        const label = [...document.querySelectorAll('*')].find(
          (el) => !el.children.length && el.textContent.trim() === '8 AM',
        );
        let box = label?.parentElement;
        while (
          box &&
          !(
            box.scrollHeight > box.clientHeight + 40 &&
            /auto|scroll/.test(getComputedStyle(box).overflowY)
          )
        )
          box = box.parentElement;
        if (box)
          box.scrollTop += label.getBoundingClientRect().top - box.getBoundingClientRect().top - 24;
      });
    await page.mouse.move(2, 798);
    await page.waitForTimeout(1200);
    // Floating buttons would show up in a corner of the cut-outs.
    if (shot.clip)
      await page.evaluate(() => {
        for (const el of document.querySelectorAll('body *'))
          if (getComputedStyle(el).position === 'fixed' && el.getBoundingClientRect().width < 120)
            el.style.visibility = 'hidden';
      });
    const clip =
      shot.clip &&
      (await page.evaluate(([from, to, pad, nth = -1]) => {
        const find = (text, i = -1) =>
          [...document.querySelectorAll('body *')]
            .filter((el) => {
              const r = el.getBoundingClientRect();
              return r.width && el.textContent.trim().toLowerCase().startsWith(text.toLowerCase());
            })
            .at(i);
        const box = (el) => {
          // A small heading is its own box; other text grows to the rounded card it sits in.
          if (getComputedStyle(el).textTransform === 'uppercase') return el.getBoundingClientRect();
          let n = el;
          while (n && !(parseFloat(getComputedStyle(n).borderTopLeftRadius) >= 8))
            n = n.parentElement;
          return (n ?? el).getBoundingClientRect();
        };
        const a = box(find(from));
        const b = box(find(to, nth));
        return {
          x: Math.min(a.x, b.x) - pad,
          y: a.y - pad,
          width: Math.max(a.right, b.right) - Math.min(a.x, b.x) + pad * 2,
          height: b.bottom - a.y + pad * 2,
        };
      }, shot.clip));
    if (clip) console.log(shot.name, JSON.stringify(clip));
    await page.screenshot({ path: `${out}/${shot.name}-${scheme}.png`, ...(clip ? { clip } : {}) });
    console.log(shot.name, scheme);
    await context.close();
  }
}
await browser.close();
if (missing.size) console.log('no demo answer for:', [...missing].join(', '));
