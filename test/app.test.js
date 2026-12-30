import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { openStore } from '../src/store.js';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';

const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
let server, base, store, dir, token, staff, owner;
const H = { 'X-Coffee': '1' };
const call = (method, url, body, headers = {}) => fetch(base + url, {
  method,
  headers: { ...H, ...(body && !Buffer.isBuffer(body) ? { 'Content-Type': 'application/json' } : {}), ...headers },
  body: body && !Buffer.isBuffer(body) ? JSON.stringify(body) : body,
});
const login = async (who, password = `${who}-pass`) => (await call('POST', '/api/login', { email: `${who}@shop.test`, password })).headers.get('set-cookie').split(';')[0];
let n = 0;
const newOrder = async () => (await (await call('POST', '/api/orders',
  { token, items: [{ id: 1, qty: 1 }], requestId: `req-${++n}-xxxxxxxxxxxxxxxx` })).json()).id;

// ส่ง Host ปลอมแบบ DNS rebinding (fetch ตั้ง Host เองไม่ได้)
const setupVia = (host) => new Promise((ok, fail) => {
  const req = http.request(base + '/api/setup', { method: 'POST', headers: { ...H, Host: host } }, (res) => { res.resume(); ok(res.statusCode); });
  req.on('error', fail);
  req.end(JSON.stringify({ email: 'x@evil.test', password: 'evil-pass' }));
});

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coffee-'));
  store = openStore(':memory:');
  store.syncTables(2);
  token = store.tables()[0].token;
  const config = { shopName: 'T', promptpayId: '0812345678', promptpayName: 'ร้าน' };
  server = createApp({ store, config, slipsDir: dir, baseUrl: 'http://shop.test' });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  assert.deepEqual(await (await call('GET', '/api/setup')).json(), { needed: true, allowed: true, needCode: false });
  assert.equal(await setupVia('evil.test'), 403);
  const made = await call('POST', '/api/setup', { email: ' Owner@Shop.test ', password: 'owner-pass' });
  assert.equal(made.status, 200);
  owner = await login('owner');
  assert.equal((await call('POST', '/api/owner/staff', { email: 'staff@shop.test', password: 'staff-pass', role: 'owner' }, { cookie: owner })).status, 200);
  staff = await login('staff');
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('ออนไลน์: ตั้งเจ้าของต้องใช้รหัสติดตั้ง คุกกี้เป็น Secure และจำกัดตาม IP จริง', async () => {
  const s = openStore(':memory:');
  const config = { shopName: 'T', promptpayId: '', setupCode: 'secret-code', behindRender: true };
  const app = createApp({ store: s, config, slipsDir: dir, baseUrl: 'https://shop.test' });
  await new Promise((r) => app.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${app.address().port}/api/setup`;
  const post = (code, ip) => fetch(url, { method: 'POST', headers: { ...H, 'CF-Connecting-IP': ip }, body: JSON.stringify({ email: 'o@shop.test', password: 'owner-pass', code }) });
  try {
    assert.deepEqual(await (await fetch(url)).json(), { needed: true, allowed: true, needCode: true });
    assert.equal((await post(undefined, '1.1.1.1')).status, 403);
    for (let i = 0; i < 9; i++) assert.equal((await post('wrong', '1.1.1.1')).status, 403);
    assert.equal((await post('secret-code', '1.1.1.1')).status, 429);
    const ok = await post('secret-code', '2.2.2.2');
    assert.equal(ok.status, 200);
    assert.match(ok.headers.get('set-cookie'), /; Secure/);
    assert.equal((await post('secret-code', '2.2.2.2')).status, 409);
  } finally { app.close(); s.close(); }
});

test('ค่าจาก Environment ทับ config.json และไม่ถูกเขียนลงไฟล์', () => {
  const file = path.join(dir, 'config.json');
  const c = loadConfig(file, { RENDER: 'true', PORT: '10000', RENDER_EXTERNAL_URL: 'https://x.onrender.com', SETUP_CODE: 'abc', TABLES: '4', PROMPTPAY_ID: '0812345678' });
  assert.deepEqual([c.port, c.baseUrl, c.setupCode, c.tables, c.promptpayId, c.behindRender], [10000, 'https://x.onrender.com', 'abc', 4, '0812345678', true]);
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /abc|10000|0812345678/);
  assert.equal(loadConfig(file, {}).port, 3000);
  assert.throws(() => loadConfig(file, { TABLES: 'x' }), /tables/);
});

test('หน้าเว็บเปิดได้ และไฟล์ภายในไม่รั่ว', async () => {
  for (const p of ['/', '/style.css', '/order', '/status', '/login', '/member', '/staff', '/owner', '/app.css'])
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

test('บัญชี: ตั้งเจ้าของซ้ำไม่ได้ และเฉพาะเจ้าของจัดการพนักงานได้', async () => {
  assert.equal((await call('POST', '/api/setup', { email: 'b@shop.test', password: 'another-pass' })).status, 409);
  const add = (body, cookie) => call('POST', '/api/owner/staff', body, cookie ? { cookie } : {});
  const good = { email: 'bar@shop.test', password: 'bar-pass-1' };
  assert.equal((await add(good)).status, 401);
  assert.equal((await add(good, staff)).status, 403);
  assert.equal((await call('POST', '/api/owner/password', { current: 'staff-pass', password: 'whatever1' }, { cookie: staff })).status, 403);
  for (const bad of [{ email: 'nope' }, { email: null }, { password: 'short' }, { password: 12345678 }])
    assert.equal((await add({ ...good, ...bad }, owner)).status, 400);
  assert.equal((await add(good, owner)).status, 200);
  assert.equal((await add({ ...good, email: 'BAR@shop.test' }, owner)).status, 409);
  const list = await (await call('GET', '/api/owner/staff', null, { cookie: owner })).text();
  assert.doesNotMatch(list, /pass/);
  const bar = JSON.parse(list).staff.find((u) => u.email === good.email);
  const c = await login('bar', 'bar-pass-1');
  assert.equal((await call('GET', '/api/staff/orders', null, { cookie: c })).status, 200);
  assert.equal((await call('DELETE', `/api/owner/staff/${bar.id}`, null, { cookie: staff })).status, 403);
  assert.equal((await call('DELETE', `/api/owner/staff/${bar.id}`, null, { cookie: owner })).status, 200);
  assert.equal((await call('GET', '/api/staff/orders', null, { cookie: c })).status, 401);
  assert.equal((await call('DELETE', `/api/owner/staff/${bar.id}`, null, { cookie: owner })).status, 404);
});

test('สมาชิก: สมัครแล้วสั่งได้ เห็นเฉพาะออร์เดอร์ตัวเอง และเข้าหลังร้านไม่ได้', async () => {
  const join = async (email) => {
    const res = await call('POST', '/api/register', { email, password: 'member-pass', role: 'owner' });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).role, 'member');
    return res.headers.get('set-cookie').split(';')[0];
  };
  const a = await join('a@mail.test'), b = await join('b@mail.test');
  assert.equal((await call('POST', '/api/register', { email: 'A@mail.test', password: 'member-pass' })).status, 409);
  assert.equal((await call('POST', '/api/register', { email: 'c@mail.test', password: 'short' })).status, 400);
  const other = store.staffUsers()[0].id;
  const res = await call('POST', '/api/orders', { token, items: [{ id: 1, qty: 2 }], requestId: 'member-order-xxxxxxxx', memberId: other }, { cookie: a });
  const { id } = await res.json();
  const mine = async (cookie) => (await (await call('GET', '/api/member/orders', null, { cookie })).json()).orders;
  assert.deepEqual((await mine(a)).map((o) => [o.id, o.total]), [[id, 120]]);
  assert.deepEqual(await mine(b), []);
  assert.equal((await call('GET', '/api/member/orders')).status, 401);
  for (const p of ['/api/staff/orders', '/api/staff/orders/1/slip', '/api/owner/menu', '/api/owner/staff'])
    assert.equal((await call('GET', p, null, { cookie: a })).status, 403, p);
  assert.equal((await call('POST', '/api/staff/orders/1/confirm', {}, { cookie: a })).status, 403);
  assert.equal((await (await call('GET', '/api/owner/staff', null, { cookie: owner })).text()).includes('mail.test'), false);
});

test('เปลี่ยนรหัสเจ้าของ: ต้องรู้รหัสเดิม และ session เก่าใช้ไม่ได้', async () => {
  const change = (current, password) => call('POST', '/api/owner/password', { current, password }, { cookie: owner });
  assert.equal((await change('wrong-pass', 'new-owner-pass')).status, 400);
  const res = await change('owner-pass', 'new-owner-pass');
  assert.equal(res.status, 200);
  assert.equal((await call('GET', '/api/owner/menu', null, { cookie: owner })).status, 401);
  owner = res.headers.get('set-cookie').split(';')[0];
  assert.equal((await call('GET', '/api/owner/menu', null, { cookie: owner })).status, 200);
  assert.equal((await call('POST', '/api/login', { email: 'owner@shop.test', password: 'owner-pass' })).status, 401);
  await login('owner', 'new-owner-pass');
});

test('ออกจากระบบแล้ว session ใช้ไม่ได้ และล็อกอินผิดซ้ำถูกจำกัด', async () => {
  const c = await login('staff');
  await call('POST', '/api/logout', {}, { cookie: c });
  assert.equal((await call('GET', '/api/staff/orders', null, { cookie: c })).status, 401);
  const codes = [];
  for (let i = 0; i < 11; i++) codes.push((await call('POST', '/api/login', { email: 'staff@shop.test', password: 'nope' })).status);
  assert.equal(codes[0], 401);
  assert.equal(codes.at(-1), 429);
});
