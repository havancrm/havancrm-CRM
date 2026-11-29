// Cloudflare Worker entry: static assets (public/) + /api/*.
import { MemoryStore, SheetsStore, AppsScriptStore, SchemaError } from './store.js';
import { authenticate, AuthError, loadAccess } from './auth.js';
import { execBatch } from './exec.js';
import { buildFixtures } from './fixtures.js';
import { CORE_TABS, TABS, checkHeaders, TOTAL_COLUMNS } from '../../public/js/shared/schema.js';
import { OpError } from '../../public/js/shared/ops.js';

// Cloudflare Free allows 50 subrequests per invocation; one op needs <= ~12 Google calls.
const MAX_OPS_PER_REQUEST = 4;
const VERSION = '1.0.0+18d979e';
let memStore = null;

function getStore(env) {
  if (env.DATA_MODE === 'memory') {
    if (!memStore) memStore = new MemoryStore(buildFixtures({ now: Date.now() }));
    return memStore;
  }
  if (env.DATA_MODE === 'apps-script') return new AppsScriptStore(env);
  return new SheetsStore(env);
}
export function _resetMemory() { memStore = null; }

const json = (obj, status = 200, extra = {}) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra } });

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS ? env.ASSETS.fetch(req) : new Response('not found', { status: 404 });
    try {
      const store = getStore(env);
      if (url.pathname === '/api/health') {
        return json({ ok: true, version: VERSION, mode: store.mode, dataMode: env.DATA_MODE || 'sheets', dataset: store.mode === 'sheets' ? store.id : 'preview-memory', authMode: env.AUTH_MODE || 'google', googleClientId: env.AUTH_MODE === 'dev' ? '' : env.GOOGLE_CLIENT_ID || '' });
      }
      const me = await authenticate(req, env, store);
      const ctx = { now: Date.now(), user: me.email, isAdmin: me.isAdmin, deviceId: req.headers.get('x-device-id') || '' };

      if (url.pathname === '/api/app-icon' && req.method === 'GET') {
        const rows=await store.table('systemSettings');
        const value=rows.filter(r=>r.key==='appLogo').at(-1)?.value||'';
        if(value.length<=30000&&/^data:image\/webp;base64,[A-Za-z0-9+/]+={0,2}$/.test(value)){
          return new Response(Uint8Array.from(atob(value.split(',')[1]),c=>c.charCodeAt(0)),{headers:{'content-type':'image/webp','cache-control':'private, no-store','x-content-type-options':'nosniff'}});
        }
        return env.ASSETS?env.ASSETS.fetch(new Request(new URL('/icon.svg',req.url))):new Response('not found',{status:404});
      }
      if (url.pathname === '/api/app-manifest' && req.method === 'GET') {
        const rows=await store.table('systemSettings');
        const item=rows.filter(r=>r.key==='appLogo').at(-1);
        const custom=item?.value&&/^data:image\/webp;base64,[A-Za-z0-9+/]+={0,2}$/.test(item.value)&&item.value.length<=30000;
        return json({id:'/',name:'CRM',short_name:'CRM',start_url:'/',display:'standalone',background_color:'#ffffff',theme_color:'#1B2F57',lang:'th',icons:[custom?{src:'/api/app-icon?v='+encodeURIComponent(item.updatedAt||''),sizes:'192x192',type:'image/webp',purpose:'any'}:{src:'/icon.svg',sizes:'any',type:'image/svg+xml',purpose:'any'}]});
      }
      if (url.pathname === '/api/me') return json({ email: me.email, role: me.role, isAdmin: me.isAdmin });

      if (url.pathname === '/api/access' && req.method === 'POST') {
        if (!me.isAdmin) return json({ error: 'ต้องเป็นผู้ดูแลระบบ' }, 403);
        const body = await req.json().catch(() => null);
        const email = String(body?.email || '').trim().toLowerCase();
        const role = String(body?.role || '');
        const active = body?.active;
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254 || !['admin','sales'].includes(role) || typeof active !== 'boolean') return json({ error: 'ข้อมูลสิทธิ์ไม่ถูกต้อง' }, 400);
        if (email === me.email && (!active || role !== 'admin')) return json({ error: 'ไม่สามารถลดสิทธิ์หรือปิดบัญชีตัวเอง' }, 400);
        const rows = await store.table('ACCESS');
        const matches = rows.map((r,i) => String(r.email || '').trim().toLowerCase() === email ? i+2 : 0).filter(Boolean);
        if (matches.length > 1) return json({ error: 'พบอีเมลซ้ำใน ACCESS กรุณาตรวจฐานข้อมูล' }, 409);
        if (matches.length) await store.updateRow('ACCESS', matches[0], { email, active: active ? 'TRUE' : 'FALSE', role });
        else await store.appendRows('ACCESS', [{ email, active: active ? 'TRUE' : 'FALSE', role }]);
        await loadAccess(store, true);
        return json({ ok: true, email, active, role });
      }

      if (url.pathname === '/api/bootstrap' && req.method === 'GET') {
        const requested = url.searchParams.get('tabs');
        const tabs = requested === null ? CORE_TABS : [...new Set(requested.split(','))];
        if (tabs.some(tab => !CORE_TABS.includes(tab))) return json({ error: 'แท็บที่ขอไม่อยู่ในฐานข้อมูลแอป' }, 400);
        if (store.mode === 'sheets') {
          const r = await store.batchGetRaw(tabs);
          if (!r.ok) return json({ error: `อ่านฐานข้อมูลไม่สำเร็จ (${r.status})` }, 502);
          return new Response(r.body, { status: 200, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-crm-mode': 'sheets' } });
        }
        return json(await store.batchGet(tabs), 200, { 'x-crm-mode': 'memory' });
      }

      if (url.pathname.startsWith('/api/tab/') && req.method === 'GET') {
        const tab = decodeURIComponent(url.pathname.slice(9));
        if (!['IMPORT_BATCHES', 'IMPORT_REVIEW', 'changes', 'ACCESS'].includes(tab)) return json({ error: 'ไม่อนุญาตแท็บนี้' }, 403);
        if (!me.isAdmin) return json({ error: 'ต้องเป็นผู้ดูแลระบบ' }, 403);
        if(tab==='IMPORT_REVIEW'){
          const rows=(await store.table('changes')).filter(r=>r.entity==='import_review').map(r=>{try{return JSON.parse(r.after)}catch{return null}}).filter(Boolean);
          const headers=['reviewId','batchId','sourceFile','entityType','sourceKey','issueCode','severity','sourceValue','existingValue','suggestedAction','status','reviewedBy','reviewedAt','resolutionNote','createdAt'];
          return json({valueRanges:[{range:'IMPORT_REVIEW!A1:O',values:[headers,...rows.map(r=>headers.map(k=>String(r[k]??'')))]}]});
        }
        return json(await store.batchGet([tab]));
      }

      if (url.pathname.startsWith('/api/photo/') && req.method === 'GET') {
        const id = decodeURIComponent(url.pathname.slice(11));
        if (!/^[\w-]{3,120}$/.test(id)) return json({ error: 'fileId ไม่ถูกต้อง' }, 400);
        // only files this CRM recorded (photos.fileId / customers.storePhotoFileIds) can be proxied
        const pf = await store.column('photos', 'fileId');
        const known = pf.includes(id);
        if (!known) return json({ error: 'ไม่พบรูปนี้ในระบบ' }, 404);
        const r = await store.fetchPhoto(id);
        if (!r.ok) return json({ error: `ดึงรูปไม่สำเร็จ (${r.status})` }, 502);
        return new Response(r.body, { headers: { 'content-type': r.headers.get('content-type') || 'image/jpeg', 'cache-control': 'private, max-age=86400' } });
      }

      if (url.pathname === '/api/diagnostics' && req.method === 'GET') {
        if (!me.isAdmin) return json({ error: 'ต้องเป็นผู้ดูแลระบบ' }, 403);
        const hs = await store.headerRows(TABS);
        const checks = hs.map(h => checkHeaders(h.tab, h.header));
        const bridge = store.capabilities ? await store.capabilities() : undefined;
        return json({ tabs: TABS.length, expectedColumns: TOTAL_COLUMNS, ok: checks.every(c => c.ok), checks, mode: store.mode, bridge });
      }

      if (url.pathname === '/api/ops' && req.method === 'POST') {
        const body = await req.json().catch(() => null);
        if (!body || !Array.isArray(body.ops)) return json({ error: 'รูปแบบคำขอไม่ถูกต้อง' }, 400);
        if (body.ops.length > MAX_OPS_PER_REQUEST) return json({ error: `ส่งได้ครั้งละไม่เกิน ${MAX_OPS_PER_REQUEST} คำสั่ง` }, 400);
        const dataset = store.mode === 'sheets' ? store.id : 'preview-memory';
        if (body.ops.some(o => o.dataset !== dataset)) return json({error:'งานจากฐานข้อมูลอื่นหรือเวอร์ชันเดิม ต้องตรวจสอบก่อนซิงก์'},409);
        const results = await execBatch(store, body.ops, { ...ctx, deviceId: body.deviceId || ctx.deviceId });
        return json({ results });
      }
      return json({ error: 'ไม่พบ API' }, 404);
    } catch (e) {
      if (e instanceof AuthError) return json({ error: e.message }, e.status);
      if (e instanceof SchemaError) return json({ error: e.message, kind: 'schema' }, 500);
      if (e instanceof OpError) return json({ error: e.message }, 400);
      return json({ error: `ผิดพลาดที่เซิร์ฟเวอร์: ${String(e.message).slice(0, 200)}` }, 500);
    }
  },
};
