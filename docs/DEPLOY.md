# เผยแพร่ HAVAN CRM และย้อนกลับเวอร์ชัน

Production ใช้ Cloudflare Worker `crm` และ Cloudflare Access ที่ [crm.havan-crm.workers.dev](https://crm.havan-crm.workers.dev) Worker ต่อ Apps Script Bridge ไปยัง Google Sheets CRM เดิม โครงสร้างอยู่ใน `public/js/shared/schema.js` จำนวน 14 ชีต 141 คอลัมน์

## ตรวจและสร้างชุดเผยแพร่

```sh
npm ci
npx playwright install --with-deps chromium
npm run check
npm run deploy -- --dry-run
```

`npm run check` ระบุเวอร์ชันจาก commit และรัน unit กับ E2E ใน Worker แบบ memory การทดสอบที่ต้องบันทึกข้อมูลให้ใช้ memory และ fixture ของชุดทดสอบ ตรวจว่า `wrangler.jsonc` ยังชี้ CRM เดิม ใช้ `DATA_MODE=apps-script` และ `AUTH_MODE=access` สำหรับ Production

เปิด Cloudflare Workers Builds ของ Worker `crm` แล้วสั่ง build ด้วย SHA แบบเต็มของ commit ที่ผ่านการตรวจ ค่า branch ของ trigger อัตโนมัติอาจต่างจากสาขาที่กำลังพัฒนา การสั่ง build ด้วย SHA ระบุแหล่งโค้ดได้ชัดเจน อ่าน Build Logs จนเห็น SHA ที่ checkout, เวอร์ชันหลัง stamp, ผล unit tests และ Worker Version ID

## ตรวจรับ Production

ตรวจ Deployment ที่ใช้งานจริงใน Cloudflare และบันทึก Build ID, Deployment ID, Worker Version ID, เวอร์ชันแอป และ commit จากนั้นตรวจหน้า [CRM](https://crm.havan-crm.workers.dev) ผ่านบัญชี Cloudflare Access ที่มีสิทธิ์ในแท็บ ACCESS ตรวจเวอร์ชันและ dataset จาก `/api/health` และรันตรวจโครงสร้างจากหน้าตั้งค่าแบบอ่านอย่างเดียว

เทียบยอดขายและจำนวนร้านจากหน้าแรกกับชีต CRM เดิม ตรวจค้นหา เปิดร้าน ย้อนกลับ ประวัติซื้อ และประวัติออเดอร์ การทดสอบบันทึกให้ใช้ชุดจำลอง เว้นแต่มีงานจริงที่ระบุให้ใช้ตรวจรับ

## ย้อนกลับเวอร์ชัน

เปิด **Workers & Pages → crm → Deployments** เลือก Worker Version ID ที่บันทึกไว้ก่อนเผยแพร่ แล้วปรับให้รับทราฟฟิก 100% ตรวจชื่อ Worker และเวอร์ชันที่หน้าจริงซ้ำ การย้อน Worker ไม่ย้อนข้อมูลใน Google Sheets งานค้างใน IndexedDB ให้คงไว้จนตรวจสถานะจากเมนูซิงก์ได้
