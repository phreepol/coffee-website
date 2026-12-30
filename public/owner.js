import { $, api, baht, bindLogout, busy, goLogin, h, itemList, time, toast } from './common.js';

const today = () => new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
const PERIODS = { day: 'รายวัน', month: 'รายเดือน', year: 'รายปี' };
const state = { period: 'day', date: today() };
let latest = null;

bindLogout();
const fail = (err) => err.status === 401 ? goLogin() : err.status === 403 ? (location.href = '/staff') : toast(err.message);
const view = { report: h('section', { id: 'report' }), menu: h('section', { id: 'menu' }), tables: h('section', { id: 'tables' }), accounts: h('section', { id: 'accounts' }) };
$('main').append(view.report, view.menu, view.tables, view.accounts);

/* ---------- รายงาน ---------- */
const utc = (date) => new Date(date + 'T00:00:00Z');
const thai = (date, options) => utc(date).toLocaleDateString('th-TH', { timeZone: 'UTC', ...options });
const periodLabel = () => ({
  day: () => thai(state.date, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }),
  month: () => thai(state.date, { month: 'long', year: 'numeric' }),
  year: () => `ปี ${Number(state.date.slice(0, 4)) + 543}`,
})[state.period]();
const slotLabel = (slot) => ({
  day: () => `${String(slot).padStart(2, '0')}:00 น.`,
  month: () => `วันที่ ${slot}`,
  year: () => thai(`2026-${String(slot).padStart(2, '0')}-01`, { month: 'long' }),
})[state.period]();
const slotTick = (slot) => state.period === 'year' ? thai(`2026-${String(slot).padStart(2, '0')}-01`, { month: 'short' }) : String(slot);

function move(step) {
  const d = utc(state.date);
  if (state.period === 'day') d.setUTCDate(d.getUTCDate() + step);
  else {
    d.setUTCDate(1); // กันวันที่ 31 ข้ามเดือน
    d.setUTCMonth(d.getUTCMonth() + step * (state.period === 'year' ? 12 : 1));
  }
  state.date = d.toISOString().slice(0, 10);
  loadReport();
}

const controls = h('div', { className: 'row filters' });
const reportBody = h('div');
view.report.append(h('h1', {}, 'ยอดขาย'), controls, reportBody);

function drawControls() {
  const picker = h('input', { type: 'date', value: state.date, ariaLabel: 'เลือกวันที่' });
  picker.onchange = () => { if (picker.value) { state.date = picker.value; loadReport(); } };
  const button = (label, onclick, props = {}) => h('button', { className: 'ghost dark', onclick, ...props }, label);
  controls.replaceChildren(
    ...Object.entries(PERIODS).map(([p, label]) => button(label, () => { state.period = p; loadReport(); }, { ariaPressed: String(p === state.period) })),
    button('◀', () => move(-1), { ariaLabel: 'ก่อนหน้า' }), picker, button('▶', () => move(1), { ariaLabel: 'ถัดไป' }),
    button('วันนี้', () => { state.date = today(); loadReport(); }));
}

function svg(tag, attrs, text) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  if (text !== undefined) el.textContent = text;
  return el;
}

// ปัดเพดานแกน Y เป็นเลขกลม แบ่ง 4 ช่อง
function niceStep(max) {
  const raw = Math.max(max, 4) / 4, pow = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 5, 10].map((n) => n * pow).find((n) => n >= raw);
}

function drawChart() {
  const box = $('chart');
  if (!box || !latest) return;
  const { buckets } = latest, W = box.clientWidth, H = 260, L = 56, B = 28, T = 12;
  const step = niceStep(Math.max(...buckets.map((b) => b.revenue))), top = step * 4;
  const y = (v) => H - B - (v / top) * (H - B - T);
  const band = (W - L) / buckets.length, bar = Math.min(24, Math.max(2, band - 2));
  const root = svg('svg', { width: W, height: H, role: 'group', 'aria-label': `กราฟยอดขาย ${periodLabel()}` });
  const tip = h('div', { className: 'tip', hidden: true });
  for (let i = 0; i <= 4; i++) {
    root.append(svg('line', { x1: L, x2: W, y1: y(step * i), y2: y(step * i), class: 'grid' }),
      svg('text', { x: L - 8, y: y(step * i) + 4, 'text-anchor': 'end' }, (step * i).toLocaleString('en-US')));
  }
  const every = Math.ceil((state.period === 'year' ? 34 : 24) / band);
  buckets.forEach((b, i) => {
    const x = L + band * i, cx = x + band / 2;
    if (i % every === 0) root.append(svg('text', { x: cx, y: H - 8, 'text-anchor': 'middle' }, slotTick(b.slot)));
    if (b.revenue) {
      const yy = y(b.revenue), r = Math.min(4, bar / 2, H - B - yy), l = cx - bar / 2;
      root.append(svg('path', { class: 'bar', d: `M${l},${H - B}V${yy + r}q0,${-r} ${r},${-r}h${bar - 2 * r}q${r},0 ${r},${r}V${H - B}z` }));
    }
    const label = `${slotLabel(b.slot)}: ${baht(b.revenue)} (${b.orders} ออร์เดอร์)`;
    const hit = svg('rect', { x, y: T, width: band, height: H - B - T, class: 'hit', 'aria-label': label, role: 'img', ...(b.revenue ? { tabindex: 0 } : {}) });
    const show = () => {
      tip.textContent = label;
      tip.hidden = false;
      tip.style.left = `${Math.min(Math.max(0, cx - tip.offsetWidth / 2), W - tip.offsetWidth)}px`;
      tip.style.top = `${Math.max(0, y(b.revenue) - tip.offsetHeight - 8)}px`;
    };
    hit.addEventListener('pointerenter', show);
    hit.addEventListener('focus', show);
    hit.addEventListener('pointerleave', () => { tip.hidden = true; });
    hit.addEventListener('blur', () => { tip.hidden = true; });
    root.append(hit);
  });
  box.replaceChildren(root, tip);
}
addEventListener('resize', drawChart);

