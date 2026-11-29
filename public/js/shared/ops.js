// Shared write-model. expandOp() turns one user action into table mutations keyed by HEADER NAMES.
// The Worker executes them against Google Sheets; the app runs the same list against its local copy
// (optimistic UI / offline queue). Rows follow the conventions aCRM already wrote into this sheet
// (Thai activity types, visit status COMPLETED, follow-up tasks type "ติดตาม", order status รอส่ง/ส่งแล้ว ...).
// Every row that has an opId column gets a deterministic opId so a re-sent op is detected and skipped.
import { SCHEMA } from './schema.js';
import { nowIso, num, todayStr, dayNum, dayStr, ORDER_ST_LIST, ORDER_ST, tempCustomerId, isTempId, NEW_PREFIX } from './domain.js';

export const CUSTOMER_EDITABLE = ['name','type','address','contactName','paymentTerm','billClerk','activeFlag','lineId','keepNote','customerNote','specialConditions','storeHours','taxInvoiceRequired','taxName','taxAddress','taxBranch','taxId','receiptRequired','documentNote','birthday'];
export const ADMIN_OPS = new Set(['settings.save', 'label.rename', 'label.delete', 'import.commit', 'review.update', 'customer.assignCode']);
export const MAX_IMPORT_ROWS = 4000;
export const APP_SOURCE = 'CRM App';
export const ACTIVITY_TYPES = ['โทร', 'นำทาง', 'โน้ต'];

export class OpError extends Error {
  constructor(msg, code = 'bad_request', extra) { super(msg); this.code = code; this.extra = extra; }
}
const need = (cond, msg) => { if (!cond) throw new OpError(msg); };
const str = v => (v === undefined || v === null ? '' : String(v));
const okLat = v => Number.isFinite(+v) && Math.abs(+v) <= 90 && String(v).trim() !== '';
const okLng = v => Number.isFinite(+v) && Math.abs(+v) <= 180 && String(v).trim() !== '';
const timeOfDay = /^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/;
const isDate = date => /^\d{4}-\d{2}-\d{2}$/.test(date) && dayStr(dayNum(date)) === date;
const dueStamp = d => `${String(d).slice(0, 10)} 00:00:00`;          // same text form aCRM used in tasks.dueAt

