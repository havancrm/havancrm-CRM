import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { FIRST_TABS } from '../../public/js/shared/schema.js';

test('signed startup reads release only the nonce lock and write retries append once', () => {
  const dataset = '1EjkqW723p86HmZA9drFreGJ7OknsZECXJW2Ma4PMtok';
  const key = 'regression-only';
  const records = [['eventId', 'note']];
  const cache = new Map();
  const locks = [];
  function createLock(name) {
    let held = false;
    return {
      waitLock() { held = true; locks.push(name); },
      releaseLock() { held = false; },
      hasLock() { return held; },
    };
  }
  const scope = {
    PropertiesService: { getScriptProperties: () => ({ getProperty: () => key }) },
    Utilities: {
      Charset: { UTF_8: 'utf8' },
      computeHmacSha256Signature: (value, secret, encoding) => createHmac('sha256', secret).update(value, encoding).digest(),
      base64EncodeWebSafe: buffer => buffer.toString('base64url'),
    },
    LockService: { getUserLock: () => createLock('nonce'), getScriptLock: () => createLock('sheet') },
    CacheService: { getScriptCache: () => ({ get: id => cache.get(id), put: (id, value) => cache.set(id, value) }) },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: value => ({ setMimeType: () => JSON.parse(value) }) },
    SpreadsheetApp: {
      openById(id) {
        assert.equal(id, dataset);
        return { getSheetByName: () => ({
          getLastRow: () => records.length, getLastColumn: () => 2, getMaxRows: () => 20,
          getRange(row, column, height, width) {
            return {
              getDisplayValues: () => records.slice(row - 1, row - 1 + height).map(r => r.slice(column - 1, column - 1 + width)),
              setValues: values => records.push(...values),
            };
          },
        }) };
      },
      flush() {},
    },
  };
  runInNewContext(readFileSync(new URL('../../apps-script/Code.gs', import.meta.url), 'utf8'), scope);
  function request(fields) {
    const ts = Date.now();
    const nonce = randomUUID();
    const payload = JSON.stringify({ dataset, ...fields });
    return { ts, nonce, payload, sig: createHmac('sha256', key).update(ts + '.' + nonce + '.' + payload).digest('base64url') };
  }
  const send = body => scope.doPost({ postData: { contents: JSON.stringify(body) } });
  const first = request({ op: 'batch', tabs: FIRST_TABS });
  assert.equal(send(first).data.valueRanges.length, FIRST_TABS.length);
  assert.deepEqual(locks, ['nonce']);
  assert.equal(send(first).error, 'replay');
  assert.equal(send({ ...first, sig: 'bad' }).error, 'unauthorized');
  assert.equal(send(request({ op: 'batch', tabs: ['bills', 'bill_items'] })).ok, true);
  assert.deepEqual(locks.slice(-2), ['nonce', 'sheet']);
  const append = { op: 'append', tab: 'field_events', values: [['event-1', 'ทดสอบ']] };
  assert.equal(send(request(append)).ok, true);
  assert.equal(send(request(append)).ok, true);
  assert.equal(records.length, 2);
});
