import { VERSION } from './version.js';
import { S, init, whoami, setToken, loadFromCache, resetViewForUser, refresh, flush, subscribe, loadGoogleScript, pendingCount, cancelSync, resumeSync } from './data.js';
import { esc, icon, toast } from './ui.js';

const routes = [];
const reg = (re, mod, opts = {}) => routes.push({ re, mod, ...opts });
// [pattern, module file, nav tab, title, top-level?]
reg(/^\/$/, 'home', { nav: 'home', title: 'CRM', top: true });
reg(/^\/customers$/, 'customers', { nav: 'customers', title: 'ลูกค้า', top: true });
reg(/^\/c\/([^/]+)$/, 'customer', { nav: 'customers', title: 'ลูกค้า' });
reg(/^\/visits$/, 'checkin', { nav: 'visits', title: 'เข้าพบ', top: true });
reg(/^\/follow$/, 'visits', { nav: 'home', title: 'รอบลูกค้า' });
reg(/^\/orders$/, 'orders', { nav: 'orders', title: 'ออเดอร์', top: true });
reg(/^\/order\/([^/]+)$/, 'order', { nav: 'orders', title: 'รับออเดอร์' });
reg(/^\/settings$/, 'settings', { nav: 'settings', title: 'ตั้งค่า', top: true });
reg(/^\/settings\/([a-z]+)$/, 'settings', { nav: 'settings', title: 'ตั้งค่า' });
reg(/^\/sales$/, 'sales', { nav: 'home', title: 'รายงานยอดขาย' });
reg(/^\/new$/, 'newcustomers', { nav: 'home', title: 'ลูกค้าใหม่' });
reg(/^\/map$/, 'map', { nav: 'home', title: 'แผนที่' });

const NAV = [['home', '#/', 'home', 'หน้าหลัก'], ['customers', '#/customers', 'users', 'ลูกค้า'], ['visits', '#/visits', 'pin', 'เข้าพบ'], ['orders', '#/orders', 'receipt', 'ออเดอร์'], ['settings', '#/settings', 'gear', 'ตั้งค่า']];
const $ = s => document.querySelector(s);
const pageCache = {};
const scrollMem = new Map();
history.scrollRestoration = 'manual';
let current = { hash: '', cleanup: null };
let forward = false;
let renderEpoch = 0;
let visibilityBound = false;

