// อ่าน config.json; ครั้งแรกจะสร้างให้
import fs from 'node:fs';
import os from 'node:os';
import { promptpayPayload } from './promptpay.js';

const FRESH = { shopName: 'Coffee House', promptpayId: '', promptpayName: '', tables: 10, port: 3000, baseUrl: '' };

// file เป็น null บน Vercel ซึ่งเขียนไฟล์ไม่ได้ ใช้ค่าเริ่มต้นกับ Environment เท่านั้น
export function loadConfig(file, env = process.env) {
  if (file && !fs.existsSync(file)) {
    fs.writeFileSync(file, JSON.stringify(FRESH, null, 2) + '\n');
    console.log(`สร้างไฟล์ตั้งค่าใหม่แล้ว: ${file}`);
  }
  // ตัด BOM ออก เผื่อแก้ไฟล์ด้วย Notepad
  const c = file ? JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) : { ...FRESH };
  // บนโฮสต์ออนไลน์ ตั้งค่าผ่าน Environment แทนการแก้ไฟล์
  for (const [name, key] of [['SHOP_NAME', 'shopName'], ['PROMPTPAY_ID', 'promptpayId'], ['PROMPTPAY_NAME', 'promptpayName']])
    if (env[name]) c[key] = env[name].trim();
  if (env.TABLES) c.tables = Number(env.TABLES);
  if (env.PORT) c.port = Number(env.PORT);
  if (env.BASE_URL) c.baseUrl = env.BASE_URL;
  else if (env.VERCEL_PROJECT_PRODUCTION_URL) c.baseUrl = `https://${env.VERCEL_PROJECT_PRODUCTION_URL}`;
  c.setupCode = env.SETUP_CODE ?? '';
  c.onVercel = env.VERCEL === '1';
  const need = (ok, message) => { if (!ok) throw new Error(`config.json: ${message}`); };
  for (const key of ['shopName', 'promptpayId', 'promptpayName', 'baseUrl'])
    need(typeof c[key] === 'string', `${key} ต้องเป็นข้อความในเครื่องหมายคำพูด`);
  need(Number.isInteger(c.tables) && c.tables >= 1 && c.tables <= 500, 'tables ต้องเป็นจำนวนเต็ม 1-500');
  need(Number.isInteger(c.port) && c.port >= 1 && c.port <= 65535, 'port ไม่ถูกต้อง');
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
