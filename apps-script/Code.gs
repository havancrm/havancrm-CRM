// Deploy as owner; set CRM_BRIDGE_SECRET in Script Properties before deploying.
// Only signed, timestamped requests from the CRM Worker are accepted.
const DB_ID='1EjkqW723p86HmZA9drFreGJ7OknsZECXJW2Ma4PMtok';
const FIRST_TABS=['customers','customer_phones','customer_labels','products','bills','orders','order_items','field_events','photos','systemSettings'];
const WRITE_OPS=['append','update','delete'];
const APPEND_KEYS={field_events:'eventId',photos:'photoId',changes:'changeId',orders:'opId'};
const TABS=['customers','customer_phones','customer_labels','products','bills','bill_items','orders','order_items','field_events','photos','ACCESS','systemSettings','IMPORT_BATCHES','changes'];
function out(x){return ContentService.createTextOutput(JSON.stringify(x)).setMimeType(ContentService.MimeType.JSON);}
function equal(a,b){if(typeof a!=='string'||typeof b!=='string'||a.length!==b.length)return false;let x=0;for(let i=0;i<a.length;i++)x|=a.charCodeAt(i)^b.charCodeAt(i);return x===0;}
function doPost(e){
 let lock;
 try{
 const p=JSON.parse(e.postData.contents),secret=PropertiesService.getScriptProperties().getProperty('CRM_BRIDGE_SECRET');
 if(!secret||typeof p.payload!=='string'||!Number.isFinite(p.ts)||Math.abs(Date.now()-p.ts)>60000||typeof p.nonce!=='string'||!/^[a-f0-9-]{36}$/.test(p.nonce))return out({ok:false,error:'unauthorized'});
 const sig=Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(p.ts+'.'+p.nonce+'.'+p.payload,secret,Utilities.Charset.UTF_8)).replace(/=+$/,'');
 if(!equal(sig,p.sig))return out({ok:false,error:'unauthorized'});
 const nonceLock=LockService.getUserLock();
 nonceLock.waitLock(5000);
 try {
  const cache=CacheService.getScriptCache();
  if(cache.get(p.nonce))return out({ok:false,error:'replay'});
  cache.put(p.nonce,'1',180);
 } finally { nonceLock.releaseLock(); }
 const q=JSON.parse(p.payload);if(q.dataset!==DB_ID)throw Error('dataset mismatch');
 // The first screen reads an advisory view. The paired bill snapshot and all
 // mutations still hold the script lock while Sheets is being accessed.
 const firstScreen=q.op==='batch'&&Array.isArray(q.tabs)&&q.tabs.length===FIRST_TABS.length
  &&FIRST_TABS.every(t=>q.tabs.includes(t));
 if(!firstScreen){lock=LockService.getScriptLock();lock.waitLock(20000);}
 const db=SpreadsheetApp.openById(DB_ID);
 function sheet(t){if(!TABS.includes(t))throw Error('invalid tab');const s=db.getSheetByName(t);if(!s)throw Error('missing tab '+t);return s;}
 function matrix(t){const s=sheet(t);return s.getRange(1,1,Math.max(1,s.getLastRow()),Math.max(1,s.getLastColumn())).getDisplayValues();}
 function header(t){const s=sheet(t);return s.getRange(1,1,1,s.getLastColumn()).getDisplayValues()[0];}
 function safe(v){if(typeof v==='string'&&/^[=+\-@]/.test(v))return "'"+v;return v==null?'':v;}
 function rownum(s,n){if(!Number.isInteger(n)||n<2||n>s.getLastRow())throw Error('invalid row');}
 let data;
 switch(q.op){
 case 'commitOrder':data=commitOrder(q,sheet,matrix,safe);break;
 case 'capabilities':data={orderCommit:true};break;
 case 'headers':data=header(q.tab);break;
 case 'matrix':data=matrix(q.tab);break;
 case 'batch':data={valueRanges:q.tabs.map(t=>({range:t+'!A1',majorDimension:'ROWS',values:matrix(t)}))};break;
 case 'headerRows':data=q.tabs.map(t=>({tab:t,header:header(t)}));break;
 case 'column':{const s=sheet(q.tab),i=header(q.tab).indexOf(q.header);if(i<0)throw Error('missing column');data=s.getLastRow()<2?[]:s.getRange(2,i+1,s.getLastRow()-1,1).getDisplayValues().map(r=>r[0]);break;}
 case 'getRow':{const s=sheet(q.tab);rownum(s,q.row);data=s.getRange(q.row,1,1,s.getLastColumn()).getDisplayValues()[0];break;}
 case 'append': {
  const s=sheet(q.tab), h=header(q.tab), last=s.getLastRow();
  if(q.values.some(r=>r.length!==h.length))throw Error('width');
  const key=h.indexOf(APPEND_KEYS[q.tab]);
  let rows=q.values;
  if(key>=0){
   const seen=new Set(last>1?s.getRange(2,key+1,last-1,1).getDisplayValues().map(r=>r[0]):[]);
   rows=rows.filter(row=>{
    const id=String(row[key]??'');
    if(!id)return true;
    if(seen.has(id))return false;
    seen.add(id);
    return true;
   });
  }
  if(!rows.length)break;
  const start=last+1, extra=start+rows.length-1-s.getMaxRows();
  if(extra>0)s.insertRowsAfter(s.getMaxRows(),extra);
  s.getRange(start,1,rows.length,h.length).setValues(rows.map(r=>r.map(safe)));
  break;
 }
 case 'update':{const s=sheet(q.tab),h=header(q.tab);for(const item of q.list){rownum(s,item.row);for(const k of Object.keys(item.patch))if(h.indexOf(k)<0)throw Error('missing column');}for(const item of q.list)for(const [k,v] of Object.entries(item.patch))s.getRange(item.row,h.indexOf(k)+1).setValue(safe(v));break;}
 case 'delete':{const s=sheet(q.tab),rows=[...new Set(q.rows)].sort((a,b)=>b-a);rows.forEach(n=>rownum(s,n));rows.forEach(n=>s.deleteRow(n));break;}
 case 'photoGet':{const known=matrix('photos');const i=known[0].indexOf('fileId');if(i<0||!known.slice(1).some(r=>r[i]===q.fileId))throw Error('unknown photo');const b=DriveApp.getFileById(q.fileId).getBlob();data={mime:b.getContentType(),base64:Utilities.base64Encode(b.getBytes())};break;}
 case 'photoPut':{const folder=PropertiesService.getScriptProperties().getProperty('CRM_PHOTO_FOLDER_ID');if(!folder)throw Error('photo folder not configured');if(!/^image\/(jpeg|png|webp)$/.test(q.mime)||q.base64.length>8000000)throw Error('invalid image');const target=DriveApp.getFolderById(folder),name=String(q.name).slice(0,150);const matching=target.getFilesByName(name);const f=matching.hasNext()?matching.next():target.createFile(Utilities.newBlob(Utilities.base64Decode(q.base64),q.mime,name));data={fileId:f.getId(),folderId:folder};break;}
 default:throw Error('invalid operation');
 }
 if(WRITE_OPS.includes(q.op))SpreadsheetApp.flush();
 return out({ok:true,data:data===undefined?null:data});
 }catch(err){return out({ok:false,error:String(err.message).slice(0,200)});}finally{if(lock&&lock.hasLock())lock.releaseLock();}
}