export function parseHash() {
  const h = location.hash.replace(/^#/, '') || '/';
  const [path, qs] = h.split('?');
  return { path: path || '/', query: Object.fromEntries(new URLSearchParams(qs || '')), raw: h };
}
export const go = (h, { replace = false } = {}) => { if (location.hash === h) return; forward = true; if (replace) location.replace(h); else location.hash = h; };
export const back = fallback => { if (history.length > 1) history.back(); else go(fallback || '#/'); };

function syncAppIcon(){
  if(!S.model)return;
  const item=S.model.raw.systemSettings?.filter(r=>r.key==='appLogo').at(-1);
  const v=item?.value||'';
  const custom=v.length<=30000&&/^data:image\/webp;base64,[A-Za-z0-9+/]+={0,2}$/.test(v);
  for(const el of document.querySelectorAll('link[rel="icon"],link[rel="apple-touch-icon"]')){
    el.href=custom?v:'/icon.svg';if(el.rel==='icon')el.type=custom?'image/webp':'image/svg+xml';
  }
  const manifest=document.querySelector('link[rel="manifest"]');
  if(manifest)manifest.href=custom?'/api/app-manifest?v='+encodeURIComponent(item.updatedAt||''):'/manifest.webmanifest';
  if(manifest)manifest.crossOrigin='use-credentials';
}
function paintShell(route) {
  syncAppIcon();
  const top = route?.top;
  $('#nav').innerHTML = NAV.map(([k, h, ic, t]) => `<a href="${h}" class="${route?.nav === k ? 'on' : ''}" aria-label="${t}">${icon(ic)}<span>${t}</span></a>`).join('');
  paintHeader(route?.title, top);
}
function paintHeader(title, top) {
  const pend = pendingCount(), failed = S.failed.length;
  const state = S.paused ? 'พักซิงก์' : S.syncing || S.sending ? 'กำลังซิงก์…' : !S.online ? 'ออฟไลน์' : failed ? `ค้าง ${failed}` : pend ? `รอส่ง ${pend}` : (S.lastSync ? `ซิงก์ ${new Date(S.lastSync).toTimeString().slice(0, 5)}` : 'ยังไม่ได้ซิงก์');
  const cls = !S.online ? 'x' : failed ? 'err' : pend ? 'w' : '';
  const d = new Date(), be = `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear() + 543}`;
  $('#hdr').innerHTML = `<div class="rw"><div class="brand"><span id="ttl">CRM</span></div>${!S.paused && (S.syncing || S.sending) ? '<button class="hbtn" data-cancel-sync aria-label="ยกเลิกซิงก์" title="ยกเลิกซิงก์">×</button>' : ''}<button class="hbtn" data-go="#/settings/sync" aria-label="อัปเดต/ซิงก์">${icon('cloud')}${failed ? `<em class="bdg">${failed}</em>` : ''}</button></div><button class="st" data-go="#/settings/sync" aria-label="สถานะซิงก์">${be} · <span class="dot ${cls}"></span> ${state}</button>`;
}
export const setTitle = t => { document.title = `${t} · CRM`; };

async function render(previousHash = current.hash) {
  const epoch = ++renderEpoch;
  const { path, query, raw } = parseHash();
  let route, m;
  for (const r of routes) { m = r.re.exec(path); if (m) { route = r; break; } }
  if (current.cleanup) { try { current.cleanup(); } catch {} current.cleanup = null; }
  if (previousHash) scrollMem.set(previousHash, scrollY);
  current.hash = raw;
  paintShell(route);
  // fresh container each render: drops every listener the previous page attached (no stacked handlers)
  const old = $('#view'); const view = old.cloneNode(false);
  view.removeAttribute('data-unsaved');
  old.replaceWith(view);
  if (!route) { view.innerHTML = `<div class="empty">ไม่พบหน้านี้<br><a href="#/">กลับหน้าแรก</a></div>`; return; }
  if (!S.model || (S.partial && route.mod !== 'home')) { view.innerHTML = `<div class="empty">${S.paused ? '<button class="btn sm" data-resume-sync>ซิงก์ต่อ</button>' : 'กำลังโหลดข้อมูล…'}</div>`; return; }
  try {
    const mod = pageCache[route.mod] || (pageCache[route.mod] = await import(`./pages/${route.mod}.js?v=${encodeURIComponent(VERSION)}`));
    if (epoch !== renderEpoch) return;
    const out = await mod.default({ params: m.slice(1).map(decodeURIComponent), query, m: S.model, path });
    if (epoch !== renderEpoch) return;
    const html = typeof out === 'string' ? out : out.html;
    view.innerHTML = (S.health?.mode === 'memory' ? `<div class="banner"><b>โหมดทดลอง</b> — ข้อมูลจำลอง ไม่ใช่ฐาน Google Sheets จริง (รีเซ็ตเมื่อเซิร์ฟเวอร์รีสตาร์ต)</div>` : '') + html;
    if (!route.top) view.insertAdjacentHTML('afterbegin', `<div class="top"><button class="bk" data-back aria-label="ย้อนกลับ">${icon('back')} กลับ</button><h1>${esc(out.title || route.title || '')}</h1></div>`);
    if (out.title) setTitle(out.title); else if (route.title) document.title = `${route.title} · CRM`;
    if (out.after) current.cleanup = out.after(view) || null;
  } catch (e) {
    if (epoch !== renderEpoch) return;
    view.innerHTML = `<div class="banner bad">เปิดหน้านี้ไม่สำเร็จ: ${esc(e.message)}</div>`;
  }
  const y = !forward ? scrollMem.get(raw) : 0; forward = false;
  requestAnimationFrame(() => { if (epoch === renderEpoch) scrollTo(0, y || 0); });
}

// global delegated navigation
document.addEventListener('click', e => {
  if (e.target.closest('[data-cancel-sync]')) { cancelSync(); return; }
  if (e.target.closest('[data-resume-sync]')) {
    resumeSync();
    start();
    return;
  }
  const a = e.target.closest('a[href^="#/"]'); if (a && a.hash !== location.hash) forward = true;
  const g = e.target.closest('[data-go]'); if (g && !e.defaultPrevented) { e.preventDefault(); go(g.dataset.go); }
  if (e.target.closest('[data-back]')) { e.preventDefault(); back(); }
});
window.addEventListener('hashchange', event => {
  const previousHash = event.oldURL ? new URL(event.oldURL).hash.slice(1) || '/' : undefined;
  render(previousHash);
});

// Re-render on data changes, but never while the user is typing or a sheet is open (checked when the
// timer FIRES, not when it was scheduled). A deferred refresh is applied as soon as the user is done.
let rerenderTimer, dirty = false;
const busy = () => !!document.querySelector('.scrim, #view[data-unsaved]') || /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '');
function flushRender() {
  clearTimeout(rerenderTimer);
  rerenderTimer = setTimeout(() => {
    if (busy()) { dirty = true; return; }
    dirty = false; const y = scrollY; render().then(() => scrollTo(0, y));
  }, 150);
}
let renderedModel = null, renderedPause = false;
subscribe(() => {
  const { path } = parseHash();
  paintHeader('', routes.find(r => r.re.test(path))?.top);
  if (renderedModel !== S.model || renderedPause !== S.paused || path === '/settings/sync') {
    renderedModel = S.model;
    renderedPause = S.paused;
    flushRender();
  }
});
document.addEventListener('focusout', () => { if (dirty) setTimeout(() => { if (dirty && !busy()) flushRender(); }, 200); });
document.addEventListener('sheetclose', () => { if (dirty) setTimeout(flushRender, 50); });

