// เว็บเซิร์ฟเวอร์: ให้บริการหน้าเว็บและ API
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import QRCode from 'qrcode';
import { AppError } from './store.js';
import { promptpayPayload } from './promptpay.js';

const ROOT = path.join(import.meta.dirname, '..');
const MAX_JSON = 64 * 1024;
const MAX_SLIP = 5 * 1024 * 1024;
const MIN_FREE = 200 * 1024 * 1024; // เหลือที่ไว้ให้ฐานข้อมูลเสมอ
const SESSION_MS = 12 * 3600_000;
// สิทธิ์ที่แต่ละส่วนต้องการ -> บัญชีที่เข้าได้
const ALLOWED = { owner: ['owner'], staff: ['owner', 'staff'], member: ['member'] };

// เฉพาะไฟล์ในรายการนี้เท่านั้นที่เปิดจากภายนอกได้
const HTML = 'text/html; charset=utf-8', CSS = 'text/css; charset=utf-8', JS = 'text/javascript; charset=utf-8';
const FILES = new Map([
  ['/', ['index.html', HTML]],
  ['/index.html', ['index.html', HTML]],
  ['/style.css', ['style.css', CSS]],
  ['/app.css', ['public/app.css', CSS]],
  ['/common.js', ['public/common.js', JS]],
  ['/home.js', ['public/home.js', JS]],
  ...['order', 'status', 'login', 'member', 'staff', 'owner'].flatMap((p) => [
    [`/${p}`, [`public/${p}.html`, HTML]],
    [`/${p}.js`, [`public/${p}.js`, JS]],
  ]),
]);

const HEADERS = {
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob: https:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'same-origin',
};

