import { $, api, busy } from './common.js';

$('form').onsubmit = (e) => {
  e.preventDefault();
  busy(e.submitter ?? $('form').querySelector('button'), async () => {
    const { role } = await api('POST', '/api/login', { password: $('password').value });
    const wantsStaff = new URLSearchParams(location.search).get('next') === 'staff';
    location.href = role === 'owner' && !wantsStaff ? '/owner' : '/staff';
  });
};