// ---------- login ----------
function showLogin(msg = '') {
  const el = $('#login'); el.classList.remove('hide');
  el.innerHTML = `<div class="box"><div style="width:64px;height:64px;margin:0 auto 14px;border-radius:16px;background:var(--grad);display:grid;place-items:center;color:#fff;font-weight:800;font-size:28px"><img src="/icon.svg" alt="CRM" style="width:64px;height:64px;border-radius:16px"></div>
    <h2 style="margin-bottom:4px">CRM</h2><p class="muted sm" style="margin-bottom:18px">เข้าสู่ระบบด้วยบัญชี Google ที่ได้รับอนุญาต</p>
    ${msg ? `<div class="banner bad" style="margin-bottom:12px">${esc(msg)}</div>` : ''}<div id="gbtn" style="display:flex;justify-content:center"></div></div>`;
  if(S.health?.authMode==='access'){
    $('#gbtn').innerHTML='<button class="btn grad block" id="access-retry">เข้าสู่ระบบด้วยอีเมล</button>';
    $('#access-retry').onclick=()=>location.assign('/cdn-cgi/access/logout');
    return;
  }
  if (!S.health?.googleClientId) {
    $('#gbtn').innerHTML = '<button class="btn grad block" id="login-reload">เข้าสู่ระบบอีกครั้ง</button>'; $('#login-reload').onclick = () => location.assign('/?login=retry');
    return;
  }
  loadGoogleScript().then(() => {
    window.google.accounts.id.initialize({ client_id: S.health.googleClientId, auto_select: true, callback: async r => { setToken(r.credential); el.classList.add('hide'); await start(); } });
    window.google.accounts.id.renderButton($('#gbtn'), { theme: 'outline', size: 'large', text: 'signin_with', locale: 'th' });
  }).catch(e => { $('#gbtn').innerHTML = `<div class="banner bad">${esc(e.message)}</div>`; });
}

