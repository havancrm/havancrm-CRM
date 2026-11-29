// Client data layer: auth, cached bootstrap, offline op queue, optimistic local mirror, sync.
import { buildModel } from './shared/domain.js';
import { rowsToObjects, tabFromRange, checkHeaders, CORE_TABS, FIRST_TABS, DETAIL_TABS } from './shared/schema.js';
import { expandOp, applyMutationsLocal } from './shared/ops.js';
import { uuid } from './ui.js';

export const UNITS = {}; // Derived from the loaded product registry only.
export const S = {
  health: null, user: null, raw: null, model: null, queue: [], failed: [], online: navigator.onLine,
  syncing: false, sending: false, paused: false, partial: false, lastSync: 0, schemaIssues: [], listeners: new Set(), token: '', deviceId: '',
};
const emit = () => S.listeners.forEach(f => f());
export const subscribe = f => { S.listeners.add(f); return () => S.listeners.delete(f); };

// ---------- IndexedDB (falls back to memory) ----------
let dbp = null; const memQ = new Map();
function db() {
  if (dbp) return dbp;
  dbp = new Promise(res => {
    try {
      const r = indexedDB.open('havan-crm-' + encodeURIComponent(S.health?.dataset || 'legacy'), 1);
      r.onupgradeneeded = () => { r.result.createObjectStore('kv'); r.result.createObjectStore('queue', { keyPath: 'opId' }); };
      r.onsuccess = () => res(r.result); r.onerror = () => res(null); r.onblocked = () => res(null);
    } catch { res(null); }
  });
  return dbp;
}
const idb = (store, mode, fn) => db().then(d => !d ? null : new Promise(res => { try { const tx = d.transaction(store, mode); const rq = fn(tx.objectStore(store)); tx.oncomplete = () => res(rq?.result); tx.onerror = () => res(null); tx.onabort = () => res(null); } catch { res(null); } }));
const kvGet = k => idb('kv', 'readonly', s => s.get(k));
const qAll = async () => { const v = await idb('queue', 'readonly', s => s.getAll()); return v ?? [...memQ.values()]; };
const qPut = async o => {
  const key = await idb('queue', 'readwrite', s => s.put(o));
  if (key !== o.opId) throw new Error('บันทึกงานลงอุปกรณ์ไม่สำเร็จ กรุณาตรวจพื้นที่จัดเก็บและลองใหม่');
  memQ.set(o.opId, o);
};
const qDel = async id => { memQ.delete(id); await idb('queue', 'readwrite', s => s.delete(id)); };

// Import recovery journal is separate from the disposable bootstrap cache.
// It is bound to the current database and authenticated administrator.
const importKey=()=> 'import-journal:'+String(S.user?.email||'').toLowerCase();
export async function readImportJournal(){
  if(!S.user?.isAdmin||!S.health?.dataset)return null;
  const j=await idb('kv','readonly',s=>s.get(importKey()));
  return j?.dataset===S.health.dataset && j?.owner===String(S.user.email).toLowerCase()?j:null;
}
export async function saveImportJournal(j){
  if(!S.user?.isAdmin||!S.health?.dataset)throw new Error('ยังไม่ได้ยืนยันฐานและสิทธิ์นำเข้า');
  const key=importKey(), value={...j,dataset:S.health.dataset,owner:String(S.user.email).toLowerCase()};
  const result=await idb('kv','readwrite',s=>s.put(value,key));
  if(result!==key)throw new Error('เก็บงานนำเข้าในเครื่องไม่สำเร็จ จึงยังไม่เริ่มนำเข้า');
  return value;
}
export async function clearImportJournal(){
  if(!S.user?.isAdmin)return;
  const result=await idb('kv','readwrite',s=>{s.delete(importKey());return s.put(Date.now(),importKey()+':cleared');});
  if(result!==importKey()+':cleared')throw new Error('ล้างงานนำเข้าค้างไม่สำเร็จ');
}

