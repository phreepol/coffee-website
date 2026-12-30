import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openStore } from '../src/store.js';
import { promptpayPayload } from '../src/promptpay.js';

const setup = () => {
  const s = openStore(':memory:');
  s.syncTables(3);
  return { s, token: s.tables()[0].token };
};
let n = 0;
const place = (s, token, items, now) => s.createOrder({ token, items, requestId: `request-id-${++n}-xxxxxxxx` }, now);
const pay = (s, pid, now) => {
  s.attachSlip(pid, 'a.jpg');
  return s.act(s.order(pid).no, 'confirm', {}, now);
};

test('PromptPay: ผลตรงกับ promptpay-qr', () => {
  assert.equal(promptpayPayload('0812345678', 155), '00020101021229370016A000000677010111011300668123456785802TH53037645406155.00630484F8');
  assert.equal(promptpayPayload('1234567890123', 155), '00020101021229370016A000000677010111021312345678901235802TH53037645406155.006304841E');
  assert.throws(() => promptpayPayload('123', 1));
});

test('ราคาคำนวณจากฐานข้อมูล และคงเดิมหลังแก้เมนู', () => {
  const { s, token } = setup();
  const pid = place(s, token, [{ id: 1, qty: 2, note: 'หวานน้อย', price: 1 }, { id: 2, qty: 1 }]);
  assert.equal(s.order(pid).total, 195);
  s.saveMenu(1, { name: 'ใหม่', description: '', price: 999, image: '', active: true });
  assert.equal(s.order(pid).total, 195);
  assert.equal(s.order(pid).items[0].name, 'Espresso');
});

test('requestId ซ้ำได้ออร์เดอร์เดิม', () => {
  const { s, token } = setup();
  const o = { token, items: [{ id: 1, qty: 1 }], requestId: 'same-request-id-000000' };
  assert.equal(s.createOrder(o), s.createOrder(o));
});

test('ปฏิเสธ token ผิด จำนวนผิด และเมนูที่ปิดขาย', () => {
  const { s, token } = setup();
  assert.throws(() => place(s, 'bad', [{ id: 1, qty: 1 }]), { status: 404 });
  for (const qty of [0, -1, 1.5, 100, '2']) assert.throws(() => place(s, token, [{ id: 1, qty }]), { status: 400 });
  assert.throws(() => place(s, token, []), { status: 400 });
  s.saveMenu(1, { name: 'E', description: '', price: 60, image: '', active: false });
  assert.throws(() => place(s, token, [{ id: 1, qty: 1 }]), { status: 409 });
});

test('ลดจำนวนโต๊ะแล้ว QR โต๊ะเดิมใช้ไม่ได้ เพิ่มกลับได้ token เดิม', () => {
  const { s } = setup();
  const t3 = s.tables()[2].token;
  s.syncTables(2);
  assert.equal(s.tableByToken(t3), undefined);
  s.syncTables(3);
  assert.equal(s.tables()[2].token, t3);
});

test('ลำดับสถานะ: ข้ามขั้นหรือกดซ้ำไม่ได้ แนบสลิปใหม่ได้หลังถูกปฏิเสธ', () => {
  const { s, token } = setup();
  const pid = place(s, token, [{ id: 1, qty: 1 }]);
  const { no } = s.order(pid);
  assert.equal(s.board().length, 0);
  assert.throws(() => s.act(no, 'confirm'), { status: 409 });
  s.attachSlip(pid, 'a.jpg');
  assert.throws(() => s.attachSlip(pid, 'b.jpg'), { status: 409 });
  s.act(no, 'reject', { reason: 'ยอดไม่ตรง' });
  assert.equal(s.order(pid).rejectReason, 'ยอดไม่ตรง');
  assert.equal(s.attachSlip(pid, 'b.jpg'), 'a.jpg');
  for (const [a, st] of [['confirm', 'queued'], ['start', 'making'], ['ready', 'ready'], ['serve', 'served']]) {
    s.act(no, a);
    assert.equal(s.order(pid).status, st);
    assert.throws(() => s.act(no, a), { status: 409 });
  }
  assert.equal(s.board().length, 0);
});

test('รายงาน: นับเฉพาะที่จ่ายแล้ว และตัดวันตามเวลาไทย', () => {
  const { s, token } = setup();
  const at = (iso) => Date.parse(iso);
  const one = (iso, id, qty) => pay(s, place(s, token, [{ id, qty }], at(iso)), at(iso));
  one('2026-03-31T23:59:59+07:00', 1, 1); // 60
  one('2026-04-01T00:00:00+07:00', 2, 2); // 150
  one('2026-04-01T09:30:00+07:00', 1, 1); // 60
  one('2027-01-01T00:00:00+07:00', 3, 1); // 80
  place(s, token, [{ id: 3, qty: 9 }], at('2026-04-01T10:00:00+07:00')); // ยังไม่จ่าย

  const d = s.report('day', '2026-04-01');
  assert.deepEqual(d.summary, { revenue: 210, orders: 2, cups: 3 });
  assert.equal(d.buckets.length, 24);
  assert.equal(d.buckets[0].revenue, 150);
  assert.equal(d.buckets[9].revenue, 60);
  assert.equal(d.items[0].name, 'Caffe Latte');
  assert.equal(d.orders.length, 2);
  const m = s.report('month', '2026-04-15');
  assert.equal(m.summary.revenue, 210);
  assert.equal(m.buckets.length, 30);
  assert.equal(m.buckets[0].revenue, 210);
  const y = s.report('year', '2026-12-31');
  assert.equal(y.summary.revenue, 270);
  assert.equal(y.buckets[2].revenue, 60);
  assert.equal(y.buckets[3].revenue, 210);
  assert.equal(s.report('day', '2020-01-01').summary.revenue, 0);
  for (const bad of ['2026-02-30', 'x', '', undefined]) assert.throws(() => s.report('day', bad), { status: 400 });
  assert.throws(() => s.report('week', '2026-04-01'), { status: 400 });
});

test('เปิดฐานข้อมูลรุ่นก่อนที่ยังไม่มีสมาชิกได้ ข้อมูลเดิมไม่หาย', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coffee-old-'));
  const file = path.join(dir, 'coffee.db');
  let s = openStore(file);
  s.syncTables(1);
  const id = place(s, s.tables()[0].token, [{ id: 1, qty: 1 }]);
  s.close();
  const old = new DatabaseSync(file);
  old.exec('DROP INDEX orders_member; ALTER TABLE orders DROP COLUMN member_id; DROP TABLE users');
  old.close();
  s = openStore(file);
  assert.equal(s.order(id).total, 60);
  place(s, s.tables()[0].token, [{ id: 1, qty: 1 }]);
  s.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
