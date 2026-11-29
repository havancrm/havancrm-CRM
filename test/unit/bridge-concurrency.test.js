import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { AppsScriptStore } from '../../src/server/store.js';
import { execBatch } from '../../src/server/exec.js';
import { SCHEMA, rowsToObjects } from '../../public/js/shared/schema.js';

const source = readFileSync(new URL('../../apps-script/Code.gs', import.meta.url), 'utf8');
const dataset = source.match(/const DB_ID='([^']+)'/)[1];
const key = 'local-simulation';
const fakeUrl = 'https://script.google.com/macros/s/simulation/exec';
const env = { SPREADSHEET_ID: dataset, CRM_BRIDGE_URL: fakeUrl, CRM_BRIDGE_SECRET: key };
const now = Date.parse('2026-11-29T12:00:00Z');
const ctx = deviceId => ({ now, user: 'simulation@local', deviceId, isAdmin: true });

function harness(interleave = async () => {}, beforeWrite = () => {}) {
  const sheets = Object.fromEntries(Object.entries(SCHEMA).map(([tab, headers]) => [tab, [headers.slice()]]));
  const cache = new Map();
  const locks = new Set();
  function lock(name) {
    return {
      waitLock() { assert(!locks.has(name)); locks.add(name); },
      releaseLock() { locks.delete(name); },
      hasLock() { return locks.has(name); },
    };
  }
  function sheet(tab) {
    const data = sheets[tab];
    return {
      getLastRow: () => data.length,
      getLastColumn: () => data[0].length,
      getMaxRows: () => 10000,
      getRange(row, col, height = 1, width = 1) {
        return {
          getDisplayValues: () => data.slice(row - 1, row - 1 + height)
            .map(r => r.slice(col - 1, col - 1 + width).map(x => String(x ?? ''))),
          setValues(values) {
            assert(locks.has('script'));
            beforeWrite(tab);
            values.forEach((record, i) => { data[row - 1 + i] = record.slice(); });
          },
          setValue(value) { assert(locks.has('script')); beforeWrite(tab); data[row - 1][col - 1] = value; },
        };
      },
      deleteRow(row) { assert(locks.has('script')); data.splice(row - 1, 1); },
    };
  }
  const scope = {
    PropertiesService: { getScriptProperties: () => ({ getProperty: () => key }) },
    Utilities: {
      Charset: { UTF_8: 'utf8' },
      computeHmacSha256Signature: (value, secret, encoding) => createHmac('sha256', secret).update(value, encoding).digest(),
      base64EncodeWebSafe: bytes => bytes.toString('base64url'),
    },
    LockService: { getUserLock: () => lock('nonce'), getScriptLock: () => lock('script') },
    CacheService: { getScriptCache: () => ({ get: id => cache.get(id), put: (id, value) => cache.set(id, value) }) },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: value => ({ setMimeType: () => JSON.parse(value) }) },
    SpreadsheetApp: {
      openById(id) { assert.equal(id, dataset); return { getSheetByName: sheet }; },
      flush() { assert(locks.has('script')); },
    },
  };
  runInNewContext(source, scope);
  globalThis.fetch = async (url, init) => {
    assert.equal(url, fakeUrl, 'no real network requests allowed');
    const signed = JSON.parse(init.body);
    await interleave(JSON.parse(signed.payload));
    return Response.json(scope.doPost({ postData: { contents: init.body } }));
  };
  return {
    rows: tab => rowsToObjects(sheets[tab]),
  };
}

const newOrder = (opId, no, qty, isNew = true) => ({
  opId, type: 'order.save', at: now, dataset,
  payload: { isNew, order: { no, customerId: 'SYNTHETIC-CRM', date: '2026-11-29', status: 'ร่าง' },
    lines: [{ code: 'SYNTHETIC-PRODUCT', name: 'Simulation', qty, price: 100 }] },
});
const apply = (op, deviceId) => execBatch(new AppsScriptStore(env), [op], ctx(deviceId));
function barrier(filter) {
  let enabled = true;
  let count = 0;
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  return {
    block: async request => {
      if (!enabled || !filter(request)) return;
      if (++count === 2) { enabled = false; release(); }
      await gate;
    },
    count: () => count,
    enable: value => { enabled = value; },
  };
}