// ---------- API ----------
export class ApiError extends Error { constructor(m, status, body) { super(m); this.status = status; this.body = body; } }
export async function api(path, init = {}) {
  const headers = { 'x-device-id': S.deviceId, ...(init.headers || {}) };
  if (S.health?.authMode === 'dev') headers['x-dev-user'] = localStorage.getItem('devUser') || 'dev@local';
  else if (S.token) headers.authorization = `Bearer ${S.token}`;
  let body = init.body;
  if (body && typeof body !== 'string') { body = JSON.stringify(body); headers['content-type'] = 'application/json'; }
  let r;
  try { r = await fetch(path, { ...init, body, headers, cache: 'no-store', redirect: 'manual' }); }
  catch (e) { if (init.signal?.aborted) throw init.signal.reason || e; throw new ApiError('ออฟไลน์', 0); }
  if (r.status === 204) return null;
  if (r.type === 'opaqueredirect' || (r.status >= 300 && r.status < 400)) {
    throw new ApiError('เซสชันหมดอายุ กรุณาเข้าสู่ระบบอีกครั้ง', 401);
  }
  try { body = await r.json(); }
  catch { throw new ApiError('เซิร์ฟเวอร์ตอบกลับในรูปแบบที่ไม่รองรับ', r.ok ? 502 : r.status); }
  if (!r.ok) throw new ApiError(body?.error || `ผิดพลาด ${r.status}`, r.status, body);
  return body;
}

