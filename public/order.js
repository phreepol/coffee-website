import { $, api, baht, busy, h, toast } from './common.js';

const token = new URLSearchParams(location.search).get('t') ?? '';
const cart = new Map(); // เลขเมนู -> { qty, note }
// randomUUID ใช้ไม่ได้บน http:// ในวง Wi-Fi จึงสุ่มเอง
const newRequestId = () => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
let requestId = newRequestId();
let menu = [];

function updateCart() {
  let cups = 0, total = 0;
  for (const m of menu) {
    const qty = cart.get(m.id)?.qty ?? 0;
    cups += qty;
    total += qty * m.price;
  }
  $('cartbar').hidden = cups === 0;
  $('cartsum').replaceChildren(h('b', {}, baht(total)), ` · ${cups} แก้ว`);
}

function card(m) {
  const count = h('output', {}, '0');
  const minus = h('button', { className: 'round', type: 'button', ariaLabel: `ลด ${m.name}` }, '−');
  const plus = h('button', { className: 'round', type: 'button', ariaLabel: `เพิ่ม ${m.name}` }, '+');
  const note = h('input', { placeholder: 'หมายเหตุ เช่น หวานน้อย', maxLength: 200, hidden: true, ariaLabel: `หมายเหตุ ${m.name}` });
  const change = (step) => {
    const line = cart.get(m.id) ?? { qty: 0, note: '' };
    line.qty = Math.min(99, Math.max(0, line.qty + step));
    cart.set(m.id, line);
    count.textContent = line.qty;
    note.hidden = minus.disabled = line.qty === 0;
    requestId = newRequestId();
    updateCart();
  };
  minus.disabled = true;
  minus.onclick = () => change(-1);
  plus.onclick = () => change(1);
  note.oninput = () => { cart.get(m.id).note = note.value; requestId = newRequestId(); };
  return h('article', { className: 'card drink' },
    m.image ? h('img', { src: m.image, alt: '', loading: 'lazy' }) : h('div', { className: 'noimg' }, '☕'),
    h('div', { className: 'grow' }, h('h2', {}, m.name), h('p', {}, m.description), h('b', { className: 'price' }, baht(m.price))),
    h('div', { className: 'stepper' }, minus, count, plus),
    note);
}

$('submit').onclick = (e) => busy(e.currentTarget, async () => {
  const items = [...cart].filter(([, l]) => l.qty > 0).map(([id, l]) => ({ id, qty: l.qty, note: l.note }));
  const { id } = await api('POST', '/api/orders', { token, items, requestId });
  location.href = `/status?o=${id}&t=${encodeURIComponent(token)}`;
});

// กดย้อนกลับมา: เริ่มรายการใหม่ ไม่ให้ตะกร้าเดิมค้าง
addEventListener('pageshow', (e) => { if (e.persisted) location.reload(); });

// สมาชิกดูออร์เดอร์ย้อนหลังได้; ไม่เป็นสมาชิกก็สั่งได้
api('GET', '/api/me').then(({ user }) => {
  if (user && user.role !== 'member') return;
  $('account').textContent = user ? 'ออร์เดอร์ของฉัน' : 'สมัคร / เข้าสู่ระบบ';
  $('account').href = user ? '/member' : `/login${token ? `?t=${encodeURIComponent(token)}` : ''}`;
  $('account').hidden = false;
}).catch(() => {});

// ไม่ได้สแกน QR: ให้เลือกโต๊ะก่อน
async function pickTable() {
  const { shopName, tables } = await api('GET', '/api/tables');
  $('shop').textContent = `☕ ${shopName}`;
  $('main').replaceChildren(h('h1', {}, 'คุณนั่งโต๊ะไหน?'),
    h('p', { className: 'hint' }, 'ดูหมายเลขที่โต๊ะของคุณ พนักงานจะนำเครื่องดื่มไปเสิร์ฟที่โต๊ะนี้'),
    h('div', { className: 'tablepick' }, tables.map((t) =>
      h('a', { className: 'card', href: `/order?t=${encodeURIComponent(t.token)}`, ariaLabel: `โต๊ะ ${t.no}` }, t.no))));
}

async function showMenu() {
  const [table, list] = await Promise.all([api('GET', `/api/table/${encodeURIComponent(token)}`), api('GET', '/api/menu')]);
  menu = list.menu;
  $('shop').textContent = `☕ ${table.shopName}`;
  $('table').textContent = `โต๊ะ ${table.table}`;
  $('main').replaceChildren(h('h1', {}, 'เลือกเครื่องดื่ม'),
    ...(menu.length ? menu.map(card) : [h('p', { className: 'empty' }, 'ขณะนี้ยังไม่มีเมนูเปิดขาย')]));
}

try {
  await (token ? showMenu() : pickTable());
} catch (err) {
  $('main').replaceChildren(h('p', { className: 'empty' }, err.message));
}
