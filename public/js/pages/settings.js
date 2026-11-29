import * as D from '../shared/domain.js';
import { rowsToObjects, TABS, TOTAL_COLUMNS } from '../shared/schema.js';
import { esc, icon, fmtDate, fmtDateTime, toast, confirmBox, sheet, download, debounce, uuid } from '../ui.js';
import { S, api, enqueue, flush, retryFailed, discardOp, refresh, cancelSync, resumeSync, clearCache, logout, pendingCount, readImportJournal, saveImportJournal, clearImportJournal } from '../data.js';
import { VERSION } from '../version.js';
import { emptyMsg, pager, bindPager, openBill, openProduct } from './common.js';
import { parseBills, parseCustomers, analyzeBills, analyzeCustomers, decodeBuffer, detectKind, sha256Hex } from '../ttx.js';

const back = '<div style="height:0"></div>';
const adminOnly = () => (S.user?.isAdmin ? '' : `<div class="banner">ฟังก์ชันนี้สำหรับผู้ดูแลระบบ (ตั้ง role = admin ในแท็บ ACCESS)</div>`);

export default function settings(ctx) {
  const sub = ctx.params[0];
  const page = { cycle, labels, import: importPage, quality, imports, codes, changes, sync, access, products, logo }[sub];
  if (sub && !page) return { html: `<div class="empty">ไม่พบหน้านี้</div>` };
  return page ? page(ctx) : index(ctx);
}

function index({ m }) {
  const q = D.qualityReport(m).issues.filter(i => i.severity !== 'info').length;
  const row = (go, ic, t, s) => `<div class="li" data-go="#/settings/${go}">${icon(ic)}<div class="grow"><div class="t">${t}</div><div class="s">${s}</div></div>${icon('chev')}</div>`;
  return {
    title: 'ตั้งค่า',
    html: `<div class="stack"><div class="card soft"><div class="b">${esc(S.user?.email || '')}</div><div class="xs muted">สิทธิ์: ${esc(S.user?.role || '-')}${S.user?.isAdmin ? ' (ผู้ดูแล)' : ''} · เวอร์ชัน ${esc(VERSION)}</div></div>
    <div class="list">
      ${S.user?.isAdmin ? row('logo','gear','โลโก้แอป','เปลี่ยนรูปหรือคืนค่าเริ่มต้น') : ''}
      ${row('cycle', 'clock', 'รอบซื้อ / เกณฑ์ลูกค้าห่างหาย', `ห่างหาย > ${m.settings.dormDays} วัน · รอบปกติ ${m.settings.visitDef} วัน`)}
      ${row('labels', 'tag', 'ป้ายกำกับ', 'จัดการป้ายกำกับลูกค้า')}
      ${row('products', 'search', 'ทะเบียนสินค้า', `ค้นหารหัส ชื่อ และกลุ่มสินค้า · ${m.products.length} รายการ`)}
      ${row('import', 'import', 'นำเข้า TTX', 'นำเข้าบิลจากไฟล์ (ผู้ดูแล)')}
      ${row('quality', 'shield', 'ตรวจคุณภาพข้อมูล', q ? `พบ ${q} รายการที่ควรตรวจ` : 'ไม่พบปัญหาสำคัญ')}
      ${row('imports', 'report', 'ตรวจประวัติการนำเข้า', 'รอบนำเข้าและรายการรอตรวจ')}
      ${S.user?.isAdmin ? row('access', 'shield', 'สิทธิ์ผู้ใช้งาน', 'เพิ่มและจัดการบัญชี Google') : ''}
      ${S.user?.isAdmin ? row('changes', 'clock', 'ประวัติการเปลี่ยนแปลง', 'ค้นหาการแก้ไขและการบันทึกข้อมูล') : ''}
      ${row('codes', 'warn', 'ตรวจรหัส/ชื่อสินค้าที่ไม่ตรงทะเบียน', 'เฉพาะแสดงรายการ ไม่ตัดสินว่าผิด')}
      ${row('sync', 'refresh', 'ซิงก์ และบัญชี', pendingCount() ? `รอส่ง ${pendingCount()} รายการ` : 'ข้อมูลล่าสุด')}
    </div></div>`,
  };
}

// ---------------- cycle settings ----------------
function cycle({ m }) {
  const OLD = 'ค่าตั้งต้น CRM ปรับได้ในหน้านี้', NEW = 'ใส่ 0 เพื่อแสดงลูกค้าใหม่ในเดือนปัจจุบัน';
  const f = [['dormDays', 'ลูกค้าห่างหาย เมื่อไม่ซื้อเกิน (วัน)', `ปัจจุบัน = ซื้อภายในกี่วัน · ${OLD}`], ['lateDays', 'เกินรอบนาน เมื่อเลยรอบเกิน (วัน)', OLD], ['visitDef', 'รอบเข้าพบ = บิลล่าสุด + (วัน)', `${OLD}`], ['nearDays', 'แจ้ง “ใกล้ถึงรอบ” ล่วงหน้า (วัน)', OLD], ['newDays', 'ลูกค้าใหม่ = ภายใน (วัน)', NEW]];
  return {
    title: 'รอบซื้อ / ลูกค้าห่างหาย',
    html: `<div class="stack">${adminOnly()}${f.map(([k, t, h]) => `<label class="field"><span>${t}</span><input class="inp" inputmode="numeric" data-k="${k}" value="${esc(m.settings[k])}">${h ? `<span class="xs faint" style="margin-top:3px">${h}</span>` : ''}</label>`).join('')}
    <button class="btn grad block" id="sv" ${S.user?.isAdmin ? '' : 'disabled'}>บันทึกการตั้งค่า</button>
    <div class="xs faint">ค่าบันทึกเป็นแถวใหม่ในแท็บ systemSettings (แถวล่าสุดมีผล) ค่าอื่นที่มีอยู่เดิม เช่น comm, vatRate จะไม่ถูกแตะ</div></div>`,
    after(root) {
      const fields = [...root.querySelectorAll('input[data-k]')];
      const markUnsaved = () => root.toggleAttribute('data-unsaved', fields.some(i => i.value !== i.defaultValue));
      root.addEventListener('input', markUnsaved);
      root.querySelector('#sv').onclick = async e => {
        const data = {}; fields.forEach(i => { const v = D.num(i.value); if (String(v) !== String(m.settings[i.dataset.k])) data[i.dataset.k] = v; });
        if (!Object.keys(data).length) return toast('ไม่มีการเปลี่ยนแปลง');
        e.target.disabled = true;
        try { await enqueue('settings.save', { data }); toast('บันทึกแล้ว'); history.back(); } catch (er) { toast(er.message); e.target.disabled = false; }
      };
    },
  };
}

