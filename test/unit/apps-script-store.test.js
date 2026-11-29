import assert from 'node:assert/strict';
import test from 'node:test';
import { AppsScriptStore } from '../../src/server/store.js';

test('Apps Script bootstrap provides the dataset ID required by the browser', async (t) => {
  const spreadsheetId = 'crm-dataset';
  const valueRanges = [{ range: 'customers!A1', values: [['id', 'name']] }];
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const { payload } = JSON.parse(init.body);
    assert.deepEqual(JSON.parse(payload), {
      dataset: spreadsheetId,
      op: 'batch',
      tabs: ['customers'],
    });
    return Response.json({ ok: true, data: { valueRanges } });
  });
  const store = new AppsScriptStore({
    SPREADSHEET_ID: spreadsheetId,
    CRM_BRIDGE_URL: 'https://script.google.com/macros/s/test/exec',
    CRM_BRIDGE_SECRET: 'local-unit-test-only',
  });

  const response = await store.batchGetRaw(['customers']);
  assert.deepEqual(await response.json(), { spreadsheetId, valueRanges });
});
