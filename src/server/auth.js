// Authentication: Google ID token -> email -> ACCESS tab (active + role).
// AUTH_MODE=dev is honoured ONLY together with DATA_MODE=memory, so production can never run open.
const tokenOk = new Map();      // idToken -> {email, exp}
let accessCache = { at: 0, rows: [] };

const truthy = v => ['true', '1', 'yes', 'y', 'ใช่', 'active', 'on'].includes(String(v ?? '').trim().toLowerCase());
export const isAdminRole = r => ['admin', 'owner', 'manager', 'แอดมิน', 'เจ้าของ', 'ผู้จัดการ'].includes(String(r || '').trim().toLowerCase());

export class AuthError extends Error { constructor(msg, status = 401) { super(msg); this.status = status; } }

async function verifyGoogle(token, env) {
  const hit = tokenOk.get(token);
  if (hit && hit.exp > Date.now()) return hit.email;
  if (!env.GOOGLE_CLIENT_ID) throw new AuthError('ยังไม่ได้ตั้งค่า GOOGLE_CLIENT_ID', 500);
  const r = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(token)}`);
  if (!r.ok) throw new AuthError('โทเคนไม่ถูกต้องหรือหมดอายุ');
  const j = await r.json();
  if (j.aud !== env.GOOGLE_CLIENT_ID) throw new AuthError('โทเคนไม่ใช่ของแอปนี้');
  if (String(j.email_verified) !== 'true') throw new AuthError('อีเมลยังไม่ยืนยัน');
  if (+j.exp * 1000 < Date.now()) throw new AuthError('โทเคนหมดอายุ');
  const email = String(j.email).toLowerCase();
  tokenOk.set(token, { email, exp: Math.min(+j.exp * 1000, Date.now() + 300000) });
  if (tokenOk.size > 200) tokenOk.clear();
  return email;
}

// Cloudflare Access JWT: verify the signed assertion, not the user-supplied email header.
let accessKeys={issuer:'',expires:0,keys:[]};
const decode64=s=>Uint8Array.from(atob(s.replace(/-/g,'+').replace(/_/g,'/').padEnd(Math.ceil(s.length/4)*4,'=')),c=>c.charCodeAt(0));
const decodeJSON=s=>JSON.parse(new TextDecoder().decode(decode64(s)));
export async function verifyAccess(token,env){
  const issuer=String(env.CF_ACCESS_ISSUER||'').replace(/\/$/,'');
  const audience=String(env.CF_ACCESS_AUD||'');
  if(!/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(issuer)||!audience)throw new AuthError('ยังไม่ได้ตั้งค่า Cloudflare Access',500);
  if(!token||token.length>16384)throw new AuthError('กรุณายืนยันอีเมล');
  try{
    const parts=token.split('.');if(parts.length!==3)throw Error('format');
    const [h,p,s]=parts,header=decodeJSON(h),claims=decodeJSON(p),now=Math.floor(Date.now()/1000);
    if(header.alg!=='RS256'||typeof header.kid!=='string'||claims.iss!==issuer||!Array.isArray(claims.aud)||!claims.aud.includes(audience)||!Number.isFinite(claims.exp)||claims.exp<=now||!Number.isFinite(claims.iat)||claims.iat>now+60||(claims.nbf!=null&&(!Number.isFinite(claims.nbf)||claims.nbf>now))||typeof claims.email!=='string'||!claims.email.includes('@'))throw Error('claims');
    if(accessKeys.issuer!==issuer||accessKeys.expires<Date.now()||!accessKeys.keys.some(k=>k.kid===header.kid)){
      const r=await fetch(issuer+'/cdn-cgi/access/certs');if(!r.ok)throw Error('certs');
      const j=await r.json();if(!Array.isArray(j.keys))throw Error('keys');accessKeys={issuer,expires:Date.now()+300000,keys:j.keys};
    }
    const jwk=accessKeys.keys.find(k=>k.kid===header.kid&&k.kty==='RSA');if(!jwk)throw Error('kid');
    const key=await crypto.subtle.importKey('jwk',jwk,{name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'},false,['verify']);
    if(!await crypto.subtle.verify('RSASSA-PKCS1-v1_5',key,decode64(s),new TextEncoder().encode(h+'.'+p)))throw Error('signature');
    return claims.email.trim().toLowerCase();
  }catch{throw new AuthError('เซสชัน Access ไม่ถูกต้องหรือหมดอายุ');}
}

export async function loadAccess(store, force = false) {
  if (!force && Date.now() - accessCache.at < 60000 && accessCache.store === store) return accessCache.rows;
  const rows = (await store.table('ACCESS')).map(r => ({ email: String(r.email || '').trim().toLowerCase(), active: truthy(r.active), note: r.note || '', role: r.role || '' })).filter(r => r.email);
  accessCache = { at: Date.now(), rows, store };
  return rows;
}
export const resetAccessCache = () => { accessCache = { at: 0, rows: [] }; tokenOk.clear(); };

export async function authenticate(req, env, store) {
  let email;
  if (env.AUTH_MODE === 'dev') {
    if (env.DATA_MODE !== 'memory') throw new AuthError('AUTH_MODE=dev ใช้ได้เฉพาะ DATA_MODE=memory', 500);
    email = (req.headers.get('x-dev-user') || 'dev@local').toLowerCase();
  } else if (env.AUTH_MODE === 'access') {
    email = await verifyAccess(req.headers.get('Cf-Access-Jwt-Assertion'),env);
  } else {
    const h = req.headers.get('authorization') || '';
    if (!h.startsWith('Bearer ')) throw new AuthError('ต้องเข้าสู่ระบบ');
    email = await verifyGoogle(h.slice(7), env);
  }
  const rows = await loadAccess(store);
  const me = rows.find(r => r.email === email);
  if (!me || !me.active) throw new AuthError(`บัญชี ${email} ไม่มีสิทธิ์ใช้งาน (ตรวจแท็บ ACCESS)`, 403);
  return { email, role: me.role, isAdmin: isAdminRole(me.role) };
}
