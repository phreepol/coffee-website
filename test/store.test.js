import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openStore } from '../src/store.js';
import { promptpayPayload } from '../src/promptpay.js';

const setup = async () => {
  const s = await openStore(':memory:');
  await s.syncTables(3);
  return { s, token: (await s.tables())[0].token };
};
let n = 0;
const place = (s, token, items, now) => s.createOrder({ token, items, requestId: `request-id-${++n}-xxxxxxxx` }, now);
const IMG = Buffer.from([1, 2, 3]);
const pay = async (s, pid, now) => {
  await s.attachSlip(pid, 'jpg', IMG);
  return s.act((await s.order(pid)).no, 'confirm', {}, now);
};

test('PromptPay: ผลตรงกับ promptpay-qr', () => {
  assert.equal(promptpayPayload('0812345678', 155), '00020101021229370016A000000677010111011300668123456785802TH53037645406155.00630484F8');
  assert.equal(promptpayPayload('1234567890123', 155), '00020101021229370016A000000677010111021312345678901235802TH53037645406155.006304841E');
  assert.throws(() => promptpayPayload('123', 1));
});

test('ราคาคำนวณจากฐานข้อมูล และคงเดิมหลังแก้เมนู', async () => {
  const { s, token } = await setup();
  const pid = await place(s, token, [{ id: 1, qty: 2, note: 'หวานน้อย', price: 1 }, { id: 2, qty: 1 }]);
  assert.equal((await s.order(pid)).total, 195);
  await s.saveMenu(1, { name: 'ใหม่', description: '', price: 999, image: '', active: true });
  assert.equal((await s.order(pid)).total, 195);
  assert.equal((await s.order(pid)).items[0].name, 'Espresso');
});

test('requestId ซ้ำได้ออร์เดอร์เดิม', async () => {
  const { s, token } = await setup();
  const o = { token, items: [{ id: 1, qty: 1 }], requestId: 'same-request-id-000000' };
  const [a, b] = await Promise.all([s.createOrder(o), s.createOrder(o)]);
  assert.equal(a, b);
  assert.equal(await s.createOrder(o), a);
  assert.equal((await s.order(a)).items.length, 1);
});

test('ปฏิเสธ token ผิด จำนวนผิด และเมนูที่ปิดขาย', async () => {
  const { s, token } = await setup();
  await assert.rejects(() => place(s, 'bad', [{ id: 1, qty: 1 }]), { status: 404 });
  for (const qty of [0, -1, 1.5, 100, '2']) await assert.rejects(() => place(s, token, [{ id: 1, qty }]), { status: 400 });
  await assert.rejects(() => place(s, token, []), { status: 400 });
  await s.saveMenu(1, { name: 'E', description: '', price: 60, image: '', active: false });
  await assert.rejects(() => place(s, token, [{ id: 1, qty: 1 }]), { status: 409 });
});

test('ลดจำนวนโต๊ะแล้ว QR โต๊ะเดิมใช้ไม่ได้ เพิ่มกลับได้ token เดิม', async () => {
  const { s } = await setup();
  const t3 = (await s.tables())[2].token;
  await s.syncTables(2);
  assert.equal(await s.tableByToken(t3), undefined);
  await s.syncTables(3);
  assert.equal((await s.tables())[2].token, t3);
});

test('ลำดับสถานะ: ข้ามขั้นหรือกดซ้ำไม่ได้ แนบสลิปใหม่ได้หลังถูกปฏิเสธ', async () => {
  const { s, token } = await setup();
  const pid = await place(s, token, [{ id: 1, qty: 1 }]);
  const { no } = await s.order(pid);
  assert.equal((await s.board()).length, 0);
  await assert.rejects(() => s.act(no, 'confirm'), { status: 409 });
  await s.attachSlip(pid, 'jpg', IMG);
  await assert.rejects(() => s.attachSlip(pid, 'jpg', IMG), { status: 409 });
  await s.act(no, 'reject', { reason: 'ยอดไม่ตรง' });
  assert.equal((await s.order(pid)).rejectReason, 'ยอดไม่ตรง');
  await s.attachSlip(pid, 'png', Buffer.from([9]));
  assert.deepEqual(await s.slip(no), { kind: 'png', data: Buffer.from([9]) });
  for (const [a, st] of [['confirm', 'queued'], ['start', 'making'], ['ready', 'ready'], ['serve', 'served']]) {
    await s.act(no, a);
    assert.equal((await s.order(pid)).status, st);
    await assert.rejects(() => s.act(no, a), { status: 409 });
  }
  assert.equal((await s.board()).length, 0);
});

test('รายงาน: นับเฉพาะที่จ่ายแล้ว และตัดวันตามเวลาไทย', async () => {
  const { s, token } = await setup();
  const at = (iso) => Date.parse(iso);
  const one = async (iso, id, qty) => pay(s, await place(s, token, [{ id, qty }], at(iso)), at(iso));
  await one('2026-03-31T23:59:59+07:00', 1, 1); // 60
  await one('2026-04-01T00:00:00+07:00', 2, 2); // 150
  await one('2026-04-01T09:30:00+07:00', 1, 1); // 60
  await one('2027-01-01T00:00:00+07:00', 3, 1); // 80
  await place(s, token, [{ id: 3, qty: 9 }], at('2026-04-01T10:00:00+07:00')); // ยังไม่จ่าย

  const d = await s.report('day', '2026-04-01');
  assert.deepEqual(d.summary, { revenue: 210, orders: 2, cups: 3 });
  assert.equal(d.buckets.length, 24);
  assert.equal(d.buckets[0].revenue, 150);
  assert.equal(d.buckets[9].revenue, 60);
  assert.equal(d.items[0].name, 'Caffe Latte');
  assert.equal(d.orders.length, 2);
  const m = await s.report('month', '2026-04-15');
  assert.equal(m.summary.revenue, 210);
  assert.equal(m.buckets.length, 30);
  assert.equal(m.buckets[0].revenue, 210);
  const y = await s.report('year', '2026-12-31');
  assert.equal(y.summary.revenue, 270);
  assert.equal(y.buckets[2].revenue, 60);
  assert.equal(y.buckets[3].revenue, 210);
  assert.equal((await s.report('day', '2020-01-01')).summary.revenue, 0);
  for (const bad of ['2026-02-30', 'x', '', undefined]) await assert.rejects(() => s.report('day', bad), { status: 400 });
  await assert.rejects(() => s.report('week', '2026-04-01'), { status: 400 });
});

test('เปิดฐานข้อมูลรุ่นก่อนที่ยังไม่มีสมาชิกได้ ข้อมูลเดิมไม่หาย', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coffee-old-'));
  const file = path.join(dir, 'coffee.db');
  let s = await openStore(file);
  await s.syncTables(1);
  const id = await place(s, (await s.tables())[0].token, [{ id: 1, qty: 1 }]);
  s.close();
  const old = new DatabaseSync(file);
  old.exec('DROP INDEX orders_member; ALTER TABLE orders DROP COLUMN member_id; DROP TABLE users');
  old.close();
  s = await openStore(file);
  assert.equal((await s.order(id)).total, 60);
  await place(s, (await s.tables())[0].token, [{ id: 1, qty: 1 }]);
  s.close();
  // Windows อาจยังล็อกไฟล์ฐานข้อมูลอยู่ ปล่อยไว้ในโฟลเดอร์ชั่วคราวได้
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ข้าม */ }
});
