// อ่าน config.json; ครั้งแรกจะสร้างให้พร้อมรหัสผ่านแบบสุ่ม
import fs from 'node:fs';
import os from 'node:os';
import { randomBytes } from 'node:crypto';
import { promptpayPayload } from './promptpay.js';

export function loadConfig(file) {
  if (!fs.existsSync(file)) {
    const fresh = {
      shopName: 'Coffee House',
      promptpayId: '',
      promptpayName: '',
      tables: 10,
      port: 3000,
      baseUrl: '',
      staffPassword: randomBytes(6).toString('hex'),
      ownerPassword: randomBytes(9).toString('hex'),
    };
    fs.writeFileSync(file, JSON.stringify(fresh, null, 2) + '\n');
    console.log(`สร้างไฟล์ตั้งค่าใหม่แล้ว: ${file} (รหัสผ่านอยู่ในไฟล์นี้)`);
  }
  // ตัด BOM ออก เผื่อแก้ไฟล์ด้วย Notepad
  const c = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  const need = (ok, message) => { if (!ok) throw new Error(`config.json: ${message}`); };
  for (const key of ['shopName', 'promptpayId', 'promptpayName', 'baseUrl', 'staffPassword', 'ownerPassword'])
    need(typeof c[key] === 'string', `${key} ต้องเป็นข้อความในเครื่องหมายคำพูด`);
  need(Number.isInteger(c.tables) && c.tables >= 1 && c.tables <= 500, 'tables ต้องเป็นจำนวนเต็ม 1-500');
  need(Number.isInteger(c.port) && c.port >= 1 && c.port <= 65535, 'port ไม่ถูกต้อง');
  need(c.staffPassword.length >= 8 && c.ownerPassword.length >= 8, 'รหัสผ่านต้องยาวอย่างน้อย 8 ตัวอักษร');
  need(c.staffPassword !== c.ownerPassword, 'รหัสพนักงานและเจ้าของต้องไม่เหมือนกัน');
  need(c.baseUrl === '' || /^https?:\/\/[^/]+$/.test(c.baseUrl), 'baseUrl ต้องเป็นแบบ http://192.168.1.10:3000 (ไม่มี / ปิดท้าย)');
  if (c.promptpayId) promptpayPayload(c.promptpayId, 1);
  return c;
}

// ที่อยู่ของเครื่องนี้ในวง Wi-Fi ร้าน (ข้ามการ์ดเครือข่ายเสมือน)
export function lanAddress() {
  const found = Object.entries(os.networkInterfaces())
    .filter(([name]) => !/virtual|vethernet|vmware|docker|wsl|tailscale|vpn/i.test(name))
    .flatMap(([, list]) => list)
    .filter((a) => a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.'))
    .map((a) => a.address);
  return found.find((a) => a.startsWith('192.168.')) ?? found[0] ?? 'localhost';
}
