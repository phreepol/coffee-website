// ฐานข้อมูลและกติกาทั้งหมดของออร์เดอร์
import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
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
  paid_at INTEGER,
  member_id TEXT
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
CREATE TABLE IF NOT EXISTS slips (order_id INTEGER PRIMARY KEY REFERENCES orders (id), data BLOB NOT NULL);
CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, user_id TEXT NOT NULL, until INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS limits (key TEXT PRIMARY KEY, count INTEGER NOT NULL, until INTEGER NOT NULL);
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

// ฐานข้อมูลเก็บแค่ hash ของ session ถ้าข้อมูลรั่วก็นำไปล็อกอินไม่ได้
const hashToken = (token) => createHash('sha256').update(String(token)).digest('hex');

// ใช้ฐานข้อมูลออนไลน์ถ้าตั้งค่าไว้ ไม่อย่างนั้นใช้ไฟล์ในเครื่อง
export const databaseFor = (file, env = process.env) => env.TURSO_DATABASE_URL
  ? { url: env.TURSO_DATABASE_URL, authToken: env.TURSO_AUTH_TOKEN }
  : { url: file === ':memory:' ? file : `file:${file.replaceAll('\\', '/')}` };

export async function openStore(where) {
  const database = typeof where === 'string' ? databaseFor(where, {}) : where;
  const local = /^(file:|:memory:)/.test(database.url);
  // ฝั่งออนไลน์ใช้ตัวเชื่อมแบบ HTTP ล้วน ไม่ต้องมีไฟล์ native บน Vercel
  const { createClient } = await import(local ? '@libsql/client' : '@libsql/client/web');
  const db = createClient(database);
  const rowsOf = ({ columns, rows }) => rows.map((r) => Object.fromEntries(columns.map((c, i) => [c, r[i]])));
  const all = async (sql, ...args) => rowsOf(await db.execute({ sql, args }));
  const get = async (sql, ...args) => (await all(sql, ...args))[0];
  const run = async (sql, ...args) => (await db.execute({ sql, args })).rowsAffected;
  // ทุกคำสั่งในชุดสำเร็จหรือล้มเหลวพร้อมกัน
  const batch = (...statements) => db.batch(statements.map(([sql, ...args]) => ({ sql, args })), 'write');

  if (local) await db.execute('PRAGMA journal_mode = WAL');
  await batch(...SCHEMA.split(';').map((q) => q.trim()).filter(Boolean).map((q) => [q]));
  // ฐานข้อมูลรุ่นก่อนยังไม่มีคอลัมน์สมาชิก (มีเฉพาะไฟล์ในเครื่อง)
  if (local && !(await all('PRAGMA table_info(orders)')).some((c) => c.name === 'member_id')) await run('ALTER TABLE orders ADD COLUMN member_id TEXT');
  await batch(
    ['CREATE INDEX IF NOT EXISTS orders_member ON orders (member_id)'],
    [`INSERT INTO menu (name, description, price, image, active)
      SELECT column1, column2, column3, column4, 1 FROM (VALUES ${SEED.map(() => '(?, ?, ?, ?)').join(', ')})
      WHERE NOT EXISTS (SELECT 1 FROM menu)`, ...SEED.flat()],
  );

  // เติมรายการเครื่องดื่มให้หลายออร์เดอร์ในคำสั่งเดียว
  async function withItems(orders) {
    const items = orders.length ? await all(`SELECT order_id, name, price, qty, note FROM order_items
      WHERE order_id IN (SELECT value FROM json_each(?)) ORDER BY rowid`, JSON.stringify(orders.map((o) => o.no))) : [];
    return orders.map((o) => ({ ...o, items: items.filter((i) => i.order_id === o.no).map(({ order_id, ...i }) => i) }));
  }

  const store = {
    close: () => db.close(),

    hasOwner: async () => !!await get("SELECT 1 FROM users WHERE role = 'owner'"),
    staffUsers: () => all("SELECT id, email FROM users WHERE role = 'staff' ORDER BY email"),
    async createUser(role, input) {
      const email = newEmail(input.email);
      const hash = await hashPassword(newPassword(input.password));
      const id = randomId();
      // UNIQUE ในฐานข้อมูลกันอีเมลซ้ำและเจ้าของซ้ำ แม้ส่งคำขอพร้อมกัน
      if (!await run('INSERT OR IGNORE INTO users (id, email, password, role) VALUES (?, ?, ?, ?)', id, email, hash, role))
        throw new AppError(409, role === 'owner' ? 'มีบัญชีเจ้าของร้านแล้ว' : 'อีเมลนี้มีบัญชีแล้ว');
      return id;
    },
    // คืนเลขบัญชีเมื่ออีเมลและรหัสผ่านถูกต้อง
    async verifyUser(email, password) {
      const u = await get('SELECT id, password FROM users WHERE email = ?', cleanEmail(email));
      const given = typeof password === 'string' && password.length <= 200 ? password : '';
      const ok = await checkPassword(given, u?.password ?? DUMMY_HASH);
      return u && ok ? u.id : null;
    },
    async setPassword(id, password) {
      await run('UPDATE users SET password = ? WHERE id = ?', await hashPassword(newPassword(password)), id);
    },
    async removeStaff(id) {
      if (!await run("DELETE FROM users WHERE id = ? AND role = 'staff'", id)) throw new AppError(404, 'ไม่พบบัญชีนี้');
    },
    removeOwner: () => run("DELETE FROM users WHERE role = 'owner'"),

    // เก็บ session และตัวนับไว้ในฐานข้อมูล เพราะบน Vercel แต่ละคำขออาจไปคนละเครื่อง
    async startSession(userId, ms, now = Date.now()) {
      const token = randomBytes(32).toString('base64url');
      await batch(
        ['DELETE FROM sessions WHERE until <= ?', now],
        ['DELETE FROM limits WHERE until <= ?', now],
        ['INSERT INTO sessions (token, user_id, until) VALUES (?, ?, ?)', hashToken(token), userId, now + ms],
      );
      return { token, role: (await get('SELECT role FROM users WHERE id = ?', userId)).role };
    },
    // อ่านบัญชีจากฐานข้อมูลทุกครั้ง บัญชีที่ถูกลบจึงใช้ต่อไม่ได้ทันที
    sessionUser: async (token) => token ? get(`SELECT u.id, u.email, u.role FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token = ? AND s.until > ?`, hashToken(token), Date.now()) : undefined,
    endSession: (token) => run('DELETE FROM sessions WHERE token = ?', hashToken(token)),
    endSessionsOf: (userId) => run('DELETE FROM sessions WHERE user_id = ?', userId),

    // นับหนึ่งครั้งแล้วคืนจำนวนในช่วงเวลานี้ (คำสั่งเดียว จึงนับไม่พลาดแม้ยิงพร้อมกัน)
    hit: async (key, windowMs, now = Date.now()) => (await get(`INSERT INTO limits (key, count, until) VALUES (?, 1, ?)
      ON CONFLICT (key) DO UPDATE SET count = CASE WHEN until <= ? THEN 1 ELSE count + 1 END,
        until = CASE WHEN until <= ? THEN excluded.until ELSE until END
      RETURNING count`, key, now + windowMs, now, now)).count,
    clearHits: (key) => run('DELETE FROM limits WHERE key = ?', key),

    // ให้มีโต๊ะ 1..count โดยไม่เปลี่ยน token เดิม (QR ที่พิมพ์ไปแล้วยังใช้ได้)
    syncTables: (count) => batch(
      ['UPDATE tables SET active = (no <= ?)', count],
      ...Array.from({ length: count }, (_, i) => ['INSERT OR IGNORE INTO tables (no, token, active) VALUES (?, ?, 1)', i + 1, randomId()]),
    ),
    tables: () => all('SELECT no, token FROM tables WHERE active = 1 ORDER BY no'),
    tableByToken: async (token) => typeof token === 'string' ? (await get('SELECT no FROM tables WHERE token = ? AND active = 1', token))?.no : undefined,

    menu: async (includeInactive = false) =>
      (await all(`SELECT id, name, description, price, image, active FROM menu ${includeInactive ? '' : 'WHERE active = 1'} ORDER BY id`))
        .map((m) => ({ ...m, active: m.active === 1 })),

    async saveMenu(id, input) {
      const values = cleanMenu(input);
      if (id === null) await run('INSERT INTO menu (name, description, price, image, active) VALUES (?, ?, ?, ?, ?)', ...values);
      else if (!await run('UPDATE menu SET name = ?, description = ?, price = ?, image = ?, active = ? WHERE id = ?', ...values, id))
        throw new AppError(404, 'ไม่พบเมนูนี้');
    },

    // สร้างออร์เดอร์ ราคามาจากฐานข้อมูลเท่านั้น; requestId ซ้ำ = คำขอเดิม
    // memberId มาจาก session เท่านั้น; null = ลูกค้าที่ไม่ได้เป็นสมาชิก
    async createOrder({ token, items, requestId, memberId = null }, now = Date.now()) {
      const tableNo = await store.tableByToken(token);
      if (!tableNo) throw new AppError(404, 'ไม่พบโต๊ะนี้ กรุณาสแกน QR ที่โต๊ะอีกครั้ง');
      if (typeof requestId !== 'string' || !/^[\w-]{16,64}$/.test(requestId)) throw new AppError(400, 'คำขอไม่ถูกต้อง');
      if (!Array.isArray(items) || items.length < 1 || items.length > 50) throw new AppError(400, 'กรุณาเลือกเมนูอย่างน้อย 1 รายการ');
      const byRequest = async () => (await get('SELECT public_id FROM orders WHERE request_id = ?', requestId))?.public_id;
      const existing = await byRequest();
      if (existing) return existing;
      const menu = new Map((await store.menu()).map((m) => [m.id, m]));
      const lines = items.map((item) => {
        if (!isInt(item?.id, 1, Number.MAX_SAFE_INTEGER) || !isInt(item.qty, 1, 99)) throw new AppError(400, 'จำนวนต้องอยู่ระหว่าง 1 ถึง 99');
        const m = menu.get(item.id);
        if (!m) throw new AppError(409, 'มีเมนูที่ปิดขายแล้ว กรุณาโหลดหน้าใหม่แล้วเลือกอีกครั้ง');
        return { ...m, qty: item.qty, note: text(item.note ?? '', 200, 'หมายเหตุ') };
      });
      const total = lines.reduce((sum, l) => sum + l.price * l.qty, 0);
      const publicId = randomId();
      // ถ้าคำขอเดียวกันมาพร้อมกัน ตัวที่สองถูก IGNORE และไม่มีออร์เดอร์ให้ใส่รายการ
      await batch(
        [`INSERT OR IGNORE INTO orders (public_id, request_id, table_no, status, total, created_at, member_id)
          VALUES (?, ?, ?, 'awaiting_payment', ?, ?, ?)`, publicId, requestId, tableNo, total, now, memberId],
        ...lines.map((l) => [`INSERT INTO order_items (order_id, menu_id, name, price, qty, note)
          SELECT id, ?, ?, ?, ?, ? FROM orders WHERE public_id = ?`, l.id, l.name, l.price, l.qty, l.note, publicId]),
      );
      return byRequest();
    },

    memberOrders: async (memberId) => withItems((await all('SELECT id, public_id, table_no, status, total, created_at FROM orders WHERE member_id = ? ORDER BY id DESC LIMIT 50', memberId))
      .map((o) => ({ id: o.public_id, no: o.id, table: o.table_no, status: o.status, total: o.total, createdAt: o.created_at }))),

    async order(publicId) {
      const o = await get('SELECT id, table_no, status, total, reject_reason FROM orders WHERE public_id = ?', publicId);
      if (!o) throw new AppError(404, 'ไม่พบออร์เดอร์นี้');
      return (await withItems([{ no: o.id, table: o.table_no, status: o.status, total: o.total, rejectReason: o.reject_reason }]))[0];
    },

    // เก็บรูปสลิปในฐานข้อมูล รูปใหม่แทนรูปเดิม; kind คือ jpg, png หรือ webp
    async attachSlip(publicId, kind, data) {
      const open = "public_id = ? AND status IN ('awaiting_payment', 'rejected')";
      const [, updated] = await batch(
        [`INSERT OR REPLACE INTO slips (order_id, data) SELECT id, ? FROM orders WHERE ${open}`, data, publicId],
        [`UPDATE orders SET slip = ?, status = 'slip_review', reject_reason = '' WHERE ${open}`, kind, publicId],
      );
      if (updated.rowsAffected) return;
      await store.order(publicId); // ไม่มีออร์เดอร์ = 404
      throw new AppError(409, 'ออร์เดอร์นี้แนบสลิปแล้ว');
    },

    async act(id, action, { reason = '' } = {}, now = Date.now()) {
      if (!Object.hasOwn(ACTIONS, action)) throw new AppError(404, 'ไม่พบคำสั่งนี้');
      const [from, to] = ACTIONS[action];
      const why = action === 'reject' ? text(reason, 200, 'เหตุผล') || 'สลิปไม่ถูกต้อง' : '';
      // ตรวจสถานะเดิมในคำสั่งเดียวกัน กันพนักงานสองเครื่องกดพร้อมกัน
      if (!await run(
        `UPDATE orders SET status = ?, reject_reason = ?, paid_at = CASE WHEN ? = 'queued' THEN ? ELSE paid_at END WHERE id = ? AND status = ?`,
        to, why, to, now, id, from)) throw new AppError(409, 'ออร์เดอร์นี้ถูกอัปเดตไปแล้ว');
    },

    board: async () => withItems((await all(`SELECT id, table_no, status, total, created_at FROM orders
      WHERE status IN ('slip_review', 'queued', 'making', 'ready') ORDER BY id`))
      .map((o) => ({ no: o.id, table: o.table_no, status: o.status, total: o.total, createdAt: o.created_at }))),

    async slip(id) {
      const s = await get('SELECT o.slip AS kind, s.data FROM orders o JOIN slips s ON s.order_id = o.id WHERE o.id = ?', id);
      if (!s) throw new AppError(404, 'ไม่พบสลิป');
      return { kind: s.kind, data: Buffer.from(s.data) };
    },

    // ยอดขายนับเฉพาะออร์เดอร์ที่ยืนยันเงินแล้ว ตามเวลาที่ยืนยัน
    async report(period, date) {
      const { start, end, format, first, count } = periodRange(period, date);
      const [sales, items, slots, paid] = await Promise.all([
        get('SELECT COALESCE(SUM(total), 0) AS revenue, COUNT(*) AS orders FROM orders WHERE paid_at >= ? AND paid_at < ?', start, end),
        all(`SELECT i.name, SUM(i.qty) AS qty, SUM(i.qty * i.price) AS revenue
          FROM order_items i JOIN orders o ON o.id = i.order_id
          WHERE o.paid_at >= ? AND o.paid_at < ?
          GROUP BY i.menu_id, i.name ORDER BY qty DESC, revenue DESC`, start, end),
        all(`SELECT CAST(strftime(?, (paid_at + ${TZ}) / 1000, 'unixepoch') AS INTEGER) AS slot,
            SUM(total) AS revenue, COUNT(*) AS orders
          FROM orders WHERE paid_at >= ? AND paid_at < ? GROUP BY slot`, format, start, end),
        period === 'day' ? all('SELECT id, table_no, total, paid_at FROM orders WHERE paid_at >= ? AND paid_at < ? ORDER BY paid_at', start, end) : null,
      ]);
      const rows = new Map(slots.map((r) => [r.slot, r]));
      const result = {
        summary: { revenue: sales.revenue, orders: sales.orders, cups: items.reduce((n, i) => n + i.qty, 0) },
        buckets: Array.from({ length: count }, (_, i) => {
          const r = rows.get(first + i);
          return { slot: first + i, revenue: r?.revenue ?? 0, orders: r?.orders ?? 0 };
        }),
        items,
      };
      if (paid) result.orders = await withItems(paid.map((o) => ({ no: o.id, table: o.table_no, total: o.total, paidAt: o.paid_at })));
      return result;
    },
  };
  return store;
}