// ---------- model ----------
function normalize(boot, expected = CORE_TABS) {
  const raw = {}; const issues = [];
  for (const vr of boot.valueRanges || []) {
    const tab = tabFromRange(vr.range); if (!expected.includes(tab) || raw[tab]) continue;
    const chk = checkHeaders(tab, vr.values?.[0]);
    if (!chk.ok) issues.push(chk);
    raw[tab] = rowsToObjects(vr.values);
  }
  for (const t of expected) if (!raw[t]) issues.push({tab:t,missing:['ทั้งชีท'],ok:false});
  return { raw, issues };
}
export function rebuild() {
  if (!S.raw) return;
  // optimistic overlay of pending ops on a shallow copy (arrays are copied lazily by applyMutationsLocal)
  const raw = { ...S.raw };
  const copied = new Set();
  for (const op of S.queue) {
    if (op.dataset !== S.health?.dataset || op.error || !belongsToCurrentUser(op)) continue;
    try {
      const { mutations } = expandOp(op, { now: op.at, user: op.owner || S.user?.email || '', deviceId: S.deviceId });
      for (const { tab } of mutations) {
        if (copied.has(tab)) continue;
        raw[tab] = (raw[tab] || []).map(row => ({ ...row }));
        copied.add(tab);
      }
      applyMutationsLocal(raw, mutations);
    } catch { /* invalid op stays visible in sync panel */ }
  }
  for (const key of Object.keys(UNITS)) delete UNITS[key];
  for (const p of raw.products || []) if (p.code && p.unit) UNITS[p.code] = p.unit;
  S.model = buildModel(raw, Date.now());
  emit();
}
// Store the snapshot and its timestamp together. An acknowledged write is retired
// in the same transaction as the authoritative rows that replace its local overlay.
const snapshotKey = 'bootstrap-v3';
let snapshot = null;
let activeRead = null;
function cacheOwner() {
  return S.user?.email === '(ออฟไลน์)' ? snapshot?.owner || '' : String(S.user?.email || '').toLowerCase();
}
function belongsToCurrentUser(op) { return !op.owner || op.owner === cacheOwner(); }
function cacheValid(boot) {
  return S.health?.mode !== 'sheets' || boot.spreadsheetId === S.health.dataset;
}
async function saveSnapshot(boot, confirmed) {
  const database = await db();
  if (!database) return !confirmed.length;
  return new Promise(resolve => {
    try {
      const tx = database.transaction(['kv', 'queue'], 'readwrite');
      const cache = tx.objectStore('kv');
      const previous = cache.get(snapshotKey);
      previous.onsuccess = () => {
        if (previous.result?.owner === boot.owner && previous.result.startedAt > boot.startedAt) {
          tx.abort();
          return;
        }
        cache.put(boot, snapshotKey);
        const queue = tx.objectStore('queue');
        for (const op of confirmed) queue.delete(op.opId);
      };
      tx.oncomplete = () => resolve(true);
      tx.onabort = tx.onerror = () => resolve(false);
    } catch { resolve(false); }
  });
}
function adopt(boot, raw, partial = false) {
  snapshot = boot;
  S.raw = raw;
  S.partial = partial;
  S.schemaIssues = [];
  S.lastSync = boot.syncedAt || 0;
  rebuild();
}
export async function loadFromCache({ offline = false } = {}) {
  try {
    const latest = await kvGet(snapshotKey);
    if (latest && (offline || latest.owner === cacheOwner()) && cacheValid(latest)) {
      const { raw, issues } = normalize(latest);
      if (!issues.length) { adopt(latest, raw); return true; }
    }
    if (latest || offline) return false;
    const txt = await kvGet('bootstrap');
    if (!txt) return false;
    const boot = JSON.parse(txt);
    if (!cacheValid(boot)) return false;
    const { raw, issues } = normalize(boot);
    if (issues.length) return false;
    adopt({ ...boot, owner: cacheOwner(), syncedAt: await kvGet('bootstrapAt') }, raw);
    return true;
  } catch { return false; }
}
export function resetViewForUser() {
  if (snapshot && snapshot.owner !== cacheOwner()) {
    snapshot = null;
    S.raw = null;
    S.model = null;
    S.partial = false;
    S.lastSync = 0;
  }
}
async function readTabs(tabs, signal) {
  const query = tabs === CORE_TABS ? '' : '?tabs=' + encodeURIComponent(tabs.join(','));
  const boot = await api('/api/bootstrap' + query, { signal });
  if (signal.aborted) throw signal.reason;
  if (!cacheValid(boot)) throw new ApiError('ฐานข้อมูลไม่ตรงกับที่ตั้งค่า', 409);
  const { raw, issues } = normalize(boot, tabs);
  if (issues.length) throw new ApiError('โครงสร้างฐานข้อมูลไม่ครบ กรุณาตรวจ Data Mapping', 409, { issues });
  return { boot, raw };
}
function mergeRanges(left, right) {
  const entries = new Map((left || []).map(range => [tabFromRange(range.range), range]));
  for (const range of right) entries.set(tabFromRange(range.range), range);
  return [...entries.values()];
}
export function cancelSync() {
  S.paused = true;
  activeRead?.controller.abort();
  emit();
}
export function resumeSync() {
  S.paused = false;
  emit();
}
export async function refresh({ quiet = false, tabs = CORE_TABS, confirmed = [], staged = false } = {}) {
  if (activeRead) {
    if (!confirmed.length && tabs === CORE_TABS) return activeRead.promise;
    await activeRead.promise.catch(() => {});
    return refresh({ quiet, tabs, confirmed, staged });
  }
  if (S.paused) return false;
  const controller = new AbortController();
  const startedAt = Date.now();
  const timeout = setTimeout(() => controller.abort(new Error('ซิงก์ใช้เวลานานเกินกำหนด')), 70000);
  const run = (async () => {
    await null;
    S.syncing = true;
    emit();
    try {
      let details;
      if (staged && !snapshot && S.health?.dataMode === 'apps-script') {
        const initial = readTabs(FIRST_TABS, controller.signal);
        details = readTabs(DETAIL_TABS, controller.signal).then(value => ({ value }), error => ({ error }));
        const first = await initial;
        adopt({ ...first.boot, owner: cacheOwner() }, first.raw, true);
        tabs = DETAIL_TABS;
      }
      const cached = tabs === CORE_TABS || S.partial ? null : await kvGet(snapshotKey);
      const newer = cached?.owner === cacheOwner() && cached?.startedAt > (snapshot?.startedAt || 0);
      const base = newer ? cached : snapshot;
      const fetched = details ? await details : null;
      if (fetched?.error) throw fetched.error;
      const latest = fetched?.value || (tabs.length ? await readTabs(tabs, controller.signal) : { boot: {}, raw: {} });
      const boot = {
        ...base,
        ...latest.boot,
        valueRanges: mergeRanges(tabs === CORE_TABS ? [] : base?.valueRanges, latest.boot.valueRanges || []),
        owner: cacheOwner(),
        syncedAt: Date.now(),
        startedAt,
      };
      const added = newer ? normalize(base) : null;
      const raw = tabs === CORE_TABS ? latest.raw : { ...(added && !added.issues.length ? added.raw : S.raw), ...latest.raw };
      if (CORE_TABS.some(tab => !raw[tab])) throw new ApiError('ข้อมูลพื้นฐานยังโหลดไม่ครบ', 409);
      const saved = await saveSnapshot(boot, confirmed);
      if (!saved) {
        if (confirmed.length) throw new Error('ยังเก็บผลซิงก์ในอุปกรณ์ไม่ได้ งานจะอยู่ในคิว');
        if (await loadFromCache()) return true;
      }
      const ids = new Set(confirmed.map(op => op.opId));
      if (ids.size) {
        S.queue = S.queue.filter(op => !ids.has(op.opId));
        for (const id of ids) memQ.delete(id);
      }
      S.online = true;
      adopt(boot, raw);
      return true;
    } catch (e) {
      if (S.paused && controller.signal.aborted) return false;
      if (e.status === 409) {
        S.schemaIssues = e.body?.issues || [{ tab: 'CRM', missing: [e.message], ok: false }];
      }
      if (e.status === 0 && !controller.signal.aborted) S.online = false;
      if (!quiet || e.status === 401 || e.status === 403 || e.status === 409) throw e;
      return false;
    } finally {
      clearTimeout(timeout);
      if (!controller.signal.aborted) controller.abort();
      activeRead = null;
      S.syncing = false;
      emit();
    }
  })();
  activeRead = { controller, promise: run };
  return run;
}

