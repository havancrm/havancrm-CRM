import test from 'node:test';
import assert from 'node:assert/strict';
import { SCHEMA, TABS, TOTAL_COLUMNS, rowsToObjects, objectToRow, checkHeaders, OPID_TABS } from '../../public/js/shared/schema.js';

test('14 tabs / 141 columns exactly as delivered', () => {
  assert.equal(TABS.length, 14);
  assert.equal(TOTAL_COLUMNS, 141);
  const expected = {"customers":27,"customer_phones":3,"customer_labels":3,"products":8,"bills":12,"bill_items":8,"orders":14,"order_items":8,"field_events":23,"photos":11,"ACCESS":3,"systemSettings":3,"IMPORT_BATCHES":7,"changes":11};
  for (const [t, n] of Object.entries(expected)) assert.equal(SCHEMA[t].length, n, t);
});
test('header names unique within each tab', () => {
  for (const t of TABS) assert.equal(new Set(SCHEMA[t]).size, SCHEMA[t].length, t);
});
test('rows are mapped by header name, tolerate short rows, reordered and extra columns', () => {
  const m = [['name', 'id', 'zzExtra', 'type'], ['ร้าน A', '00123', 'x'], ['ร้าน B', '57926', 'y', 'นวด']];
  const o = rowsToObjects(m);
  assert.equal(o[0].id, '00123');           // text id keeps leading zeros
  assert.equal(o[0].type, '');              // trimmed trailing cell -> empty string
  assert.equal(o[1].type, 'นวด');
});
test('objectToRow follows the real sheet header order', () => {
  assert.deepEqual(objectToRow(['b', 'a', 'x'], { a: 1, b: 'q' }), ['q', '1', '']);
});
test('checkHeaders reports missing columns and ignores order', () => {
  const ok = checkHeaders('products', [...SCHEMA.products].reverse());
  assert.ok(ok.ok);
  const bad = checkHeaders('products', SCHEMA.products.filter(h => h !== 'name'));
  assert.deepEqual(bad.missing, ['name']);
});
test('opId-bearing tabs support duplicate-save protection', () => {
  for (const t of ['orders', 'field_events', 'photos', 'changes']) assert.ok(OPID_TABS.includes(t), t);
});

import fs from 'node:fs';
test('SCHEMA equals the header rows captured from the REAL CRM spreadsheet (all 14 tabs, same order)', () => {
  const live = JSON.parse(fs.readFileSync(new URL('../fixtures/live-headers.json', import.meta.url), 'utf8')).tabs;
  assert.deepEqual(Object.keys(live), TABS);
  for (const t of TABS) assert.deepEqual(live[t], SCHEMA[t], t);
  assert.equal(Object.values(live).reduce((n, a) => n + a.length, 0), 141);
});
