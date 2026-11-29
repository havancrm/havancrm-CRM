// Exercises a signed-in browser with the preceding release still controlling its cache.
// Run with two stamped public/ directories. All API requests use the in-memory Worker.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { once } from 'node:events';
import { chromium } from 'playwright';
import worker from '../../src/server/index.js';
import { rowsToObjects } from '../../public/js/shared/schema.js';

const [, , oldPublic, newPublic] = process.argv;
assert.ok(oldPublic && newPublic, 'Provide the previous and candidate stamped public/ directories');
const versionFrom = root => fs.readFileSync(path.join(root, 'js/version.js'), 'utf8').match(/VERSION = '([^']+)'/)[1];
const previousVersion = versionFrom(oldPublic);
const candidate = versionFrom(newPublic);
assert.notEqual(candidate, previousVersion);
const env = { DATA_MODE: 'memory', AUTH_MODE: 'dev' };
let useCandidateAssets = false;
let useCandidateWorker = false;
let acceptWrites = true;
const note = 'queued before service worker upgrade';
const types = {
  '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json',
};
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://' + req.headers.host);
  if (url.pathname.startsWith('/api/')) {
    if (url.pathname === '/api/ops' && !acceptWrites) {
      res.writeHead(503, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'temporary test outage' }));
      return;
    }
    const body = [];
    for await (const chunk of req) body.push(chunk);
    const response = await worker.fetch(new Request(url, {
      method: req.method, headers: req.headers,
      body: body.length ? Buffer.concat(body) : undefined,
    }), env);
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
    return;
  }
  const root = (url.pathname === '/sw.js' ? useCandidateWorker : useCandidateAssets) ? newPublic : oldPublic;
  const file = path.join(root, url.pathname === '/' ? 'index.html' : url.pathname.slice(1));
  if (!fs.existsSync(file)) return res.writeHead(404).end();
  res.writeHead(200, { 'content-type': types[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
  fs.createReadStream(file).pipe(res);
});

server.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = 'http://127.0.0.1:' + server.address().port;
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CRM_CHROMIUM || undefined });
  const context = await browser.newContext();
  const old = await context.newPage();
  await old.goto(base);
  await old.waitForFunction(() => navigator.serviceWorker.controller && window.__crm?.S?.lastSync);
  assert.equal(await old.evaluate(() => window.__crm.VERSION), previousVersion);
  assert.equal(await old.evaluate(async version => {
    const cache = await caches.open('havan-crm-' + version);
    return !!await cache.match('/js/data.js');
  }, previousVersion), true, 'migration fixture needs an old unversioned cached dependency');

  await context.setOffline(true);
  await old.evaluate(async text => {
    const data = await import('/js/data.js');
    await data.enqueue('activity.log', { customerId: data.S.model.customers[0].id, type: 'โน้ต', note: text });
  }, note);
  assert.equal(await old.evaluate(() => window.__crm.S.queue.length), 1);
  await old.close();

  useCandidateAssets = true;
  acceptWrites = false;
  await context.setOffline(false);
  const next = await context.newPage();
  const errors = [];
  next.on('pageerror', error => errors.push(error.message));
  await next.goto(base + '/?login=retry');
  await next.locator('.hstat').waitFor({ timeout: 10000 });
  assert.equal(await next.evaluate(() => window.__crm.VERSION), candidate);
  assert.equal(await next.evaluate(async version => (await caches.keys()).includes('havan-crm-' + version), candidate), false,
    'the candidate must boot before the old controller is replaced');
  assert.equal(await next.evaluate(() => window.__crm.S.queue.length), 1);

  useCandidateWorker = true;
  await next.evaluate(async () => (await navigator.serviceWorker.getRegistration()).update());
  await next.waitForFunction(async version => {
    const registration = await navigator.serviceWorker.getRegistration();
    if (!registration?.active || registration.waiting || registration.installing || window.__crm?.VERSION !== version
      || window.__crm.S.queue.length !== 1) return false;
    const shell = await fetch('/').then(response => response.text());
    return shell.includes('?v=' + version);
  }, candidate);
  acceptWrites = true;
  await next.evaluate(async () => (await import('/js/data.js?v=' + encodeURIComponent(window.__crm.VERSION))).flush());
  await next.waitForFunction(() => window.__crm.S.queue.length === 0);
  const response = await fetch(base + '/api/bootstrap?tabs=field_events').then(result => result.json());
  const events = rowsToObjects(response.valueRanges[0].values);
  assert.equal(events.filter(event => event.note === note).length, 1);
  assert.deepEqual(errors, []);
  await next.waitForFunction(async version => {
    if (!navigator.serviceWorker.controller || window.__crm?.VERSION !== version) return false;
    const shell = await fetch('/').then(response => response.text());
    return shell.includes('?v=' + version);
  }, candidate);
  await next.close();
  await context.setOffline(true);
  const offline = await context.newPage();
  await offline.goto(base + '/?offline=upgrade');
  await offline.locator('.hstat').waitFor({ timeout: 10000 });
  assert.equal(await offline.evaluate(() => window.__crm.VERSION), candidate);
  console.log(JSON.stringify({ previousVersion, candidate, cachedLoginRetry: 'passed', queueSurvivedUpgrade: 'passed', offlineReopen: 'passed' }));
} finally {
  await browser?.close();
  server.close();
}