// ---------- queue ----------
export async function loadQueue() { S.queue = (await qAll()).sort((a, b) => a.at - b.at); for (const o of S.queue) if (o.dataset !== S.health?.dataset) o.error = 'งานจากฐานเดิม ต้องตรวจสอบก่อนย้าย'; S.failed = S.queue.filter(o => o.error); }
export async function enqueue(type, payload) {
  const op = { opId: uuid(), type, payload, at: Date.now(), dataset: S.health?.dataset, owner: cacheOwner() };
  if (!op.dataset || !op.owner || S.schemaIssues.length || S.partial) throw new ApiError('ยังไม่ได้ยืนยันฐานข้อมูล', 409);
  await expandOp(op, { now: op.at, user: S.user?.email || '', deviceId: S.deviceId });   // validate now (throws OpError -> shown to user)
  await qPut(op); S.queue.push(op); rebuild();
  flush().catch(() => {});
  return op;
}
let flushing = null;
function affectedTabs(ops) {
  const tabs = new Set();
  for (const op of ops) {
    const { mutations } = expandOp(op, { now: op.at, user: S.user?.email || '', deviceId: S.deviceId });
    for (const m of mutations) if (CORE_TABS.includes(m.tab)) tabs.add(m.tab);
  }
  return [...tabs];
}
export function flush() {
  if (flushing) return flushing;
  const work = async () => {
    if (S.paused || S.partial || !snapshot || !S.online || !S.user?.email || S.user.email === '(ออฟไลน์)') return;
    const durable = await qAll();
    const previous = S.queue;
    S.queue = durable.sort((a, b) => a.at - b.at);
    if (previous.length !== durable.length) rebuild();
    let failed = false;
    S.sending = true;
    emit();
    try {
      while (!S.paused && !S.schemaIssues.length) {
        const todo = S.queue.filter(o => !o.error && o.dataset === S.health?.dataset && belongsToCurrentUser(o)).slice(0, 3);
        if (!todo.length) break;
        const sending = todo.filter(op => !op.confirmed);
        if (sending.length) {
          let response;
          try {
            response = await api('/api/ops', {
              method: 'POST',
              body: { deviceId: S.deviceId, ops: sending },
            });
          } catch (e) {
            if (e.status === 0) S.online = false;
            else if (e.status === 401 || e.status === 403 || e.status === 429 || e.status >= 500) throw e;
            else for (const op of sending) { failed = true; op.error = e.message; await qPut(op); }
            break;
          }
          for (const op of sending) {
            const result = response.results?.find(row => row.opId === op.opId);
            if (result?.status === 'ok' || result?.status === 'duplicate') op.confirmed = true;
            else { failed = true; op.error = result?.message || 'ยังไม่ได้รับการยืนยันจากเซิร์ฟเวอร์'; }
            await qPut(op);
          }
          S.online = true;
        }
        if (S.paused) break;
        const confirmed = todo.filter(op => op.confirmed);
        if (!confirmed.length) continue;
        const tabs = affectedTabs(confirmed);
        if (!await refresh({ tabs, confirmed })) break;
      }
    } finally {
      S.sending = false;
      S.failed = S.queue.filter(o => o.error);
      if (failed) rebuild(); else emit();
    }
  };
  const run = navigator.locks
    ? navigator.locks.request('crm-write:' + S.health?.dataset, work)
    : Promise.resolve().then(work);
  flushing = run;
  run.then(() => { if (flushing === run) flushing = null; }, () => { if (flushing === run) flushing = null; });
  return run;
}
export async function discardOp(opId) { S.queue = S.queue.filter(o => o.opId !== opId); await qDel(opId); S.failed = S.queue.filter(o => o.error); rebuild(); }
export async function retryFailed() { resumeSync(); for (const o of S.queue) if (o.error && o.dataset === S.health?.dataset && belongsToCurrentUser(o)) { delete o.error; await qPut(o); } S.failed = S.queue.filter(o=>o.error); emit(); return flush(); }
export const pendingCount = () => S.queue.filter(o => !o.error && belongsToCurrentUser(o)).length;

