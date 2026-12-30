// จุดเริ่มต้นของระบบ: npm start
import fs from 'node:fs';
import path from 'node:path';
import { exec } from 'node:child_process';
import { loadConfig, lanAddress } from './src/config.js';
import { databaseFor, openStore } from './src/store.js';
import { createApp } from './src/app.js';

// COFFEE_HOME ใช้แยกข้อมูลทดสอบออกจากข้อมูลจริง
const home = process.env.COFFEE_HOME ?? import.meta.dirname;
fs.mkdirSync(path.join(home, 'data'), { recursive: true });

const config = loadConfig(path.join(home, 'config.json'));
const store = await openStore(databaseFor(path.join(home, 'data', 'coffee.db')));
await store.syncTables(config.tables);

const baseUrl = config.baseUrl || `http://${lanAddress()}:${config.port}`;
const server = createApp({ store, config, baseUrl });
// start.bat ตั้ง OPEN_BROWSER ให้เปิดหน้าร้านเมื่อระบบพร้อม
const openBrowser = () => { if (process.env.OPEN_BROWSER) exec(`start "" http://localhost:${config.port}/`); };
server.on('error', (err) => {
  console.error(err.code === 'EADDRINUSE' ? `พอร์ต ${config.port} ถูกใช้อยู่ ระบบอาจเปิดไว้แล้ว` : err);
  process.exitCode = 1;
  if (err.code === 'EADDRINUSE') openBrowser();
});
const hasOwner = await store.hasOwner();
server.listen(config.port, () => {
  console.log(`☕ ${config.shopName} พร้อมใช้งาน`);
  console.log(`   ลูกค้า:       ${baseUrl}/`);
  console.log(`   พนักงาน:     ${baseUrl}/staff`);
  console.log(`   เจ้าของร้าน:  ${baseUrl}/owner`);
  if (!config.promptpayId) console.log('   ⚠ โหมดตัวอย่าง: ยังไม่ได้ใส่ promptpayId ใน config.json');
  if (!hasOwner) console.log(config.setupCode
    ? `   ⚠ ยังไม่มีบัญชีเจ้าของร้าน: เปิด ${baseUrl}/login?next=owner แล้วใช้รหัสติดตั้ง SETUP_CODE`
    : `   ⚠ ยังไม่มีบัญชีเจ้าของร้าน: เปิด http://localhost:${config.port}/login บนเครื่องนี้เพื่อตั้งอีเมลและรหัสผ่าน`);
  openBrowser();
});