// ---------------- labels ----------------
function labels({ m }) {
  const rows = D.customerLabelCounts(m);
  return {
    title: 'ป้ายกำกับ',
    html: `<div class="stack">${adminOnly()}<div class="muted sm">ใช้ป้ายกำกับแทนชื่อเรียกพิเศษของลูกค้า · ${rows.length} ป้าย · เพิ่ม/ลบป้ายของแต่ละร้านได้ที่หน้าข้อมูลลูกค้า (แก้ไข)</div>
    <label class="search">${icon('search')}<input id="lq" type="search" placeholder="ค้นหาป้ายกำกับ" autocomplete="off"></label>
    <div class="list" id="ll">${rows.map(([l, n]) => `<div class="li" data-lbl="${esc(l)}" data-go="#/customers?label=${encodeURIComponent(l)}"><div class="grow t">${esc(l)}</div><span class="badge">${n} ร้าน</span>${S.user?.isAdmin ? `<button class="btn ghost sm" data-ren="${esc(l)}">แก้ชื่อ</button><button class="btn ghost sm" data-del="${esc(l)}" style="color:var(--bad)">ลบ</button>` : ''}</div>`).join('') || emptyMsg('ยังไม่มีป้ายกำกับ')}</div></div>`,
    after(root) {
      root.querySelector('#lq').addEventListener('input', e => { const t = D.normText(e.target.value); root.querySelectorAll('#ll [data-lbl]').forEach(li => { li.classList.toggle('hide', !!t && !D.normText(li.dataset.lbl).includes(t)); }); });
      root.addEventListener('click', async e => {
        const r = e.target.closest('[data-ren]'), d = e.target.closest('[data-del]');
        if (r) {
          e.stopPropagation(); e.preventDefault();
          const s = sheet(`<h3>เปลี่ยนชื่อป้าย “${esc(r.dataset.ren)}”</h3><div class="stack"><input class="inp" id="nn" value="${esc(r.dataset.ren)}"><div class="xs muted">ถ้าชื่อใหม่ซ้ำกับป้ายที่มีอยู่ ระบบจะรวมเข้าด้วยกัน (ร้านที่มีทั้งสองป้ายจะเหลือป้ายเดียว)</div><button class="btn grad block" id="go">บันทึก</button></div>`);
          s.el.querySelector('#go').onclick = async () => { const to = s.el.querySelector('#nn').value.trim(); if (!to || to === r.dataset.ren) return; try { await enqueue('label.rename', { from: r.dataset.ren, to }); s.close(); toast('เปลี่ยนชื่อแล้ว'); } catch (er) { toast(er.message); } };
        } else if (d) {
          e.stopPropagation(); e.preventDefault();
          if (await confirmBox(`ลบป้าย “${d.dataset.del}” ออกจากลูกค้าทุกร้าน?`, 'ลบป้าย')) try { await enqueue('label.delete', { label: d.dataset.del }); toast('ลบแล้ว'); } catch (er) { toast(er.message); }
        }
      }, true);
    },
  };
}

// ---------------- data quality ----------------
const SEV = { error: ['bad', 'ต้องแก้'], warn: ['warn', 'ควรตรวจ'], info: ['', 'ข้อมูล'] };
function quality({ m }) {
  const q = D.qualityReport(m);
  const groups = new Map(); for (const i of q.issues) { if (!groups.has(i.code)) groups.set(i.code, []); groups.get(i.code).push(i); }
  return {
    title: 'ตรวจคุณภาพข้อมูล',
    html: `<div class="stack"><div class="card"><div class="b" style="margin-bottom:6px">จำนวนข้อมูลจากฐานที่โหลดล่าสุด</div>
      ${Object.keys(q.counts).map(k => `<div class="row between sm"><span>${k}</span><span class="num">${q.counts[k]}</span></div>`).join('')}</div>
      ${S.schemaIssues.length ? `<div class="banner bad">โครงสร้างแท็บไม่ตรง: ${S.schemaIssues.map(x => `${esc(x.tab)} ขาด ${esc(x.missing.join(','))}`).join(' · ')}</div>` : `<div class="banner ok">Header ของแท็บที่โหลดตรงตามโครงสร้าง</div>`}
      <div class="list">${[...groups.entries()].map(([code, a]) => `<div class="li" data-code="${code}"><div class="grow"><div class="t">${esc(code)}</div><div class="s">${esc(a[0].detail)}</div></div><div class="r"><span class="badge ${SEV[a[0].severity][0]}">${a.length}</span></div></div>`).join('') || emptyMsg('ไม่พบปัญหา')}</div>
      <button class="btn line block" id="ex">${icon('dl')} ส่งออกรายการตรวจสอบ (CSV)</button></div>`,
    after(root) {
      root.querySelector('#ex').onclick = () => download(`quality-${m.today}.csv`, D.toCsv(q.issues.map(i => ({ code: i.code, severity: i.severity, detail: i.detail, key: i.key || i.billNo || i.customerId || '' })), ['code', 'severity', 'detail', 'key']));
      root.addEventListener('click', e => {
        const li = e.target.closest('[data-code]'); if (!li) return;
        const a = groups.get(li.dataset.code);
        const s = sheet(`<div class="row between"><h3 style="margin:0">${esc(li.dataset.code)} (${a.length})</h3><button class="btn ghost sm" data-close>ปิด</button></div><label class="search" style="margin-top:10px">${icon('search')}<input id="iq" type="search" placeholder="ค้นหาในรายการ" autocomplete="off"></label><div class="list" id="il" style="margin-top:10px">${a.slice(0, 200).map(i => `<div class="li" data-t="${esc(i.detail.toLowerCase())}" ${i.billNo ? `data-b="${esc(i.billNo)}"` : i.customerId ? `data-go="#/c/${encodeURIComponent(i.customerId)}"` : 'style="cursor:default"'}><div class="grow sm">${esc(i.detail)}</div></div>`).join('')}</div>${a.length > 200 ? `<div class="xs faint">แสดง 200 จาก ${a.length} (ส่งออก CSV เพื่อดูทั้งหมด)</div>` : ''}`);
        s.el.querySelector('#iq').addEventListener('input', ev => { const t = ev.target.value.trim().toLowerCase(); s.el.querySelectorAll('#il [data-t]').forEach(x => x.classList.toggle('hide', !!t && !x.dataset.t.includes(t))); });
        s.el.addEventListener('click', ev => { const b = ev.target.closest('[data-b]'); if (b) { s.close(); openBill(m, b.dataset.b); } if (ev.target.closest('[data-go]')) s.close(); });
      });
    },
  };
}

