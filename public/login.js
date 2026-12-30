import { $, api, busy, toast } from './common.js';

// หน้าเดียวสำหรับทุกคน แยกเป็นฝั่งลูกค้ากับฝั่งร้าน
const query = new URLSearchParams(location.search);
const next = query.get('next');
const table = query.get('t'); // มาจากหน้าสั่งซื้อของโต๊ะไหน ให้กลับไปโต๊ะนั้น
const orderUrl = table ? `/order?t=${encodeURIComponent(table)}` : '/order';

const TEXT = { // หัวข้อ, คำอธิบาย, ปุ่ม
  login: ['เข้าสู่ระบบลูกค้า', 'สั่งเครื่องดื่มและดูออร์เดอร์ย้อนหลัง', 'เข้าสู่ระบบ'],
  register: ['สมัครสมาชิกลูกค้า', 'สมัครแล้วสั่งเครื่องดื่มได้ทันที', 'สมัครสมาชิก'],
  shop: ['เข้าสู่ระบบร้าน', 'เจ้าของร้านดูยอดขาย คนชงกาแฟดูคิวออร์เดอร์', 'เข้าสู่ระบบ'],
  setup: ['ตั้งบัญชีเจ้าของร้าน', 'ใช้งานครั้งแรก: ตั้งอีเมลและรหัสผ่าน (อย่างน้อย 8 ตัว)', 'สร้างบัญชี'],
};
let side = ['staff', 'owner'].includes(next) ? 'shop' : 'customer';
let registering = query.get('mode') === 'register';
let setup = { needed: false, allowed: false };
let user = null;

const mode = () => side === 'customer' ? (registering ? 'register' : 'login') : (setup.needed ? 'setup' : 'shop');
const home = (role) => role === 'member' ? (next === 'member' ? '/member' : orderUrl)
  : role === 'owner' && next !== 'staff' ? '/owner' : '/staff';

function render() {
  const isCustomer = side === 'customer';
  const isNew = ['register', 'setup'].includes(mode());
  const here = user && (user.role === 'member') === isCustomer; // ล็อกอินฝั่งนี้อยู่แล้ว
  const blocked = mode() === 'setup' && !setup.allowed;
  $('customer').ariaPressed = String(isCustomer);
  $('shop').ariaPressed = String(!isCustomer);
  [$('title').textContent, $('about').textContent, $('submit').textContent] = TEXT[mode()];
  if (here) {
    $('title').textContent = isCustomer ? 'ลูกค้า' : 'ร้าน';
    $('about').textContent = `เข้าสู่ระบบอยู่: ${user.email}`;
    $('continue').textContent = isCustomer ? 'สั่งเครื่องดื่ม' : user.role === 'owner' ? 'ไปที่แดชบอร์ด' : 'ไปที่คิวออร์เดอร์';
    $('continue').href = home(user.role);
  }
  $('current').hidden = !here;
  $('fields').hidden = here || blocked;
  $('info').hidden = !blocked;
  $('info').textContent = location.protocol === 'https:' ? 'ร้านยังไม่ได้ตั้งบัญชี ให้เพิ่ม SETUP_CODE ใน Environment Variables ของ Vercel แล้ว Redeploy'
    : `ร้านยังไม่ได้ตั้งบัญชี กรุณาเปิด http://localhost:${location.port || 80}/login บนคอมพิวเตอร์ที่รันระบบ`;
  $('password').autocomplete = isNew ? 'new-password' : 'current-password';
  $('password').minLength = isNew ? 8 : 0;
  $('againrow').hidden = !isNew;
  $('again').required = isNew;
  const askCode = mode() === 'setup' && !!setup.needCode;
  $('coderow').hidden = !askCode;
  $('code').required = askCode;
  $('switch').hidden = !isCustomer;
  $('switch').textContent = registering ? 'มีบัญชีแล้ว? เข้าสู่ระบบ' : 'ยังไม่เป็นสมาชิก? สมัครสมาชิก';
  $('guest').hidden = !isCustomer || here;
  $('guest').href = orderUrl;
}

const choose = (s) => () => { side = s; $('form').reset(); render(); };
$('customer').onclick = choose('customer');
$('shop').onclick = choose('shop');
$('switch').onclick = () => { registering = !registering; render(); };
$('logout').onclick = (e) => busy(e.currentTarget, async () => { await api('POST', '/api/logout'); user = null; render(); });
$('form').onsubmit = (e) => {
  e.preventDefault();
  if (!$('againrow').hidden && $('password').value !== $('again').value) return toast('รหัสผ่านสองช่องไม่ตรงกัน');
  const url = { login: '/api/login', shop: '/api/login', register: '/api/register', setup: '/api/setup' }[mode()];
  busy($('submit'), async () => { location.href = home((await api('POST', url, { email: $('email').value, password: $('password').value, ...(mode() === 'setup' ? { code: $('code').value } : {}) })).role); });
};

render();
try {
  const [state, me] = await Promise.all([api('GET', '/api/setup'), api('GET', '/api/me')]);
  setup = state;
  user = me.user;
  if (user && !next && !table) side = user.role === 'member' ? 'customer' : 'shop';
  render();
} catch (err) {
  // ไฟล์หน้าเว็บใหม่ แต่เซิร์ฟเวอร์ที่เปิดค้างอยู่ยังเป็นรุ่นเก่า จึงไม่รู้จักการล็อกอินแบบนี้
  if (err.status === 404) {
    $('info').textContent = 'เซิร์ฟเวอร์ที่เปิดอยู่เป็นรุ่นเก่า จึงยังสมัครหรือเข้าสู่ระบบไม่ได้ ให้กด Ctrl+C ในหน้าต่างที่รันเซิร์ฟเวอร์ แล้วพิมพ์ npm start จากนั้นกด F5 หน้านี้';
    $('info').hidden = false;
    $('fields').hidden = true;
  } else toast(err.message);
}