function buildMutations(op, ctx) {
  need(op && typeof op === 'object', 'op ไม่ถูกต้อง');
  need(str(op.opId).length >= 8, 'opId ต้องมีอย่างน้อย 8 ตัวอักษร');
  const p = op.payload || {};
  const ts = nowIso(ctx.now);
  const oid = op.opId;
  const by = ctx.by || ctx.user || '';
  const orderVersion = /^\d{1,12}$/.test(String(p.expectedVersion ?? '')) ? { version: String(Number(p.expectedVersion) + 1) } : {};
  const M = [];
  const dedupe = { tab: null };
  const event = row => ({tab:'field_events',op:'append',row:{at:ts,createdAt:ts,createdBy:by,updatedAt:ts,...row}});
  const act = (type, customerId, { note = '', suffix = '' } = {}) =>
    event({eventId:`A-${oid}${suffix}`,customerId,type,note,opId:`${oid}${suffix ? ':'+suffix : ':a'}`.replace('::',':')});
  const checkGps = () => { const has = p.lat !== undefined && p.lat !== '' && p.lat !== null; if (has) need(okLat(p.lat) && okLng(p.lng), 'พิกัดไม่ถูกต้อง'); return has; };

  switch (op.type) {
    case 'visit.log': {
      need(str(p.customerId), 'ต้องระบุลูกค้า');
      const kind = p.kind || 'visit';
      need(['visit', 'note', 'appointment'].includes(kind), 'ประเภทไม่ถูกต้อง');
      const hasGps = checkGps();
      if (kind === 'note') {                                   // aCRM: a plain note is an activity "โน้ต"
        need(str(p.note).trim(), 'กรุณาพิมพ์โน้ต');
        M.push(act('โน้ต', p.customerId, { note: str(p.note) }));
        dedupe.tab = 'field_events'; dedupe.id = `${oid}:a`;
        return { mutations: M, dedupe, result: {} };
      }
      if (kind === 'appointment') {                            // aCRM: appointments are follow-up tasks "ติดตาม"
        need(/^\d{4}-\d{2}-\d{2}/.test(str(p.plannedAt)), 'ต้องระบุวันที่นัดหมาย');
        const time = str(p.time);
        need(!time || timeOfDay.test(time), 'เวลานัดไม่ถูกต้อง');
        const taskId = `T-${oid}`;
        M.push(event({eventId:taskId,customerId:p.customerId,type:'ติดตาม',title:str(p.title)||'ติดตาม',dueAt: String(p.plannedAt).slice(0,10)+' '+(time||'00:00')+':00',status:'open',note:str(p.note),owner:by,opId:oid,completedAt:''}));

        dedupe.tab = 'field_events'; dedupe.id = oid;
        return { mutations: M, dedupe, result: { taskId } };
      }
      const visitId = `V-${oid}`;
      M.push(event({eventId:visitId,customerId:p.customerId,type:'เข้าพบ',lat:hasGps?str(p.lat):'',lng:hasGps?str(p.lng):'',gpsSource:APP_SOURCE,gpsAccuracy:str(p.accuracy),note:str(p.note),status:'COMPLETED',dueAt:'',completedAt:ts,outcome:str(p.outcome),opId:oid}));

      dedupe.tab = 'field_events'; dedupe.id = oid;
      return { mutations: M, dedupe, result: { visitId } };
    }
    case 'note.update': {
      const id = str(p.activityId);
      const note = str(p.note).trim();
      need(id && str(p.customerId), 'ต้องระบุบันทึกและลูกค้า');
      need(p.remove || note, 'กรุณาพิมพ์โน้ต');
      const patch = p.remove ? { deletedAt: ts, updatedAt: ts } : { note, updatedAt: ts };
      M.push({
        tab: 'field_events', op: 'update', key: { col: 'eventId', val: id }, patch, mustExist: true, log: true,
        match: { customerId: str(p.customerId), type: 'โน้ต' },
      });
      dedupe.tab = 'changes'; dedupe.id = oid;
      return { mutations: M, dedupe, result: {} };
    }
    case 'visit.update':
    case 'task.update': {
      const task = op.type === 'task.update';
      const key = task ? 'taskId' : 'visitId';
      const id = str(p[key]), customerId = str(p.customerId);
      const from = str(p.from);
      need(id && customerId, 'ต้องระบุบันทึกและลูกค้า');
      need(!/^(?:cancelled|canceled)$/i.test(from), 'รายการนี้ถูกยกเลิกแล้ว');
      const patch = { updatedAt: ts };
      if (p.remove) {
        patch.status = task ? 'cancelled' : 'CANCELLED';
      } else {
        patch.note = str(p.note).trim();
        if (p.date !== undefined) {
          const date = str(p.date), time = str(p.time);
          need(isDate(date), 'วันที่นัดไม่ถูกต้อง');
          need(!time || timeOfDay.test(time), 'เวลานัดไม่ถูกต้อง');
          if (task) {
            need(from.toLowerCase() === 'open', 'แก้วันนัดได้เฉพาะงานที่ยังค้าง');
            patch.dueAt = String(date).slice(0,10)+' '+(time||'00:00')+':00';
          } else {
            need(from.toLowerCase() === 'planned', 'แก้วันนัดได้เฉพาะรายการนัดหมาย');
            patch.dueAt = dueStamp(date);
          }
        }
      }
      M.push({
        tab: 'field_events', op: 'update', key: { col: 'eventId', val: id }, patch, mustExist: true, log: true,
        match: { customerId, status: from },
      });
      dedupe.tab = 'changes'; dedupe.id = oid;
      return { mutations: M, dedupe, result: {} };
    }
    case 'task.complete': {
      need(str(p.taskId), 'ต้องระบุงาน');
      const patch = { status: 'done', completedAt: ts, updatedAt: ts };
      if (p.note) patch.note = [str(p.base), str(p.note)].filter(Boolean).join('\n');
      M.push({ tab: 'field_events', op: 'update', key: { col: 'eventId', val: p.taskId }, patch, mustExist: true, log:true });

      dedupe.tab = 'changes'; dedupe.id = oid;
      return { mutations: M, dedupe, result: {} };
    }
    case 'visit.complete': {                                   // legacy planned visits only
      need(str(p.visitId), 'ต้องระบุ visitId');
      const hasGps = checkGps();
      const patch = { status: 'COMPLETED', at: ts, completedAt: ts, updatedAt: ts, outcome: str(p.outcome) };
      if (p.note) patch.note = str(p.note);
      if (hasGps) { patch.lat = str(p.lat); patch.lng = str(p.lng); }
      M.push({ tab: 'field_events', op: 'update', key: { col: 'eventId', val: p.visitId }, patch, mustExist: true, log:true });

      dedupe.tab = 'changes'; dedupe.id = oid;
      return { mutations: M, dedupe, result: {} };
    }
    case 'activity.log': {                                     // aCRM logged taps on call / navigate
      need(str(p.customerId), 'ต้องระบุลูกค้า');
      need(ACTIVITY_TYPES.includes(p.type), 'ประเภทกิจกรรมไม่ถูกต้อง');
      M.push(act(p.type, p.customerId, { note: str(p.note) }));
      dedupe.tab = 'field_events'; dedupe.id = `${oid}:a`;
      return { mutations: M, dedupe, result: {} };
    }
    case 'customer.create': {
      const name = str(p.name).trim();
      need(name.length >= 2, 'ต้องระบุชื่อร้าน');
      const hasGps = checkGps();
      const id = tempCustomerId(oid, ctx.now);
      const phones = [...new Set((p.phones || []).map(x => str(x).trim()).filter(Boolean))];
      const labels = [...new Set((p.labels || []).map(x => str(x).trim()).filter(Boolean))];
      M.push({ tab: 'customers', op: 'guardDuplicate', name, phones, force: !!p.force });
      M.push({ tab: 'customers', op: 'appendUnique', col: 'id', blockOnDuplicate: true, log: 'create',
        rows: [{ id, name, type: str(p.type), address: str(p.address), contactName: str(p.contactName), paymentTerm: str(p.paymentTerm), billClerk: str(p.billClerk), activeFlag: '', gpsLat: hasGps ? str(p.lat) : '', gpsLng: hasGps ? str(p.lng) : '', lineId: str(p.lineId), customerNote: str(p.customerNote), specialConditions: '', storeHours: str(p.storeHours), taxInvoiceRequired: '', taxName: '', taxAddress: '', taxBranch: '', taxId: '', receiptRequired: '', documentNote: '', birthday: '' }] });
      if (phones.length) M.push({ tab: 'customer_phones', op: 'appendUniqueComposite', cols: ['customerId', 'phone'], rows: phones.map(ph => ({ customerId: id, phone: ph })) });
      if (labels.length) M.push({ tab: 'customer_labels', op: 'appendUniqueComposite', cols: ['customerId', 'label'], rows: labels.map(l => ({ customerId: id, label: l })) });
      if (hasGps) M.push(event({eventId:`G-${oid}`,customerId:id,type:'พิกัด',lat:str(p.lat),lng:str(p.lng),gpsAccuracy:str(p.accuracy),gpsSource:'store',note:'พิกัดร้านใหม่',opId:`${oid}:g`}));
      M.push(act('เพิ่มลูกค้า', id, { refType: 'customer', refId: id, note: 'เพิ่มร้านใหม่จากภาคสนาม (ยังไม่มีรหัสบัญชี)' }));
      dedupe.tab = 'field_events'; dedupe.id = `${oid}:a`;
      return { mutations: M, dedupe, result: { customerId: id } };
    }
    case 'customer.assignCode': {                              // link a field-created shop to its accounting code
      const from = str(p.customerId), to = str(p.newId).trim();
      need(isTempId(from), 'ผูกรหัสได้เฉพาะร้านที่ยังไม่มีรหัสบัญชี (รหัสขึ้นต้น N-)');
      need(/^[0-9A-Za-z][0-9A-Za-z\-*]{0,19}$/.test(to) && !to.startsWith(NEW_PREFIX), 'รหัสบัญชีไม่ถูกต้อง');
      M.push({ tab: 'customers', op: 'mustNotExist', col: 'id', val: to, message: `รหัส ${to} มีในระบบแล้ว` });
      for (const t of ['customers', 'customer_phones', 'customer_labels', 'bills', 'orders', 'field_events', 'photos']) {
        M.push({ tab: t, op: 'updateAll', col: t === 'customers' ? 'id' : 'customerId', from, to });
      }
      M.push({ tab: 'changes', op: 'logOnly', entity: 'customers', id: to, action: 'ผูกรหัสบัญชี', before: JSON.stringify({ id: from }), after: JSON.stringify({ id: to }) });
      dedupe.tab = 'changes'; dedupe.id = oid;
      return { mutations: M, dedupe, result: { customerId: to } };
    }
    case 'customer.geo': {
      need(str(p.customerId), 'ต้องระบุลูกค้า');
      need(okLat(p.lat) && okLng(p.lng), 'พิกัดไม่ถูกต้อง');
      const lat = String(+(+p.lat).toFixed(7)), lng = String(+(+p.lng).toFixed(7));
      M.push({ tab: 'customers', op: 'update', key: { col: 'id', val: p.customerId }, patch: { gpsLat: lat, gpsLng: lng }, mustExist: true, log: true });
      M.push(event({eventId:`G-${oid}`,customerId:p.customerId,type:'พิกัด',lat,lng,gpsAccuracy:str(p.accuracy),gpsSource:'store',parentEventId:str(p.visitId),note:'อัปเดตพิกัดร้าน',opId:oid}));
      dedupe.tab = 'field_events'; dedupe.id = oid;
      return { mutations: M, dedupe, result: {} };
    }
    case 'customer.update': {
      need(str(p.customerId), 'ต้องระบุลูกค้า');
      const patch = {};
      for (const [k, v] of Object.entries(p.patch || {})) { need(CUSTOMER_EDITABLE.includes(k), `ไม่อนุญาตให้แก้คอลัมน์ ${k}`); patch[k] = str(v); }
      need(Object.keys(patch).length, 'ไม่มีข้อมูลที่จะแก้ไข');
      M.push({ tab: 'customers', op: 'update', key: { col: 'id', val: p.customerId }, patch, mustExist: true, log: true });
      M.push(act('เปลี่ยนข้อมูลสำคัญ', p.customerId, { refType: 'customer', refId: p.customerId, note: Object.keys(patch).join(',') }));
      dedupe.tab = 'field_events'; dedupe.id = `${oid}:a`;
      return { mutations: M, dedupe, result: {} };
    }
    case 'customer.phones': {
      need(str(p.customerId), 'ต้องระบุลูกค้า');
      const phones = (p.phones || []).map(x => str(x).trim()).filter(Boolean);
      M.push({ tab: 'customer_phones', op: 'replace', key: { col: 'customerId', val: p.customerId }, rows: phones.map(ph => ({ customerId: p.customerId, phone: ph })), log: true });
      M.push(act('เปลี่ยนข้อมูลสำคัญ', p.customerId, { refType: 'customer', refId: p.customerId, note: 'phones' }));
      dedupe.tab = 'field_events'; dedupe.id = `${oid}:a`;
      return { mutations: M, dedupe, result: {} };
    }
    case 'customer.labels': {
      need(str(p.customerId), 'ต้องระบุลูกค้า');
      const labels = [...new Set((p.labels || []).map(x => str(x).trim()).filter(Boolean))];
      M.push({ tab: 'customer_labels', op: 'replace', key: { col: 'customerId', val: p.customerId }, rows: labels.map(l => ({ customerId: p.customerId, label: l })), log: true });
      M.push(act('เปลี่ยนข้อมูลสำคัญ', p.customerId, { refType: 'customer', refId: p.customerId, note: 'labels' }));
      dedupe.tab = 'field_events'; dedupe.id = `${oid}:a`;
      return { mutations: M, dedupe, result: {} };
    }
    case 'photo.add': {
      need(str(p.customerId), 'ต้องระบุลูกค้า');
      const photoType = p.photoType || 'visit';
      need(['store', 'visit', 'other'].includes(photoType), 'ประเภทรูปไม่ถูกต้อง');
      checkGps();
      const fileId = str(ctx.fileId || p.fileId);
      M.push({tab:'photos',op:'append',row:{photoId:`P-${oid}`,customerId:p.customerId,eventId:str(p.visitId),at:ts,fileId,photoType,caption:str(p.caption),createdBy:by,updatedAt:ts,opId:oid}});

      dedupe.tab = 'photos'; dedupe.id = oid;
      return { mutations: M, dedupe, result: { fileId } };
    }
    case 'order.save': {
      const o = p.order || {};
      need(str(o.no), 'ต้องมีเลขที่ออเดอร์');
      need(str(o.customerId), 'ต้องระบุลูกค้า');
      const status = o.status || ORDER_ST.draft;
      need(ORDER_ST_LIST.includes(status), 'สถานะออเดอร์ไม่ถูกต้อง');
      const lines = (p.lines || []).map((l, i) => {
        const qty = num(l.qty), price = num(l.price);
        need(qty >= 0 && price >= 0, `บรรทัด ${i + 1}: จำนวน/ราคาต้องไม่ติดลบ`);
        return { orderNo: o.no, line: String(i + 1), code: str(l.code), name: str(l.name), qty: String(qty), price: String(price), unit: str(l.unit), amount: String(Math.round(qty * price * 100) / 100) };
      });
      if (status === ORDER_ST.pending) need(lines.length > 0 && lines.some(l => num(l.qty) > 0), 'ออเดอร์ที่ยืนยันต้องมีสินค้า');
      M.push({ tab: 'orders', op: 'upsert', key: { col: 'no', val: o.no }, createOnly: p.isNew === true, guard: { col: 'customerId', val: o.customerId, code: 'order_no_conflict' }, row: { no: o.no, date: str(o.date) || todayStr(ctx.now), customerId: o.customerId, paymentTerm: str(o.paymentTerm), vatMode: str(o.vatMode) || 'NONE', status, billNo: str(o.billNo), note: str(o.note), createdBy: by, createdAt:ts, opId: oid, updatedAt: ts, ...orderVersion }, keepOnUpdate: ['date','createdBy','createdAt'], log: true });
      M.push({ tab: 'order_items', op: 'replace', key: { col: 'orderNo', val: o.no }, rows: lines });
      if (status === ORDER_ST.pending) M.push(act('รับออเดอร์', o.customerId, { refType: 'order', refId: o.no, note: o.no }));
      dedupe.tab = 'orders'; dedupe.id = oid;
      return { mutations: M, dedupe, result: { no: o.no } };
    }
    case 'order.status': {
      const no = str(p.no), customerId = str(p.customerId);
      const transitions = {
        [ORDER_ST.draft]: [ORDER_ST.cancelled],
        [ORDER_ST.pending]: [ORDER_ST.delivered, ORDER_ST.cancelled],
      };
      need(no && customerId, 'ต้องระบุออเดอร์และลูกค้า');
      need(transitions[p.from]?.includes(p.status), 'เปลี่ยนสถานะออเดอร์นี้ไม่ได้');
      M.push({
        tab: 'orders', op: 'update', key: { col: 'no', val: no }, patch: { status: p.status, updatedAt: ts, ...orderVersion }, mustExist: true, log: true,
        match: { customerId, status: p.from },
      });
      dedupe.tab = 'changes'; dedupe.id = oid;
      return { mutations: M, dedupe, result: {} };
    }
    case 'settings.save': {
      const d = p.data || {};
      const allowed = ['visitDef', 'dormDays', 'lateDays', 'nearDays', 'newDays', 'comm', 'vatRate'];
      const clean = {};
      for (const k of Object.keys(d)) { if(k==='appLogo'){const v=d[k];need(typeof v==='string' && (v==='' || (v.length<=30000 && /^data:image\/webp;base64,[A-Za-z0-9+/]+={0,2}$/.test(v))), 'รูปโลโก้ไม่ถูกต้อง');clean[k]=v;continue;} need(allowed.includes(k), `ไม่รู้จักการตั้งค่า ${k}`); const n = num(d[k]); need(n >= 0 && n <= 3650, `ค่า ${k} ไม่อยู่ในช่วงที่ยอมรับ`); clean[k] = n; }
      need(Object.keys(clean).length, 'ไม่มีค่าที่จะบันทึก');
      for (const [key,value] of Object.entries(clean)) M.push({tab:'systemSettings',op:'upsert',key:{col:'key',val:key},row:{key,value:String(value),updatedAt:ts},log:true});
      dedupe.tab = 'changes'; dedupe.id = oid;
      return { mutations: M, dedupe, result: {} };
    }
    case 'label.rename': {
      const from = str(p.from).trim(), to = str(p.to).trim();
      need(from && to && from !== to, 'ชื่อป้ายกำกับไม่ถูกต้อง');
      M.push({ tab: 'customer_labels', op: 'renameLabel', from, to, log: true });
      dedupe.tab = 'changes'; dedupe.id = oid;
      return { mutations: M, dedupe, result: {} };
    }
    case 'label.delete': {
      const label = str(p.label).trim();
      need(label, 'ต้องระบุป้ายกำกับ');
      M.push({ tab: 'customer_labels', op: 'deleteLabel', label, log: true });
      dedupe.tab = 'changes'; dedupe.id = oid;
      return { mutations: M, dedupe, result: {} };
    }
    case 'review.update': {
      need(str(p.reviewId), 'ต้องระบุ reviewId');
      need(['pending', 'confirmed', 'ignored'].includes(p.status), 'สถานะไม่ถูกต้อง');
      M.push({ tab: 'changes', op: 'reviewResolve', key: { col: 'changeId', val: 'review:'+p.reviewId }, patch: { status: p.status, reviewedBy: by, reviewedAt: ts, resolutionNote: str(p.note) }, mustExist: true, log: true });
      dedupe.tab = 'changes'; dedupe.id = oid;
      return { mutations: M, dedupe, result: {} };
    }
    case 'import.commit': {
      const b = p.batch || {};
      need(str(b.batchId), 'ต้องมี batchId');
      const bills = p.bills || [], items = p.items || [], reviews = p.reviews || [], customers = p.customers || [], links = p.orderLinks || [];
      need(bills.length + items.length + reviews.length + customers.length * 3 + links.length <= MAX_IMPORT_ROWS, `ข้อมูลต่อรอบเกิน ${MAX_IMPORT_ROWS} แถว`);
      if (p.first) {
        M.push({ tab: 'IMPORT_BATCHES', op: 'appendUnique', col: 'fileHash', blockOnDuplicate: true, rows: [{ batchId: b.batchId, at: ts, kind: str(b.kind) || 'bills', fileName: str(b.fileName), fileHash: str(b.fileHash), status: str(b.status) || 'ok', user: by }] });
        M.push({ tab: 'changes', op: 'logOnly', entity: 'นำเข้า', id: b.batchId, action: `นำเข้า TTX ${b.kind === 'customers' ? 'ลูกค้า' : 'บิล'} · ${b.batchId}`, before: '', after: '{}' });
      }
      if (bills.length) M.push({ tab: 'bills', op: 'appendUnique', col: 'no', rows: bills.map(x => ({ no: str(x.no), date: str(x.date), customerId: str(x.customerId), paymentTerm: str(x.paymentTerm), openedBy: str(x.openedBy), salesperson: str(x.salesperson), vatMode: str(x.vatMode) || 'NONE', sourceBatchId: b.batchId, total:String(items.filter(i=>String(i.billNo)===String(x.no)).reduce((sum,i)=>sum+num(i.amount),0)) })) });
      if (items.length) M.push({ tab: 'bill_items', op: 'appendUniqueComposite', cols: ['billNo', 'line'], rows: items.map(x => ({ billNo: str(x.billNo), line: str(x.line), code: str(x.code), name: str(x.name), qty: str(x.qty), price: str(x.price), amount: str(x.amount), unit:str(x.unit) })) });
      if (customers.length) {
        M.push({ tab: 'customers', op: 'appendUnique', col: 'id', rows: customers.map(c => ({ ...c.customer, id: str(c.customer.id) })) });
        const ph = customers.flatMap(c => (c.phones || []).map(phone => ({ customerId: str(c.customer.id), phone })));
        if (ph.length) M.push({ tab: 'customer_phones', op: 'appendUniqueComposite', cols: ['customerId', 'phone'], rows: ph });
        M.push({ tab: 'field_events', op: 'appendUnique', col: 'eventId', rows: customers.map(c => ({ eventId: `A-${b.batchId}-${c.customer.id}`, customerId: str(c.customer.id), type: 'เพิ่มลูกค้า', at: ts, note: 'เพิ่มลูกค้า (นำเข้าจาก TTX)', updatedAt: ts, createdAt:ts,createdBy:by, opId: `${b.batchId}:${c.customer.id}` })) });
      }
      for (const l of links) M.push({ tab: 'orders', op: 'update', key: { col: 'no', val: l.no }, patch: { billNo: l.billNo, status: ORDER_ST.delivered, note: `เชื่อมบิล ${l.billNo}`, updatedAt: ts }, log: true });
      if (reviews.length) M.push({tab:'changes',op:'appendUnique',col:'changeId',rows:reviews.map((r,i)=> {const review={ reviewId: str(r.reviewId) || `${b.batchId}-R${i + 1}`, batchId: b.batchId, sourceFile: str(b.fileName), entityType: str(r.entityType), sourceKey: str(r.sourceKey), issueCode: str(r.issueCode), severity: str(r.severity) || 'low', sourceValue: str(r.sourceValue), existingValue: str(r.existingValue), suggestedAction: str(r.suggestedAction), status: 'pending', reviewedBy: '', reviewedAt: '', resolutionNote: '', createdAt: ts };return {changeId:'review:'+review.reviewId,at:ts,entity:'import_review',entityId:review.reviewId,action:'review.pending',before:'',after:JSON.stringify(review),user:by,opId:oid,deviceId:str(ctx.deviceId),version:'1'};})});
      dedupe.tab = null;
      return { mutations: M, dedupe, result: {} };
    }
    default:
      throw new OpError(`ไม่รู้จักประเภทคำสั่ง ${op.type}`);
  }
}