// ---------------- unregistered codes ----------------
function codes({ m }) {
  const rows = D.unregisteredItems(m), sum = D.unregisteredSummary(rows);
  return {
    title: 'รหัสที่ไม่ตรงทะเบียน',
    html: `<div class="stack"><div class="banner" style="background:var(--blue-soft);color:var(--ink)">รายการนี้แสดงรหัสในประวัติบิลที่ไม่มีในทะเบียนสินค้าปัจจุบัน <b>ไม่ได้หมายความว่ารหัสเก่าผิด</b> ประวัติบิลเก็บชื่อ จำนวน ราคา และยอดจริงในอดีตไว้ครบ ระบบไม่เดารหัสใหม่ให้ (ยกเว้นคู่ที่ผู้ใช้ยืนยัน ${D.LEGACY_PAIRS.length} คู่ และชื่อไม่ขัดแย้ง)</div>
      <div class="row between"><span class="b">${sum.length} รหัส · ${rows.length} บรรทัด</span><button class="btn line sm" id="ex">${icon('dl')} ส่งออก CSV</button></div>
      <label class="search">${icon('search')}<input id="cq" type="search" placeholder="ค้นหารหัส ชื่อสินค้า เลขบิล ลูกค้า" autocomplete="off"></label><div id="cl"></div></div>`,
    after(root) {
      const cols = ['billNo', 'date', 'customerId', 'customerName', 'clerk', 'line', 'code', 'name', 'qty', 'price', 'amount', 'legacy'];
      root.querySelector('#ex').onclick = () => download(`unregistered-codes-${m.today}.csv`, D.toCsv(rows, cols));
      const inp = root.querySelector('#cq'), box = root.querySelector('#cl');
      const draw = () => {
        const t = D.normText(inp.value);
        if (!t) {
          const row = s => `<div class="li" data-c="${esc(s.code)}"><div class="grow"><div class="t">${esc(s.names[0] || '')}${s.names.length > 1 ? ` <span class="xs faint">+${s.names.length - 1} ชื่อ</span>` : ''}</div><div class="s">รหัส ${esc(s.code)} · ${s.bills} บิล · ${s.lines} บรรทัด${s.legacy ? ' · ' + esc(s.legacy) : ''}</div></div><div class="r num">${D.money(s.amount)}</div></div>`;
          box.innerHTML = sum.length ? `<div class="list">${pager(sum, row, { id: 'uc' })}</div>` : emptyMsg('ทุกรายการในบิลตรงทะเบียน'); bindPager(box, sum, row, { id: 'uc' });
        } else {
          const r = rows.filter(x => D.normText(`${x.code}${x.name}${x.billNo}${x.customerName}${x.clerk}`).includes(t));
          const row = x => `<div class="li" data-b="${esc(x.billNo)}"><div class="grow"><div class="t ell" style="font-weight:500">${esc(x.name)}</div><div class="s ell">บิล ${esc(x.billNo)} · ${fmtDate(x.date)} · ${esc(x.customerId)} ${esc(x.customerName)} · เสมียน ${esc(x.clerk)} · บรรทัด ${esc(x.line)}</div></div><div class="r"><div class="num">${D.money(x.amount)}</div><div class="xs faint">${esc(x.code)}</div></div></div>`;
          box.innerHTML = r.length ? `<div class="list">${pager(r, row, { id: 'ur' })}</div>` : emptyMsg('ไม่พบ'); bindPager(box, r, row, { id: 'ur' });
        }
      };
      draw(); inp.addEventListener('input', debounce(draw));
      box.addEventListener('click', e => {
        const c = e.target.closest('[data-c]'), b = e.target.closest('[data-b]');
        if (b) return openBill(m, b.dataset.b);
        if (c) { inp.value = c.dataset.c; draw(); }
      });
    },
  };
}

