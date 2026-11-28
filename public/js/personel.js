'use strict';
// Personel paneli: özet, ödünç masası (teslim/iade), ödünçtekiler, katalog ve kopyalar, üyeler (öğrenci ve okul personeli), yorum denetimi, işlem geçmişi, ayarlar.
(function () {
  const $ = id => document.getElementById(id);
  const SECTIONS = {
    ozet: 'Özet', masa: 'Ödünç masası', oduncler: 'Ödünçtekiler', kitaplar: 'Kitaplar', etkinlikler: 'Etkinlikler',
    ogrenciler: 'Üyeler', raporlar: 'Raporlar', yorumlar: 'Yorumlar', gecmis: 'İşlem geçmişi', ayarlar: 'Ayarlar',
  };
  const COPY_STATUS = { available: 'Rafta', reserved: 'Ayrıldı', loaned: 'Ödünçte', damaged: 'Hasarlı', lost: 'Kayıp', archived: 'Arşivde' };
  const ROLE_LABELS = { student: 'Öğrenci', teacher: 'Okul personeli', staff: 'Kütüphane görevlisi', admin: 'Yönetici' };
  const CONDITION = { ok: 'Sağlam', damaged: 'Hasarlı', lost: 'Kayıp' };
  const ACTIONS = {
    'auth.login': 'Giriş yaptı', 'auth.password_changed': 'Şifresini değiştirdi',
    'reservation.created': 'Ödünç isteği oluşturdu', 'reservation.cancelled': 'İsteğini iptal etti',
    'reservation.staff_cancelled': 'İsteği iptal etti', 'reservation.expired': 'İsteğin süresi doldu',
    'loan.checked_out': 'Kitap teslim edildi', 'loan.returned': 'İade alındı', 'loan.due_changed': 'Son teslim tarihi değişti',
    'book.created': 'Kitap eklendi', 'book.updated': 'Kitap güncellendi', 'book.archived': 'Kitap arşivlendi', 'book.restored': 'Kitap arşivden çıkarıldı', 'book.imported': 'CSV ile kitap yüklendi',
    'event.created': 'Etkinlik eklendi', 'event.updated': 'Etkinlik güncellendi', 'event.cancelled': 'Etkinlik iptal edildi',
    'event.restored': 'Etkinlik yeniden planlandı', 'event.deleted': 'Etkinlik silindi',
    'copy.added': 'Kopya eklendi', 'copy.updated': 'Kopya durumu değişti',
    'user.created': 'Hesap oluşturuldu', 'user.updated': 'Hesap güncellendi', 'user.password_reset': 'Şifre sıfırlandı',
    'user.password_reset_cli': 'Şifre sıfırlandı (sunucu)', 'user.imported': 'CSV ile öğrenci yüklendi', 'user.bootstrap_admin': 'İlk yönetici oluşturuldu',
    'review.created': 'Yorum yazdı', 'review.hidden': 'Yorum gizlendi', 'review.shown': 'Yorum yeniden gösterildi',
    'settings.updated': 'Ayarlar değişti', 'backup.created': 'Yedek alındı', 'demo.loaded': 'Örnek veri yüklendi',
  };

  const state = { me: null, settings: null, section: null, loanFilter: 'open', memberRole: 'student', eventScope: 'upcoming', events: [], eventCategories: {}, bookOffset: 0, auditOffset: 0 };

  const isAdmin = () => state.me?.role === 'admin';
  const studentLabel = r => `<span class="cell-main">${esc(r.fullName)}</span><span class="cell-sub">${esc(r.username)}${r.grade ? ` · ${esc(classText(r.grade, r.section))}` : ''}</span>`;
  const bookLabel = r => `<span class="cell-main">${esc(r.title)}</span><span class="cell-sub">${esc(r.author || '')}</span>`;
  const emptyRow = (cols, text) => `<tr><td colspan="${cols}" class="table-empty">${text}</td></tr>`;
  const defaultDue = () => toDateInput(Date.now() + (state.settings?.loanDays || 15) * 86400000);
  const debounce = (fn, ms = 250) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

  async function run(fn, button) {
    if (button) button.disabled = true;
    try { return await fn(); } catch (err) { notify(err.message, true); return undefined; } finally { if (button) button.disabled = false; }
  }

  // ---------- Diyalog ----------
  const dialog = $('panelDialog');
  function openDialog(html, onReady) {
    $('dialogBody').innerHTML = html;
    if (!dialog.open) dialog.showModal();
    if (onReady) onReady($('dialogBody'));
  }
  const closeDialog = () => dialog.close();
  dialog.addEventListener('click', e => { if (e.target === dialog || e.target.closest('[data-close]')) closeDialog(); });

  // ---------- Gezinme ----------
  function showSection(name) {
    if (!SECTIONS[name]) name = 'ozet';
    state.section = name;
    document.querySelectorAll('.panel-section').forEach(s => { s.hidden = s.id !== `section-${name}`; });
    document.querySelectorAll('.staff-nav .nav-item').forEach(a => a.classList.toggle('active', a.dataset.section === name));
    $('crumb').textContent = SECTIONS[name];
    LOADERS[name]?.();
  }
  window.addEventListener('hashchange', () => showSection(location.hash.slice(1)));

  // Dar ekranlarda kenar menüsü soldan açılan çekmece olur.
  const menuToggle = $('menuToggle');
  const sidebarBackdrop = $('sidebarBackdrop');
  function setMenu(open) {
    document.body.classList.toggle('menu-open', open);
    sidebarBackdrop.hidden = !open;
    menuToggle.setAttribute('aria-expanded', String(open));
    menuToggle.setAttribute('aria-label', open ? 'Menüyü kapat' : 'Menüyü aç');
  }
  menuToggle.addEventListener('click', () => setMenu(!document.body.classList.contains('menu-open')));
  sidebarBackdrop.addEventListener('click', () => setMenu(false));
  $('staffSidebar').addEventListener('click', e => {
    const proxy = e.target.closest('[data-proxy]');
    if (proxy) $(proxy.dataset.proxy).click();
    if (proxy || e.target.closest('a')) setMenu(false);
  });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && document.body.classList.contains('menu-open')) setMenu(false); });
  window.matchMedia('(min-width:621px)').addEventListener('change', e => { if (e.matches) setMenu(false); });

  // ---------- Özet ----------
  async function loadSummary() {
    const s = await run(() => api.get('staff/summary'));
    if (!s) return;
    state.settings = s.settings;
    $('navAwaiting').textContent = s.awaiting;
    $('navOverdue').textContent = s.overdue;
    $('navOverdue').hidden = !s.overdue;
    $('todayText').textContent = new Intl.DateTimeFormat('tr-TR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(new Date());
    $('statGrid').innerHTML = [
      ['Teslim bekleyen istek', s.awaiting, s.awaiting ? 'accent' : '', 'masa'],
      ['Ödünçteki kitap', s.openLoans, '', 'oduncler'],
      ['Geciken', s.overdue, s.overdue ? 'warn' : '', 'oduncler'],
      ['Bugün iade alınan', s.returnedToday, '', null],
      ['Raftaki kopya', `${s.available} / ${s.copies}`, '', null],
      ['Katalogdaki kitap', s.books, '', 'kitaplar'],
      ['Aktif öğrenci', s.students, '', 'ogrenciler'],
      ['Okul personeli', s.teachers ?? 0, '', 'ogrenciler'],
    ].map(([label, value, cls, link]) => `<div class="stat ${cls}"><small>${label}</small><b>${value}</b>${link ? `<a class="btn btn-ghost btn-small" href="#${link}">Aç</a>` : ''}</div>`).join('');

    const [req, overdue] = await Promise.all([run(() => api.get('staff/requests')), run(() => api.get('staff/loans?filter=overdue'))]);
    $('summaryRequests').innerHTML = req?.items.length
      ? `<div class="table-wrap"><table class="data-table"><tbody>${req.items.slice(0, 6).map(r => `<tr><td>${studentLabel(r)}</td><td>${bookLabel(r)}</td><td class="num">${remainingText(r.expiresAt)}</td></tr>`).join('')}</tbody></table></div>`
      : '<p class="table-empty">Bekleyen istek yok.</p>';
    $('summaryOverdue').innerHTML = overdue?.items.length
      ? `<div class="table-wrap"><table class="data-table"><tbody>${overdue.items.slice(0, 6).map(r => `<tr><td>${studentLabel(r)}</td><td>${bookLabel(r)}</td><td class="num late">${formatDate(r.dueAt)}</td></tr>`).join('')}</tbody></table></div>`
      : '<p class="table-empty">Geciken kitap yok.</p>';
  }

  // ---------- Ödünç masası ----------
  async function loadDesk() {
    if (!state.settings) state.settings = await run(() => api.get('staff/settings'));
    if (!$('checkoutDue').value) $('checkoutDue').value = defaultDue();
    const data = await run(() => api.get('staff/requests'));
    if (!data) return;
    const typedDue = new Map([...$('requestRows').querySelectorAll('tr[data-id]')].map(tr => [tr.dataset.id, tr.querySelector('.req-due')?.value]));
    $('navAwaiting').textContent = data.items.length;
    $('requestRows').innerHTML = data.items.length ? data.items.map(r => `
      <tr data-id="${r.id}">
        <td>${studentLabel(r)}</td>
        <td>${bookLabel(r)}</td>
        <td><span class="cell-main">${esc(r.barcode)}</span><span class="cell-sub">${r.shelf ? `Raf: ${esc(r.shelf)}` : ''}</span></td>
        <td><span class="pill ${r.expiresAt - Date.now() < 6 * 3600000 ? 'warn' : 'amber'}">${remainingText(r.expiresAt)}</span></td>
        <td><input type="date" class="req-due" value="${defaultDue()}" min="${toDateInput(Date.now())}" aria-label="Son teslim tarihi" /></td>
        <td><div class="actions"><button class="btn btn-primary btn-small" data-req-action="checkout">Teslim et</button><button class="btn btn-danger btn-small" data-req-action="cancel">İptal</button></div></td>
      </tr>`).join('') : emptyRow(6, 'Teslim bekleyen istek yok.');
    for (const tr of $('requestRows').querySelectorAll('tr[data-id]')) {
      const due = typedDue.get(tr.dataset.id);
      if (due) tr.querySelector('.req-due').value = due;
    }
  }

  $('requestRows').addEventListener('click', e => {
    const btn = e.target.closest('[data-req-action]');
    if (!btn) return;
    const row = btn.closest('tr');
    const id = row.dataset.id;
    if (btn.dataset.reqAction === 'checkout') {
      run(async () => {
        await api.post(`staff/requests/${id}/checkout`, { dueDate: row.querySelector('.req-due').value });
        notify('Teslim kaydedildi. Kitap öğrencinin Çantam bölümünde.');
        loadDesk();
      }, btn);
    } else {
      openDialog(`<h2>İsteği iptal et</h2><p class="dialog-sub">Kopya yeniden rafta görünür. Öğrenci iptal nedenini bildirimlerinde görür.</p>
        <form id="cancelForm"><label class="field">Neden (isteğe bağlı)<input id="cancelReason" maxlength="200" placeholder="Örn. kitap rafta bulunamadı" /></label>
        <div class="dialog-footer"><button type="button" class="btn btn-ghost" data-close>Vazgeç</button><button class="btn btn-danger" type="submit">İsteği iptal et</button></div></form>`, body => {
        body.querySelector('#cancelForm').addEventListener('submit', ev => {
          ev.preventDefault();
          run(async () => {
            await api.post(`staff/requests/${id}/cancel`, { reason: $('cancelReason').value });
            closeDialog();
            notify('İstek iptal edildi.');
            loadDesk();
          }, ev.submitter);
        });
      });
    }
  });
  $('refreshRequests').addEventListener('click', loadDesk);

  // İade: barkod okutulunca kimde olduğu gösterilir.
  const lookupReturn = debounce(async () => {
    const code = $('returnBarcode').value.trim();
    const box = $('returnLookup');
    if (!code) { box.textContent = ''; return; }
    try {
      const { copy, loan, reservation } = await api.get(`staff/lookup/copy/${encodeURIComponent(code)}`);
      box.classList.remove('is-error');
      box.innerHTML = `<b>${esc(copy.title)}</b> — ${esc(copy.author)}<br>${loan
        ? `Ödünç alan: <b>${esc(loan.fullName)}</b> (${esc(loan.username)}) · son teslim <span class="${loan.dueAt < Date.now() ? 'late' : ''}">${formatDate(loan.dueAt)}</span>`
        : reservation ? `Ödünçte değil; <b>${esc(reservation.fullName)}</b> için ayrılmış.` : `Ödünçte değil (durum: ${COPY_STATUS[copy.status] || copy.status}).`}`;
    } catch (err) { box.classList.add('is-error'); box.textContent = err.message; }
  }, 300);
  $('returnBarcode').addEventListener('input', lookupReturn);
  $('returnForm').addEventListener('submit', e => {
    e.preventDefault();
    run(async () => {
      const res = await api.post('staff/returns', { barcode: $('returnBarcode').value.trim(), condition: $('returnCondition').value });
      notify(res.late ? 'İade alındı (gecikmeli teslim).' : 'İade alındı.');
      $('returnBarcode').value = '';
      $('returnCondition').value = 'ok';
      $('returnLookup').textContent = '';
      $('returnBarcode').focus();
    }, e.submitter);
  });

  const lookupStudent = debounce(async () => {
    const no = $('checkoutStudent').value.trim();
    const box = $('checkoutLookup');
    if (!no) { box.textContent = ''; return; }
    try {
      const { student, loans, requests } = await api.get(`staff/lookup/student/${encodeURIComponent(no)}`);
      box.classList.toggle('is-error', !student.active);
      const roleText = student.role === 'student' ? '' : ` · ${ROLE_LABELS[student.role] || ''}`;
      box.innerHTML = `<b>${esc(student.fullName)}</b>${student.grade ? ` · ${esc(classText(student.grade, student.section))}` : ''}${roleText}${student.active ? '' : ' · <b>hesap kapalı</b>'}
        ${loans.length ? `<ul>${loans.map(l => `<li>Üzerinde: ${esc(l.title)} (${esc(l.barcode)}) · <span class="${l.dueAt < Date.now() ? 'late' : ''}">${formatDate(l.dueAt)}</span></li>`).join('')}</ul>` : '<br>Üzerinde kitap yok.'}
        ${requests.length ? `<ul>${requests.map(r => `<li>Bekleyen istek: ${esc(r.title)} (${esc(r.barcode)})</li>`).join('')}</ul>` : ''}`;
    } catch (err) { box.classList.add('is-error'); box.textContent = err.message; }
  }, 350);
  $('checkoutStudent').addEventListener('input', lookupStudent);
  $('checkoutForm').addEventListener('submit', e => {
    e.preventDefault();
    run(async () => {
      await api.post('staff/loans', { username: $('checkoutStudent').value.trim(), barcode: $('checkoutBarcode').value.trim(), dueDate: $('checkoutDue').value });
      notify('Ödünç verildi.');
      $('checkoutBarcode').value = '';
      lookupStudent();
      loadDesk();
      $('checkoutBarcode').focus();
    }, e.submitter);
  });

  // ---------- Ödünçtekiler ----------
  async function loadLoans() {
    const params = new URLSearchParams({ filter: state.loanFilter });
    const q = $('loanSearch').value.trim();
    if (q) params.set('q', q);
    const data = await run(() => api.get(`staff/loans?${params}`));
    if (!data) return;
    const returned = state.loanFilter === 'returned';
    $('loanDateHead').textContent = returned ? 'İade' : 'Son teslim';
    $('loanRows').innerHTML = data.items.length ? data.items.map(l => {
      const late = !l.returnedAt && l.dueAt < Date.now();
      return `<tr data-id="${l.id}">
        <td>${studentLabel(l)}</td><td>${bookLabel(l)}</td><td>${esc(l.barcode)}</td><td>${formatDate(l.checkedOutAt)}</td>
        <td>${returned ? `${formatDate(l.returnedAt)} <span class="pill ${l.returnCondition === 'ok' ? '' : 'warn'}">${CONDITION[l.returnCondition] || ''}</span>` : `<span class="${late ? 'late' : ''}">${formatDate(l.dueAt)}${late ? ' · gecikti' : ''}</span>`}</td>
        <td>${returned ? '' : `<div class="actions"><button class="btn btn-ghost btn-small" data-loan-action="due" data-due="${l.dueAt}">Süre uzat</button><button class="btn btn-primary btn-small" data-loan-action="return" data-title="${esc(l.title)}">İade al</button></div>`}</td>
      </tr>`;
    }).join('') : emptyRow(6, returned ? 'İade kaydı yok.' : state.loanFilter === 'overdue' ? 'Geciken kitap yok.' : 'Ödünçte kitap yok.');
  }

  document.querySelectorAll('[data-loan-filter]').forEach(tab => tab.addEventListener('click', () => {
    state.loanFilter = tab.dataset.loanFilter;
    document.querySelectorAll('[data-loan-filter]').forEach(t => t.classList.toggle('active', t === tab));
    loadLoans();
  }));
  $('loanSearch').addEventListener('input', debounce(loadLoans));
  $('loanRows').addEventListener('click', e => {
    const btn = e.target.closest('[data-loan-action]');
    if (!btn) return;
    const id = btn.closest('tr').dataset.id;
    if (btn.dataset.loanAction === 'return') {
      openDialog(`<h2>İade al</h2><p class="dialog-sub">${btn.dataset.title}</p>
        <form id="loanReturnForm" class="form-grid"><label class="field">Kitabın durumu<select id="loanReturnCondition"><option value="ok">Sağlam</option><option value="damaged">Hasarlı</option><option value="lost">Kayıp</option></select></label>
        <label class="field">Not (isteğe bağlı)<input id="loanReturnNote" maxlength="300" /></label>
        <div class="dialog-footer full"><button type="button" class="btn btn-ghost" data-close>Vazgeç</button><button class="btn btn-primary" type="submit">İadeyi kaydet</button></div></form>`, body => {
        body.querySelector('form').addEventListener('submit', ev => {
          ev.preventDefault();
          run(async () => {
            await api.post(`staff/loans/${id}/return`, { condition: $('loanReturnCondition').value, note: $('loanReturnNote').value });
            closeDialog(); notify('İade alındı.'); loadLoans();
          }, ev.submitter);
        });
      });
    } else {
      openDialog(`<h2>Son teslim tarihini değiştir</h2><p class="dialog-sub">Şu anki: ${formatDate(Number(btn.dataset.due))}</p>
        <form id="dueForm"><label class="field">Yeni son teslim tarihi<input type="date" id="newDue" min="${toDateInput(Date.now())}" value="${toDateInput(Math.max(Date.now(), Number(btn.dataset.due)) + 7 * 86400000)}" required /></label>
        <div class="dialog-footer"><button type="button" class="btn btn-ghost" data-close>Vazgeç</button><button class="btn btn-primary" type="submit">Kaydet</button></div></form>`, body => {
        body.querySelector('form').addEventListener('submit', ev => {
          ev.preventDefault();
          run(async () => {
            await api.put(`staff/loans/${id}/due`, { dueDate: $('newDue').value });
            closeDialog(); notify('Son teslim tarihi güncellendi.'); loadLoans();
          }, ev.submitter);
        });
      });
    }
  });

  // ---------- Kitaplar ----------
  async function loadBooks(append = false, keepCount = false) {
    const limit = keepCount ? Math.min(100, Math.max(50, state.bookOffset)) : 50;
    if (!append) state.bookOffset = 0;
    const params = new URLSearchParams({ offset: String(state.bookOffset), limit: String(limit) });
    const q = $('bookSearch').value.trim();
    if (q) params.set('q', q);
    if ($('showArchived').checked) params.set('archived', '1');
    const data = await run(() => api.get(`staff/books?${params}`));
    if (!data) return;
    const rows = data.items.map(b => `<tr data-id="${b.id}">
      <td><span class="cell-main">${esc(b.title)} ${b.active ? '' : '<span class="pill muted">Arşivde</span>'}</span><span class="cell-sub">${esc(b.author)}${b.isbn ? ` · ISBN ${esc(b.isbn)}` : ''}</span></td>
      <td>${esc(b.genre)}</td><td>${esc(b.shelf || '')}</td>
      <td class="num"><span class="${b.available ? '' : 'late'}">${b.available}</span> / ${b.total}</td>
      <td><div class="actions"><button class="btn btn-ghost btn-small" data-book-edit>Düzenle / kopyalar</button></div></td></tr>`).join('');
    if (append) $('bookRows').insertAdjacentHTML('beforeend', rows);
    else $('bookRows').innerHTML = rows || emptyRow(5, q ? 'Aramaya uygun kitap yok.' : 'Katalog boş. “Yeni kitap” ile başlayın.');
    state.bookOffset += data.items.length;
    $('moreBooks').hidden = state.bookOffset >= data.total;
    $('bookCount').textContent = `${data.total} kitap`;
  }
  $('bookSearch').addEventListener('input', debounce(() => loadBooks()));
  $('showArchived').addEventListener('change', () => loadBooks());
  $('moreBooks').addEventListener('click', () => loadBooks(true));
  $('newBookBtn').addEventListener('click', () => openBookDialog(null));
  $('bookImportBtn').addEventListener('click', openBookImportDialog);

  function openBookImportDialog() {
    openDialog(`<h2>Toplu kitap ekle</h2>
      <p class="dialog-sub">Excel'de listeyi hazırlayıp <b>CSV (noktalı virgülle ayrılmış)</b> olarak kaydedin. İlk satır başlık olmalı; <b>kitap_adi</b> ve <b>yazar</b> zorunlu.
      İsteğe bağlı sütunlar: tur, ozet, isbn, yayinevi, basim_yili, raf, kopya_sayisi (boşsa 1), barkod (birden çok barkodu <code>|</code> ile ayırın; boşsa otomatik verilir).
      Katalogda aynı ISBN'li veya aynı ad ve yazarlı kitap varsa yeni kayıt açılmaz, o kitaba kopya eklenir.</p>
      <code class="code-sample">kitap_adi;yazar;tur;isbn;raf;kopya_sayisi;barkod
Sefiller;Victor Hugo;Roman;9789750719387;A-3;2;
Nutuk;Mustafa Kemal Atatürk;Tarih;;B-1;;MK-100|MK-101</code>
      <p><button type="button" class="btn btn-ghost btn-small" id="bookTemplateBtn">Örnek şablonu indir</button></p>
      <form id="bookImportForm" class="form-grid panel-block">
        <label class="field full">CSV dosyası<input type="file" id="bookCsvFile" accept=".csv,text/csv,text/plain" /></label>
        <label class="field full">veya buraya yapıştırın<textarea id="bookCsvText" rows="6" placeholder="kitap_adi;yazar;tur;isbn;raf;kopya_sayisi"></textarea></label>
        <div class="dialog-footer full"><button type="button" class="btn btn-ghost" data-close>Vazgeç</button><button class="btn btn-primary" type="submit">Yükle</button></div>
      </form><div id="bookImportResult"></div>`, body => {
      body.querySelector('#bookTemplateBtn').addEventListener('click', () => downloadCsv('kitap-sablonu.csv', [
        ['kitap_adi', 'yazar', 'tur', 'ozet', 'isbn', 'yayinevi', 'basim_yili', 'raf', 'kopya_sayisi', 'barkod'],
        ['Sefiller', 'Victor Hugo', 'Roman', '', '9789750719387', '', '2015', 'A-3', '2', ''],
      ]));
      body.querySelector('#bookCsvFile').addEventListener('change', async e => {
        const file = e.target.files[0];
        if (file) $('bookCsvText').value = await readCsvFile(file);
      });
      body.querySelector('#bookImportForm').addEventListener('submit', ev => {
        ev.preventDefault();
        const csv = $('bookCsvText').value;
        if (!csv.trim()) { notify('Önce bir CSV dosyası seçin veya içeriği yapıştırın.', true); return; }
        run(async () => {
          const res = await api.post('staff/books/import', { csv });
          $('bookImportForm').hidden = true;
          const added = [...res.created, ...res.merged].sort((a, b) => a.line - b.line);
          $('bookImportResult').innerHTML = `
            <p><b>${res.created.length}</b> yeni kitap eklendi, <b>${res.merged.length}</b> satır var olan kitaba kopya olarak eklendi; toplam <b>${res.copies}</b> kopya${res.errors.length ? `, <b class="late">${res.errors.length}</b> satır atlandı` : ''}.</p>
            ${res.errors.length ? `<ul class="result-list">${res.errors.map(er => `<li>Satır ${er.line}: ${esc(er.message)}</li>`).join('')}</ul>` : ''}
            <div class="dialog-footer">${added.length ? '<button class="btn btn-soft" id="downloadBarcodes">Barkod listesini indir (CSV)</button>' : ''}<button class="btn btn-primary" data-close>Kapat</button></div>`;
          $('downloadBarcodes')?.addEventListener('click', () => downloadCsv(`barkodlar-${toDateInput(Date.now())}.csv`,
            [['kitap_adi', 'yazar', 'barkod'], ...added.flatMap(b => b.barcodes.map(code => [b.title, b.author, code]))]));
          loadBooks();
        }, ev.submitter);
      });
    });
  }
  $('bookRows').addEventListener('click', e => { if (e.target.closest('[data-book-edit]')) openBookDialog(Number(e.target.closest('tr').dataset.id)); });

  function coverPicker(selected) {
    return `<div class="cover-picker" role="radiogroup" aria-label="Kapak rengi">${Array.from({ length: 15 }, (_, i) => i + 1).map(n => `<label><input type="radio" name="cover" value="${n}" ${n === selected ? 'checked' : ''} aria-label="Renk ${n}" /><span class="cover-${n}"></span></label>`).join('')}</div>`;
  }

  async function openBookDialog(id) {
    let book = { title: '', author: '', genre: '', summary: '', isbn: '', publisher: '', publishYear: '', shelf: '', cover: 0, active: 1 };
    let copies = [];
    if (id) {
      const data = await run(() => api.get(`staff/books/${id}`));
      if (!data) return;
      ({ book, copies } = data);
    }
    const genres = (await run(() => api.get('genres')))?.genres || [];
    openDialog(`
      <h2>${id ? 'Kitabı düzenle' : 'Yeni kitap'}</h2>
      <p class="dialog-sub">${id ? 'Bilgileri güncelleyin; kopyaları aşağıdan yönetin.' : 'Kitap bilgilerini girin. Barkodlar boş bırakılırsa otomatik üretilir (MK-000001 gibi).'}</p>
      <form id="bookForm" class="form-grid">
        <label class="field full">Kitap adı<input name="title" required maxlength="200" value="${esc(book.title)}" /></label>
        <label class="field">Yazar<input name="author" required maxlength="120" value="${esc(book.author)}" /></label>
        <label class="field">Tür<input name="genre" list="genreList" maxlength="60" value="${esc(book.genre)}" /><datalist id="genreList">${genres.map(g => `<option value="${esc(g)}">`).join('')}</datalist></label>
        <label class="field full">Kısa açıklama<textarea name="summary" maxlength="2000">${esc(book.summary)}</textarea></label>
        <label class="field">ISBN<input name="isbn" maxlength="20" value="${esc(book.isbn || '')}" /></label>
        <label class="field">Raf<input name="shelf" maxlength="40" value="${esc(book.shelf || '')}" placeholder="Örn. A-3" /></label>
        <label class="field">Yayınevi<input name="publisher" maxlength="120" value="${esc(book.publisher || '')}" /></label>
        <label class="field">Basım yılı<input name="publishYear" type="number" min="1000" max="2100" value="${esc(book.publishYear || '')}" /></label>
        ${id ? '' : `<label class="field">Kopya sayısı<input name="copyCount" type="number" min="0" max="50" value="1" /></label>
        <label class="field">Barkodlar <small>(isteğe bağlı, virgülle)</small><input name="barcodes" placeholder="Boş: otomatik" /></label>`}
        <div class="field full"><span>Kapak rengi</span>${coverPicker(book.cover || 0)}</div>
        <div class="dialog-footer full">
          ${id ? `<button type="button" class="btn ${book.active ? 'btn-danger' : 'btn-soft'}" id="archiveBook">${book.active ? 'Arşivle' : 'Arşivden çıkar'}</button><span class="spacer"></span>` : ''}
          <button type="button" class="btn btn-ghost" data-close>Kapat</button><button class="btn btn-primary" type="submit">${id ? 'Kaydet' : 'Kitabı ekle'}</button>
        </div>
      </form>
      ${id ? `<div class="panel-block"><h2>Kopyalar</h2>
        <div class="table-wrap"><table class="data-table"><thead><tr><th>Barkod</th><th>Durum</th><th>Kimde</th></tr></thead><tbody>
        ${copies.length ? copies.map(c => `<tr data-copy="${c.id}"><td>${esc(c.barcode)}</td><td>${['reserved', 'loaned'].includes(c.status)
          ? `<span class="pill amber">${COPY_STATUS[c.status]}</span>`
          : `<select data-copy-status aria-label="Kopya durumu">${['available', 'damaged', 'lost', 'archived'].map(s => `<option value="${s}" ${s === c.status ? 'selected' : ''}>${COPY_STATUS[s]}</option>`).join('')}</select>`}</td>
          <td>${c.loanedTo ? `${esc(c.loanedTo)} · ${formatDate(c.dueAt)}` : c.reservedFor ? `${esc(c.reservedFor)} (ayırma)` : ''}</td></tr>`).join('') : emptyRow(3, 'Kopya yok.')}
        </tbody></table></div>
        <form id="addCopyForm" class="inline-form panel-block"><label class="field">Yeni kopya barkodu <small>(boş: otomatik)</small><input id="newCopyBarcode" maxlength="40" /></label><button class="btn btn-soft" type="submit">Kopya ekle</button></form></div>` : ''}
    `, body => {
      const form = body.querySelector('#bookForm');
      form.addEventListener('submit', ev => {
        ev.preventDefault();
        const f = new FormData(form);
        const payload = Object.fromEntries(['title', 'author', 'genre', 'summary', 'isbn', 'shelf', 'publisher', 'publishYear'].map(k => [k, f.get(k)]));
        payload.cover = Number(f.get('cover')) || null;
        if (!id) {
          payload.copyCount = Number(f.get('copyCount') || 0);
          payload.barcodes = String(f.get('barcodes') || '').split(',').map(s => s.trim()).filter(Boolean);
        }
        run(async () => {
          if (id) await api.put(`staff/books/${id}`, payload);
          else {
            const res = await api.post('staff/books', payload);
            notify(`Kitap eklendi. Barkodlar: ${res.copies.map(c => c.barcode).join(', ') || '—'}`);
          }
          closeDialog();
          if (id) notify('Kitap güncellendi.');
          loadBooks();
        }, ev.submitter);
      });
      body.querySelector('#archiveBook')?.addEventListener('click', ev => run(async () => {
        await api.post(`staff/books/${id}/archive`, { archived: Boolean(book.active) });
        closeDialog(); notify(book.active ? 'Kitap arşivlendi.' : 'Kitap yeniden katalogda.'); loadBooks();
      }, ev.currentTarget));
      body.querySelectorAll('[data-copy-status]').forEach(sel => sel.addEventListener('change', () => run(async () => {
        await api.put(`staff/copies/${sel.closest('tr').dataset.copy}`, { status: sel.value });
        notify('Kopya durumu güncellendi.');
        loadBooks();
      })));
      body.querySelector('#addCopyForm')?.addEventListener('submit', ev => {
        ev.preventDefault();
        run(async () => {
          const res = await api.post(`staff/books/${id}/copies`, { barcode: $('newCopyBarcode').value.trim() });
          notify(`Kopya eklendi: ${res.copies.map(c => c.barcode).join(', ')}`);
          openBookDialog(id);
          loadBooks();
        }, ev.submitter);
      });
    });
  }

  // ---------- Etkinlikler (okul kültürü) ----------
  // <input type="datetime-local"> için yerel tarih-saat: "2026-12-05T14:30".
  const toDateTimeInput = ms => (ms ? `${toDateInput(ms)}T${new Date(ms).toTimeString().slice(0, 5)}` : '');
  const fromDateTimeInput = value => (value ? new Date(value).getTime() : null);
  // Sunucudaki kuralla aynı: bitiş girilmediyse etkinlik başlangıçtan 2 saat sonra "geçmiş" sayılır.
  const eventIsPast = (startsAt, endsAt) => (endsAt ?? startsAt + 2 * 3600000) < Date.now();
  const eventTimeFmt = new Intl.DateTimeFormat('tr-TR', { hour: '2-digit', minute: '2-digit' });
  const eventDateFmt = new Intl.DateTimeFormat('tr-TR', { day: 'numeric', month: 'long', year: 'numeric', weekday: 'short' });
  function eventWhen(e) {
    const start = new Date(e.startsAt);
    let text = `${eventDateFmt.format(start)} · ${eventTimeFmt.format(start)}`;
    if (e.endsAt) text += toDateInput(e.endsAt) === toDateInput(e.startsAt) ? `–${eventTimeFmt.format(new Date(e.endsAt))}` : ` – ${formatDateTime(e.endsAt)}`;
    return text;
  }
  function eventStatusPill(e) {
    if (e.status === 'cancelled') return '<span class="pill warn">İptal edildi</span>';
    if (e.past) return '<span class="pill muted">Tamamlandı</span>';
    return e.startsAt <= Date.now() ? '<span class="pill">Devam ediyor</span>' : '';
  }

  function setEventNav(items) {
    const active = items.filter(e => e.status !== 'cancelled' && !e.past).length;
    $('navEvents').textContent = active;
    $('navEvents').hidden = active === 0;
  }

  async function loadEvents() {
    const data = await run(() => api.get(`staff/events?scope=${state.eventScope}`));
    if (!data) return;
    state.events = data.items;
    state.eventCategories = data.categories;
    if (state.eventScope === 'upcoming') setEventNav(data.items);
    $('eventRows').innerHTML = data.items.length ? data.items.map(e => `<tr data-id="${e.id}">
      <td><span class="cell-main">${esc(eventWhen(e))}</span></td>
      <td><span class="cell-main">${esc(e.title)} ${eventStatusPill(e)}</span><span class="cell-sub">${esc(e.categoryLabel)}${e.location ? ` · ${esc(e.location)}` : ''}</span></td>
      <td>${esc(e.organizer || '')}</td>
      <td class="num">${e.attendCount}</td>
      <td><div class="actions"><button class="btn btn-ghost btn-small" data-event-edit>Düzenle</button><button class="btn btn-ghost btn-small" data-event-attendees>Katılımcılar</button></div></td></tr>`).join('')
      : emptyRow(5, state.eventScope === 'past' ? 'Geçmiş etkinlik yok.' : 'Planlanmış etkinlik yok. “Yeni etkinlik” ile ekleyin.');
  }
  document.querySelectorAll('[data-event-scope]').forEach(tab => tab.addEventListener('click', () => {
    state.eventScope = tab.dataset.eventScope;
    document.querySelectorAll('[data-event-scope]').forEach(t => t.classList.toggle('active', t === tab));
    loadEvents();
  }));
  $('newEventBtn').addEventListener('click', () => openEventDialog(null));
  $('eventRows').addEventListener('click', e => {
    const row = e.target.closest('tr[data-id]');
    if (!row) return;
    if (e.target.closest('[data-event-edit]')) openEventDialog(Number(row.dataset.id));
    if (e.target.closest('[data-event-attendees]')) openAttendees(Number(row.dataset.id));
  });

  async function openEventDialog(id) {
    let ev = { title: '', category: 'panel', description: '', location: '', organizer: '', startsAt: null, endsAt: null, status: 'scheduled' };
    if (id) {
      const found = state.events.find(x => x.id === id);
      if (!found) return;
      ev = found;
    }
    openDialog(`
      <h2>${id ? 'Etkinliği düzenle' : 'Yeni etkinlik'}</h2>
      <p class="dialog-sub">Panel, söyleşi, konser, sergi gibi okul etkinlikleri öğrenci alanındaki “Etkinlikler” sayfasında listelenir. Öğrenciler “Katılacağım” diyerek ilgilerini bildirebilir.</p>
      <form id="eventForm" class="form-grid">
        <label class="field full">Etkinlik adı<input name="title" required maxlength="200" value="${esc(ev.title)}" placeholder="Örn. Yapay Zekâ ve Meslekler Paneli" /></label>
        <label class="field">Tür<select name="category" required>${Object.entries(state.eventCategories).map(([k, v]) => `<option value="${k}" ${k === ev.category ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select></label>
        <label class="field">Yer<input name="location" maxlength="120" value="${esc(ev.location || '')}" placeholder="Örn. Konferans salonu" /></label>
        <label class="field">Başlangıç<input name="startsAt" type="datetime-local" required value="${toDateTimeInput(ev.startsAt)}" /></label>
        <label class="field">Bitiş <small>(isteğe bağlı)</small><input name="endsAt" type="datetime-local" value="${toDateTimeInput(ev.endsAt)}" /></label>
        <p class="form-warn full" id="eventPastHint" hidden>Bu zaman geçmişte kalıyor. Etkinlik “Geçmiş” listesine kaydedilir; öğrencilerin yaklaşan etkinliklerinde görünmez. Tarihi ve saati kontrol edin.</p>
        <label class="field full">Düzenleyen <small>(kulüp, bölüm, öğretmen…)</small><input name="organizer" maxlength="120" value="${esc(ev.organizer || '')}" placeholder="Örn. Edebiyat Kulübü" /></label>
        <label class="field full">Açıklama<textarea name="description" maxlength="3000" placeholder="Konuşmacılar, program, kimler katılabilir…">${esc(ev.description)}</textarea></label>
        <div class="dialog-footer full">
          ${id ? `<button type="button" class="btn ${ev.status === 'cancelled' ? 'btn-soft' : 'btn-danger'}" id="cancelEvent">${ev.status === 'cancelled' ? 'Yeniden planla' : 'Etkinliği iptal et'}</button><button type="button" class="btn btn-ghost" id="deleteEvent">Sil</button><span class="spacer"></span>` : ''}
          <button type="button" class="btn btn-ghost" data-close>Kapat</button><button class="btn btn-primary" type="submit">${id ? 'Kaydet' : 'Etkinliği ekle'}</button>
        </div>
      </form>`, body => {
      const form = body.querySelector('#eventForm');
      form.addEventListener('submit', e => {
        e.preventDefault();
        const f = new FormData(form);
        const payload = Object.fromEntries(['title', 'category', 'location', 'organizer', 'description'].map(k => [k, f.get(k)]));
        payload.startsAt = fromDateTimeInput(f.get('startsAt'));
        payload.endsAt = fromDateTimeInput(f.get('endsAt'));
        // Zamanı geçmiş etkinlik "Yaklaşan" listesinde görünmez; kaydedilmemiş sanılmasın diye önce sorulur.
        if (eventIsPast(payload.startsAt, payload.endsAt) && !(id && ev.past)
          && !confirm(`Seçtiğiniz zaman (${formatDateTime(payload.startsAt)}) geçmişte kalıyor.\n\nEtkinlik "Geçmiş" listesine kaydedilir; öğrencilerin yaklaşan etkinliklerinde ve ana sayfada görünmez.\n\nYine de kaydedilsin mi?`)) return;
        run(async () => {
          const { event } = id ? await api.put(`staff/events/${id}`, payload) : await api.post('staff/events', payload);
          closeDialog();
          // Kaydedilen etkinlik açık sekmede görünmüyorsa onun sekmesine geçilir ve satır vurgulanır.
          const target = state.eventScope === 'all' ? 'all' : event.past ? 'past' : 'upcoming';
          if (target !== state.eventScope) {
            state.eventScope = target;
            document.querySelectorAll('[data-event-scope]').forEach(t => t.classList.toggle('active', t.dataset.eventScope === target));
          }
          notify(`${id ? 'Etkinlik güncellendi' : 'Etkinlik eklendi'}${event.past ? ' (tarihi geçtiği için “Geçmiş” sekmesinde)' : ''}.`);
          await loadEvents();
          const row = $('eventRows').querySelector(`tr[data-id="${event.id}"]`);
          if (row) { row.classList.add('row-flash'); row.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }
        }, e.submitter);
      });
      // Başlangıç seçilirken geçmiş bir zaman girilirse formda hemen uyarı gösterilir.
      const pastHint = body.querySelector('#eventPastHint');
      const updatePastHint = () => {
        const f = new FormData(form);
        const start = fromDateTimeInput(f.get('startsAt'));
        pastHint.hidden = !(start && eventIsPast(start, fromDateTimeInput(f.get('endsAt'))));
      };
      form.addEventListener('input', updatePastHint);
      updatePastHint();
      body.querySelector('#cancelEvent')?.addEventListener('click', e => {
        const cancel = ev.status !== 'cancelled';
        if (cancel && !confirm(`“${ev.title}” iptal edilsin mi? Öğrenciler etkinliği “İptal edildi” olarak görür.`)) return;
        run(async () => {
          await api.post(`staff/events/${id}/cancel`, { cancelled: cancel });
          closeDialog(); notify(cancel ? 'Etkinlik iptal edildi.' : 'Etkinlik yeniden planlandı.'); loadEvents();
        }, e.currentTarget);
      });
      body.querySelector('#deleteEvent')?.addEventListener('click', e => {
        if (!confirm(`“${ev.title}” kalıcı olarak silinsin mi? Katılım kayıtları da silinir. Öğrencilere duyurmak için silmek yerine iptal etmeyi tercih edin.`)) return;
        run(async () => {
          await api.del(`staff/events/${id}`);
          closeDialog(); notify('Etkinlik silindi.'); loadEvents();
        }, e.currentTarget);
      });
    });
  }

  async function openAttendees(id) {
    const data = await run(() => api.get(`staff/events/${id}/attendees`));
    if (!data) return;
    const classOf = a => (a.grade ? classText(a.grade, a.section) : (a.role === 'student' ? '' : 'Personel'));
    openDialog(`
      <h2>Katılımcılar</h2>
      <p class="dialog-sub"><b>${esc(data.event.title)}</b> · ${esc(eventWhen(data.event))}<br />“Katılacağım” diyen ${data.items.length} kişi.</p>
      <div class="table-wrap"><table class="data-table"><thead><tr><th>Okul no</th><th>Ad soyad</th><th>Sınıf</th></tr></thead><tbody>
      ${data.items.length ? data.items.map(a => `<tr><td>${esc(a.username)}</td><td>${esc(a.fullName)}</td><td>${esc(classOf(a))}</td></tr>`).join('') : emptyRow(3, 'Henüz katılım bildiren yok.')}
      </tbody></table></div>
      <div class="dialog-footer">${data.items.length ? '<button class="btn btn-soft" id="downloadAttendees">Listeyi indir (CSV)</button>' : ''}<button class="btn btn-primary" data-close>Kapat</button></div>`, body => {
      body.querySelector('#downloadAttendees')?.addEventListener('click', () => downloadCsv(`katilimcilar-${id}-${toDateInput(data.event.startsAt)}.csv`,
        [['okul_no', 'ad_soyad', 'sinif'], ...data.items.map(a => [a.username, a.fullName, classOf(a)])]));
    });
  }

  // ---------- Üyeler: öğrenciler ve okul personeli ----------
  async function loadStudents() {
    const role = state.memberRole;
    const isStudent = role === 'student';
    const params = new URLSearchParams({ role });
    const q = $('studentSearch').value.trim();
    if (q) params.set('q', q);
    if ($('showInactive').checked) params.set('inactive', '1');
    const data = await run(() => api.get(`staff/users?${params}`));
    if (!data || state.memberRole !== role) return;
    const empty = isStudent
      ? (q ? 'Aramaya uygun öğrenci yok.' : 'Henüz öğrenci yok. “Öğrenci ekle” veya “CSV ile yükle” ile başlayın.')
      : (q ? 'Aramaya uygun okul personeli yok.' : 'Henüz okul personeli yok. “Okul personeli ekle” ile öğretmen ve diğer çalışanları kaydedin.');
    $('studentRows').innerHTML = data.items.length ? data.items.map(u => `<tr data-id="${u.id}">
      <td>${esc(u.username)}</td>
      <td><span class="cell-main">${esc(u.fullName)} ${u.active ? '' : '<span class="pill muted">Kapalı</span>'}</span>${u.mustChangePassword ? '<span class="cell-sub">Henüz şifresini belirlemedi</span>' : ''}</td>
      <td>${isStudent ? esc(classText(u.grade, u.section)) : esc(u.email || u.phone || '—')}</td>
      <td>${u.openLoans}${u.overdueLoans ? ` <span class="pill warn">${u.overdueLoans} gecikmiş</span>` : ''}</td>
      <td>${u.lastLoginAt ? formatDateTime(u.lastLoginAt) : '—'}</td>
      <td><div class="actions"><button class="btn btn-ghost btn-small" data-user-action="edit">Düzenle</button><button class="btn btn-ghost btn-small" data-user-action="reset">Şifre sıfırla</button><button class="btn ${u.active ? 'btn-danger' : 'btn-soft'} btn-small" data-user-action="toggle" data-active="${u.active}">${u.active ? 'Kapat' : 'Aç'}</button></div></td>
    </tr>`).join('') : emptyRow(6, empty);
    state.studentRows = new Map(data.items.map(u => [u.id, u]));
  }
  function setMemberRole(role) {
    state.memberRole = role;
    const isStudent = role === 'student';
    document.querySelectorAll('[data-member-role]').forEach(t => t.classList.toggle('active', t.dataset.memberRole === role));
    $('newStudentBtn').textContent = isStudent ? '+ Öğrenci ekle' : '+ Okul personeli ekle';
    $('importBtn').hidden = !isStudent;
    $('memberIdHead').textContent = isStudent ? 'Okul no' : 'Kullanıcı adı';
    $('memberClassHead').textContent = isStudent ? 'Sınıf' : 'İletişim';
    $('studentSearch').placeholder = isStudent ? 'Okul no veya ad ara…' : 'Kullanıcı adı veya ad ara…';
    loadStudents();
  }
  document.querySelectorAll('[data-member-role]').forEach(tab => tab.addEventListener('click', () => setMemberRole(tab.dataset.memberRole)));
  $('studentSearch').addEventListener('input', debounce(loadStudents));
  $('showInactive').addEventListener('change', loadStudents);
  $('newStudentBtn').addEventListener('click', () => openUserDialog(null, state.memberRole));
  $('importBtn').addEventListener('click', openImportDialog);
  $('studentRows').addEventListener('click', e => userRowAction(e, state.studentRows, loadStudents));

  function showPassword(title, username, password) {
    openDialog(`<h2>${esc(title)}</h2><p class="dialog-sub">Bu geçici şifreyi kullanıcıya iletin. İlk girişte kendi şifresini belirlemesi istenecek. Şifre bir daha gösterilmez.</p>
      <p>Kullanıcı adı / okul no: <b>${esc(username)}</b></p><div class="secret">${esc(password)}</div>
      <div class="dialog-footer"><button class="btn btn-primary" data-close>Tamam</button></div>`);
  }

  function userRowAction(e, rows, reload) {
    const btn = e.target.closest('[data-user-action]');
    if (!btn) return;
    const user = rows?.get(Number(btn.closest('tr').dataset.id));
    if (!user) return;
    const action = btn.dataset.userAction;
    if (action === 'edit') openUserDialog(user, user.role);
    if (action === 'reset') {
      if (!confirm(`${user.fullName} için yeni geçici şifre oluşturulsun mu? Mevcut şifresi geçersiz olur.`)) return;
      run(async () => { const res = await api.post(`staff/users/${user.id}/reset-password`); showPassword('Yeni geçici şifre', res.username, res.password); reload(); }, btn);
    }
    if (action === 'toggle') {
      const active = btn.dataset.active === '1';
      if (active && !confirm(`${user.fullName} hesabı kapatılsın mı? Giriş yapamaz; geçmiş kayıtları korunur.`)) return;
      run(async () => { await api.put(`staff/users/${user.id}`, { active: !active }); notify(active ? 'Hesap kapatıldı.' : 'Hesap açıldı.'); reload(); }, btn);
    }
  }

  // role: 'student' | 'teacher' (okul personeli, yalnızca ödünç alır) | 'staff'/'admin' (panel hesapları)
  function openUserDialog(user, role) {
    const isStudent = role === 'student';
    const isTeacher = role === 'teacher';
    const isMember = isStudent || isTeacher;
    const addTitle = isStudent ? 'Öğrenci ekle' : isTeacher ? 'Okul personeli ekle' : 'Kütüphane personeli ekle';
    const addedTitle = isStudent ? 'Öğrenci eklendi' : isTeacher ? 'Okul personeli eklendi' : 'Personel eklendi';
    const roleFields = isStudent
      ? `<label class="field">Sınıf<select name="grade"><option value="">—</option>${gradeOptionsHtml(user?.grade)}</select></label>
        <label class="field">Şube<input name="section" maxlength="4" value="${esc(user?.section || '')}" /></label>`
      : isTeacher ? ''
        : `<label class="field">Rol<select name="role"><option value="staff" ${user?.role === 'staff' ? 'selected' : ''}>Kütüphane görevlisi</option><option value="admin" ${user?.role === 'admin' ? 'selected' : ''}>Yönetici</option></select></label>`;
    openDialog(`<h2>${user ? 'Hesabı düzenle' : addTitle}</h2>
      <p class="dialog-sub">${user ? '' : `${isTeacher ? 'Öğretmenler ve diğer okul çalışanları için. Bu hesap panele giremez; katalogdan ödünç isteyebilir ve masada kitap alabilir. ' : ''}Şifre alanı boş bırakılırsa geçici şifre üretilir; ilk girişte değiştirilmesi istenir.`}</p>
      <form id="userForm" class="form-grid">
        <label class="field">${isStudent ? 'Okul no' : 'Kullanıcı adı'}<input name="username" required maxlength="60" value="${esc(user?.username || '')}" ${user ? 'disabled' : ''} /></label>
        <label class="field">Ad soyad<input name="fullName" required maxlength="120" value="${esc(user?.fullName || '')}" /></label>
        ${roleFields}
        <label class="field">E-posta<input name="email" type="email" maxlength="120" value="${esc(user?.email || '')}" /></label>
        <label class="field">Telefon<input name="phone" maxlength="24" value="${esc(user?.phone || '')}" /></label>
        ${user ? '' : '<label class="field">Başlangıç şifresi <small>(isteğe bağlı, en az 8)</small><input name="password" type="text" minlength="8" autocomplete="off" /></label>'}
        <div class="dialog-footer full"><button type="button" class="btn btn-ghost" data-close>Vazgeç</button><button class="btn btn-primary" type="submit">${user ? 'Kaydet' : 'Ekle'}</button></div>
      </form>`, body => {
      const form = body.querySelector('form');
      form.addEventListener('submit', ev => {
        ev.preventDefault();
        const data = Object.fromEntries(new FormData(form));
        run(async () => {
          if (user) {
            await api.put(`staff/users/${user.id}`, data);
            closeDialog(); notify('Hesap güncellendi.');
          } else {
            const res = await api.post('staff/users', { ...data, role: isMember ? role : data.role });
            showPassword(addedTitle, res.username, res.password);
          }
          isMember ? loadStudents() : loadStaff();
        }, ev.submitter);
      });
    });
  }

  function downloadCsv(filename, rows) {
    const text = '﻿' + rows.map(r => r.map(c => `"${String(c ?? '').replace(/"/g, '""')}"`).join(';')).join('\r\n');
    const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url; a.download = filename; document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // Excel'in Türkçe CSV çıktısı çoğu zaman Windows-1254 kodlamasındadır; UTF-8 bozuk görünürse onunla tekrar okunur.
  async function readCsvFile(file) {
    const buffer = await file.arrayBuffer();
    const utf8 = new TextDecoder('utf-8').decode(buffer);
    return utf8.includes('�') ? new TextDecoder('windows-1254').decode(buffer) : utf8;
  }

  function openImportDialog() {
    openDialog(`<h2>CSV ile öğrenci yükle</h2>
      <p class="dialog-sub">Excel'de listeyi hazırlayıp <b>CSV (noktalı virgülle ayrılmış)</b> olarak kaydedin. İlk satır başlık olmalı. Kayıtlı okul numaralarında ad, sınıf ve şube güncellenir (yeni öğretim yılı için); şifreler değişmez.</p>
      <code class="code-sample">okul_no;ad_soyad;sinif;sube
1001;Ada Demir;11;A
1002;Mert Yılmaz;10-B;
1003;Elif Kaya;Hazırlık;A</code>
      <form id="importForm" class="form-grid panel-block">
        <label class="field full">CSV dosyası<input type="file" id="csvFile" accept=".csv,text/csv,text/plain" /></label>
        <label class="field full">veya buraya yapıştırın<textarea id="csvText" rows="6" placeholder="okul_no;ad_soyad;sinif;sube"></textarea></label>
        <div class="dialog-footer full"><button type="button" class="btn btn-ghost" data-close>Vazgeç</button><button class="btn btn-primary" type="submit">Yükle</button></div>
      </form><div id="importResult"></div>`, body => {
      body.querySelector('#csvFile').addEventListener('change', async e => {
        const file = e.target.files[0];
        if (file) $('csvText').value = await readCsvFile(file);
      });
      body.querySelector('#importForm').addEventListener('submit', ev => {
        ev.preventDefault();
        const csv = $('csvText').value;
        if (!csv.trim()) { notify('Önce bir CSV dosyası seçin veya içeriği yapıştırın.', true); return; }
        run(async () => {
          const res = await api.post('staff/users/import', { csv });
          $('importForm').hidden = true;
          $('importResult').innerHTML = `
            <p><b>${res.created.length}</b> yeni öğrenci eklendi, <b>${res.updated.length}</b> kayıt güncellendi${res.errors.length ? `, <b class="late">${res.errors.length}</b> satır atlandı` : ''}.</p>
            ${res.errors.length ? `<ul class="result-list">${res.errors.map(er => `<li>Satır ${er.line}: ${esc(er.message)}</li>`).join('')}</ul>` : ''}
            ${res.created.length ? '<p>Yeni öğrencilerin geçici şifrelerini indirip dağıtın. <b>Bu liste bir daha gösterilmez.</b></p>' : ''}
            <div class="dialog-footer">${res.created.length ? '<button class="btn btn-soft" id="downloadCreds">Geçici şifreleri indir (CSV)</button>' : ''}<button class="btn btn-primary" data-close>Kapat</button></div>`;
          $('downloadCreds')?.addEventListener('click', () => downloadCsv(`gecici-sifreler-${toDateInput(Date.now())}.csv`,
            [['okul_no', 'ad_soyad', 'gecici_sifre'], ...res.created.map(c => [c.username, c.fullName, c.password])]));
          loadStudents();
        }, ev.submitter);
      });
    });
  }

  // ---------- Raporlar: aktif okurlar ----------
  const REPORT_ROLE_LABELS = { student: 'Öğrenci', teacher: 'Okul personeli', staff: 'Kütüphane görevlisi', admin: 'Yönetici' };
  const percent = v => `%${Math.round(v * 100)}`;
  const groupLabel = r => (r.role === 'student' ? (r.grade ? classText(r.grade, r.section) : 'Öğrenci') : REPORT_ROLE_LABELS[r.role]);

  function applyReportPreset() {
    const preset = $('reportPreset').value;
    if (preset === 'custom') return;
    const now = new Date();
    let from;
    if (preset === '30') from = Date.now() - 29 * 86400000;
    else if (preset === 'month') from = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
    // Öğretim yılı 1 Eylül'de başlar.
    else if (preset === 'term') from = new Date(now.getMonth() >= 8 ? now.getFullYear() : now.getFullYear() - 1, 8, 1).getTime();
    else from = new Date(2000, 0, 1).getTime();
    $('reportFrom').value = toDateInput(from);
    $('reportTo').value = toDateInput(Date.now());
  }

  function reportParams() {
    const params = new URLSearchParams({ from: $('reportFrom').value, to: $('reportTo').value, role: $('reportRole').value });
    if ($('reportRole').value === 'student' && $('reportGrade').value) params.set('grade', $('reportGrade').value);
    return params;
  }

  async function loadReport() {
    if (!$('reportFrom').value || !$('reportTo').value) applyReportPreset();
    $('reportGradeField').hidden = $('reportRole').value !== 'student';
    const data = await run(() => api.get(`staff/reports/readers?${reportParams()}`));
    if (!data) return;
    state.report = data;
    const s = data.summary;
    $('reportStats').innerHTML = [
      ['Aktif okur', s.activeReaders, `${s.members} etkin hesabın ${percent(s.rate)}'i`],
      ['Hiç kitap almayan', s.inactiveMembers, 'etkin hesap'],
      ['Ödünç sayısı', s.totalLoans, 'dönem içinde'],
      ['Okur başına ödünç', s.loansPerReader.toLocaleString('tr-TR', { maximumFractionDigits: 1 }), 'ortalama'],
      ['Geç iade', s.lateLoans, 'geciken veya geç getirilen', s.lateLoans ? 'warn' : ''],
    ].map(([label, value, sub, cls = '']) => `<div class="stat ${cls}"><small>${label}</small><b>${value}</b><small>${sub}</small></div>`).join('');

    $('reportReaders').innerHTML = data.readers.length ? data.readers.map((r, i) => `<tr>
      <td class="num">${i + 1}</td>
      <td><span class="cell-main">${esc(r.fullName)} ${r.active ? '' : '<span class="pill muted">Kapalı</span>'}</span><span class="cell-sub">${esc(r.username)}</span></td>
      <td>${esc(groupLabel(r))}</td>
      <td class="num"><b>${r.loans}</b></td><td class="num">${r.books}</td>
      <td class="num">${r.late ? `<span class="late">${r.late}</span>` : '0'}</td>
      <td>${formatDate(r.lastLoanAt)}</td>
    </tr>`).join('')
      : emptyRow(7, 'Bu dönemde ödünç alan kimse yok.');

    $('reportGroups').innerHTML = data.byGroup.length ? data.byGroup.map(g => `<tr>
      <td>${esc(g.group)}</td><td class="num">${g.members}</td><td class="num">${g.readers}</td>
      <td class="num"><span class="rate-bar" aria-hidden="true"><span style="width:${Math.round(g.rate * 100)}%"></span></span>${percent(g.rate)}</td>
      <td class="num">${g.loans}</td></tr>`).join('') : emptyRow(5, 'Kayıtlı hesap yok.');

    $('reportBooks').innerHTML = data.topBooks.length ? data.topBooks.map(b => `<tr><td>${bookLabel(b)}</td><td class="num">${b.loans}</td><td class="num">${b.readers}</td></tr>`).join('')
      : emptyRow(3, 'Bu dönemde ödünç yok.');
  }

  $('reportPreset').addEventListener('change', () => { applyReportPreset(); loadReport(); });
  for (const id of ['reportFrom', 'reportTo']) $(id).addEventListener('change', () => { $('reportPreset').value = 'custom'; loadReport(); });
  for (const id of ['reportRole', 'reportGrade']) $(id).addEventListener('change', loadReport);
  $('reportForm').addEventListener('submit', e => e.preventDefault());
  $('reportCsvBtn').addEventListener('click', () => {
    const data = state.report;
    if (!data) return;
    downloadCsv(`aktif-okurlar-${data.range.fromDate}_${data.range.toDate}.csv`, [
      ['sira', 'okul_no_kullanici', 'ad_soyad', 'rol', 'sinif_sube', 'odunc', 'farkli_kitap', 'gec_iade', 'son_odunc', 'hesap'],
      ...data.readers.map((r, i) => [i + 1, r.username, r.fullName, REPORT_ROLE_LABELS[r.role], r.role === 'student' ? groupLabel(r) : '', r.loans, r.books, r.late, toDateInput(r.lastLoanAt), r.active ? 'açık' : 'kapalı']),
    ]);
  });

  // ---------- Yorumlar ----------
  async function loadReviews() {
    const data = await run(() => api.get(`staff/reviews${$('onlyHidden').checked ? '?hidden=1' : ''}`));
    if (!data) return;
    $('reviewRows').innerHTML = data.items.length ? data.items.map(r => `<tr data-id="${r.id}">
      <td>${formatDateTime(r.createdAt)}</td><td>${studentLabel(r)}</td><td>${esc(r.title)}</td>
      <td>${r.hidden ? '<span class="pill muted">Gizli</span> ' : ''}${esc(r.text)}</td>
      <td><div class="actions"><button class="btn ${r.hidden ? 'btn-soft' : 'btn-danger'} btn-small" data-hidden="${r.hidden}">${r.hidden ? 'Göster' : 'Gizle'}</button></div></td></tr>`).join('')
      : emptyRow(5, 'Yorum yok.');
  }
  $('onlyHidden').addEventListener('change', loadReviews);
  $('reviewRows').addEventListener('click', e => {
    const btn = e.target.closest('[data-hidden]');
    if (!btn) return;
    run(async () => {
      await api.post(`staff/reviews/${btn.closest('tr').dataset.id}/visibility`, { hidden: btn.dataset.hidden !== '1' });
      loadReviews();
    }, btn);
  });

  // ---------- İşlem geçmişi ----------
  function auditDetails(d) {
    if (!d || typeof d !== 'object') return esc(d || '');
    const parts = [];
    if (d.title) parts.push(esc(d.title));
    if (d.username) parts.push(esc(d.username));
    if (d.studentName) parts.push(esc(d.studentName));
    if (d.barcode) parts.push(esc(d.barcode));
    if (d.barcodes) parts.push(esc(d.barcodes.join(', ')));
    if (d.condition) parts.push(CONDITION[d.condition] || esc(d.condition));
    if (d.late) parts.push('gecikmeli');
    if (d.reason) parts.push(`neden: ${esc(d.reason)}`);
    if (d.dueAt) parts.push(`son teslim ${formatDate(d.dueAt)}`);
    if (d.to && d.from && typeof d.to === 'number') parts.push(`${formatDate(d.from)} → ${formatDate(d.to)}`);
    if (d.to && typeof d.to === 'string') parts.push(`${COPY_STATUS[d.from] || d.from} → ${COPY_STATUS[d.to] || d.to}`);
    if (d.created !== undefined) parts.push(`${d.created} yeni, ${d.updated} güncellendi, ${d.errors} hatalı`);
    if (d.file) parts.push(esc(d.file));
    if (d.loanDays || d.holdHours || d.requestLimit) parts.push(Object.entries(d).map(([k, v]) => `${esc(k)}: ${esc(v)}`).join(', '));
    return parts.join(' · ');
  }
  async function loadAudit(append = false) {
    if (!append) state.auditOffset = 0;
    const data = await run(() => api.get(`staff/audit?limit=100&offset=${state.auditOffset}`));
    if (!data) return;
    const rows = data.items.map(a => `<tr><td>${formatDateTime(a.createdAt)}</td><td>${a.fullName ? `<span class="cell-main">${esc(a.fullName)}</span><span class="cell-sub">${esc(a.username)}</span>` : '<span class="cell-sub">Sistem</span>'}</td><td>${ACTIONS[a.action] || esc(a.action)}</td><td>${auditDetails(a.details)}</td></tr>`).join('');
    if (append) $('auditRows').insertAdjacentHTML('beforeend', rows);
    else $('auditRows').innerHTML = rows || emptyRow(4, 'Kayıt yok.');
    state.auditOffset += data.items.length;
    $('moreAudit').hidden = data.items.length < 100;
  }
  $('moreAudit').addEventListener('click', () => loadAudit(true));

  // ---------- Ayarlar ----------
  async function loadSettings() {
    const s = await run(() => api.get('staff/settings'));
    if (!s) return;
    state.settings = s;
    $('setLoanDays').value = s.loanDays;
    $('setHoldHours').value = s.holdHours;
    $('setRequestLimit').value = s.requestLimit;
    $('setLoanLimit').value = s.loanLimit;
    $('settingsForm').querySelectorAll('input,button').forEach(el => { el.disabled = !isAdmin(); });
    $('settingsNote').textContent = isAdmin() ? 'Değişiklikler yeni işlemlere uygulanır; mevcut ödünç kayıtlarının tarihleri değişmez.' : 'Bu ayarları yalnızca yönetici değiştirebilir.';
    if (isAdmin()) loadStaff();
  }
  $('settingsForm').addEventListener('submit', e => {
    e.preventDefault();
    run(async () => {
      state.settings = await api.put('staff/settings', { loanDays: Number($('setLoanDays').value), holdHours: Number($('setHoldHours').value), requestLimit: Number($('setRequestLimit').value), loanLimit: Number($('setLoanLimit').value) });
      $('settingsStatus').textContent = 'Ayarlar kaydedildi.';
      $('checkoutDue').value = defaultDue();
    }, e.submitter);
  });
  $('backupBtn').addEventListener('click', e => run(async () => {
    const res = await api.post('staff/backup');
    $('backupStatus').textContent = `Yedek alındı: ${res.file}`;
  }, e.currentTarget));

  async function loadStaff() {
    const data = await run(() => api.get('staff/users?role=staff&inactive=1'));
    if (!data) return;
    state.staffRows = new Map(data.items.map(u => [u.id, u]));
    $('staffRows').innerHTML = data.items.map(u => `<tr data-id="${u.id}">
      <td>${esc(u.username)}</td><td>${esc(u.fullName)} ${u.active ? '' : '<span class="pill muted">Kapalı</span>'}</td>
      <td>${u.role === 'admin' ? 'Yönetici' : 'Görevli'}</td><td>${u.lastLoginAt ? formatDateTime(u.lastLoginAt) : '—'}</td>
      <td>${u.id === state.me.id ? '<span class="cell-sub">Siz</span>' : `<div class="actions"><button class="btn btn-ghost btn-small" data-user-action="edit">Düzenle</button><button class="btn btn-ghost btn-small" data-user-action="reset">Şifre sıfırla</button><button class="btn ${u.active ? 'btn-danger' : 'btn-soft'} btn-small" data-user-action="toggle" data-active="${u.active}">${u.active ? 'Kapat' : 'Aç'}</button></div>`}</td></tr>`).join('');
  }
  $('newStaffBtn').addEventListener('click', () => openUserDialog(null, 'staff'));
  $('staffRows').addEventListener('click', e => userRowAction(e, state.staffRows, loadStaff));

  // ---------- Hesap ----------
  $('logoutBtn').addEventListener('click', logout);
  $('changePasswordBtn').addEventListener('click', () => {
    openDialog(`<h2>Şifremi değiştir</h2><p class="dialog-sub">Diğer cihazlardaki oturumlarınız kapatılır.</p>
      <form id="pwForm" class="form-grid">
        <label class="field full">Mevcut şifre<input type="password" id="pwCurrent" autocomplete="current-password" required /></label>
        <label class="field">Yeni şifre<input type="password" id="pwNew" minlength="8" autocomplete="new-password" required /></label>
        <label class="field">Yeni şifre (tekrar)<input type="password" id="pwConfirm" minlength="8" autocomplete="new-password" required /></label>
        <div class="dialog-footer full"><button type="button" class="btn btn-ghost" data-close>Vazgeç</button><button class="btn btn-primary" type="submit">Kaydet</button></div>
      </form>`, body => {
      body.querySelector('form').addEventListener('submit', ev => {
        ev.preventDefault();
        if ($('pwNew').value !== $('pwConfirm').value) { notify('Yeni şifreler eşleşmiyor.', true); return; }
        run(async () => {
          await api.post('auth/password', { currentPassword: $('pwCurrent').value, newPassword: $('pwNew').value });
          closeDialog(); notify('Şifreniz güncellendi.');
        }, ev.submitter);
      });
    });
  });

  const LOADERS = {
    ozet: loadSummary, masa: loadDesk, oduncler: loadLoans, kitaplar: () => loadBooks(), etkinlikler: loadEvents,
    ogrenciler: loadStudents, raporlar: loadReport, yorumlar: loadReviews, gecmis: () => loadAudit(), ayarlar: loadSettings,
  };

  // ---------- Canlı güncelleme ----------
  // Bir öğrenci istek oluşturduğunda ya da başka bir görevli işlem yaptığında açık bölüm kendiliğinden yenilenir.
  const SECTION_TOPICS = {
    ozet: ['circulation', 'catalog', 'users', 'settings'], masa: ['circulation', 'settings'], oduncler: ['circulation'],
    kitaplar: ['catalog', 'circulation'], etkinlikler: ['events'], ogrenciler: ['users', 'circulation'], raporlar: ['circulation', 'users'],
    yorumlar: ['reviews'], gecmis: null, ayarlar: ['settings', 'users'],
  };
  const LIVE_LOADERS = {
    ...LOADERS,
    kitaplar: () => { if (state.bookOffset <= 100) loadBooks(false, true); },
    gecmis: () => { if (state.auditOffset <= 100) loadAudit(); },
  };
  let liveDeferred = false;
  // Kullanıcı yenilenecek tablonun içinde bir alanı (ör. satırdaki tarih) ya da ayar formunu düzenliyorsa beklenir.
  const isEditing = () => Boolean(document.activeElement?.closest?.('tbody, #settingsForm'));
  function refreshSection() {
    if (isEditing()) { liveDeferred = true; return; }
    liveDeferred = false;
    LIVE_LOADERS[state.section]?.();
  }
  async function refreshNavCounts(topics) {
    const all = topics.has('*');
    if ((all || topics.has('circulation')) && !['ozet', 'masa'].includes(state.section)) {
      const s = await api.get('staff/summary').catch(() => null);
      if (s) { $('navAwaiting').textContent = s.awaiting; $('navOverdue').textContent = s.overdue; $('navOverdue').hidden = !s.overdue; }
    }
    if ((all || topics.has('events')) && !(state.section === 'etkinlikler' && state.eventScope === 'upcoming')) {
      const ev = await api.get('staff/events?scope=upcoming').catch(() => null);
      if (ev) setEventNav(ev.items);
    }
  }
  function liveRefresh(topics) {
    refreshNavCounts(topics);
    const wanted = SECTION_TOPICS[state.section];
    if (topics.has('*') || wanted === null || wanted?.some(t => topics.has(t))) refreshSection();
  }
  document.addEventListener('focusout', () => setTimeout(() => { if (liveDeferred && !isEditing()) refreshSection(); }, 0));

  async function start() {
    const { user } = await api.get('auth/me');
    if (user.role !== 'staff' && user.role !== 'admin') { location.replace('index.html'); return; }
    state.me = user;
    $('userAvatar').textContent = initials(user.fullName);
    $('userName').textContent = user.fullName;
    $('userRole').textContent = user.role === 'admin' ? 'Yönetici' : 'Kütüphane görevlisi';
    document.querySelectorAll('.admin-only').forEach(el => { el.hidden = user.role !== 'admin'; });
    showSection(location.hash.slice(1) || 'ozet');
    if (state.section !== 'ozet') loadSummary();
    if (state.section !== 'etkinlikler') api.get('staff/events?scope=upcoming').then(ev => setEventNav(ev.items)).catch(() => {});
    subscribeLive(liveRefresh);
  }

  // Ödünç masası ve özet açıkken liste 1 dakikada bir yenilenir (öğrenciler uzaktan istek oluşturabilir).
  setInterval(() => {
    if (document.hidden || dialog.open) return;
    if (state.section === 'masa') loadDesk();
    if (state.section === 'ozet') loadSummary();
  }, 60 * 1000);

  start().catch(err => { if (err.status !== 401 && err.status !== 403) notify(err.message, true); });
})();
