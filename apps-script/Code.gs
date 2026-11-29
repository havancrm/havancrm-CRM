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