// ---- local mirror: apply mutations to an in-memory raw dataset ({tab: objects[]}) ----
export function applyMutationsLocal(raw, mutations) {
  for (const m of mutations) {
    const rows = raw[m.tab] || (raw[m.tab] = []);
    switch (m.op) {
      case 'append':
        if (!m.row.opId || !rows.some(row => row.opId === m.row.opId)) rows.push({ ...m.row });
        break;
      case 'appendUnique': for (const r of m.rows) if (!rows.some(x => x[m.col] === r[m.col])) rows.push({ ...r }); break;
      case 'appendUniqueComposite': for (const r of m.rows) if (!rows.some(x => m.cols.every(c => x[c] === r[c]))) rows.push({ ...r }); break;
      case 'update': {
        const row = rows.find(x => x[m.key.col] === String(m.key.val));
        if (row && Object.entries(m.match || {}).every(([key, value]) => row[key] === value)) {
          Object.assign(row, m.patch);
        }
        break;
      }
      case 'updateWhere': for (const r of rows) if (String(r[m.key.col] || '').includes(m.key.contains)) Object.assign(r, m.patch); break;
      case 'updateAll': for (const r of rows) if (r[m.col] === m.from) r[m.col] = m.to; break;
      case 'upsert': { const r = rows.find(x => x[m.key.col] === String(m.key.val)); if (r) { const keep = {}; for (const k of m.keepOnUpdate || []) keep[k] = r[k]; Object.assign(r, m.row, keep); } else rows.push({ ...m.row }); break; }
      case 'replace': { raw[m.tab] = rows.filter(x => x[m.key.col] !== String(m.key.val)).concat(m.rows.map(r => ({ ...r }))); break; }

      case 'renameLabel': {
        const dupOwners = new Set(rows.filter(x => x.label === m.to).map(x => x.customerId));
        raw[m.tab] = rows.filter(x => !(x.label === m.from && dupOwners.has(x.customerId))).map(x => (x.label === m.from ? { ...x, label: m.to } : x));
        break;
      }
      case 'deleteLabel': raw[m.tab] = rows.filter(x => x.label !== m.label); break;
      default: break;   // guardDuplicate / mustNotExist / logOnly: server-side only
    }
  }
}

