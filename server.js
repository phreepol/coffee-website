// จุดเริ่มต้นของระบบ: npm start
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig, lanAddress } from './src/config.js';
import { openStore } from './src/store.js';
import { createApp } from './src/app.js';

// COFFEE_HOME ใช้แยกข้อมูลทดสอบออกจากข้อมูลจริง
const home = process.env.COFFEE_HOME ?? import.meta.dirname;
const slipsDir = path.join(home, 'data', 'slips');
fs.mkdirSync(slipsDir, { recursive: true });

const config = loadConfig(path.join(home, 'config.json'));
const store = openStore(path.join(home, 'data', 'coffee.db'));
store.syncTables(config.tables);

const baseUrl = config.baseUrl || `http://${lanAddress()}:${config.port}`;
const server = createApp({ store, config, slipsDir, baseUrl });
server.on('error', (err) => {
  console.error(err.code === 'EADDRINUSE' ? `พอร์ต ${config.port} ถูกใช้อยู่ ระบบอาจเปิดไว้แล้ว` : err);
  process.exit(1);
});
server.listen(config.port, () => {
  console.log(`☕ ${config.shopName} พร้อมใช้งาน`);
  console.log(`   พนักงาน:     ${baseUrl}/staff`);
  console.log(`   เจ้าของร้าน:  ${baseUrl}/owner`);
  if (!config.promptpayId) console.log('   ⚠ โหมดตัวอย่าง: ยังไม่ได้ใส่ promptpayId ใน config.json');
});
