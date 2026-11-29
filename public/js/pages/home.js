import * as D from '../shared/domain.js';
import { esc, icon, sheet, toast } from '../ui.js';
import { custRow, openBill, openProduct } from './common.js';
import { newCustomerSheet } from './forms.js';
import { S } from '../data.js';

// Layout and order follow the aCRM home page: sales card -> search -> 4-stat card -> 4 action tiles -> label shortcuts.
export default function home({ m, query = {} }) {
  const k = D.customerCounts(m);
  const [from, to] = D.periodRange('month', m.today);
  const sales = S.partial ? null : D.salesBetween(m, from, to);
  const sug = D.suggestions(m);
  const due = sug.today.length + sug.over.length + sug.late.length;
  const labels = D.customerLabelCounts(m);
  const preferenceKey='crm-home-labels:'+String(S.health?.dataset||'')+':'+String(S.user?.email||'');
  let pinned=null;try{const x=JSON.parse(localStorage.getItem(preferenceKey));if(Array.isArray(x))pinned=x;}catch{}
  const shortcuts=pinned===null?labels.slice(0,8):pinned.map(l=>labels.find(([name])=>name===l)).filter(Boolean);
  const html = `
    ${S.partial && S.paused ? '<button class="btn block" data-resume-sync>ซิงก์ต่อ</button>' : S.partial ? '<div class="inv" role="status">กำลังโหลดรายการบิลสำหรับยอดขาย…</div>' : `<a class="inv" href="#/sales"><div><div class="t">ยอดขายเดือนนี้</div><div class="f6 num">${D.money(sales.total)} ฿</div></div><div class="ta-r t">${sales.billCount} บิล · ${[...sales.byCust.keys()].filter(id=>id && id!=='000').length} ร้าน<br>เฉลี่ย ${D.money(sales.billCount?sales.total/sales.billCount:0)} ฿/บิล ›</div></a>`}
    <div class="sr">${icon('search')}<input id="hs" type="search" value="${esc(query.q || '')}" placeholder="ค้นหา ร้าน รหัส เบอร์ ป้าย สินค้า บิล" autocomplete="off" enterkeyhint="search"></div>
    <div id="hres" class="stack"></div>
    <div class="c hstat">
      <a data-go="#/customers?f=all"><b>${D.money(k.all)}</b>ลูกค้าทั้งหมด</a>
      <a data-go="#/customers?f=current"><b>${D.money(k.current)}</b>ลูกค้าปัจจุบัน</a>
      <a data-go="#/customers?f=lapsed"><b>${D.money(k.lapsed)}</b>ลูกค้าห่างหาย</a>
      <a data-go="#/customers?f=closed"><b>${D.money(k.closed)}</b>เลิกกิจการ</a>
    </div>
    <div class="g4 hacts">
      <button class="ab" id="addc" ${S.partial ? 'disabled' : ''}>${icon('plus')}ลูกค้าใหม่</button>
      <a class="ab" href="#/follow">${icon('bell')}รอบลูกค้า${due ? `<em class="bdg">${due > 99 ? '99+' : due}</em>` : ''}</a>
      <a class="ab p" href="#/orders?new=1">${icon('cart')}รับออเดอร์</a>
      <a class="ab" href="#/map">${icon('map')}แผนที่</a>
    </div>
    <div class="c hlab"><div class="lh"><span>ป้ายกำกับทางลัด</span><button class="btn sm" id="pinlabels">เลือกป้าย ›</button></div>
      ${shortcuts.length ? `<div class="lg">${shortcuts.map(([l, n]) => `<button class="hlr" data-go="#/customers?label=${encodeURIComponent(l)}"><span>${esc(l)}</span><b>${n}</b></button>`).join('')}</div>` : '<div class="empty">ยังไม่ได้เลือกป้ายทางลัด</div>'}
      ${labels.length ? `<a class="lf" href="#/customers?labels=1">ดูป้ายกำกับทั้งหมด (${labels.length}) ›</a>` : ''}
    </div>
    <a class="lk t" href="#/new" style="justify-content:center">รายงานลูกค้าใหม่ (ซื้อครั้งแรก/เพิ่มทะเบียน) ›</a>`;
  return {
    html, title: 'CRM',
    after(root) {
      root.querySelector('#pinlabels').onclick=()=>{
        const chosen=new Set(shortcuts.map(([l])=>l));
        const modal=sheet(`<h3>เลือกป้ายทางลัด (สูงสุด 8)</h3><input class="inp" type="search" id="pinsearch" placeholder="ค้นหาป้าย"><div class="list" id="pinlist"></div><button class="btn grad block" id="pinsave">บันทึก</button><button class="btn ghost block" id="pinreset">ใช้ค่าเริ่มต้น</button>`);
        const list=modal.el.querySelector('#pinlist'), search=modal.el.querySelector('#pinsearch');
        const draw=()=>{const q=D.normText(search.value);list.innerHTML=labels.filter(([l])=>D.normText(l).includes(q)).map(([l,n])=>`<label class="li"><input type="checkbox" style="width:20px;min-height:20px" value="${esc(l)}" ${chosen.has(l)?'checked':''}><span class="grow">${esc(l)}</span><span>${n}</span></label>`).join('');};
        search.oninput=draw;list.onchange=e=>{const i=e.target;if(i.type!=='checkbox')return;if(i.checked&&chosen.size>=8){i.checked=false;toast('เลือกได้สูงสุด 8 ป้าย');return;}i.checked?chosen.add(i.value):chosen.delete(i.value);};
        const save=reset=>{try{reset?localStorage.removeItem(preferenceKey):localStorage.setItem(preferenceKey,JSON.stringify([...chosen]));modal.close();window.dispatchEvent(new HashChangeEvent('hashchange'));}catch(e){toast('บันทึกทางลัดไม่สำเร็จ');}};
        modal.el.querySelector('#pinsave').onclick=()=>save(false);modal.el.querySelector('#pinreset').onclick=()=>save(true);draw();
      };
      root.querySelector('#addc').onclick = () => newCustomerSheet();
      const inp = root.querySelector('#hs'), res = root.querySelector('#hres');
      const run = () => {
        const q = inp.value.trim();
        history.replaceState(null, '', '#/' + (q ? '?' + new URLSearchParams({q}) : ''));
        if (!q) { res.innerHTML = ''; return; }
        const r = D.smartSearch(m, q);
        const parts = [];
        if (r.customers.length) parts.push(`<div class="t">ลูกค้า (${r.customers.length}${r.customers.length >= 30 ? '+' : ''})</div>${r.customers.map(c => custRow(m, c)).join('')}<a class="btn line block" href="#/customers?q=${encodeURIComponent(q)}">ดูผลค้นหาลูกค้าทั้งหมด ›</a>`);
        if (r.products.length) parts.push(`<div class="t">สินค้า</div><div class="sc">${r.products.map(p => `<div class="li" data-prod="${esc(p.code)}"><div class="grow ell">${esc(p.name)}</div><div class="t">${esc(p.code)}</div></div>`).join('')}</div>`);
        if (!S.partial && r.bills.length) parts.push(`<div class="t">บิล</div><div class="sc">${r.bills.map(b => `<div class="li" data-bill="${esc(b.no)}"><div class="grow ell">${esc(b.no)} · ${esc(D.custName(m, b.customerId))}</div><div class="num">${D.money(D.billTotal(m, b.no))}</div></div>`).join('')}</div>`);
        if (S.partial) parts.push('<div class="t" role="status">กำลังโหลดข้อมูลสำหรับค้นหาบิล…</div>');
        res.innerHTML = parts.join('') || `<div class="empty">ไม่พบ “${esc(q)}”</div>`;
      };
      inp.addEventListener('input', run);
      if (inp.value) run();
      res.addEventListener('click', e => {
        const p = e.target.closest('[data-prod]'); if (p) openProduct(m, p.dataset.prod);
        const b = e.target.closest('[data-bill]'); if (b) openBill(m, b.dataset.bill);
      });
    },
  };
}
