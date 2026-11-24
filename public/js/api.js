'use strict';
// Sunucu ile konuşan ortak yardımcılar. Yollar görelidir; uygulama bir alt klasörde (ör. /kutuphane/) yayınlansa da çalışır.

class ApiError extends Error {
  constructor(message, status, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function goToLogin(reason) {
  const here = location.pathname.split('/').pop() || 'index.html';
  const params = new URLSearchParams({ next: here });
  if (reason) params.set('neden', reason);
  location.href = `giris.html?${params}`;
}

async function api(path, { method = 'GET', body, redirectOnAuth = true } = {}) {
  let res;
  try {
    res = await fetch(`api/${path.replace(/^\//, '')}`, {
      method,
      credentials: 'same-origin',
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError('Sunucuya ulaşılamadı. Bağlantınızı kontrol edin.', 0);
  }
  const data = await res.json().catch(() => null);
  if (redirectOnAuth && res.status === 401 && data?.code === 'AUTH_REQUIRED') { goToLogin(); throw new ApiError(data.error, 401, data.code); }
  if (redirectOnAuth && res.status === 403 && data?.code === 'PASSWORD_CHANGE_REQUIRED') { goToLogin('sifre'); throw new ApiError(data.error, 403, data.code); }
  if (!res.ok) throw new ApiError(data?.error || 'Beklenmeyen bir hata oluştu.', res.status, data?.code);
  return data;
}

api.get = (path, opts) => api(path, { ...opts, method: 'GET' });
api.post = (path, body = {}, opts) => api(path, { ...opts, method: 'POST', body });
api.put = (path, body = {}, opts) => api(path, { ...opts, method: 'PUT', body });
api.del = (path, opts) => api(path, { ...opts, method: 'DELETE' });

async function logout() {
  try { await api.post('auth/logout', {}, { redirectOnAuth: false }); } catch { /* yine de giriş sayfasına dön */ }
  location.href = 'giris.html';
}

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

const dateFmt = new Intl.DateTimeFormat('tr-TR', { day: 'numeric', month: 'long', year: 'numeric' });
const dateTimeFmt = new Intl.DateTimeFormat('tr-TR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const formatDate = value => (value ? dateFmt.format(new Date(value)) : '');
const formatDateTime = value => (value ? dateTimeFmt.format(new Date(value)) : '');

function remainingText(until) {
  const ms = until - Date.now();
  if (ms <= 0) return 'Süre doldu';
  const hours = Math.floor(ms / 3600000);
  const minutes = Math.floor((ms % 3600000) / 60000);
  return `${hours} sa ${String(minutes).padStart(2, '0')} dk kaldı`;
}

// <input type="date"> için yerel tarih: "2026-12-05".
function toDateInput(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// Sunucudaki aramayla aynı kural: "Şeker" ≈ "seker", "İnsan" ≈ "insan".
function searchKey(text) {
  return String(text || '').toLocaleLowerCase('tr').replace(/ı/g, 'i').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim();
}

function initials(name) {
  return String(name || '?').trim().split(/\s+/).map(p => p.charAt(0)).slice(0, 2).join('').toLocaleUpperCase('tr');
}

let toastTimer;
function notify(message, isError = false) {
  const toast = document.getElementById('toast');
  if (!toast) return;
  toast.textContent = message;
  toast.classList.toggle('error', isError);
  toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('show'), isError ? 4200 : 2600);
}
