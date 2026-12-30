// ดึงเมนูล่าสุดมาแสดงในหน้าแรก ให้ราคาตรงกับระบบสั่งซื้อเสมอ
import { api, baht, h } from './common.js';

try {
  const { menu } = await api('GET', '/api/menu');
  if (menu.length) {
    document.querySelector('.menu-container').replaceChildren(...menu.map((m) => h('div', { className: 'menu-card' },
      m.image && h('img', { src: m.image, alt: m.name }), h('h3', {}, m.name), h('p', {}, m.description), h('span', {}, baht(m.price)))));
  }
} catch { /* ติดต่อระบบไม่ได้ ใช้เมนูที่เขียนไว้ใน HTML */ }