// Enforce the physical schema at the shared boundary (server and offline mirror).
export function expandOp(op, ctx) {
  const ex=buildMutations(op,ctx), ts=nowIso(ctx.now);
  const clean=(tab,row)=>Object.fromEntries(Object.entries(row||{}).filter(([k])=>SCHEMA[tab].includes(k)));
  for(const m of ex.mutations) {
    if(!SCHEMA[m.tab]) throw new OpError('ไม่พบตาราง '+m.tab);
    if(m.tab==='customer_phones'||m.tab==='customer_labels'){
      const field=m.tab==='customer_phones'?'phone':'label';
      if(m.rows) m.rows=[...new Map(m.rows.map(r=>[r.customerId+'|'+r[field],{customerId:r.customerId,[field]:r[field],updatedAt:ts}])).values()];
    }
    if(m.tab==='customers'){
      if(m.rows)m.rows=m.rows.map(r=>({...r,activeFlag:r.activeFlag||'TRUE',createdAt:r.createdAt||ts,updatedAt:ts}));
      if(m.patch){
        m.patch={...m.patch,updatedAt:ts};
        if(m.patch.gpsLat!==undefined){m.patch.gpsAccuracy=str(op.payload?.accuracy);m.patch.gpsUpdatedAt=ts;}
        // Keep accepting queued commands from older UI builds; never persist the alias.
        if(m.patch.keepNote!==undefined){if(m.patch.customerNote===undefined)m.patch.customerNote=m.patch.keepNote;delete m.patch.keepNote;}
      }
    }
    if(m.row)m.row=clean(m.tab,m.row);
    if(m.rows)m.rows=m.rows.map(r=>clean(m.tab,r));
    if(m.patch&&m.op!=='reviewResolve')m.patch=clean(m.tab,m.patch);
  }
  return ex;
}
