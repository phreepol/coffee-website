// จุดเริ่มต้นบน Vercel: ทุกหน้าและ API ที่ไม่ใช่ไฟล์ใน public/ มาที่นี่ (ดู vercel.json)
import { loadConfig } from '../src/config.js';
import { databaseFor, openStore } from '../src/store.js';
import { createHandler } from '../src/app.js';

async function start() {
  const config = loadConfig(null);
  const store = await openStore(databaseFor(''));
  await store.syncTables(config.tables);
  return createHandler({ store, config, baseUrl: config.baseUrl });
}

let ready;
export default async function handler(req, res) {
  const fail = (message) => {
    res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(message);
  };
  if (!process.env.TURSO_DATABASE_URL) return fail('ยังไม่ได้เชื่อมฐานข้อมูล: เพิ่ม Turso ในแท็บ Storage ของ Vercel แล้ว Redeploy');
  let handle;
  try { handle = await (ready ??= start()); } catch (err) {
    ready = undefined; // คำขอถัดไปลองเชื่อมใหม่
    console.error(err);
    return fail('ระบบเริ่มทำงานไม่ได้ ดูสาเหตุในแท็บ Logs ของ Vercel');
  }
  return handle(req, res);
}
