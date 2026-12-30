import { $, api, baht, busy, h, itemList } from './common.js';

const query = new URLSearchParams(location.search);
const id = query.get('o') || '-';
const token = query.get('t');
const STEPS = [['slip_review', 'ร้านกำลังตรวจสลิป'], ['queued', 'รอชง'], ['making', 'กำลังชง'], ['ready', 'พร้อมเสิร์ฟ'], ['served', 'เสิร์ฟแล้ว']];
let shown = '';

// ย่อรูปก่อนส่ง เพราะรูปจากมือถือมักเกิน 5 MB
async function shrink(file) {
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, 1800 / Math.max(bitmap.width, bitmap.height));
    const canvas = h('canvas', { width: Math.round(bitmap.width * scale), height: Math.round(bitmap.height * scale) });
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return await new Promise((ok) => canvas.toBlob((b) => ok(b ?? file), 'image/jpeg', 0.88));
  } catch { return file; } // เบราว์เซอร์อ่านรูปไม่ได้ ให้เซิร์ฟเวอร์ตรวจเอง
}

function payment(o) {
  const input = h('input', { type: 'file', accept: 'image/jpeg,image/png,image/webp', id: 'slipfile' });
  const preview = h('img', { className: 'preview', alt: 'สลิปที่เลือก', hidden: true });
  const send = h('button', { className: 'btn wide', disabled: true }, 'ส่งสลิป');
  input.onchange = () => {
    const file = input.files[0];
    send.disabled = !file;
    preview.hidden = !file;
    if (file) preview.src = URL.createObjectURL(file);
  };
  send.onclick = () => busy(send, async () => {
    await api('PUT', `/api/orders/${encodeURIComponent(id)}/slip`, await shrink(input.files[0]));
    await refresh();
  });
  return [
    o.status === 'rejected' && h('p', { className: 'alert' }, `⚠ สลิปไม่ผ่าน: ${o.rejectReason} กรุณาแนบสลิปใหม่ หรือติดต่อพนักงาน`),
    h('section', { className: 'card center' },
      h('h2', {}, '1. โอนเงิน'),
      h('p', { className: 'total' }, baht(o.total)),
      o.demo
        ? h('p', { className: 'alert' }, 'โหมดตัวอย่าง: ร้านยังไม่ได้ตั้งค่าพร้อมเพย์ ยังไม่ต้องโอนเงินจริง')
        : [h('img', { className: 'qr', src: o.payQr, alt: `QR พร้อมเพย์ ยอด ${o.total} บาท` }),
          h('p', {}, `พร้อมเพย์ ${o.payTo.id}`, o.payTo.name && h('br'), o.payTo.name),
          h('a', { className: 'ghost dark', href: o.payQr, download: `coffee-${o.no}.png` }, '⬇ บันทึก QR ไปสแกนในแอปธนาคาร')]),
    h('section', { className: 'card center' },
      h('h2', {}, '2. แนบสลิป'),
      h('label', { className: 'ghost dark', htmlFor: 'slipfile' }, '📎 เลือกรูปสลิป'), input, preview, send),
  ];
}

function progress(o) {
  const at = STEPS.findIndex(([s]) => s === o.status);
  return [h('section', { className: 'card' },
    h('ol', { className: 'steps' }, STEPS.map(([, label], i) => {
      const li = h('li', { className: i < at || o.status === 'served' ? 'done' : i === at ? 'now' : '' }, label);
      if (i === at) li.setAttribute('aria-current', 'step');
      return li;
    })))];
}

async function refresh() {
  const o = await api('GET', `/api/orders/${encodeURIComponent(id)}`);
  const key = o.status + o.rejectReason;
  if (key === shown) return o; // สถานะเดิม ไม่วาดใหม่ ไฟล์ที่เลือกไว้จึงไม่หาย
  shown = key;
  $('shop').textContent = `☕ ${o.shopName}`;
  $('table').textContent = `โต๊ะ ${o.table}`;
  const unpaid = ['awaiting_payment', 'rejected'].includes(o.status);
  $('main').replaceChildren(...[
    h('h1', {}, `ออร์เดอร์ #${o.no}`),
    ...(unpaid ? payment(o) : progress(o)),
    h('section', { className: 'card' }, h('h2', {}, 'รายการ'), itemList(o.items), h('p', { className: 'sum' }, 'รวม ', h('b', {}, baht(o.total)))),
    token && h('a', { className: 'ghost dark', href: `/order?t=${encodeURIComponent(token)}` }, unpaid ? '← กลับไปเลือกเมนูใหม่' : '+ สั่งเพิ่ม'),
  ].filter(Boolean));
  return o;
}

async function loop() {
  try {
    if ((await refresh()).status === 'served') return;
  } catch (err) {
    if (err.status === 404) return $('main').replaceChildren(h('p', { className: 'empty' }, err.message));
    if (!shown) $('main').replaceChildren(h('p', { className: 'empty' }, err.message));
  }
  setTimeout(loop, 3000);
}
loop();
