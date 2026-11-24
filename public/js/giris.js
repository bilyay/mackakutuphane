'use strict';
(function () {
  const loginForm = document.getElementById('loginForm');
  const changeForm = document.getElementById('changeForm');
  const params = new URLSearchParams(location.search);

  // Yalnızca kendi sayfalarımıza yönlendir (açık yönlendirme olmasın).
  function destination(user) {
    if (user.role === 'staff' || user.role === 'admin') return 'personel.html';
    const next = params.get('next');
    return next && /^[a-z]+\.html$/.test(next) && next !== 'giris.html' && next !== 'personel.html' ? next : 'index.html';
  }

  function setStatus(el, message) { el.textContent = message || ''; }

  function showChange(user) {
    loginForm.hidden = true;
    changeForm.hidden = false;
    changeForm.dataset.dest = destination(user);
    document.getElementById('currentPassword').focus();
  }

  async function init() {
    try {
      const { user } = await api.get('auth/me', { redirectOnAuth: false });
      if (user.mustChangePassword) showChange(user);
      else location.replace(destination(user));
    } catch {
      document.getElementById('username').focus();
    }
  }

  loginForm.addEventListener('submit', async e => {
    e.preventDefault();
    const status = document.getElementById('loginStatus');
    const username = document.getElementById('username').value.trim();
    const password = document.getElementById('password').value;
    if (!username || !password) { setStatus(status, 'Kullanıcı adı ve şifre gerekli.'); return; }
    const button = loginForm.querySelector('button[type=submit]');
    button.disabled = true;
    setStatus(status, '');
    try {
      const { user } = await api.post('auth/login', { username, password }, { redirectOnAuth: false });
      if (user.mustChangePassword) {
        document.getElementById('currentPassword').value = password;
        showChange(user);
        document.getElementById('newPassword').focus();
      } else {
        location.replace(destination(user));
      }
    } catch (err) {
      setStatus(status, err.message);
      document.getElementById('password').select();
    } finally {
      button.disabled = false;
    }
  });

  changeForm.addEventListener('submit', async e => {
    e.preventDefault();
    const status = document.getElementById('changeStatus');
    const currentPassword = document.getElementById('currentPassword').value;
    const newPassword = document.getElementById('newPassword').value;
    if (newPassword.length < 8) { setStatus(status, 'Yeni şifre en az 8 karakter olmalı.'); return; }
    if (newPassword !== document.getElementById('confirmPassword').value) { setStatus(status, 'Yeni şifreler eşleşmiyor.'); return; }
    try {
      await api.post('auth/password', { currentPassword, newPassword }, { redirectOnAuth: false });
      location.replace(changeForm.dataset.dest || 'index.html');
    } catch (err) {
      setStatus(status, err.message);
    }
  });

  document.getElementById('changeLogout').addEventListener('click', logout);
  init();
})();
