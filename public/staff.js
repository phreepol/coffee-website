import { $, api, baht, bindLogout, busy, goLogin, h, itemList, time } from './common.js';

const COLUMNS = [
  ['slip_review', 'รอตรวจสลิป'],
  ['queued', 'รอชง', 'start', 'เริ่มชง'],
  ['making', 'กำลังชง', 'ready', 'ชงเสร็จแล้ว'],
  ['ready', 'พร้อมเสิร์ฟ', 'serve', 'เสิร์ฟแล้ว'],
];
let audio = null, known = null, drawn = '';

bindLogout();

// เบราว์เซอร์ให้เล่นเสียงได้หลังผู้ใช้กดปุ่มก่อนเท่านั้น
$('sound').onclick = async () => {
  audio ??= new AudioContext();
  await audio.resume();
  $('sound').textContent = '🔔 เสียงเตือนเปิดอยู่';
  beep();
};
function beep() {
  if (!audio) return;
  [0, 0.22].forEach((at) => {
    const osc = audio.createOscillator(), gain = audio.createGain();
    osc.frequency.value = 880;
    gain.gain.setValueAtTime(0.25, audio.currentTime + at);
    gain.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + at + 0.2);
    osc.connect(gain).connect(audio.destination);
    osc.start(audio.currentTime + at);
    osc.stop(audio.currentTime + at + 0.2);
  });
}

async function act(no, action, body = {}) {
  try { await api('POST', `/api/staff/orders/${no}/${action}`, body); } finally { await refresh(); }
}

function openSlip(o) {
  const dialog = $('slip');
  const reason = h('input', { placeholder: 'เหตุผลที่ปฏิเสธ เช่น ยอดไม่ตรง', maxLength: 200, ariaLabel: 'เหตุผลที่ปฏิเสธ' });
  const confirm = h('button', { className: 'btn' }, '✓ เงินเข้าแล้ว ส่งไปชง');
  const reject = h('button', { className: 'btn danger' }, '✕ ปฏิเสธ');
  const close = h('button', { className: 'ghost dark' }, 'ปิด');
  const done = (button, action, body) => busy(button, async () => {
    try { await act(o.no, action, body?.()); } finally { dialog.close(); }
  });
  confirm.onclick = () => done(confirm, 'confirm');
  reject.onclick = () => done(reject, 'reject', () => ({ reason: reason.value }));
  close.onclick = () => dialog.close();
  dialog.replaceChildren(
    h('h2', {}, `#${o.no} · โต๊ะ ${o.table} · ${baht(o.total)}`),
    h('p', {}, 'เทียบยอดและเวลากับแอปธนาคารของร้านก่อนยืนยัน'),
    h('img', { src: `/api/staff/orders/${o.no}/slip`, alt: 'สลิปโอนเงิน' }),
    h('div', { className: 'row' }, confirm, close),
    h('div', { className: 'row' }, reason, reject));
  dialog.showModal();
}

function ticket(o, [, , action, label]) {
  const button = h('button', { className: 'btn wide' }, action ? label : 'ดูสลิป');
  button.onclick = () => action ? busy(button, () => act(o.no, action)) : openSlip(o);
  return h('article', { className: 'card' },
    h('div', { className: 'row spread' }, h('strong', { className: 'big' }, `โต๊ะ ${o.table}`), h('span', {}, `#${o.no} · ${time(o.createdAt)}`)),
    itemList(o.items), !action && h('p', { className: 'sum' }, h('b', {}, baht(o.total))), button);
}

async function refresh() {
  const { role, orders } = await api('GET', '/api/staff/orders');
  $('ownerlink').hidden = role !== 'owner';
  const waiting = orders.filter((o) => o.status === 'slip_review').map((o) => o.no);
  if (known && waiting.some((no) => !known.has(no))) beep();
  known = new Set(waiting);
  document.title = waiting.length ? `(${waiting.length}) คิวออร์เดอร์` : 'คิวออร์เดอร์ | Coffee House';
  const key = JSON.stringify(orders);
  if (key === drawn) return;
  drawn = key;
  $('board').replaceChildren(...COLUMNS.map((col) => {
    const list = orders.filter((o) => o.status === col[0]);
    return h('section', {}, h('h2', {}, `${col[1]} `, h('span', { className: 'pill' }, String(list.length))),
      list.length ? list.map((o) => ticket(o, col)) : h('p', { className: 'empty' }, 'ไม่มีออร์เดอร์'));
  }));
}

async function loop() {
  try {
    await refresh();
    $('offline').hidden = true;
  } catch (err) {
    if ([401, 403].includes(err.status)) return goLogin();
    $('offline').hidden = false;
  }
  setTimeout(loop, 3000);
}
loop();