// The dispatcher holds ScriptLock for the whole order operation. Start and
// completion records make retries safe after a partial SpreadsheetApp write.
function commitOrder(q,sheet,matrix,safe){
 const {opId,at,user,deviceId,kind}=q;
 if(!opId||!q.no||!q.customerId||!q.order||!['order.save','order.status'].includes(kind))
  throw Error('invalid order operation');
 const doneId='done:'+opId, startId='order-start:'+opId;
 function table(tab){
  const s=sheet(tab), [h,...rows]=matrix(tab);
  return {s,h,rows:rows.map(r=>Object.fromEntries(h.map((name,i)=>[name,r[i]])))};
 }
 function append(t, rows){
  if(!rows.length)return;
  const start=t.s.getLastRow()+1, extra=start+rows.length-1-t.s.getMaxRows();
  if(extra>0)t.s.insertRowsAfter(t.s.getMaxRows(),extra);
  t.s.getRange(start,1,rows.length,t.h.length).setValues(rows.map(row=>t.h.map(k=>safe(row[k]))));
 }
 function patch(t,index,values){
  for(const [k,v] of Object.entries(values)){
   const col=t.h.indexOf(k);
   if(col<0)throw Error('missing column '+k);
   t.s.getRange(index+2,col+1).setValue(safe(v));
  }
 }
 function columns(t, rows){
  for(const row of rows)for(const key of Object.keys(row))
   if(!t.h.includes(key))throw Error('missing column '+key);
 }
 const history=table('changes'), changes=new Map(history.rows.map(r=>[r.changeId,r]));
 const done=changes.get(doneId);
 if(done)return {opId,status:'duplicate',no:done.entityId};
 const start=changes.get(startId);
 const orders=table('orders');
 const occupied=new Set(orders.rows.map(r=>r.no));
 const pending=history.rows.filter(r=>r.action==='order.begin'&&!changes.has('done:'+r.opId));
 const held=new Set(pending.filter(r=>r.opId!==opId).map(r=>r.entityId));
 const retryRow=orders.rows.find(r=>r.opId===opId);
 let no=start?.entityId||retryRow?.no||q.no;
 let idx=orders.rows.findIndex(r=>r.no===no);
 const row=orders.rows[idx];
 const error=(code,message)=>({opId,status:'error',code,message});
 if(!start && kind==='order.save' && !retryRow && (q.isNew===true || (row && row.customerId!==q.customerId && q.isNew!==false))){
  const m=/^(\d{2})(\d{6})$/.exec(no);
  const base=no;
  let n=m?+m[1]:0;
  while(occupied.has(no)||held.has(no)){
   n++;
   no=m?String(n).padStart(2,'0')+m[2]:base+'-'+n;
  }
  idx=orders.rows.findIndex(r=>r.no===no);
 }
 if(held.has(no))return error('order_in_progress','ออเดอร์นี้มีงานค้าง กรุณาซิงก์งานก่อนหน้าให้เสร็จ');
 const current=orders.rows[idx];
 if(current && current.customerId!==q.customerId)return error('target_mismatch','ออเดอร์ไม่ตรงกับลูกค้าที่เลือก');
 if(!current && !start && (q.isNew===false || kind==='order.status'))return error('not_found','ไม่พบออเดอร์ที่ต้องการแก้');
 if(!start && current && kind==='order.status' && current.status!==q.fromStatus)
  return error('target_mismatch','สถานะออเดอร์ถูกเปลี่ยนแล้ว กรุณาซิงก์และตรวจอีกครั้ง');
 if(!start && current && kind==='order.save' && !['ร่าง','รอส่ง'].includes(current.status))
  return error('target_mismatch','ออเดอร์นี้แก้ไขไม่ได้แล้ว');
 const currentVersion=String(current?.version||'0');
 if(!start && current && q.expectedVersion!==undefined && String(q.expectedVersion)!==currentVersion)
  return error('order_version_conflict','ออเดอร์ถูกแก้จากอุปกรณ์อื่น กรุณาซิงก์และตรวจรายการล่าสุด');
 const audit={at,entity:'orders',entityId:no,user,opId,deviceId,version:'1'};
 const before=start?.before||JSON.stringify({status:current?.status||'',note:(current?.note||'').slice(0,1000),version:currentVersion});
 const version=(Number(JSON.parse(before).version)||0)+1;
 columns(orders,[q.order]);
 columns(history,[{...audit,changeId:'',action:'',before:'',after:''}]);
 const items=kind==='order.save'?table('order_items'):null;
 const events=kind==='order.save'&&q.activity?table('field_events'):null;
 if(items)columns(items,q.items);
 if(events)columns(events,[q.activity]);
 if(!start){
  append(history,[{...audit,changeId:startId,action:'order.begin',before}]);
  SpreadsheetApp.flush();
 }
 if(kind==='order.status'){
  patch(orders,idx,{...q.order,version});
 }else{
  if(current){
   const {date,createdBy,createdAt,...update}=q.order;
   patch(orders,idx,{...update,no,version});
  }else append(orders,[{...q.order,no,version}]);
  const existing=items.rows.flatMap((row,i)=>row.orderNo===no?[i]:[]);
  const replacement=q.items.map(row=>({...row,orderNo:no}));
  const shared=Math.min(existing.length,replacement.length);
  for(let i=0;i<shared;i++)patch(items,existing[i],replacement[i]);
  if(replacement.length>shared)append(items,replacement.slice(shared));
  for(const i of existing.slice(shared).reverse())items.s.deleteRow(i+2);
  if(events&&!events.rows.some(row=>row.eventId===q.activity.eventId))append(events,[{...q.activity,note:no}]);
 }
 SpreadsheetApp.flush();
 const changeId=opId+':1';
 append(history,[
  ...(!changes.has(changeId)?[{...audit,changeId,action:current?'update':'create',before,after:JSON.stringify({status:q.order.status,note:q.order.note||''}).slice(0,1500)}]:[]),
  {...audit,changeId:doneId,action:'operation.complete'},
 ]);
 SpreadsheetApp.flush();
 return {opId,status:'ok',no,...(no!==q.no?{renamedFrom:q.no}:{})};
}