test('the bridge serializes orders and retries partial writes safely', async () => {
  const originalFetch = globalThis.fetch;
  try {
    const number = '01291169';
    const sequential = harness();
    const a = newOrder('simulation-first-op', number, 2);
    const b = newOrder('simulation-next-op', number, 3);
    const first = await apply(a, 'A');
    const second = await apply(b, 'B');
    assert.equal(first[0].status, 'ok');
    assert.equal(second[0].status, 'ok');
    assert.equal(new Set(sequential.rows('orders').map(row => row.no)).size, 2);
    assert.equal((await apply(b, 'B'))[0].status, 'duplicate');

    const appendGate = barrier(req => req.op === 'commitOrder');
    const race = harness(appendGate.block);
    const replies = (await Promise.all([apply(a, 'A'), apply(b, 'B')])).flat();
    const headers = race.rows('orders');
    assert.equal(appendGate.count(), 2);
    const duplicatedHeader = headers.length === 2 && new Set(headers.map(row => row.no)).size === 1;
    const lines = race.rows('order_items');
    assert.equal(duplicatedHeader, false);
    assert.deepEqual(replies.map(x => x.status), ['ok', 'ok']);
    assert.deepEqual(lines.map(row => row.qty).sort(), ['2', '3']);
    assert.equal(new Set(lines.map(row => row.orderNo)).size, 2);

    const deleteGate = barrier(req => req.op === 'commitOrder');
    deleteGate.enable(false);
    const edits = harness(deleteGate.block);
    const another = '02291169';
    assert.equal((await apply(a, 'A'))[0].status, 'ok');
    assert.equal((await apply(newOrder('simulation-other-order', another, 3), 'B'))[0].status, 'ok');
    deleteGate.enable(true);
    const edited = (await Promise.all([
      apply(newOrder('simulation-edit-first', number, 6, false), 'A'),
      apply(newOrder('simulation-edit-other', another, 7, false), 'B'),
    ])).flat();
    const editedLines = edits.rows('order_items');
    assert.equal(deleteGate.count(), 2);
    const secondOrderQuantity = editedLines.filter(row => row.orderNo === another).map(row => row.qty);
    assert.deepEqual(edited.map(r => r.status), ['ok', 'ok']);
    assert.deepEqual(secondOrderQuantity, ['7']);
    assert.deepEqual(editedLines.filter(row => row.orderNo === number).map(row => row.qty), ['6']);

    const sameGate = barrier(req => req.op === 'commitOrder');
    sameGate.enable(false);
    const concurrent = harness(sameGate.block);
    assert.equal((await apply(a, 'A'))[0].status, 'ok');
    sameGate.enable(true);
    const one = newOrder('simulation-same-order-a', number, 6, false);
    const two = newOrder('simulation-same-order-b', number, 7, false);
    one.payload.expectedVersion = two.payload.expectedVersion = '1';
    const sameReplies = (await Promise.all([apply(one, 'A'), apply(two, 'B')])).flat();
    assert.equal(sameReplies.filter(r => r.status === 'ok').length, 1);
    assert.equal(sameReplies.filter(r => r.code === 'order_version_conflict').length, 1);
    assert.equal(concurrent.rows('order_items').length, 1);
    assert.equal(concurrent.rows('orders')[0].version, '2');

    let fail = false;
    const retried = harness(undefined, tab => {
      if (tab !== 'order_items' || !fail) return;
      fail = false;
      throw new Error('simulated Sheets failure after order header');
    });
    fail = true;
    assert.equal((await apply(a, 'A'))[0].status, 'error');
    assert.equal(retried.rows('orders').length, 1);
    const blocked = await apply(newOrder('simulation-early-edit', number, 6, false), 'B');
    assert.equal(blocked[0].code, 'order_in_progress');
    assert.equal((await apply(a, 'A'))[0].status, 'ok');
    assert.equal((await apply(a, 'A'))[0].status, 'duplicate');
    assert.equal(retried.rows('orders').length, 1);
    assert.equal(retried.rows('order_items').length, 1);
    const cancelled = { opId: 'simulation-cancel-order', type: 'order.status', dataset, at: now,
      payload: { no: number, customerId: 'SYNTHETIC-CRM', from: 'ร่าง', status: 'ยกเลิก' } };
    assert.equal((await apply(cancelled, 'B'))[0].status, 'ok');
    assert.equal((await apply(cancelled, 'B'))[0].status, 'duplicate');
    assert.equal(retried.rows('orders')[0].status, 'ยกเลิก');
    assert.equal((await apply(newOrder('simulation-late-edit', number, 9, false), 'A'))[0].code, 'target_mismatch');
    assert.equal(retried.rows('order_items')[0].qty, '2');
  } finally {
    globalThis.fetch = originalFetch;
  }
});
