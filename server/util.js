'use strict';

class HttpError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const fail = (status, message, code) => { throw new HttpError(status, message, code); };

// Türkçe büyük/küçük harf ve aksan farklarını yok sayan arama metni: "İnsan" ≈ "insan", "Şeker" ≈ "seker".
function searchKey(...parts) {
  return parts
    .filter(Boolean)
    .join(' ')
    .toLocaleLowerCase('tr')
    .replace(/ı/g, 'i')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanText(value, max) {
  if (value === undefined || value === null) return '';
  return String(value).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, max);
}

function optionalText(value, max) {
  const text = cleanText(value, max);
  return text || null;
}

// "2026-12-05" → yerel saatle o günün 23:59:59'u (ms). Geçersizse null.
function endOfDayFromDateString(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || ''));
  if (!m) return null;
  const date = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 23, 59, 59, 0);
  if (date.getFullYear() !== Number(m[1]) || date.getMonth() !== Number(m[2]) - 1 || date.getDate() !== Number(m[3])) return null;
  return date.getTime();
}

function endOfDayAfterDays(days, from = Date.now()) {
  const d = new Date(from);
  d.setDate(d.getDate() + days);
  d.setHours(23, 59, 59, 0);
  return d.getTime();
}

function startOfToday(now = Date.now()) {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

// Öğrenci gizliliği için yorumlarda "Ada Demir" yerine "Ada D." gösterilir.
function shortName(fullName) {
  const parts = String(fullName || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length < 2) return parts[0] || 'Öğrenci';
  const last = parts.pop();
  return `${parts.join(' ')} ${last.charAt(0).toLocaleUpperCase('tr')}.`;
}

// Basit CSV ayrıştırıcı: virgül veya noktalı virgül (Türkçe Excel), tırnaklı alanlar ve "" kaçışı.
function parseCsv(text) {
  const source = String(text || '').replace(/^﻿/, '');
  const firstLine = source.split(/\r?\n/, 1)[0] || '';
  const delimiter = (firstLine.match(/;/g) || []).length > (firstLine.match(/,/g) || []).length ? ';' : ',';
  const rows = [];
  let row = [], field = '', inQuotes = false;
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (inQuotes) {
      if (ch === '"') {
        if (source[i + 1] === '"') { field += '"'; i++; } else inQuotes = false;
      } else field += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === delimiter) { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && source[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += ch;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows.map(r => r.map(c => c.trim())).filter(r => r.some(c => c !== ''));
}

module.exports = {
  HttpError, fail, searchKey, cleanText, optionalText,
  endOfDayFromDateString, endOfDayAfterDays, startOfToday, shortName, parseCsv,
};
