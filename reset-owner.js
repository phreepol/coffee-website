// ลืมรหัสเจ้าของร้าน: npm run reset-owner แล้วเปิด /login บนเครื่องนี้เพื่อตั้งใหม่ (ข้อมูลขายไม่หาย)
import path from 'node:path';
import { databaseFor, openStore } from './src/store.js';

const home = process.env.COFFEE_HOME ?? import.meta.dirname;
const store = await openStore(databaseFor(path.join(home, 'data', 'coffee.db')));
console.log(await store.removeOwner() ? 'ลบบัญชีเจ้าของแล้ว เปิด /login บนเครื่องที่รันระบบ (หรือบนเว็บด้วย SETUP_CODE) เพื่อตั้งอีเมลและรหัสผ่านใหม่' : 'ยังไม่มีบัญชีเจ้าของร้าน');
store.close();