// ---------------- import history / review ----------------
async function imports({ m }) {
  if (!S.user?.isAdmin) return { title: 'ประวัติการนำเข้า', html: adminOnly() };
  let batches = [], reviews = [];
  try { const [b, r] = await Promise.all([api('/api/tab/IMPORT_BATCHES'), api('/api/tab/IMPORT_REVIEW')]); batches = rowsToObjects(b.valueRanges[0].values).reverse(); reviews = rowsToObjects(r.valueRanges[0].values); } catch (e) { return { title: 'ประวัติการนำเข้า', html: `<div class="banner bad">โหลดไม่สำเร็จ: ${esc(e.message)}</div>` }; }
  const open = reviews.filter(r => !['confirmed', 'ignored'].includes(r.status));
  return {
    title: 'ประวัติการนำเข้า',
    html: `<div class="stack"><div class="sec" style="margin-top:0">รอบนำเข้า (${batches.length})</div>
      <div class="list">${batches.map(b => `<div class="li" style="cursor:default"><div class="grow"><div class="t ell">${esc(b.fileName || b.batchId)}</div><div class="s">${fmtDateTime(b.at)} · ${esc(b.kind)} · ${esc(b.user)}</div><div class="xs faint">${esc(b.batchId)}</div></div><span class="badge ok">${esc(b.status)}</span></div>`).join('') || emptyMsg('ยังไม่มีการนำเข้า')}</div>
      <div class="row between"><div class="sec" style="margin:0">รายการรอตรวจ (${open.length} / ${reviews.length})</div><button class="btn line sm" id="ex">${icon('dl')} CSV</button></div>
      <label class="search">${icon('search')}<input id="rq" type="search" placeholder="ค้นหารายการตรวจ (รหัสปัญหา เลขบิล)" autocomplete="off"></label>
      <div class="list" id="rl">${reviews.slice().reverse().slice(0, 200).map(r => `<div class="li" data-rv="${esc((r.issueCode + ' ' + r.sourceKey + ' ' + r.entityType + ' ' + r.sourceValue).toLowerCase())}" style="cursor:default;align-items:flex-start"><div class="grow"><div class="t" style="font-weight:500">${esc(r.issueCode)} · ${esc(r.entityType)} ${esc(r.sourceKey)}</div><div class="s">${esc(r.sourceValue)} ${r.existingValue ? '· ' + esc(r.existingValue) : ''}</div><div class="xs faint">${esc(r.suggestedAction)}</div></div>${!['confirmed', 'ignored'].includes(r.status) ? `<button class="btn ghost sm" data-r="${esc(r.reviewId)}">ตรวจแล้ว</button>` : `<span class="badge gray">${esc(r.status)}</span>`}</div>`).join('') || emptyMsg('ไม่มีรายการรอตรวจ')}</div></div>`,
    after(root) {
      root.querySelector('#rq').addEventListener('input', e => { const t = e.target.value.trim().toLowerCase(); root.querySelectorAll('#rl [data-rv]').forEach(li => li.classList.toggle('hide', !!t && !li.dataset.rv.includes(t))); });
      root.querySelector('#ex').onclick = () => download(`import-review-${m.today}.csv`, D.toCsv(reviews, ['reviewId', 'batchId', 'sourceFile', 'entityType', 'sourceKey', 'issueCode', 'severity', 'sourceValue', 'existingValue', 'suggestedAction', 'status', 'reviewedBy', 'reviewedAt', 'resolutionNote']));
      root.addEventListener('click', async e => { const b = e.target.closest('[data-r]'); if (!b) return; try { await enqueue('review.update', { reviewId: b.dataset.r, status: 'confirmed' }); await flush(); toast('บันทึกแล้ว'); location.reload(); } catch (er) { toast(er.message); } });
    },
  };
}

