import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openStore } from '../src/store.js';
import { createApp } from '../src/app.js';

const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
let server, base, store, dir, token, staff, owner;
const H = { 'X-Coffee': '1' };
const call = (method, url, body, headers = {}) => fetch(base + url, {
  method,
  headers: { ...H, ...(body && !Buffer.isBuffer(body) ? { 'Content-Type': 'application/json' } : {}), ...headers },
  body: body && !Buffer.isBuffer(body) ? JSON.stringify(body) : body,
});
const login = async (password) => (await call('POST', '/api/login', { password })).headers.get('set-cookie').split(';')[0];
let n = 0;
const newOrder = async () => (await (await call('POST', '/api/orders',
  { token, items: [{ id: 1, qty: 1 }], requestId: `req-${++n}-xxxxxxxxxxxxxxxx` })).json()).id;

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coffee-'));
  store = openStore(':memory:');
  store.syncTables(2);
  token = store.tables()[0].token;
  const config = { shopName: 'T', promptpayId: '0812345678', promptpayName: 'ร้าน', staffPassword: 'staff-pass', ownerPassword: 'owner-pass' };
  server = createApp({ store, config, slipsDir: dir, baseUrl: 'http://shop.test' });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  staff = await login('staff-pass');
  owner = await login('owner-pass');
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('หน้าเว็บเปิดได้ และไฟล์ภายในไม่รั่ว', async () => {
  for (const p of ['/', '/style.css', '/order', '/status', '/login', '/staff', '/owner', '/app.css'])
    assert.equal((await fetch(base + p)).status, 200, p);
  for (const p of ['/config.json', '/data/coffee.db', '/server.js', '/..%2fconfig.json', '/%', '/package.json', '/constructor'])
    assert.equal((await fetch(base + p)).status, 404, p);
});

test('ลูกค้าเลือกโต๊ะเองจากหน้าเว็บแล้วสั่งได้', async () => {
  const { shopName, tables } = await (await call('GET', '/api/tables')).json();
  assert.equal(shopName, 'T');
  assert.deepEqual(tables.map((t) => t.no), [1, 2]);
  const res = await call('POST', '/api/orders', { token: tables[1].token, items: [{ id: 1, qty: 1 }], requestId: 'pick-table-xxxxxxxxxxxx' });
  const { id } = await res.json();
  assert.equal(store.order(id).table, 2);
});

test('สั่ง → แนบสลิป → ยืนยัน → รายงาน', async () => {
  const id = await newOrder();
  const o = await (await call('GET', `/api/orders/${id}`)).json();
  assert.equal(o.total, 60);
  assert.match(o.payQr, /^data:image\/png/);
  assert.equal((await call('PUT', `/api/orders/${id}/slip`, JPG)).status, 200);
  const board = await (await call('GET', '/api/staff/orders', null, { cookie: staff })).json();
  assert.equal(board.orders.length, 1);
  const slip = await call('GET', `/api/staff/orders/${o.no}/slip`, null, { cookie: staff });
  assert.equal(slip.headers.get('content-type'), 'image/jpeg');
  assert.deepEqual(Buffer.from(await slip.arrayBuffer()), JPG);
  const both = await Promise.all([1, 2].map(() => call('POST', `/api/staff/orders/${o.no}/confirm`, {}, { cookie: staff })));
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
  const today = new Date(Date.now() + 7 * 36e5).toISOString().slice(0, 10);
  const rep = await (await call('GET', `/api/owner/report?period=day&date=${today}`, null, { cookie: owner })).json();
  assert.equal(rep.summary.revenue, 60);
});

test('สิทธิ์: ไม่ล็อกอิน 401, พนักงานเข้าส่วนเจ้าของไม่ได้', async () => {
  for (const p of ['/api/staff/orders', '/api/staff/orders/1/slip', '/api/owner/menu', '/api/owner/tables', '/api/owner/report?period=day&date=2026-01-01'])
    assert.equal((await call('GET', p)).status, 401, p);
  assert.equal((await call('POST', '/api/staff/orders/1/confirm', {})).status, 401);
  const m = { name: 'x', description: '', price: 1, image: '', active: true };
  assert.equal((await call('POST', '/api/owner/menu', m, { cookie: staff })).status, 403);
  assert.equal((await call('GET', '/api/owner/tables', null, { cookie: staff })).status, 403);
  assert.equal((await call('GET', '/api/orders/1')).status, 404);
});

test('คำขอที่ไม่มี header กัน CSRF ถูกปฏิเสธ', async () => {
  const r = await fetch(base + '/api/orders', { method: 'POST', body: '{}' });
  assert.equal(r.status, 403);
});

test('สลิป: ชนิดไฟล์ผิด 415, ใหญ่เกิน 413, JSON เสีย 400', async () => {
  const id = await newOrder();
  assert.equal((await call('PUT', `/api/orders/${id}/slip`, Buffer.from('<svg onload=alert(1)>'))).status, 415);
  assert.equal((await call('PUT', `/api/orders/${id}/slip`, Buffer.alloc(5 * 1024 * 1024 + 1, 0xff))).status, 413);
  assert.equal((await call('POST', '/api/orders', Buffer.from('{bad'))).status, 400);
  assert.equal((await call('POST', '/api/orders', Buffer.from('null'))).status, 400);
});

test('เมนู: ราคาและลิงก์รูปต้องถูกต้อง', async () => {
  const m = { name: 'Mocha', description: 'x', price: 85, image: '', active: true };
  assert.equal((await call('POST', '/api/owner/menu', m, { cookie: owner })).status, 200);
  for (const bad of [{ price: -1 }, { price: '85' }, { name: ' ' }, { image: 'javascript:alert(1)' }])
    assert.equal((await call('POST', '/api/owner/menu', { ...m, ...bad }, { cookie: owner })).status, 400);
  assert.equal((await call('PUT', '/api/owner/menu/999', m, { cookie: owner })).status, 404);
  const t = await (await call('GET', '/api/owner/tables', null, { cookie: owner })).json();
  assert.ok(t.tables[0].url.startsWith('http://shop.test/order?t='));
});

test('ออกจากระบบแล้ว session ใช้ไม่ได้ และล็อกอินผิดซ้ำถูกจำกัด', async () => {
  const c = await login('staff-pass');
  await call('POST', '/api/logout', {}, { cookie: c });
  assert.equal((await call('GET', '/api/staff/orders', null, { cookie: c })).status, 401);
  const codes = [];
  for (let i = 0; i < 11; i++) codes.push((await call('POST', '/api/login', { password: 'nope' })).status);
  assert.equal(codes[0], 401);
  assert.equal(codes.at(-1), 429);
});