async function start() {
  try {
    if (S.health.authMode === 'google' && !S.token) return showLogin();
    await whoami();
    resetViewForUser();
  } catch (e) {
    if (e.status === 401) { setToken(''); return showLogin(e.message); }
    if (e.status === 403) { setToken(''); return showLogin(e.message); }
    if (e.status === 0 && await loadFromCache({ offline: true })) { S.user = { email: '(ออฟไลน์)', role: '', isAdmin: false }; } else return showLogin(e.message);
  }
  $('#login').classList.add('hide');
  const cached = !!S.model || await loadFromCache();
  if (cached) render();
  try {
    if (cached && pendingCount()) await flush();
    await refresh({ quiet: cached, staged: !cached });
  } catch (e) {
    if (e.status === 401 || e.status === 403) { setToken(''); return showLogin(e.message); }
    if (!cached || S.partial) {
      $('#view').innerHTML = `<div class="banner bad">โหลดข้อมูลไม่สำเร็จ: ${esc(e.message)}<br><button class="btn sm" style="margin-top:8px" data-resume-sync>ลองใหม่</button></div>`;
      return;
    }
  }
  flushRender();
  flush().catch(e => { if (e.status === 401 || e.status === 403) showLogin('เซสชันหมดอายุ กรุณาเข้าสู่ระบบอีกครั้ง (งานที่ค้างจะไม่หาย)'); });
  // refresh stale data when the app comes back to the foreground
  if (!visibilityBound) {
    visibilityBound = true;
    window.addEventListener('online', async () => {
      try {
        if (S.user?.email === '(ออฟไลน์)') await start();
        else await flush();
      }
      catch (e) { if(e.status===401||e.status===403){setToken('');showLogin(e.message);} }
    });
    document.addEventListener('visibilitychange', () => { if (!document.hidden && Date.now() - S.lastSync > 10 * 60000) refresh({ quiet: true }).catch(() => {}); });
  }
}

async function watchServiceWorker() {
  const serviceWorker = navigator.serviceWorker;
  const registration = await serviceWorker.register('/sw.js', { updateViaCache: 'none' });
  let controller = serviceWorker.controller;
  let reloadPending = false;
  let requestedWorker;
  const apply = () => {
    const { path } = parseHash();
    const editor = path.startsWith('/order/') || (path.startsWith('/settings/') && path !== '/settings/sync');
    if (document.hidden || busy() || editor || S.sending || S.syncing) return;
    if (reloadPending) {
      location.reload();
      return;
    }
    const waiting = registration.waiting;
    if (waiting && waiting !== requestedWorker) {
      waiting.postMessage({ type: 'ACTIVATE_UPDATE' });
      requestedWorker = waiting;
    }
  };
  const check = () => { apply(); registration.update().catch(() => {}); };
  registration.addEventListener('updatefound', () => {
    const installing = registration.installing;
    installing?.addEventListener('statechange', apply);
  });
  serviceWorker.addEventListener('controllerchange', () => {
    if (controller && controller !== serviceWorker.controller) reloadPending = true;
    controller = serviceWorker.controller;
    apply();
  });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
  window.addEventListener('hashchange', apply);
  setInterval(apply, 5000);
  check();
}

(async () => {
  paintShell(null);
  try { await init(); } catch (e) {
    showLogin(e.message || 'ติดต่อเซิร์ฟเวอร์ไม่ได้');
    const button = $('#gbtn');
    button.innerHTML = '<button class="btn grad block" id="login-reload">เข้าสู่ระบบอีกครั้ง</button>';
    $('#login-reload').onclick = () => location.assign('/?login=retry');
    return;
  }
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    watchServiceWorker().catch(() => {});
  }
  await start();
})();
window.__crm = { S, go, back, VERSION };