const SLIP_TYPES = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
// ดูชนิดไฟล์จากเนื้อไฟล์จริง ไม่เชื่อชื่อไฟล์หรือ Content-Type
function slipExtension(b) {
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
  if (b.subarray(0, 8).equals(Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'))) return 'png';
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  throw new AppError(415, 'รองรับเฉพาะรูป JPG, PNG หรือ WebP');
}

async function readBody(req, limit) {
  const tooBig = () => {
    req.resume();
    return new AppError(413, 'ไฟล์ใหญ่เกินไป (สูงสุด 5 MB)');
  };
  if (Number(req.headers['content-length']) > limit) throw tooBig();
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw tooBig();
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJson(req) {
  let value;
  try { value = JSON.parse((await readBody(req, MAX_JSON)).toString('utf8')); } catch (err) {
    if (err instanceof AppError) throw err;
  }
  if (typeof value !== 'object' || value === null) throw new AppError(400, 'ข้อมูลไม่ถูกต้อง');
  return value;
}

// จำกัดจำนวนครั้งต่อ key ภายในช่วงเวลา
function limiter(max, windowMs) {
  const hits = new Map();
  const live = (key) => {
    const h = hits.get(key);
    if (h && h.until > Date.now()) return h;
    hits.delete(key);
  };
  setInterval(() => { for (const key of hits.keys()) live(key); }, windowMs).unref();
  return {
    check(key) { if ((live(key)?.count ?? 0) >= max) throw new AppError(429, 'ทำรายการบ่อยเกินไป กรุณารอสักครู่'); },
    hit(key) {
      const h = live(key) ?? { count: 0, until: Date.now() + windowMs };
      h.count++;
      hits.set(key, h);
    },
    clear: (key) => hits.delete(key),
  };
}

// ตั้งบัญชีเจ้าของได้เฉพาะจากเครื่องที่รันระบบ; ตรวจ Host ด้วยเพื่อกันเว็บอื่นชี้โดเมนมาที่เครื่องนี้ (DNS rebinding)
const isLocal = (req) => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)
  && /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(req.headers.host ?? '');

const sameSecret = (a, b) => {
  const digest = (v) => createHash('sha256').update(String(v)).digest();
  return timingSafeEqual(digest(a), digest(b));
};

export function createApp({ store, config, slipsDir, baseUrl }) {
  const sessions = new Map(); // token -> { userId, until }
  const loginLimit = limiter(10, 15 * 60_000); // ต่อเครื่อง
  const accountLimit = limiter(30, 15 * 60_000); // ต่อบัญชี
  const registerLimit = limiter(10, 60 * 60_000);
  const orderLimit = limiter(60, 10 * 60_000);
  const slipLimit = limiter(60, 10 * 60_000);
  const setupLimit = limiter(10, 15 * 60_000);
  // Render อยู่หลัง Cloudflare ซึ่งเขียนทับ header นี้เสมอ; ที่อื่นห้ามเชื่อ เพราะผู้ใช้ปลอมได้
  const clientIp = (req) => (config.behindRender && req.headers['cf-connecting-ip']) || req.socket.remoteAddress;
  const secure = baseUrl.startsWith('https://') ? '; Secure' : '';
  const qrOptions = { margin: 2, width: 480 };

  const sessionToken = (req) => /(?:^|;\s*)session=([\w-]+)/.exec(req.headers.cookie ?? '')?.[1];
  // อ่านบัญชีจากฐานข้อมูลทุกครั้ง บัญชีที่ถูกลบจึงใช้ต่อไม่ได้ทันที
  function user(req) {
    const s = sessions.get(sessionToken(req));
    return s && s.until > Date.now() ? store.user(s.userId) : undefined;
  }
  function startSession(userId) {
    for (const [key, s] of sessions) if (s.until <= Date.now()) sessions.delete(key);
    const token = randomBytes(32).toString('base64url');
    sessions.set(token, { userId, until: Date.now() + SESSION_MS });
    return { $headers: cookie(token, SESSION_MS / 1000), role: store.user(userId).role };
  }
  const cookie = (value, maxAge) => ({ 'Set-Cookie': `session=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${secure}` });

  // [method, รูปแบบ URL, สิทธิ์ที่ต้องมี, ฟังก์ชัน] — ฟังก์ชันคืนค่าเป็น JSON ให้ลูกค้า
  const routes = [
    ['GET', /^\/api\/menu$/, null, () => ({ menu: store.menu().map(({ active, ...m }) => m) })],
    // ให้ลูกค้าที่ไม่ได้สแกน QR เลือกโต๊ะเอง
    ['GET', /^\/api\/tables$/, null, () => ({ shopName: config.shopName, tables: store.tables() })],
    ['GET', /^\/api\/table\/([\w-]+)$/, null, (_, [token]) => {
      const table = store.tableByToken(token);
      if (!table) throw new AppError(404, 'ไม่พบโต๊ะนี้ กรุณาสแกน QR ที่โต๊ะอีกครั้ง');
      return { table, shopName: config.shopName };
    }],
    ['POST', /^\/api\/orders$/, null, async (req) => {
      const { token, items, requestId } = await readJson(req);
      const ip = clientIp(req);
      orderLimit.check(ip);
      const who = user(req);
      const id = store.createOrder({ token, items, requestId, memberId: who?.role === 'member' ? who.id : null });
      orderLimit.hit(ip);
      return { id };
    }],
    ['GET', /^\/api\/orders\/([\w-]+)$/, null, async (_, [id]) => {
      const order = { ...store.order(id), shopName: config.shopName };
      if (!['awaiting_payment', 'rejected'].includes(order.status)) return order;
      if (!config.promptpayId) return { ...order, demo: true };
      return {
        ...order,
        payQr: await QRCode.toDataURL(promptpayPayload(config.promptpayId, order.total), qrOptions),
        payTo: { id: config.promptpayId, name: config.promptpayName },
      };
    }],
    ['PUT', /^\/api\/orders\/([\w-]+)\/slip$/, null, async (req, [id]) => {
      store.order(id); // ไม่มีออร์เดอร์ = 404 ก่อนรับไฟล์
      const ip = clientIp(req);
      slipLimit.check(ip);
      slipLimit.hit(ip);
      const body = await readBody(req, MAX_SLIP);
      const disk = await fs.statfs(slipsDir);
      if (disk.bavail * disk.bsize < MIN_FREE) throw new AppError(507, 'พื้นที่เก็บสลิปเต็ม กรุณาแจ้งพนักงาน');
      const file = `${randomUUID()}.${slipExtension(body)}`;
      const full = path.join(slipsDir, file);
      await fs.writeFile(full, body, { flag: 'wx' });
      let old;
      try { old = store.attachSlip(id, file); } catch (err) {
        await fs.rm(full, { force: true });
        throw err;
      }
      if (old) await fs.rm(path.join(slipsDir, old), { force: true });
      return { ok: true };
    }],

    ['GET', /^\/api\/me$/, null, (req) => {
      const who = user(req);
      return { user: who ? { email: who.email, role: who.role } : null };
    }],
    ['GET', /^\/api\/member\/orders$/, 'member', (req) => {
      const { id, email } = user(req);
      return { email, orders: store.memberOrders(id) };
    }],
    ['POST', /^\/api\/register$/, null, async (req) => {
      const { email, password } = await readJson(req);
      const ip = clientIp(req);
      registerLimit.check(ip);
      registerLimit.hit(ip);
      return startSession(await store.createUser('member', { email, password }));
    }],
    ['GET', /^\/api\/setup$/, null, (req) => ({ needed: !store.hasOwner(), allowed: !!config.setupCode || isLocal(req), needCode: !!config.setupCode })],
    ['POST', /^\/api\/setup$/, null, async (req) => {
      if (!config.setupCode && !isLocal(req)) throw new AppError(403, 'ตั้งบัญชีเจ้าของได้เฉพาะที่คอมพิวเตอร์ที่รันระบบ');
      if (store.hasOwner()) throw new AppError(409, 'มีบัญชีเจ้าของร้านแล้ว');
      const { email, password, code } = await readJson(req);
      if (config.setupCode) {
        const ip = clientIp(req);
        setupLimit.check(ip);
        setupLimit.hit(ip);
        if (!sameSecret(code, config.setupCode)) throw new AppError(403, 'รหัสติดตั้งไม่ถูกต้อง');
      }
      return startSession(await store.createUser('owner', { email, password }));
    }],
    ['POST', /^\/api\/login$/, null, async (req) => {
      const { email, password } = await readJson(req);
      const ip = clientIp(req);
      const account = String(email).trim().toLowerCase().slice(0, 254);
      loginLimit.check(ip);
      accountLimit.check(account);
      // นับก่อนตรวจรหัส กันการยิงพร้อมกันหลายคำขอ
      loginLimit.hit(ip);
      accountLimit.hit(account);
      const id = await store.verifyUser(email, password);
      if (!id) throw new AppError(401, 'อีเมลหรือรหัสผ่านไม่ถูกต้อง');
      loginLimit.clear(ip);
      accountLimit.clear(account);
      return startSession(id);
    }],
    ['POST', /^\/api\/logout$/, null, (req) => {
      sessions.delete(sessionToken(req));
      return { $headers: cookie('', 0), ok: true };
    }],

    ['GET', /^\/api\/staff\/orders$/, 'staff', (req) => ({ role: user(req).role, orders: store.board() })],
    ['GET', /^\/api\/staff\/orders\/(\d+)\/slip$/, 'staff', async (_, [id]) => {
      const file = store.slip(Number(id));
      return { $file: await fs.readFile(path.join(slipsDir, file)), type: SLIP_TYPES[path.extname(file).slice(1)] };
    }],
    ['POST', /^\/api\/staff\/orders\/(\d+)\/(\w+)$/, 'staff', async (req, [id, action]) => {
      const { reason } = await readJson(req);
      store.act(Number(id), action, { reason });
      return { ok: true };
    }],

    ['GET', /^\/api\/owner\/report$/, 'owner', (_, __, query) => store.report(query.get('period'), query.get('date'))],
    ['GET', /^\/api\/owner\/menu$/, 'owner', () => ({ menu: store.menu(true) })],
    ['POST', /^\/api\/owner\/menu$/, 'owner', async (req) => { store.saveMenu(null, await readJson(req)); return { ok: true }; }],
    ['PUT', /^\/api\/owner\/menu\/(\d+)$/, 'owner', async (req, [id]) => { store.saveMenu(Number(id), await readJson(req)); return { ok: true }; }],
    ['GET', /^\/api\/owner\/staff$/, 'owner', (req) => ({ me: user(req).email, staff: store.staffUsers() })],
    ['POST', /^\/api\/owner\/staff$/, 'owner', async (req) => {
      const { email, password } = await readJson(req);
      await store.createUser('staff', { email, password });
      return { ok: true };
    }],
    ['DELETE', /^\/api\/owner\/staff\/([\w-]+)$/, 'owner', (_, [id]) => { store.removeStaff(id); return { ok: true }; }],
    ['POST', /^\/api\/owner\/password$/, 'owner', async (req) => {
      const { id, email } = user(req);
      const { current, password } = await readJson(req);
      accountLimit.check(id);
      accountLimit.hit(id);
      if (await store.verifyUser(email, current) !== id) throw new AppError(400, 'รหัสผ่านเดิมไม่ถูกต้อง');
      await store.setPassword(id, password);
      accountLimit.clear(id);
      // เครื่องอื่นที่ล็อกอินไว้ต้องเข้าใหม่
      for (const [key, s] of sessions) if (s.userId === id) sessions.delete(key);
      return startSession(id);
    }],
    ['GET', /^\/api\/owner\/tables$/, 'owner', async () => ({
      shopName: config.shopName,
      demo: !config.promptpayId,
      tables: await Promise.all(store.tables().map(async ({ no, token }) => {
        const url = `${baseUrl}/order?t=${token}`;
        return { no, url, qr: await QRCode.toDataURL(url, qrOptions) };
      })),
    })],
  ];

  async function handle(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const send = (status, type, body, extra = {}) => {
      res.writeHead(status, { ...HEADERS, 'Content-Type': type, 'Cache-Control': 'no-store', ...extra });
      res.end(body);
    };
    const json = (status, value, extra) => send(status, 'application/json; charset=utf-8', JSON.stringify(value), extra);

    try {
      if (!url.pathname.startsWith('/api/')) {
        const file = req.method === 'GET' || req.method === 'HEAD' ? FILES.get(url.pathname) : undefined;
        if (!file) return send(404, 'text/plain; charset=utf-8', 'ไม่พบหน้านี้');
        return send(200, file[1], await fs.readFile(path.join(ROOT, file[0])), { 'Cache-Control': 'no-cache' });
      }
      for (const [method, pattern, need, fn] of routes) {
        const match = method === req.method && pattern.exec(url.pathname);
        if (!match) continue;
        // เว็บอื่นใส่ header นี้ข้ามโดเมนไม่ได้ จึงกัน CSRF
        if (method !== 'GET' && req.headers['x-coffee'] !== '1') throw new AppError(403, 'คำขอไม่ได้รับอนุญาต');
        if (need) {
          const who = user(req)?.role;
          if (!who) throw new AppError(401, 'กรุณาเข้าสู่ระบบ');
          if (!ALLOWED[need].includes(who)) throw new AppError(403, 'บัญชีนี้ไม่มีสิทธิ์เข้าส่วนนี้');
        }
        const { $headers, $file, ...body } = await fn(req, match.slice(1), url.searchParams);
        return $file ? send(200, body.type, $file) : json(200, body, $headers);
      }
      throw new AppError(404, 'ไม่พบข้อมูล');
    } catch (err) {
      if (err instanceof AppError) return json(err.status, { error: err.message });
      console.error(err);
      if (!res.headersSent) json(500, { error: 'ระบบขัดข้อง กรุณาลองใหม่' });
    }
  }

  return http.createServer((req, res) => {
    handle(req, res).catch((err) => { console.error(err); res.destroy(); });
  });
}
