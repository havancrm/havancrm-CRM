import * as D from '../shared/domain.js';
import { esc, icon, sheet, toast } from '../ui.js';
import { custRow, pager, bindPager, emptyMsg } from './common.js';
import { newCustomerSheet } from './forms.js';
import { enqueue, S } from '../data.js';

const FILTERS = [['all', 'ทั้งหมด'], ['current', 'ปัจจุบัน'], ['lapsed', 'ห่างหาย'], ['closed', 'เลิกกิจการ'], ['new', 'ใหม่'], ['temp', 'ยังไม่มีรหัสบัญชี']];

export default function customers({ m, query }) {
  const label = query.label || '', q = query.q || '';
  const f0 = query.f || 'all';
  const cnt = D.customerCounts(m);
  const allLabels = query.labels === '1' ? D.customerLabelCounts(m) : [];
  const html = `<div class="stack">
    <div class="g4" id="kp">${FILTERS.slice(0, 4).map(([k, t]) => `<button class="kp ${f0 === k ? 'on' : ''}" data-f="${k}"><b>${cnt[k]}</b>${t}</button>`).join('')}</div>
    <div class="row"><div class="sr grow">${icon('search')}<input id="cq" type="search" value="${esc(q)}" placeholder="ค้นหาลูกค้า ชื่อ รหัส เบอร์ ป้ายกำกับ" autocomplete="off"></div><button class="btn sm" id="addc">${icon('plus')} ร้านใหม่</button></div>
    <div class="chips">${FILTERS.slice(4).map(([k, t]) => `<button class="chip ${f0 === k ? 'on' : ''}" data-f="${k}">${t}</button>`).join('')}</div>
    ${label ? `<div class="row"><span class="badge">ป้าย: ${esc(label)}</span><button class="btn ghost sm" id="clr">ล้างป้าย</button></div>` : ''}
    ${query.labels === '1' ? `<div class="c"><div class="sec"><span>ป้ายกำกับทั้งหมด (${allLabels.length})</span><button class="btn ghost sm" id="addlabel">${icon('plus')} เพิ่มป้าย</button></div><div class="sr">${icon('search')}<input id="lq" type="search" placeholder="ค้นหาป้ายกำกับ"></div><div id="labels-list" class="chips"></div></div>` : ''}<div class="t" id="cnt"></div><div id="clist"></div></div>`;
  return {
    html, title: 'ลูกค้า',
    after(root) {
      const inp = root.querySelector('#cq'), list = root.querySelector('#clist'), cntEl = root.querySelector('#cnt');
      const upd = (patch) => { const nq = { ...query, ...patch }; for (const k of Object.keys(nq)) if (!nq[k] || (k === 'f' && nq[k] === 'all')) delete nq[k]; history.replaceState(null, '', '#/customers' + (Object.keys(nq).length ? '?' + new URLSearchParams(nq) : '')); Object.assign(query, patch); };
      const draw = () => {
        const term = inp.value.trim();
        let rows = term ? D.searchCustomers(m, term, m.customers.length) : m.customers;
        const f = query.f || 'all';
        const keep = new Set(D.customersBy(m, f).map(c => c.id));
        rows = rows.filter(c => keep.has(c.id));
        if (label) rows = rows.filter(c => D.custLabels(m, c.id).includes(label));
        if (!term) { const ranks=new Map(rows.map(c=>{const st=D.customerStats(m,c.id);return [c.id,st.status==='closed'?1e9:st.eligible?st.dueDiff:1e8];})); rows=[...rows].sort((a,b)=>ranks.get(a.id)-ranks.get(b.id)||String(a.name).localeCompare(String(b.name),'th')); }
        cntEl.textContent = `${rows.length} ร้าน${term ? '' : ' · เรียงตามความเร่งด่วน'}`;
        const paging = {
          id: 'cl',
          shown: history.state?.customerRows || 50,
          onAdvance: customerRows => history.replaceState({ ...history.state, customerRows }, ''),
        };
        list.innerHTML = rows.length ? `<div class="stack">${pager(rows, c => custRow(m, c), paging)}</div>` : emptyMsg('ไม่พบลูกค้า');
        bindPager(list, rows, c => custRow(m, c), paging);
      };
      root.querySelector('#addlabel')?.addEventListener('click',()=>{
        const modal=sheet(`<h3>เพิ่มป้ายกำกับ</h3><label class="field"><span>ชื่อป้าย</span><input class="inp" id="newlabel" maxlength="80" placeholder="ระบุชื่อป้าย"></label><label class="field"><span>เลือกลูกค้าที่จะใช้ป้ายนี้</span><input class="inp" type="search" id="findlabelcust" placeholder="ค้นหาชื่อ รหัส เบอร์"></label><div id="labelcusts" class="list"></div><button id="savelabel" class="btn grad block">บันทึก</button>`);
        const search=modal.el.querySelector('#findlabelcust'),list=modal.el.querySelector('#labelcusts');
        let selected='';
        const draw=()=>{const q=search.value.trim();const hits=q?D.searchCustomers(m,q,30):[];list.innerHTML=hits.filter(c=>c.id!=='000').map(c=>`<button class="li" data-cid="${esc(c.id)}" style="width:100%;text-align:left"><span class="grow">${esc(c.name)} · ${esc(c.id)}</span>${selected===c.id?'✓':''}</button>`).join('')||'<div class="empty">ค้นหาลูกค้าเพื่อผูกป้าย</div>';};
        search.oninput=draw;list.onclick=e=>{const b=e.target.closest('[data-cid]');if(b){selected=b.dataset.cid;draw();}};
        modal.el.querySelector('#savelabel').onclick=async e=>{const name=modal.el.querySelector('#newlabel').value.trim();if(!name||name.includes(',')||!selected)return toast('ระบุชื่อป้าย (ไม่มีจุลภาค) และเลือกลูกค้า');e.target.disabled=true;try{const current=D.custLabels(S.model,selected);if(!current.includes(name))await enqueue('customer.labels',{customerId:selected,labels:[...current,name]});modal.close();toast('เพิ่มป้ายแล้ว');}catch(er){toast(er.message);e.target.disabled=false;}};
        draw();
      });
      const labelsList = root.querySelector('#labels-list'), lq = root.querySelector('#lq');
      if (labelsList && lq) {
        const drawLabels = () => { const t = D.normText(lq.value); labelsList.innerHTML = allLabels.filter(([l]) => D.normText(l).includes(t)).map(([l,count]) => `<a class="chip" href="#/customers?label=${encodeURIComponent(l)}">${esc(l)} · ${count}</a>`).join('') || emptyMsg('ไม่พบป้ายกำกับ'); };
        lq.addEventListener('input', drawLabels); drawLabels();
      }
      draw();
      root.querySelector('#addc').onclick = () => newCustomerSheet();
      inp.addEventListener('input', () => { upd({ q: inp.value.trim() }); draw(); });
      root.querySelectorAll('[data-f]').forEach(b => b.onclick = () => { upd({ f: b.dataset.f }); root.querySelectorAll('[data-f]').forEach(x => x.classList.toggle('on', x.dataset.f === b.dataset.f)); draw(); });
      root.querySelector('#clr')?.addEventListener('click', () => { const next = new URLSearchParams(); if ((query.f || 'all') !== 'all') next.set('f', query.f); if (inp.value.trim()) next.set('q', inp.value.trim()); location.hash = '#/customers' + (next.size ? '?' + next : ''); });
    },
  };
}
