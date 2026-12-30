// ดึงเมนูล่าสุดมาแสดงในหน้าแรก ให้ราคาตรงกับระบบสั่งซื้อเสมอ
import { api, baht, h } from './common.js';

// ลิงก์ใน HTML ชี้ไป localhost เผื่อเปิดไฟล์ผ่าน Live Server; เมื่อเปิดจากระบบร้านให้ใช้ที่อยู่เดียวกัน (มือถือจึงกดได้)
for (const a of document.querySelectorAll('.order-link, .system-link')) {
  const { pathname, search } = new URL(a.href);
  a.href = pathname + search;
}

try {
  const { menu } = await api('GET', '/api/menu');
  if (menu.length) {
    document.querySelector('.menu-container').replaceChildren(...menu.map((m) => h('div', { className: 'menu-card' },
      m.image && h('img', { src: m.image, alt: m.name }), h('h3', {}, m.name), h('p', {}, m.description), h('span', {}, baht(m.price)))));
  }
} catch { /* ติดต่อระบบไม่ได้ ใช้เมนูที่เขียนไว้ใน HTML */ }
