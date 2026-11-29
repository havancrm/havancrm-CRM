import * as D from '../shared/domain.js';
import { esc, icon, fmtDate, monthLabel, MONTHS } from '../ui.js';
import { custRow, emptyMsg, pager, bindPager } from './common.js';

const DOW = ['อา', 'จ', 'อ', 'พ', 'พฤ', 'ศ', 'ส'];

// รอบลูกค้า (aCRM): pick a year (BE) -> 12 month cards with counts -> list of shops whose round falls in that month.
// Display mode toggle (user request): month = cards, day = day grid of the selected month.
export default function visits({ m, query }) {
  const html = `<div class="stack" id="vb"></div>`;
  return {
    html, title: 'รอบลูกค้า',
    after(root) { calendar(m, root.querySelector('#vb'), query); },
  };
}

function calendar(m, box, query) {
  if (query.ov || query.nc) {
    const items = query.ov ? D.overdueBefore(m, m.today.slice(0, 7) + '-01').map(x => ({ c: x.c, st: x.st })) : m.customers.map(c => ({ c, st: D.customerStats(m, c.id) })).filter(x => x.st.status !== 'closed' && !x.st.eligible);
    const row = x => custRow(m, x.c);
    box.innerHTML = `<div class="sh"><span>${query.ov ? 'เกินรอบจากเดือนก่อน' : 'ยังไม่มีรอบ'} (${items.length})</span></div><div class="stack">${pager(items, row, { id: 'ov' })}</div>`;
    bindPager(box, items, row, { id: 'ov' });
    return;
  }
  let ym = /^\d{4}-(0[1-9]|1[0-2])$/.test(query.ym || '') ? query.ym : m.today.slice(0, 7);
  let sel = query.d && query.d.startsWith(ym) ? query.d : (m.today.startsWith(ym) ? m.today : '');
  let mode = query.v === 'day' || query.v === 'month' ? query.v : (() => { try { return localStorage.getItem('calMode') === 'day' ? 'day' : 'month'; } catch { return 'month'; } })();
  const navigateCalendar = () => {
    const params = new URLSearchParams({ v: mode, ym });
    if (mode === 'day' && sel) params.set('d', sel);
    history.replaceState(history.state, '', `#/follow?${params}`);
    draw();
  };
  const setMode = v => { mode = v; try { localStorage.setItem('calMode', v); } catch {} navigateCalendar(); };
  const modeBar = () => `<div class="seg" style="margin-top:12px"><button data-vm="month" class="${mode === 'month' ? 'on' : ''}">แสดงแบบเดือน</button><button data-vm="day" class="${mode === 'day' ? 'on' : ''}">แสดงแบบวัน</button></div>`;
  const badgeOf = x => `<span class="pill ${x.reason === 'นัดหมาย' ? 'p-amb' : 'p-blu'}">${x.reason}</span>`;
  const bind = () => box.querySelectorAll('[data-vm]').forEach(b => b.onclick = () => setMode(b.dataset.vm));
  const subOf = (x, d) => {
    if (x.reason === 'นัดหมาย') return `นัด ${fmtDate(d)}`;
    const diff = D.dayNum(d) - D.dayNum(m.today);
    return diff < 0 ? `<span class="rd">เกินรอบ ${-diff} วัน</span>` : diff === 0 ? 'ถึงรอบวันนี้' : `ถึงรอบ ${fmtDate(d)}`;
  };

  const yearlyCalendar = new Map();

  // ---- month cards: 12 months of the chosen (Buddhist) year, count per month, tap -> list below ----
  const drawMonths = () => {
    const y = +ym.slice(0, 4), thisY = +m.today.slice(0, 4);
    const years = [thisY - 1, thisY, thisY + 1];
    if (!yearlyCalendar.has(y)) {
      const months = Array.from({ length: 12 }, () => []);
      const days = [...D.monthCalendar(m, `${y}-`)].sort(([a], [b]) => a.localeCompare(b));
      for (const [d, entries] of days) {
        const items = months[Number(d.slice(5, 7)) - 1];
        if (items) for (const x of entries) items.push({ d, x });
      }
      yearlyCalendar.set(y, months);
    }
    const months = yearlyCalendar.get(y);
    const mo = Number(ym.slice(5, 7));
    const rows = months[mo - 1];
    const row = ({ d, x }) => {
      const { c } = x;
      const phone = D.custPhones(m, c.id).map(p => String(p).replace(/[^0-9+]/g, '')).find(p => /^\+?\d+$/.test(p));
      const cycle = x.reason === 'ถึงรอบ' ? ` · ทุก ${m.settings.visitDef} วัน` : '';
      return `<div class="li"><a class="grow" href="#/c/${encodeURIComponent(c.id)}"><div>${esc(c.id)} · ${esc(c.name)}</div><div class="t">${subOf(x, d)}${cycle}</div></a>${phone ? `<a class="ibn" href="tel:${phone}" aria-label="โทรหาร้าน">${icon('phone')}</a>` : ''}</div>`;
    };
    box.innerHTML = `${modeBar()}<div class="chips" style="margin:12px 0">${years.map(v => `<button class="chip ${v === y ? 'on' : ''}" data-y="${v}">${v + 543}</button>`).join('')}</div>
      <div class="mcards">${months.map((items, i) => `<button class="mcard ${i + 1 === mo ? 'sel' : ''}" data-mo="${i + 1}"><b>${items.length}</b><span>${MONTHS[i]}</span></button>`).join('')}</div>
      <label class="search" style="margin-bottom:8px">${icon('search')}<input id="mq" type="search" aria-label="ค้นหาชื่อร้าน รหัสลูกค้า หรือเบอร์โทร" placeholder="ค้นหาชื่อร้าน รหัสลูกค้า หรือเบอร์โทร" autocomplete="off"></label>
      <div class="list"><div class="sh"><span>${monthLabel(ym)} (${rows.length})</span></div><div id="ml"></div></div>`;
    const list = box.querySelector('#ml');
    const showRows = (items, emptyText) => {
      list.innerHTML = items.length ? pager(items, row, { id: 'mc' }) : emptyMsg(emptyText);
      bindPager(list, items, row, { id: 'mc' });
    };
    showRows(rows, 'ไม่มีร้านในเดือนนี้');
    bind();
    const late = D.overdueBefore(m, m.today.slice(0, 7) + '-01').length, none = m.customers.filter(c => { const st = D.customerStats(m, c.id); return st.status !== 'closed' && !st.eligible; }).length;
    box.insertAdjacentHTML('beforeend', `<div class="sc" style="margin-top:8px"><a class="li" href="#/follow?ov=1"><div class="grow">เกินรอบจากเดือนก่อน</div><b>${late} ›</b></a><a class="li" href="#/follow?nc=1"><div class="grow">ยังไม่มีรอบ</div><b>${none} ›</b></a></div>`);
    box.querySelectorAll('[data-y]').forEach(b => b.onclick = () => { ym = `${b.dataset.y}-${ym.slice(5)}`; sel = ''; navigateCalendar(); });
    box.querySelectorAll('[data-mo]').forEach(b => b.onclick = () => { ym = `${ym.slice(0, 4)}-${String(b.dataset.mo).padStart(2, '0')}`; sel = ''; navigateCalendar(); });
    box.querySelector('#mq').addEventListener('input', e => {
      const text = D.normText(e.target.value);
      const phone = /^[\d+\s().-]+$/.test(e.target.value) ? D.digits(e.target.value) : '';
      const filtered = text || phone ? rows.filter(({ x: { c } }) =>
        (text && (D.normText(c.name).includes(text) || D.normText(c.id).includes(text))) ||
        (phone && D.custPhones(m, c.id).some(p => D.digits(p).includes(phone)))) : rows;
      showRows(filtered, text || phone ? 'ไม่พบ' : 'ไม่มีร้านในเดือนนี้');
    });
  };

  // ---- day grid: days of one month with store counts; tap a day -> list below ----
  const drawDays = () => {
    const days = D.monthCalendar(m, ym);
    const [y, mo] = ym.split('-').map(Number);
    const first = new Date(Date.UTC(y, mo - 1, 1)).getUTCDay(), dim = new Date(Date.UTC(y, mo, 0)).getUTCDate();
    let cells = DOW.map(d => `<div class="dh">${d}</div>`).join('') + '<div class="d x"></div>'.repeat(first);
    for (let d = 1; d <= dim; d++) {
      const ds = `${ym}-${String(d).padStart(2, '0')}`, n = (days.get(ds) || []).length;
      cells += `<button class="d ${ds === m.today ? 'today' : ''} ${ds === sel ? 'sel' : ''}" data-d="${ds}">${d}${n ? `<b>${n}</b>` : ''}</button>`;
    }
    const list = sel ? (days.get(sel) || []) : [];
    const total = [...days.values()].reduce((s, a) => s + a.length, 0);
    const row = x => custRow(m, x.c, { extra: badgeOf(x), sub: subOf(x, sel) });
    box.innerHTML = `${modeBar()}<div class="row between" style="margin:12px 0"><button class="btn ghost sm" data-m="-1">${icon('back')}</button><div class="b">${monthLabel(ym)}</div><button class="btn ghost sm" data-m="1" style="transform:scaleX(-1)">${icon('back')}</button></div>
      <div class="cal">${cells}</div><div class="muted xs" style="margin-top:8px">ตัวเลขในช่อง = จำนวนร้านที่ต้องเข้าพบ (นัดหมายที่เซลล์บันทึก + ร้านที่ถึงรอบซื้อตามที่คำนวณ) · เดือนนี้รวม ${total} รายการ</div>
      <div class="sec"><span>${sel ? fmtDate(sel) : 'เลือกวันที่'}</span><span class="faint xs">${list.length} ร้าน</span></div>
      ${sel && list.length > 6 ? `<label class="search" style="margin-bottom:8px">${icon('search')}<input id="dq" type="search" placeholder="ค้นหาในวันนี้" autocomplete="off"></label>` : ''}
      <div id="dl">${sel ? (list.length ? `<div class="stack">${list.map(row).join('')}</div>` : emptyMsg('ไม่มีร้านในวันนี้')) : ''}</div>`;
    bind();
    box.querySelector('#dq')?.addEventListener('input', e => { const t = D.normText(e.target.value); box.querySelector('#dl').innerHTML = `<div class="stack">${list.filter(x => !t || D.normText(x.c.name).includes(t) || x.c.id === e.target.value.trim()).map(row).join('')}</div>`; });
    box.querySelectorAll('[data-d]').forEach(b => b.onclick = () => { sel = b.dataset.d; history.replaceState(null, '', `#/follow?v=day&ym=${ym}&d=${sel}`); draw(); });
    box.querySelectorAll('[data-m]').forEach(b => b.onclick = () => { const dt = new Date(Date.UTC(y, mo - 1 + +b.dataset.m, 1)); ym = `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`; sel = ''; draw(); });
  };
  const draw = () => (mode === 'day' ? drawDays() : drawMonths());
  draw();
}