// ---------- auth ----------
export function loadGoogleScript() {
  return new Promise((res, rej) => { if (window.google?.accounts) return res(); const s = document.createElement('script'); s.src = 'https://accounts.google.com/gsi/client'; s.async = true; s.onload = res; s.onerror = () => rej(new Error('โหลด Google Sign-In ไม่ได้')); document.head.appendChild(s); });
}
export async function init() {
  S.deviceId = localStorage.getItem('deviceId') || (() => { const d = uuid().slice(0, 8); localStorage.setItem('deviceId', d); return d; })();
  try { const health = await api('/api/health'); if (!health || !['access','google','dev'].includes(health.authMode) || !health.dataset) throw new ApiError('ข้อมูลการตั้งค่าระบบไม่สมบูรณ์', 502); S.health = health; try { localStorage.setItem('crm-health-v2', JSON.stringify(S.health)); } catch {} }
  catch (e) {                                   // offline start: reuse the last known server settings
    let h = null; try { h = JSON.parse(localStorage.getItem('crm-health-v2') || 'null'); } catch {}
    if (!h || e.status !== 0) throw e; S.health = h; S.online = false;
  }
  S.token = sessionStorage.getItem('idt') || '';
  await loadQueue();
  window.addEventListener('online', () => { S.online = true; emit(); });
  window.addEventListener('offline', () => { S.online = false; emit(); });
}
export const setToken = t => { S.token = t; t ? sessionStorage.setItem('idt', t) : sessionStorage.removeItem('idt'); };
export async function whoami() { S.user = await api('/api/me'); return S.user; }
export async function logout() { setToken(''); S.user = null; if(S.health?.authMode==='access'){await clearCache();location.assign('/cdn-cgi/access/logout');return;} try { window.google?.accounts?.id?.disableAutoSelect(); } catch {} }
export async function clearCache() { await idb('kv', 'readwrite', s => {s.delete('bootstrap');s.delete(snapshotKey);return s.delete('bootstrapAt');}); snapshot = null; S.raw = null; S.model = null; }

// ---------- photos (Drive proxy needs auth header -> blob URLs) ----------
export async function photoUrl(fileId, signal) {
  if (!fileId) return '';
  try {
    const headers = {};
    if (S.health?.authMode === 'dev') headers['x-dev-user'] = localStorage.getItem('devUser') || 'dev@local';
    else if (S.token) headers.authorization = `Bearer ${S.token}`;
    const r = await fetch(`/api/photo/${encodeURIComponent(fileId)}`, { headers, signal, redirect: 'error' });
    if (!r.ok || !r.headers.get('content-type')?.startsWith('image/')) return '';
    const blob = await r.blob();
    return signal?.aborted ? '' : URL.createObjectURL(blob);
  } catch { return ''; }
}
