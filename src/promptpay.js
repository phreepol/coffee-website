// สร้างข้อความสำหรับ QR พร้อมเพย์แบบระบุยอดเงิน (มาตรฐาน EMVCo)
const field = (id, value) => id + String(value.length).padStart(2, '0') + value;

function crc16(text) {
  let crc = 0xffff;
  for (const ch of text) {
    crc ^= ch.charCodeAt(0) << 8;
    for (let i = 0; i < 8; i++) crc = (crc & 0x8000 ? (crc << 1) ^ 0x1021 : crc << 1) & 0xffff;
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

// id = เบอร์มือถือ 10 หลัก, เลขบัตรประชาชน/ผู้เสียภาษี 13 หลัก หรือ e-Wallet 15 หลัก
export function promptpayPayload(id, amount) {
  const digits = id.replace(/\D/g, '');
  let account;
  if (/^0\d{9}$/.test(digits)) account = field('01', '0066' + digits.slice(1));
  else if (digits.length === 13) account = field('02', digits);
  else if (digits.length === 15) account = field('03', digits);
  else throw new Error('หมายเลขพร้อมเพย์ต้องเป็นเบอร์มือถือ 10 หลัก เลขประจำตัว 13 หลัก หรือ e-Wallet 15 หลัก');
  const body = field('00', '01') + field('01', '12') +
    field('29', field('00', 'A000000677010111') + account) +
    field('58', 'TH') + field('53', '764') + field('54', amount.toFixed(2)) + '6304';
  return body + crc16(body);
}