// ---------------- TTX import (real accounting-program export, bills + customers) ----------------
const stamp = () => { const d = new Date(Date.now() + 7 * 3600000); return `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}`; };
async function importPage({ m }) {
  const pending=await readImportJournal();
  return {
    title: 'นำเข้า TTX',
    html: `<div class="stack">${adminOnly()}<div class="banner" style="background:var(--blue-soft);color:var(--ink)">รองรับไฟล์ TTX ของระบบบัญชี 2 แบบ: <b>รายงานการขายรายบิล</b> และ <b>รายงานลูกค้า</b> (cp874) · นำเข้าเฉพาะที่ยังไม่มีในฐาน ไม่เขียนทับของเดิม · ไฟล์เดิมซ้ำถูกปฏิเสธ · รายการผิดปกติเก็บในประวัติการเปลี่ยนแปลง</div>
      <label class="btn line block" for="tf">${icon('import')} เลือกไฟล์ TTX</label><input type="file" id="tf" accept=".ttx,.txt,.csv,.tsv,text/*" class="hide" ${S.user?.isAdmin ? '' : 'disabled'}><div id="resume-import"></div><div id="ti"></div></div>`,
    after(root) {
      const out = root.querySelector('#ti');
      const picker=root.querySelector("#tf");
      if(pending){
        picker.disabled=true;
        const panel=root.querySelector("#resume-import");
        panel.innerHTML=`<div class="banner warn">มีงานนำเข้าค้าง: ${esc(pending.batch.fileName)} · ${pending.next||0}/${pending.chunks.length+pending.extraOps.length} ขั้นตอน</div><button class="btn grad block" id="resume-ttx">นำเข้าต่อ</button><div id="resume-progress" class="xs muted"></div>`;
        panel.querySelector("#resume-ttx").onclick=e=>runChunks(out,panel.querySelector("#resume-progress"),pending.batch,pending.chunks,e.target,pending.extraOps,pending);
      }
      root.querySelector('#tf').onchange = async e => {
        const f = e.target.files[0]; if (!f) return;
        out.innerHTML = '<div class="empty">กำลังอ่านไฟล์…</div>';
        try { await analyzeFile(f, m, out); } catch (er) { out.innerHTML = `<div class="banner bad">${esc(er.message)}</div>`; }
      };
    },
  };
}
async function analyzeFile(f, m, out) {
  const buf = await f.arrayBuffer();
  const hash = 'sha256:' + (await sha256Hex(buf)).slice(0, 16);
  const text = decodeBuffer(buf), kind = detectKind(text);
  if (!kind) { out.innerHTML = `<div class="banner bad">ไม่รู้จักรูปแบบไฟล์นี้ — ต้องเป็นรายงานการขายรายบิล หรือรายงานลูกค้าจากระบบบัญชี (ไม่นำเข้าโดยเดา)</div>`; return; }
  const known = rowsToObjects((await api('/api/tab/IMPORT_BATCHES')).valueRanges[0].values);
  const dup = known.find(b => b.fileHash === hash);
  const modeSales = (() => { const c2 = new Map(); for (const b of m.bills) if (b.salesperson) c2.set(b.salesperson, (c2.get(b.salesperson) || 0) + 1); return [...c2.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || ''; })();
  const head = `${dup ? `<div class="banner bad">ไฟล์นี้เคยนำเข้าแล้ว (${esc(dup.fileName)} · ${fmtDateTime(dup.at)}) — ไม่สามารถนำเข้าซ้ำ</div>` : ''}`;
  const batchBase = `TTX-${kind === 'bills' ? 'BILL' : 'CUST'}-${stamp()}-${Math.floor(Math.random() * 900 + 100)}`;
  if (kind === 'bills') {
    const parsed = parseBills(text);
    const a = analyzeBills(m, parsed, { fileName: f.name, salesperson: modeSales });
    const totals = new Map(a.newBills.map(c => [c.bill.no, c.items.reduce((s, i) => s + D.num(i.amount), 0)]));
    const links = D.matchOrdersToBills(m, a.newBills.map(c => c.bill), totals);
    const rawItems = parsed.bills.reduce((s, b) => s + b.items.length, 0), rawSum = parsed.bills.reduce((s, b) => s + b.items.reduce((x, i) => x + i.amount, 0), 0);
    const newItems = a.newBills.reduce((s, c) => s + c.items.length, 0), newAmt = [...totals.values()].reduce((s, x) => s + x, 0);
    const flagsBy = a.flags.reduce((o, x) => (o[x.issueCode] = (o[x.issueCode] || 0) + 1, o), {});
    const footOk = a.footer && Math.abs(a.footer.grand - rawSum) < 0.01;
    out.innerHTML = `${head}<div class="card"><div class="b">${esc(f.name)}</div><div class="xs faint">รายงานรายบิล · ${parsed.bills.length} บิล · ${rawItems} รายการ</div>
      <dl class="kv" style="margin-top:8px"><dt>บิลใหม่</dt><dd>${a.newBills.length} บิล / ${newItems} รายการ / ${D.money(newAmt)} ฿</dd><dt>มีอยู่แล้ว (ตรง)</dt><dd>${a.same.length}</dd><dt>มีอยู่แล้ว (ยอดต่าง)</dt><dd>${a.diff.length} (ไม่เขียนทับ ลงรายการตรวจ)</dd><dt>เชื่อมออเดอร์</dt><dd>${links.length} ออเดอร์ (ลูกค้า+ยอดตรง ภายใน 7 วัน)</dd><dt>ยอดรวมไฟล์</dt><dd>${footOk ? `<span class="badge ok">ตรง footer ${D.money(a.footer.grand)}</span>` : `<span class="badge warn">คำนวณ ${D.money(rawSum)}${a.footer ? ' / footer ' + D.money(a.footer.grand) : ''}</span>`}</dd><dt>แถวอ่านไม่ได้</dt><dd>${parsed.bad.length}</dd><dt>รายการตรวจ</dt><dd>${a.flags.length}${Object.keys(flagsBy).length ? ' (' + Object.entries(flagsBy).map(([k, v]) => `${esc(k)} ${v}`).join(', ') + ')' : ''}</dd></dl></div>
      <div class="xs faint" style="margin-top:6px">บิลที่มีบรรทัดภาษี (0015) จะเก็บเฉพาะสินค้า + vatMode VAT_OUT; บิลที่มี 0014 “ขอใบกำกับภาษี” = VAT_IN; ยอดขายยึดผลรวมรายการ ไม่บวกภาษีซ้ำ</div>
      <button class="btn grad block" id="go" style="margin-top:12px" ${dup || (!a.newBills.length && !a.flags.length) ? 'disabled' : ''}>นำเข้า ${a.newBills.length} บิลใหม่${a.flags.length ? ` + ${a.flags.length} รายการตรวจ` : ''}</button><div id="pr" class="xs muted" style="margin-top:8px"></div>`;
    out.querySelector('#go').onclick = async ev => {
      ev.target.disabled = true; const pr = out.querySelector('#pr');
      const batch = { batchId: batchBase, fileName: f.name, fileHash: hash, kind: 'bills', status: a.flags.length ? 'ok_with_flags' : 'ok', source: 'TTX ในแอป', format: 'TTX cp874', summary: `ไฟล์ ${parsed.bills.length} บิล; เพิ่มใหม่ ${a.newBills.length} บิล, ${newItems} รายการ, ยอด ${newAmt.toFixed(2)}; มีอยู่แล้ว ${a.same.length + a.diff.length} บิล (เทียบเฉพาะเลขบิล); flag ${a.flags.length}` };
      const chunks = []; let cur = { bills: [], items: [] }, n = 0;
      for (const c of a.newBills) { if (n + c.items.length + 1 > 2800) { chunks.push(cur); cur = { bills: [], items: [] }; n = 0; } cur.bills.push(c.bill); cur.items.push(...c.items); n += c.items.length + 1; }
      chunks.push(cur);
      for (let i = 0; i < a.flags.length; i += 800) chunks.push({ bills: [], items: [], reviews: a.flags.slice(i, i + 800) });
      if (links.length) chunks.push({ bills: [], items: [], orderLinks: links });
      await runChunks(out, pr, batch, chunks, ev.target);
    };
  } else {
    const parsed = parseCustomers(text);
    const a = analyzeCustomers(m, parsed);
    // field-created shops (temp code) that look like a new accounting customer -> offer to link instead of duplicating
    const tempShops = m.customers.filter(c => D.isTempId(c.id));
    const matches = new Map();
    for (const x of a.fresh) {
      const hit = tempShops.find(t => D.normText(t.name) === D.normText(x.customer.name) || (x.phones.length && D.custPhones(m, t.id).some(p => x.phones.some(q => D.digits(p) === D.digits(q) && D.digits(p).length >= 8))) || D.dice(t.name, x.customer.name) >= 0.9);
      if (hit && !matches.has(hit.id)) matches.set(x.customer.id, hit);
    }
    out.innerHTML = `${head}<div class="card"><div class="b">${esc(f.name)}</div><div class="xs faint">รายงานลูกค้า · ${parsed.customers.length} แถว</div>
      <dl class="kv" style="margin-top:8px"><dt>ลูกค้าใหม่</dt><dd>${a.fresh.length}</dd><dt>มีอยู่แล้ว</dt><dd>${a.existing.length} (ไม่แก้ไข)</dd><dt>จับคู่ร้านชั่วคราว</dt><dd>${matches.size}</dd><dt>แถวอ่านไม่ได้</dt><dd>${parsed.bad.length}</dd></dl>
      ${a.fresh.length ? `<div class="list" style="margin-top:8px">${a.fresh.slice(0, 30).map(x => `<div class="li" style="cursor:default"><div class="grow"><div class="t" style="font-weight:500">${esc(x.customer.name)}</div><div class="s">${esc(x.customer.id)}${matches.has(x.customer.id) ? ` · <span class="badge warn">ตรงกับร้านชั่วคราว ${esc(matches.get(x.customer.id).id)} → ผูกรหัส</span>` : ''}</div></div></div>`).join('')}</div>` : ''}</div>
      <button class="btn grad block" id="go" style="margin-top:12px" ${dup || !a.fresh.length ? 'disabled' : ''}>นำเข้า ${a.fresh.length} ลูกค้าใหม่${matches.size ? ` (ผูกรหัสให้ร้านชั่วคราว ${matches.size})` : ''}</button><div id="pr" class="xs muted" style="margin-top:8px"></div>`;
    out.querySelector('#go').onclick = async ev => {
      ev.target.disabled = true; const pr = out.querySelector('#pr');
      const plain = a.fresh.filter(x => !matches.has(x.customer.id));
      const batch = { batchId: batchBase, fileName: f.name, fileHash: hash, kind: 'customers', status: 'ok', source: 'TTX ในแอป', format: 'TTX cp874', summary: `ไฟล์ ${parsed.customers.length} ราย; เพิ่มใหม่ ${plain.length}; ผูกรหัสร้านชั่วคราว ${matches.size}; มีแล้ว ${a.existing.length} (ไม่แก้ไข)` };
      const chunks = []; for (let i = 0; i < plain.length; i += 900) chunks.push({ customers: plain.slice(i, i + 900) });
      if (!chunks.length) chunks.push({});
      await runChunks(out, pr, batch, chunks, ev.target, [...matches].map(([newId, t]) => ({ type: 'customer.assignCode', payload: { customerId: t.id, newId } })));
    };
  }
}
async function runChunks(out, pr, batch, chunks, btn, extraOps = [], recovered = null) {
  btn.disabled=true;
  try {
    const previous=await readImportJournal();
    if(previous && previous.batch.batchId!==batch.batchId)throw new Error('มีงานนำเข้าค้าง กรุณานำเข้าต่อให้เสร็จก่อน');
    let journal=previous||recovered||{batch,chunks,extraOps,next:0,at:Date.now()};
    journal=await saveImportJournal(journal);
    for (let i = journal.next; i < chunks.length; i++) {
      pr.textContent = `กำลังนำเข้า ${i + 1}/${chunks.length}…`;
      const r = await api('/api/ops', { method: 'POST', body: { deviceId: S.deviceId, ops: [{ type: 'import.commit', dataset: S.health?.dataset, opId: `${batch.batchId}-${i}`, at: journal.at, payload: { first: i === 0, batch, ...chunks[i] } }] } });
      const res = r.results[0]; if (!['ok','duplicate'].includes(res.status)) throw new Error(res.message||'ไม่ได้รับการยืนยัน');
      journal=await saveImportJournal({...journal,next:i+1});
    }
    for (const [i, op] of extraOps.entries()) { if(chunks.length+i<journal.next)continue; pr.textContent = `ผูกรหัส ${i + 1}/${extraOps.length}…`; const r = await api('/api/ops', { method: 'POST', body: { deviceId: S.deviceId, ops: [{ ...op, dataset: S.health?.dataset, opId: `${batch.batchId}-L${i}`, at: journal.at }] } }); if (!['ok','duplicate'].includes(r.results[0].status)) throw new Error(r.results[0].message||'ไม่ได้รับการยืนยัน'); journal=await saveImportJournal({...journal,next:chunks.length+i+1}); }
    await clearImportJournal();
    pr.innerHTML = '<span style="color:var(--ok)">นำเข้าเรียบร้อย กำลังโหลดข้อมูลใหม่…</span>'; await refresh({ tabs: ['customers', 'customer_phones', 'customer_labels', 'bills', 'bill_items', 'orders', 'order_items', 'field_events', 'photos'] }); toast('นำเข้าเรียบร้อย'); location.hash = '#/settings/imports';
  } catch (er) { pr.innerHTML = `<span style="color:var(--bad)">หยุดที่ผิดพลาด: ${esc(er.message)} (รายการที่นำเข้าไปแล้วไม่ซ้ำเมื่อลองใหม่)</span>`; btn.disabled = false; }
}

async function changes() {
  if (!S.user?.isAdmin) return { title: 'ประวัติการเปลี่ยนแปลง', html: adminOnly() };
  let rows;
  try {
    const result = await api('/api/tab/changes');
    rows = rowsToObjects(result.valueRanges[0].values).sort((a, b) => String(b.at).localeCompare(String(a.at)));
  } catch (error) {
    return { title: 'ประวัติการเปลี่ยนแปลง', html: `<div class="banner bad">${esc(error.message)}</div>` };
  }
  const row = change => `<details class="card"><summary>${esc(change.action)} · ${esc(change.entity)} ${esc(change.entityId)} <small class="muted">${fmtDateTime(change.at)}</small></summary>
    <div class="sm muted">${esc(change.user)}</div><dl class="kv"><dt>ก่อนแก้</dt><dd>${esc(change.before || '—')}</dd><dt>หลังแก้</dt><dd>${esc(change.after || '—')}</dd></dl></details>`;
  return {
    title: 'ประวัติการเปลี่ยนแปลง',
    html: `<label class="search">${icon('search')}<input type="search" id="changes-search" placeholder="ค้นหารหัส รายการ ผู้บันทึก" autocomplete="off"></label><div class="stack" id="changes-list"></div>`,
    after(root) {
      const box = root.querySelector('#changes-list'), input = root.querySelector('#changes-search');
      const draw = () => {
        const query = D.normText(input.value);
        const matches = rows.filter(r => !query || D.normText([r.entity, r.entityId, r.action, r.user].join(' ')).includes(query));
        box.innerHTML = matches.length ? pager(matches, row, { id: 'changes' }) : emptyMsg('ไม่พบรายการ');
        bindPager(box, matches, row, { id: 'changes' });
      };
      input.addEventListener('input', debounce(draw));
      draw();
    },
  };
}

// ---------------- sync / account ----------------
function sync({ m }) {
  const q = S.queue;
  return {
    title: 'ซิงก์ และบัญชี',
    html: `<div class="stack">
      <div class="card"><dl class="kv"><dt>บัญชี</dt><dd>${esc(S.user?.email || '')}</dd><dt>เวอร์ชันแอป</dt><dd>${esc(VERSION)}</dd><dt>เวอร์ชันเซิร์ฟเวอร์</dt><dd>${esc(S.health?.version || '')} (${esc(S.health?.dataMode || S.health?.mode || '')})</dd><dt>อุปกรณ์</dt><dd>${esc(S.deviceId)}</dd><dt>สถานะ</dt><dd>${S.online ? 'ออนไลน์' : 'ออฟไลน์'}</dd><dt>ซิงก์ล่าสุด</dt><dd>${S.lastSync ? fmtDateTime(D.nowIso(S.lastSync)) : '—'}</dd><dt>ข้อมูล</dt><dd>${m.customers.length} ลูกค้า · ${m.bills.length} บิล · ${m.raw.bill_items.length} รายการ · ${m.products.length} สินค้า</dd></dl></div>
      <button class="btn grad block" id="sn">${icon('refresh')} ${S.paused ? 'ซิงก์ต่อ' : 'ซิงก์ตอนนี้'}</button>
      ${!S.paused && (S.syncing || S.sending) ? '<button class="btn line block" id="cancel-sync">ยกเลิกซิงก์</button>' : ''}
      ${S.paused ? '<div class="banner" role="status">พักซิงก์แล้ว งานที่ยังไม่ยืนยันจะอยู่ในคิว</div>' : ''}
      <div class="sec">งานที่รอส่ง (${q.length})</div>
      <div class="list">${q.map(o => `<div class="li" style="cursor:default;align-items:flex-start"><div class="grow"><div class="t" style="font-weight:500">${esc(o.type)}</div><div class="xs faint">${fmtDateTime(D.nowIso(o.at))}${o.error ? ` · <span style="color:var(--bad)">${esc(o.error)}</span>` : ' · รอส่ง'}</div></div>${o.error ? `<button class="btn ghost sm" data-dis="${esc(o.opId)}">ทิ้ง</button>` : ''}</div>`).join('') || emptyMsg('ไม่มีงานค้าง')}</div>
      ${S.failed.length ? `<button class="btn line block" id="rt">ส่งงานที่ค้างอีกครั้ง</button>` : ''}
      ${S.user?.isAdmin ? `<button class="btn line block" id="dg">ตรวจโครงสร้างฐานข้อมูล</button><div id="dgo"></div>` : ''}
      <button class="btn line block" id="cc">ล้างแคชในเครื่อง (งานที่รอส่งไม่หาย)</button>
      <button class="btn line block" id="lo" style="color:var(--bad)">ออกจากระบบ</button></div>`,
    after(root) {
      root.querySelector('#sn').onclick = async e => { e.target.disabled = true; resumeSync(); try { await flush(); if (!S.paused) await refresh(); if (!S.paused) toast(S.queue.length ? `ยังมีงานค้าง ${S.queue.length} รายการ` : S.online ? 'ซิงก์แล้ว' : 'เชื่อมต่อเพื่อซิงก์อีกครั้ง'); } catch (er) { toast(er.message); } e.target.disabled = false; };
      root.querySelector('#cancel-sync')?.addEventListener('click', cancelSync);
      root.querySelector('#rt')?.addEventListener('click', () => retryFailed().then(() => toast(S.queue.length ? `ยังมีงานค้าง ${S.queue.length} รายการ` : 'ส่งงานแล้ว')).catch(error => toast(error.message)));
      root.addEventListener('click', async e => { const d = e.target.closest('[data-dis]'); if (d && await confirmBox('ทิ้งงานนี้? ข้อมูลที่ยังไม่ได้ส่งจะหายไป', 'ทิ้ง')) { await discardOp(d.dataset.dis); location.reload(); } });
      root.querySelector('#dg')?.addEventListener('click', async () => {
        const box = root.querySelector('#dgo'); box.innerHTML = '<div class="empty">กำลังตรวจ…</div>';
        try {
          const r = await api('/api/diagnostics');
          box.innerHTML = `<div class="banner ${r.ok ? 'ok' : 'bad'}" style="margin-top:8px">${r.ok ? `ครบ ${r.tabs} แท็บ / ${r.expectedColumns} คอลัมน์ตามโครงสร้าง` : 'พบแท็บที่ไม่ตรงโครงสร้าง'}</div><div class="list">${r.checks.map(c => `<div class="li" style="cursor:default"><div class="grow">${esc(c.tab)}</div>${c.ok ? '<span class="badge ok">ตรง</span>' : `<span class="badge bad">ขาด ${esc(c.missing.join(','))}</span>`}${c.extra.length ? `<span class="badge gray">เพิ่ม ${esc(c.extra.join(','))}</span>` : ''}</div>`).join('')}</div>`;
        } catch (er) { box.innerHTML = `<div class="banner bad">${esc(er.message)}</div>`; }
      });
      root.querySelector('#cc').onclick = async () => { await clearCache(); toast('ล้างแคชแล้ว'); setTimeout(() => location.reload(), 600); };
      root.querySelector('#lo').onclick = async () => { await logout(); location.reload(); };
    },
  };
}

async function access() {
  if (!S.user?.isAdmin) return { title: 'สิทธิ์ผู้ใช้งาน', html: adminOnly() };
  let rows;
  try { const r = await api('/api/tab/ACCESS'); rows = rowsToObjects(r.valueRanges[0].values); }
  catch (e) { return { title: 'สิทธิ์ผู้ใช้งาน', html: '<div class="banner bad">'+esc(e.message)+'</div>' }; }
  return {
    title: 'สิทธิ์ผู้ใช้งาน',
    html: '<div class="stack"><div class="card"><form id="accessForm"><label>บัญชี Google<input name="email" type="email" required maxlength="254" placeholder="name@gmail.com"></label><label>สิทธิ์<select name="role"><option value="sales">พนักงานขาย</option><option value="admin">ผู้ดูแลระบบ</option></select></label><label>สถานะ<select name="active"><option value="true">เปิดใช้งาน</option><option value="false">ปิดใช้งาน</option></select></label><button class="btn grad block" type="submit">บันทึกสิทธิ์</button></form></div><div class="list" id="accessList">'+rows.map((r,i)=>'<button type="button" class="li" data-access="'+i+'"><div class="grow"><div class="t">'+esc(r.email)+'</div><div class="s">'+esc(r.role)+' · '+(/^(true|1|yes)$/i.test(r.active)?'เปิดใช้งาน':'ปิดใช้งาน')+'</div></div>แก้ไข</button>').join('')+'</div></div>',
    after(root) {
      const form = root.querySelector('#accessForm');
      root.querySelector('#accessList').addEventListener('click', e => {
        const b = e.target.closest('[data-access]'); if (!b) return;
        const r = rows[Number(b.dataset.access)]; if (!r) return;
        form.elements.email.value = r.email;
        form.elements.role.value = r.role === 'admin' ? 'admin' : 'sales';
        form.elements.active.value = /^(true|1|yes)$/i.test(r.active) ? 'true' : 'false';
      });
      form.addEventListener('submit', async e => {
        e.preventDefault(); const b = form.querySelector('button'); b.disabled = true;
        try {
          await api('/api/access', {method:'POST',body:{email:form.elements.email.value,role:form.elements.role.value,active:form.elements.active.value==='true'}});
          toast('บันทึกสิทธิ์แล้ว'); location.reload();
        } catch (err) { toast(err.message); b.disabled = false; }
      });
    }
  };
}

function products({m}) {
  const all=[...m.products].sort((a,b)=>String(a.code).localeCompare(String(b.code),'th',{numeric:true}));
  const groups=[...new Set(all.map(p=>p.productGroup).filter(Boolean))].sort((a,b)=>a.localeCompare(b,'th'));
  const row=p=>`<div class="li" data-prod="${esc(p.code)}"><div class="grow"><div class="b">${esc(p.name)}</div><div class="s">${esc(p.code)} · ${esc(p.productGroup||'ไม่ระบุกลุ่ม')} · ${esc(p.unit||'')}</div></div><div class="num">${p.price===''?'—':D.money(D.num(p.price))}</div></div>`;
  return {title:'ทะเบียนสินค้า',html:`<label class="search">${icon('search')}<input type="search" id="pq" placeholder="ค้นหารหัส ชื่อสินค้า" autocomplete="off"></label><select class="inp" id="pg"><option value="">ทุกกลุ่มสินค้า</option>${groups.map(g=>`<option value="${esc(g)}">${esc(g)}</option>`).join('')}</select><div class="t" id="pc"></div><div class="list" id="pl"></div>`,after(root){
    const q=root.querySelector('#pq'),g=root.querySelector('#pg'),l=root.querySelector('#pl');
    const draw=()=>{const term=D.normText(q.value);const rows=all.filter(p=>(!g.value||p.productGroup===g.value)&&(!term||D.normText(p.code).includes(term)||D.normText(p.name).includes(term)));root.querySelector('#pc').textContent=rows.length+' รายการ';l.innerHTML=rows.length?pager(rows,row,{id:'products'}):emptyMsg('ไม่พบสินค้า');bindPager(l,rows,row,{id:'products'});};
    q.addEventListener('input',debounce(draw));g.addEventListener('change',draw);l.addEventListener('click',e=>{const p=e.target.closest('[data-prod]');if(p)openProduct(m,p.dataset.prod);});draw();
  }};
}

function logo({m}){
 const current=m.raw.systemSettings?.filter(r=>r.key==='appLogo').at(-1)?.value||'';
 const valid=s=>/^data:image\/webp;base64,[A-Za-z0-9+/]+={0,2}$/.test(s)&&s.length<=30000;
 return {title:'โลโก้แอป',html:`<div class="stack">${adminOnly()}<img id="logo-preview" alt="ตัวอย่างโลโก้" src="${valid(current)?esc(current):'/icon.svg'}" style="width:112px;height:112px;border-radius:24px;object-fit:contain;margin:12px auto"><input id="logo-file" type="file" accept="image/png,image/jpeg,image/webp" ${S.user?.isAdmin?'':'disabled'}><button id="logo-save" class="btn grad block" disabled>บันทึกโลโก้</button><button id="logo-reset" class="btn line block" ${S.user?.isAdmin?'':'disabled'}>คืนค่าเริ่มต้น</button><div class="t">รูปจะถูกจัดเป็นสี่เหลี่ยมจัตุรัสโดยไม่ตัดภาพ ไอคอนบนหน้าจอโฮมอาจต้องเพิ่มแอปใหม่</div></div>`,after(root){
 let value=current;const file=root.querySelector('#logo-file'),save=root.querySelector('#logo-save'),preview=root.querySelector('#logo-preview');
 file.onchange=async()=>{save.disabled=true;const f=file.files[0];if(!f)return;try{if(f.size>10000000)throw Error('ไฟล์ใหญ่เกิน 10 MB');const im=await createImageBitmap(f);const cv=document.createElement('canvas');cv.width=cv.height=192;const x=cv.getContext('2d');x.fillStyle='#1B2F57';x.fillRect(0,0,192,192);const s=Math.min(192/im.width,192/im.height);x.drawImage(im,(192-im.width*s)/2,(192-im.height*s)/2,im.width*s,im.height*s);im.close();value=cv.toDataURL('image/webp',0.8);if(!valid(value))throw Error('รูปไม่รองรับหรือมีรายละเอียดมากเกินไป');preview.src=value;save.disabled=false;}catch(e){toast(e.message);}};
 async function persist(v){if(!S.user?.isAdmin)return;save.disabled=true;try{await enqueue('settings.save',{data:{appLogo:v}});await flush();toast('ส่งการเปลี่ยนแปลงแล้ว ตรวจสถานะซิงก์ได้');}catch(e){toast(e.message);}finally{save.disabled=false;}}
 save.onclick=()=>persist(value);root.querySelector('#logo-reset').onclick=()=>{value='';preview.src='/icon.svg';persist('');};
 }};
}