const table = (heads, rows) => h('div', { className: 'scroll' }, h('table', {},
  h('thead', {}, h('tr', {}, heads.map((t) => h('th', {}, t)))),
  h('tbody', {}, rows.map((r) => h('tr', {}, r.map((c) => h('td', {}, c)))))));
const tile = (label, value) => h('div', { className: 'card tile' }, h('span', {}, label), h('strong', {}, value));

let requestNo = 0;
async function loadReport() {
  drawControls();
  const mine = ++requestNo;
  reportBody.classList.add('loading');
  try {
    const r = await api('GET', `/api/owner/report?period=${state.period}&date=${state.date}`);
    if (mine !== requestNo) return; // มีการกดเลือกช่วงใหม่แล้ว
    latest = r;
    const { revenue, orders, cups } = r.summary;
    const best = r.items[0];
    const isDay = state.period === 'day';
    reportBody.replaceChildren(
      h('h2', {}, periodLabel()),
      h('div', { className: 'tiles' }, tile('ยอดขาย', baht(revenue)), tile('ออร์เดอร์', orders.toLocaleString('en-US')),
        tile('จำนวนแก้ว', cups.toLocaleString('en-US')), tile('เมนูขายดี', best ? best.name : '–')),
      ...(orders ? [
        h('div', { className: 'card' }, h('h3', {}, `ยอดขาย (บาท) ${{ day: 'ตามชั่วโมง', month: 'ตามวัน', year: 'ตามเดือน' }[state.period]}`),
          h('div', { id: 'chart' }),
          h('details', {}, h('summary', {}, 'ดูเป็นตาราง'), table(['ช่วงเวลา', 'ออร์เดอร์', 'ยอดขาย'],
            r.buckets.filter((b) => b.orders).map((b) => [slotLabel(b.slot), b.orders, baht(b.revenue)])))),
        h('div', { className: 'card' }, h('h3', {}, 'ยอดขายแยกตามเมนู'), table(['เมนู', 'แก้ว', 'ยอดขาย'], r.items.map((i) => [i.name, i.qty, baht(i.revenue)]))),
        isDay && h('div', { className: 'card' }, h('h3', {}, 'รายการขายประจำวัน'),
          table(['เวลา', 'เลขที่', 'โต๊ะ', 'รายการ', 'ยอด'], r.orders.map((o) => [time(o.paidAt), `#${o.no}`, o.table, itemList(o.items), baht(o.total)]))),
      ].filter(Boolean) : [h('p', { className: 'card empty' }, 'ยังไม่มียอดขายในช่วงนี้')]));
    drawChart();
  } catch (err) { fail(err); } finally { if (mine === requestNo) reportBody.classList.remove('loading'); }
}

/* ---------- เมนู ---------- */
function editMenu(m) {
  const dialog = $('edit');
  const input = (label, props) => { const el = h('input', props); return [el, h('label', {}, label, el)]; };
  const [name, nameL] = input('ชื่อเมนู', { value: m?.name ?? '', required: true, maxLength: 60 });
  const [desc, descL] = input('คำอธิบาย', { value: m?.description ?? '', maxLength: 200 });
  const [price, priceL] = input('ราคา (บาท)', { type: 'number', min: 1, max: 100000, step: 1, value: m?.price ?? '', required: true });
  const [image, imageL] = input('ลิงก์รูป (https://…) ไม่ใส่ก็ได้', { type: 'url', value: m?.image ?? '', maxLength: 500 });
  const active = h('input', { type: 'checkbox', checked: m?.active ?? true });
  const save = h('button', { className: 'btn' }, 'บันทึก');
  const form = h('form', {}, h('h2', {}, m ? 'แก้ไขเมนู' : 'เพิ่มเมนู'), nameL, descL, priceL, imageL,
    h('label', { className: 'check' }, active, ' เปิดขาย'),
    h('div', { className: 'row' }, save, h('button', { type: 'button', className: 'ghost dark', onclick: () => dialog.close() }, 'ยกเลิก')));
  form.onsubmit = (e) => {
    e.preventDefault();
    busy(save, async () => {
      const body = { name: name.value, description: desc.value, price: Number(price.value), image: image.value, active: active.checked };
      try { await api(m ? 'PUT' : 'POST', `/api/owner/menu${m ? `/${m.id}` : ''}`, body); } catch (err) {
        if (err.status !== 401) { alert(err.message); return; } // toast ถูกหน้าต่างนี้บัง
        throw err;
      }
      dialog.close();
      await loadMenu();
    });
  };
  dialog.replaceChildren(form);
  dialog.showModal();
}

