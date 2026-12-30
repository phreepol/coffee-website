// ฟังก์ชันที่ทุกหน้าใช้ร่วมกัน
export const $ = (id) => document.getElementById(id);
export const baht = (n) => '฿' + n.toLocaleString('en-US');
export const time = (ms) => new Date(ms).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Bangkok' });

// สร้างองค์ประกอบ HTML; ข้อความจากผู้ใช้ถูกใส่เป็น text เสมอ จึงแทรกสคริปต์ไม่ได้
export function h(tag, props = {}, ...children) {
  const el = Object.assign(document.createElement(tag), props);
  el.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

export async function api(method, url, body) {
  const isFile = body instanceof Blob;
  let res;
  try {
    res = await fetch(url, {
      method,
      headers: { 'X-Coffee': '1', ...(body && !isFile ? { 'Content-Type': 'application/json' } : {}) },
      body: body && !isFile ? JSON.stringify(body) : body,
    });
  } catch {
    throw Object.assign(new Error('เชื่อมต่อร้านไม่ได้ กรุณาตรวจสอบ Wi-Fi แล้วลองใหม่'), { status: 0 });
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error ?? 'เกิดข้อผิดพลาด กรุณาลองใหม่'), { status: res.status });
  return data;
}

let toastTimer;
export function toast(message) {
  const el = $('toast');
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 5000);
}

// ปิดปุ่มระหว่างทำงาน กันกดซ้ำ และแสดงข้อผิดพลาด
export async function busy(button, fn) {
  button.disabled = true;
  try { await fn(); } catch (err) {
    if (err.status === 401 && location.pathname !== '/login') goLogin();
    else toast(err.message);
  } finally { button.disabled = false; }
}

export const goLogin = () => { location.href = '/login?next=' + (location.pathname === '/owner' ? 'owner' : 'staff'); };

export function bindLogout() {
  $('logout').onclick = (e) => busy(e.currentTarget, async () => { await api('POST', '/api/logout'); goLogin(); });
}

export const itemList = (items) => h('ul', { className: 'items' }, items.map((i) =>
  h('li', {}, h('b', {}, `${i.qty}× `), i.name, i.note && h('span', { className: 'note' }, `📝 ${i.note}`))));
