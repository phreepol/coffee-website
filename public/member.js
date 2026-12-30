import { $, api, baht, bindLogout, goLogin, h, itemList } from './common.js';

const STATUS = { awaiting_payment: 'รอชำระเงิน', slip_review: 'ร้านกำลังตรวจสลิป', rejected: 'สลิปไม่ผ่าน กรุณาแนบใหม่', queued: 'รอชง', making: 'กำลังชง', ready: 'พร้อมเสิร์ฟ', served: 'เสิร์ฟแล้ว' };
const when = (ms) => new Date(ms).toLocaleString('th-TH', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Bangkok' });

bindLogout();
try {
  const { email, orders } = await api('GET', '/api/member/orders');
  $('main').replaceChildren(h('h1', {}, 'ออร์เดอร์ของฉัน'), h('p', { className: 'hint' }, email),
    ...(orders.length ? orders.map((o) => h('article', { className: 'card' },
      h('div', { className: 'row spread' }, h('strong', {}, `#${o.no} · โต๊ะ ${o.table}`), h('span', { className: 'hint' }, when(o.createdAt))),
      itemList(o.items),
      h('div', { className: 'row spread' }, h('b', {}, baht(o.total)), h('a', { className: 'ghost dark', href: `/status?o=${o.id}` }, STATUS[o.status]))))
      : [h('p', { className: 'empty' }, 'ยังไม่มีออร์เดอร์ กด "สั่งเครื่องดื่ม" เพื่อเริ่มสั่ง')]));
} catch (err) {
  if ([401, 403].includes(err.status)) goLogin();
  else $('main').replaceChildren(h('p', { className: 'empty' }, err.message));
}