async function loadMenu() {
  const { menu } = await api('GET', '/api/owner/menu');
  view.menu.replaceChildren(
    h('div', { className: 'row spread' }, h('h1', {}, 'เมนู'), h('button', { className: 'btn', onclick: () => editMenu(null) }, '+ เพิ่มเมนู')),
    h('div', { className: 'card' }, table(['เมนู', 'ราคา', 'สถานะ', ''], menu.map((m) =>
      [m.name, baht(m.price), m.active ? '● เปิดขาย' : '○ ปิดขาย', h('button', { className: 'ghost dark', ariaLabel: `แก้ไข ${m.name}`, onclick: () => editMenu(m) }, 'แก้ไข')]))));
}

/* ---------- QR โต๊ะ ---------- */
async function loadTables() {
  const { tables, shopName, demo } = await api('GET', '/api/owner/tables');
  view.tables.replaceChildren(
    ...(demo ? [h('p', { className: 'alert' }, '⚠ โหมดตัวอย่าง: ยังไม่ได้ใส่หมายเลขพร้อมเพย์ (promptpayId) ในไฟล์ config.json')] : []),
    h('div', { className: 'row spread' }, h('h1', {}, 'QR ประจำโต๊ะ'), h('button', { className: 'btn', onclick: () => print() }, '🖨 พิมพ์ QR ทุกโต๊ะ')),
    h('p', { className: 'hint' }, `QR ชี้ไปที่ ${new URL(tables[0].url).origin} ถ้าที่อยู่นี้เปลี่ยน ต้องพิมพ์ใหม่`),
    h('div', { className: 'qrs' }, tables.map((t) => h('div', { className: 'card center' },
      h('strong', {}, shopName), h('img', { src: t.qr, alt: `QR โต๊ะ ${t.no}` }), h('div', { className: 'big' }, `โต๊ะ ${t.no}`),
      h('a', { href: t.url, target: '_blank' }, 'สแกนเพื่อสั่งกาแฟ')))));
}

/* ---------- บัญชี ---------- */
function accountForm(title, fields, label, submit) {
  const inputs = fields.map(([text, props]) => h('input', { required: true, ...props, ariaLabel: text, placeholder: text }));
  const save = h('button', { className: 'btn' }, label);
  const form = h('form', { className: 'card' }, h('h3', {}, title), inputs, save);
  form.onsubmit = (e) => { e.preventDefault(); busy(save, () => submit(...inputs.map((i) => i.value))); };
  return form;
}
const newPass = { type: 'password', minLength: 8, maxLength: 200, autocomplete: 'new-password' };

async function loadAccounts() {
  const { me, staff } = await api('GET', '/api/owner/staff');
  const remove = (u) => (e) => {
    if (!confirm(`ลบบัญชี ${u.email}? คนนี้จะเข้าระบบไม่ได้ทันที`)) return;
    busy(e.currentTarget, async () => { await api('DELETE', `/api/owner/staff/${u.id}`); await loadAccounts(); });
  };
  view.accounts.replaceChildren(
    h('h1', {}, 'บัญชี'),
    h('div', { className: 'card' }, h('h3', {}, 'คนชงกาแฟ / พนักงาน'), staff.length
      ? table(['อีเมล', ''], staff.map((u) => [u.email, h('button', { className: 'ghost dark', ariaLabel: `ลบ ${u.email}`, onclick: remove(u) }, 'ลบ')]))
      : h('p', { className: 'hint' }, 'ยังไม่มีบัญชีพนักงาน')),
    accountForm('เพิ่มพนักงาน', [['อีเมลพนักงาน', { type: 'email', maxLength: 254, autocomplete: 'off' }], ['รหัสผ่าน (อย่างน้อย 8 ตัว)', newPass]], 'เพิ่มพนักงาน',
      async (email, password) => { await api('POST', '/api/owner/staff', { email, password }); await loadAccounts(); }),
    accountForm(`เปลี่ยนรหัสผ่านของฉัน (${me})`, [['รหัสผ่านเดิม', { type: 'password', maxLength: 200, autocomplete: 'current-password' }], ['รหัสผ่านใหม่ (อย่างน้อย 8 ตัว)', newPass]], 'เปลี่ยนรหัสผ่าน',
      async (current, password) => { await api('POST', '/api/owner/password', { current, password }); await loadAccounts(); alert('เปลี่ยนรหัสผ่านแล้ว'); }));
}

loadAccounts().catch(fail);
loadReport();
loadMenu().catch(fail);
loadTables().catch(fail);
