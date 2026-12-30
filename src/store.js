// ฐานข้อมูลและกติกาทั้งหมดของออร์เดอร์
import { DatabaseSync } from 'node:sqlite';
import { randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

export class AppError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const TZ = 7 * 3600_000; // เวลาไทย UTC+7 (ไม่มีเวลาออมแสง)
const DAY = 86400_000;

// คำสั่งของพนักงาน: จากสถานะไหน ไปสถานะไหน
const ACTIONS = {
  confirm: ['slip_review', 'queued'],
  reject: ['slip_review', 'rejected'],
  start: ['queued', 'making'],
  ready: ['making', 'ready'],
  serve: ['ready', 'served'],
};

// เก็บรหัสผ่านเป็น scrypt hash เท่านั้น
const scrypt = (password, salt) => promisify(scryptCb)(password, salt, 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
async function hashPassword(password) {
  const salt = randomBytes(16);
  return `${salt.toString('hex')}:${(await scrypt(password, salt)).toString('hex')}`;
}
async function checkPassword(password, stored) {
  const [salt, hash] = stored.split(':').map((s) => Buffer.from(s, 'hex'));
  return timingSafeEqual(await scrypt(password, salt), hash);
}
// ใช้เทียบเมื่อไม่มีบัญชี เพื่อให้ใช้เวลาเท่ากัน เดาไม่ได้ว่ามีอีเมลนี้หรือไม่
const DUMMY_HASH = `${'00'.repeat(16)}:${'00'.repeat(32)}`;

const cleanEmail = (value) => typeof value === 'string' ? value.trim().toLowerCase() : '';
function newEmail(value) {
  const email = cleanEmail(value);
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new AppError(400, 'อีเมลไม่ถูกต้อง');
  return email;
}
function newPassword(value) {
  if (typeof value !== 'string' || value.length < 8 || value.length > 200) throw new AppError(400, 'รหัสผ่านต้องยาว 8 ถึง 200 ตัวอักษร');
  return value;
}

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS tables (
  no INTEGER PRIMARY KEY, token TEXT NOT NULL UNIQUE, active INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS menu (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL,
  price INTEGER NOT NULL CHECK (price > 0), image TEXT NOT NULL, active INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  public_id TEXT NOT NULL UNIQUE,
  request_id TEXT NOT NULL UNIQUE,
  table_no INTEGER NOT NULL,
  status TEXT NOT NULL,
  total INTEGER NOT NULL,
  slip TEXT,
  reject_reason TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  paid_at INTEGER
);
CREATE INDEX IF NOT EXISTS orders_paid ON orders (paid_at);
CREATE INDEX IF NOT EXISTS orders_status ON orders (status);
CREATE TABLE IF NOT EXISTS order_items (
  order_id INTEGER NOT NULL REFERENCES orders (id),
  menu_id INTEGER NOT NULL, name TEXT NOT NULL, price INTEGER NOT NULL,
  qty INTEGER NOT NULL, note TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS items_order ON order_items (order_id);
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, password TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner', 'staff', 'member'))
);
CREATE UNIQUE INDEX IF NOT EXISTS one_owner ON users (role) WHERE role = 'owner';
`;

const SEED = [
  ['Espresso', 'กาแฟเข้มข้น หอมกรุ่น', 60, 'https://images.unsplash.com/photo-1510707577719-ae7c14805e3a?w=600'],
  ['Caffe Latte', 'กาแฟนมนุ่มละมุน', 75, 'https://images.unsplash.com/photo-1461023058943-07fcbe16d735?w=600'],
  ['Cappuccino', 'กาแฟพร้อมฟองนมนุ่ม', 80, 'https://images.unsplash.com/photo-1534778101976-62847782c213?w=600'],
];

const randomId = () => randomBytes(16).toString('base64url');
const isInt = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;

function text(value, max, label) {
  if (typeof value !== 'string' || value.length > max) throw new AppError(400, `${label}ไม่ถูกต้อง หรือยาวเกิน ${max} ตัวอักษร`);
  return value.trim();
}

function cleanMenu(input) {
  const name = text(input.name, 60, 'ชื่อเมนู');
  const description = text(input.description, 200, 'คำอธิบาย');
  const image = text(input.image, 500, 'ลิงก์รูป');
  if (!name) throw new AppError(400, 'กรุณาใส่ชื่อเมนู');
  if (!isInt(input.price, 1, 100000)) throw new AppError(400, 'ราคาต้องเป็นจำนวนเต็มบาท ตั้งแต่ 1 ถึง 100,000');
  if (image && !/^https:\/\//.test(image)) throw new AppError(400, 'ลิงก์รูปต้องขึ้นต้นด้วย https://');
  return [name, description, input.price, image, input.active === true ? 1 : 0];
}

// คืนช่วงเวลา [start, end) และช่องย่อยสำหรับกราฟ
function periodRange(period, date) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new AppError(400, 'วันที่ไม่ถูกต้อง');
  const utc = Date.parse(date + 'T00:00:00Z');
  if (Number.isNaN(utc) || new Date(utc).toISOString().slice(0, 10) !== date) throw new AppError(400, 'วันที่ไม่ถูกต้อง');
  const [y, m] = date.split('-').map(Number);
  if (period === 'day') return { start: utc - TZ, end: utc + DAY - TZ, format: '%H', first: 0, count: 24 };
  if (period === 'month') {
    const start = Date.UTC(y, m - 1, 1), end = Date.UTC(y, m, 1);
    return { start: start - TZ, end: end - TZ, format: '%d', first: 1, count: (end - start) / DAY };
  }
  if (period === 'year') return { start: Date.UTC(y, 0, 1) - TZ, end: Date.UTC(y + 1, 0, 1) - TZ, format: '%m', first: 1, count: 12 };
  throw new AppError(400, 'ช่วงรายงานไม่ถูกต้อง');
}

export function openStore(file) {
  const db = new DatabaseSync(file);
  db.exec(SCHEMA);
  const all = (sql, ...p) => db.prepare(sql).all(...p);
  const get = (sql, ...p) => db.prepare(sql).get(...p);
  const run = (sql, ...p) => db.prepare(sql).run(...p);

  // ฐานข้อมูลรุ่นก่อนยังไม่มีคอลัมน์สมาชิก
  if (!all('PRAGMA table_info(orders)').some((c) => c.name === 'member_id')) db.exec('ALTER TABLE orders ADD COLUMN member_id TEXT');
  db.exec('CREATE INDEX IF NOT EXISTS orders_member ON orders (member_id)');

  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  if (!get('SELECT 1 FROM menu LIMIT 1')) {
    transaction(() => SEED.forEach((m) => run('INSERT INTO menu (name, description, price, image, active) VALUES (?, ?, ?, ?, 1)', ...m)));
  }

  const itemsOf = (orderId) => all('SELECT name, price, qty, note FROM order_items WHERE order_id = ? ORDER BY rowid', orderId);

  const store = {
    close: () => db.close(),

    hasOwner: () => !!get("SELECT 1 FROM users WHERE role = 'owner'"),
    user: (id) => get('SELECT id, email, role FROM users WHERE id = ?', id),
    staffUsers: () => all("SELECT id, email FROM users WHERE role = 'staff' ORDER BY email"),
    async createUser(role, input) {
      const email = newEmail(input.email);
      const hash = await hashPassword(newPassword(input.password));
      const id = randomId();
      // UNIQUE ในฐานข้อมูลกันอีเมลซ้ำและเจ้าของซ้ำ แม้ส่งคำขอพร้อมกัน
      if (!run('INSERT OR IGNORE INTO users (id, email, password, role) VALUES (?, ?, ?, ?)', id, email, hash, role).changes)
        throw new AppError(409, role === 'owner' ? 'มีบัญชีเจ้าของร้านแล้ว' : 'อีเมลนี้มีบัญชีแล้ว');
      return id;
    },
    // คืนเลขบัญชีเมื่ออีเมลและรหัสผ่านถูกต้อง
    async verifyUser(email, password) {
      const u = get('SELECT id, password FROM users WHERE email = ?', cleanEmail(email));
      const given = typeof password === 'string' && password.length <= 200 ? password : '';
      const ok = await checkPassword(given, u?.password ?? DUMMY_HASH);
      return u && ok ? u.id : null;
    },
    async setPassword(id, password) {
      run('UPDATE users SET password = ? WHERE id = ?', await hashPassword(newPassword(password)), id);
    },
    removeStaff(id) {
      if (!run("DELETE FROM users WHERE id = ? AND role = 'staff'", id).changes) throw new AppError(404, 'ไม่พบบัญชีนี้');
    },
    removeOwner: () => run("DELETE FROM users WHERE role = 'owner'").changes,

    // ให้มีโต๊ะ 1..count โดยไม่เปลี่ยน token เดิม (QR ที่พิมพ์ไปแล้วยังใช้ได้)
    syncTables(count) {
      transaction(() => {
        run('UPDATE tables SET active = (no <= ?)', count);
        for (let no = 1; no <= count; no++) run('INSERT OR IGNORE INTO tables (no, token, active) VALUES (?, ?, 1)', no, randomId());
      });
    },
    tables: () => all('SELECT no, token FROM tables WHERE active = 1 ORDER BY no'),
    tableByToken: (token) => typeof token === 'string' ? get('SELECT no FROM tables WHERE token = ? AND active = 1', token)?.no : undefined,

    menu: (includeInactive = false) =>
      all(`SELECT id, name, description, price, image, active FROM menu ${includeInactive ? '' : 'WHERE active = 1'} ORDER BY id`)
        .map((m) => ({ ...m, active: m.active === 1 })),

    saveMenu(id, input) {
      const values = cleanMenu(input);
      if (id === null) return run('INSERT INTO menu (name, description, price, image, active) VALUES (?, ?, ?, ?, ?)', ...values);
      const { changes } = run('UPDATE menu SET name = ?, description = ?, price = ?, image = ?, active = ? WHERE id = ?', ...values, id);
      if (!changes) throw new AppError(404, 'ไม่พบเมนูนี้');
    },

    // สร้างออร์เดอร์ ราคามาจากฐานข้อมูลเท่านั้น; requestId ซ้ำ = คำขอเดิม
    // memberId มาจาก session เท่านั้น; null = ลูกค้าที่ไม่ได้เป็นสมาชิก
    createOrder({ token, items, requestId, memberId = null }, now = Date.now()) {
      const tableNo = store.tableByToken(token);
      if (!tableNo) throw new AppError(404, 'ไม่พบโต๊ะนี้ กรุณาสแกน QR ที่โต๊ะอีกครั้ง');
      if (typeof requestId !== 'string' || !/^[\w-]{16,64}$/.test(requestId)) throw new AppError(400, 'คำขอไม่ถูกต้อง');
      if (!Array.isArray(items) || items.length < 1 || items.length > 50) throw new AppError(400, 'กรุณาเลือกเมนูอย่างน้อย 1 รายการ');
      return transaction(() => {
        const existing = get('SELECT public_id FROM orders WHERE request_id = ?', requestId);
        if (existing) return existing.public_id;
        const lines = items.map((item) => {
          if (!isInt(item?.id, 1, Number.MAX_SAFE_INTEGER) || !isInt(item.qty, 1, 99)) throw new AppError(400, 'จำนวนต้องอยู่ระหว่าง 1 ถึง 99');
          const m = get('SELECT id, name, price FROM menu WHERE id = ? AND active = 1', item.id);
          if (!m) throw new AppError(409, 'มีเมนูที่ปิดขายแล้ว กรุณาโหลดหน้าใหม่แล้วเลือกอีกครั้ง');
          return { ...m, qty: item.qty, note: text(item.note ?? '', 200, 'หมายเหตุ') };
        });
        const total = lines.reduce((sum, l) => sum + l.price * l.qty, 0);
        const publicId = randomId();
        const { lastInsertRowid } = run(
          `INSERT INTO orders (public_id, request_id, table_no, status, total, created_at, member_id) VALUES (?, ?, ?, 'awaiting_payment', ?, ?, ?)`,
          publicId, requestId, tableNo, total, now, memberId);
        for (const l of lines) run('INSERT INTO order_items (order_id, menu_id, name, price, qty, note) VALUES (?, ?, ?, ?, ?, ?)', lastInsertRowid, l.id, l.name, l.price, l.qty, l.note);
        return publicId;
      });
    },

    memberOrders: (memberId) => all('SELECT id, public_id, table_no, status, total, created_at FROM orders WHERE member_id = ? ORDER BY id DESC LIMIT 50', memberId)
      .map((o) => ({ id: o.public_id, no: o.id, table: o.table_no, status: o.status, total: o.total, createdAt: o.created_at, items: itemsOf(o.id) })),

    order(publicId) {
      const o = get('SELECT id, table_no, status, total, reject_reason FROM orders WHERE public_id = ?', publicId);
      if (!o) throw new AppError(404, 'ไม่พบออร์เดอร์นี้');
      return { no: o.id, table: o.table_no, status: o.status, total: o.total, rejectReason: o.reject_reason, items: itemsOf(o.id) };
    },

    // คืนชื่อไฟล์สลิปเก่า (ถ้ามี) ให้ผู้เรียกลบทิ้ง
    attachSlip(publicId, file) {
      return transaction(() => {
        const o = get('SELECT id, status, slip FROM orders WHERE public_id = ?', publicId);
        if (!o) throw new AppError(404, 'ไม่พบออร์เดอร์นี้');
        if (!['awaiting_payment', 'rejected'].includes(o.status)) throw new AppError(409, 'ออร์เดอร์นี้แนบสลิปแล้ว');
        run(`UPDATE orders SET slip = ?, status = 'slip_review', reject_reason = '' WHERE id = ?`, file, o.id);
        return o.slip;
      });
    },

    act(id, action, { reason = '' } = {}, now = Date.now()) {
      if (!Object.hasOwn(ACTIONS, action)) throw new AppError(404, 'ไม่พบคำสั่งนี้');
      const [from, to] = ACTIONS[action];
      const why = action === 'reject' ? text(reason, 200, 'เหตุผล') || 'สลิปไม่ถูกต้อง' : '';
      // ตรวจสถานะเดิมในคำสั่งเดียวกัน กันพนักงานสองเครื่องกดพร้อมกัน
      const { changes } = run(
        `UPDATE orders SET status = ?, reject_reason = ?, paid_at = CASE WHEN ? = 'queued' THEN ? ELSE paid_at END WHERE id = ? AND status = ?`,
        to, why, to, now, id, from);
      if (!changes) throw new AppError(409, 'ออร์เดอร์นี้ถูกอัปเดตไปแล้ว');
    },

    board: () => all(`SELECT id, table_no, status, total, created_at FROM orders
      WHERE status IN ('slip_review', 'queued', 'making', 'ready') ORDER BY id`)
      .map((o) => ({ no: o.id, table: o.table_no, status: o.status, total: o.total, createdAt: o.created_at, items: itemsOf(o.id) })),

    slip(id) {
      const file = get('SELECT slip FROM orders WHERE id = ?', id)?.slip;
      if (!file) throw new AppError(404, 'ไม่พบสลิป');
      return file;
    },

    // ยอดขายนับเฉพาะออร์เดอร์ที่ยืนยันเงินแล้ว ตามเวลาที่ยืนยัน
    report(period, date) {
      const { start, end, format, first, count } = periodRange(period, date);
      const sales = get('SELECT COALESCE(SUM(total), 0) AS revenue, COUNT(*) AS orders FROM orders WHERE paid_at >= ? AND paid_at < ?', start, end);
      const items = all(`SELECT i.name, SUM(i.qty) AS qty, SUM(i.qty * i.price) AS revenue
        FROM order_items i JOIN orders o ON o.id = i.order_id
        WHERE o.paid_at >= ? AND o.paid_at < ?
        GROUP BY i.menu_id, i.name ORDER BY qty DESC, revenue DESC`, start, end);
      const rows = new Map(all(`SELECT CAST(strftime(?, (paid_at + ${TZ}) / 1000, 'unixepoch') AS INTEGER) AS slot,
          SUM(total) AS revenue, COUNT(*) AS orders
        FROM orders WHERE paid_at >= ? AND paid_at < ? GROUP BY slot`, format, start, end).map((r) => [r.slot, r]));
      const buckets = Array.from({ length: count }, (_, i) => {
        const r = rows.get(first + i);
        return { slot: first + i, revenue: r?.revenue ?? 0, orders: r?.orders ?? 0 };
      });
      const result = {
        summary: { revenue: sales.revenue, orders: sales.orders, cups: items.reduce((n, i) => n + i.qty, 0) },
        buckets,
        items: items.map((i) => ({ ...i })),
      };
      if (period === 'day') {
        result.orders = all('SELECT id, table_no, total, paid_at FROM orders WHERE paid_at >= ? AND paid_at < ? ORDER BY paid_at', start, end)
          .map((o) => ({ no: o.id, table: o.table_no, total: o.total, paidAt: o.paid_at, items: itemsOf(o.id) }));
      }
      return result;
    },
  };
  return store;
}
