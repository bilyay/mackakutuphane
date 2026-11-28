'use strict';
// Öğrenci arayüzü: katalog, ödünç listesi (24 saatlik ayırmalar), Çantam (teslim alınanlar), okuma listeleri, yorum/puan, profil, okul etkinlikleri.
// Tüm kayıtlar sunucuda tutulur; bu dosya yalnızca ekranı çizer ve API'yi çağırır.
(function () {
  const PAGE_SIZE = 12;
  const $ = id => document.getElementById(id);

  const state = {
    user: null,
    books: new Map(),           // id → kitap özeti (müsaitlik, puan, yorum sayısı)
    requests: [],
    loans: [],
    want: new Set(),
    read: new Set(),
    ratings: {},
    settings: { requestLimit: 3, holdHours: 24, loanLimit: 3 },
    view: 'discover',
    query: '',
    genre: 'all',
    author: null,
    catalog: { ids: [], total: 0, loading: false, done: false, token: 0 },
    detailId: null,
    upcomingEvents: [],
    eventCategories: {},
    eventFilter: { scope: 'upcoming', category: '' },
  };

  const titles = {
    discover: ['Keşfet', 'Kitapları keşfet', 'SENİN İÇİN SEÇTİK'],
    requests: ['Ödünç listem', 'Ödünç isteklerim', 'TESLİM ALMA İÇİN 24 SAAT'],
    bag: ['Çantam', 'Şu an bende olanlar', 'ÖDÜNÇTEKİ KİTAPLAR'],
    want: ['Okumak istediklerim', 'Okuma listem', 'SONRAKİ YOLCULUĞUN'],
    read: ['Okuduklarım', 'Okuduklarım', 'TAMAMLADIĞIN YOLCULUKLAR'],
  };

  const grid = $('bookGrid');
  const catalogPage = document.querySelector('.content');
  const detailPage = $('detailPage');
  const profilePage = $('profilePage');
  const eventsPage = $('eventsPage');

  // ---------- Veri ----------
  function rememberBooks(list) { for (const b of list) state.books.set(b.id, b); }

  async function loadState() {
    const data = await api.get('me/state');
    state.requests = data.requests;
    state.loans = data.loans;
    state.want = new Set(data.want);
    state.read = new Set(data.read);
    state.ratings = data.ratings;
    state.settings = data.settings;
    rememberBooks(data.books);
  }

  async function refreshBook(id) {
    try { const { book } = await api.get(`books/${id}`); rememberBooks([book]); } catch { /* arşivlenmiş olabilir */ }
  }

  const isCatalogView = () => state.view === 'discover' || state.view === 'author';

  async function loadCatalogPage(reset) {
    const cat = state.catalog;
    if (reset) { cat.ids = []; cat.total = 0; cat.done = false; cat.token++; }
    if (cat.done || (cat.loading && !reset)) return;
    const token = cat.token;
    cat.loading = true;
    if (!reset) render();
    const params = new URLSearchParams({ offset: String(cat.ids.length), limit: String(state.view === 'author' ? 100 : PAGE_SIZE) });
    if (state.query) params.set('q', state.query);
    if (state.genre !== 'all') params.set('genre', state.genre);
    if (state.view === 'author') params.set('author', state.author);
    try {
      const data = await api.get(`books?${params}`);
      if (token !== cat.token) return; // bu arada arama değişti
      rememberBooks(data.items);
      cat.ids.push(...data.items.map(b => b.id));
      cat.total = data.total;
      cat.done = cat.ids.length >= data.total || data.items.length === 0;
    } catch (err) {
      if (token === cat.token) notify(err.message, true);
      cat.done = true;
    } finally {
      if (token === cat.token) { cat.loading = false; render(); }
    }
  }

  // ---------- Yardımcılar ----------
  const activeRequests = () => state.requests.filter(r => r.status === 'awaiting_pickup' && r.expiresAt > Date.now());
  const activeRequestFor = id => activeRequests().find(r => r.bookId === id);
  const loanFor = id => state.loans.find(l => l.bookId === id);
  const limitFull = () => activeRequests().length >= state.settings.requestLimit;
  // Çantamdaki kitaplar + bekleyen istekler, aynı anda ödünç alınabilecek kitap sınırını aşamaz.
  const bagFull = () => state.loans.length + activeRequests().length >= state.settings.loanLimit;

  // Öğrenci dışındaki hesaplar (okul personeli, görevli, yönetici) da katalogdan kendi adına ödünç isteyebilir.
  const ROLE_LABELS = { teacher: 'Okul personeli', staff: 'Kütüphane görevlisi', admin: 'Yönetici' };

  function profileClassLabel() {
    const u = state.user;
    if (!u) return '';
    if (u.role !== 'student') return ROLE_LABELS[u.role] || '';
    return `${u.grade ? gradeLong(u.grade) : 'Öğrenci'}${u.section ? ` · ${u.section} şubesi` : ''} · Öğrenci`;
  }

  function updateProfileSummary() {
    const u = state.user;
    const first = (u.fullName || '').split(/\s+/)[0] || u.username;
    $('profileAvatar').textContent = initials(u.fullName);
    $('profileGreeting').textContent = `Merhaba, ${first}`;
    $('profileMenuName').textContent = u.fullName;
    $('profileSubline').textContent = profileClassLabel();
    $('profileMenuSubline').textContent = profileClassLabel();
    const isStaff = u.role === 'staff' || u.role === 'admin';
    for (const el of document.querySelectorAll('.staff-return')) el.hidden = !isStaff;
  }

  function shownBooks() {
    const get = id => state.books.get(id);
    let list;
    if (isCatalogView()) return state.catalog.ids.map(get).filter(Boolean);
    if (state.view === 'bag') list = state.loans.map(l => get(l.bookId));
    else if (state.view === 'requests') {
      // Aynı kitap için hem süresi dolmuş hem etkin istek varsa etkin olan gösterilir.
      const seen = new Set();
      list = [...state.requests].sort((a, b) => (a.status === 'awaiting_pickup' ? -1 : 1) - (b.status === 'awaiting_pickup' ? -1 : 1))
        .filter(r => !seen.has(r.bookId) && seen.add(r.bookId)).map(r => get(r.bookId));
    } else list = [...state[state.view]].map(get);
    const words = searchKey(state.query).split(' ').filter(Boolean);
    return list.filter(Boolean).filter(b => {
      if (state.genre !== 'all' && b.genre !== state.genre) return false;
      const text = searchKey(`${b.title} ${b.author} ${b.genre} ${b.summary}`);
      return words.every(w => text.includes(w));
    });
  }

  function ratingText(b) { return b.rating ? Number(b.rating).toFixed(1) : 'Yeni'; }

  function borrowButton(b, extraClass = '') {
    const requested = activeRequestFor(b.id);
    const loan = loanFor(b.id);
    const blocked = b.available === 0 || Boolean(requested) || Boolean(loan) || limitFull() || bagFull();
    const label = requested ? 'Listende' : loan ? 'Zaten sende' : limitFull() ? `Liste dolu (${state.settings.requestLimit}/${state.settings.requestLimit})` : bagFull() ? `Ödünç sınırı (${state.settings.loanLimit}/${state.settings.loanLimit})` : b.available === 0 ? 'Uygun kopya yok' : 'Ödünç iste';
    return `<button class="borrow-btn ${extraClass} ${blocked ? 'blocked' : ''}" data-action="borrow" data-id="${b.id}" aria-disabled="${blocked}">${label}</button>`;
  }

  function cardAction(b) {
    if (state.view === 'requests') {
      const active = activeRequestFor(b.id);
      if (active) return `<span class="request-status pending">${esc(active.barcode)} · ${remainingText(active.expiresAt)}</span><button class="text-action" data-action="cancel" data-request="${active.id}" data-id="${b.id}">İsteği iptal et</button>`;
      const last = state.requests.find(r => r.bookId === b.id);
      const text = last?.status === 'staff_cancelled' ? `Görevli iptal etti${last.cancelReason ? ` · ${esc(last.cancelReason)}` : ''}` : 'Süre doldu · kopya yeniden uygun';
      return `<span class="request-status expired">${text}</span>`;
    }
    if (state.view === 'bag') {
      const loan = loanFor(b.id);
      const late = loan && Date.now() > loan.dueAt;
      return `<span class="loan-due ${late ? 'late' : ''}">${late ? 'Gecikti · ' : 'Son teslim · '}${formatDate(loan?.dueAt)}</span>`;
    }
    if (state.view === 'want') return `<span class="want-status">♡ Okuma listemde</span>${borrowButton(b)}`;
    if (state.view === 'read') return `<span class="read-badge">✓ Okundu</span><button class="text-action" data-action="detail" data-id="${b.id}">Puanla / yorum yap</button>`;
    return borrowButton(b);
  }

  function stockLabel(b) {
    if (b.available > 0) return `${b.available} adet mevcut`;
    if (b.total > 0) return 'Şu an rafta yok';
    return 'Kopya yok';
  }

  function bookCard(b) {
    const saved = state.want.has(b.id);
    const savedLabel = saved ? 'Okuma listemden çıkar' : 'Okumak istediklerime ekle';
    const loan = state.view === 'bag' ? loanFor(b.id) : null;
    const late = loan && Date.now() > loan.dueAt;
    return `<article class="book-card book-card-${state.view}">
      <div class="cover-wrap cover-${b.cover}">
        <span class="availability ${b.available === 0 ? 'out' : ''}">${stockLabel(b)}</span>
        <button class="cover-action ${saved ? 'saved' : ''}" title="${savedLabel}" aria-label="${savedLabel}" data-action="want" data-id="${b.id}">${saved ? '♥' : '♡'}</button>
        <button type="button" class="cover cover-${b.cover} cover-open" aria-label="${esc(b.title)} kitap ayrıntılarını aç" data-action="detail" data-id="${b.id}"><span class="cover-title">${esc(b.title)}</span><span class="cover-author">${esc(b.author)}</span></button>
      </div>
      <div class="card-body">
        <span class="genre">${esc(b.genre)}</span>
        <h3><button type="button" class="book-title-link" data-action="detail" data-id="${b.id}">${esc(b.title)}</button></h3>
        <button type="button" class="author author-link" data-action="author" data-id="${b.id}">${esc(b.author)}</button>
        <div class="card-bottom"><span class="rating-group"><span class="rating"><b>★</b> ${ratingText(b)}</span><span class="review-count">· ${b.reviewCount} yorum</span></span>${cardAction(b)}</div>
        ${state.view === 'bag' && !state.read.has(b.id) ? `<button class="review-link" data-action="mark-read" data-id="${b.id}">✓ Okudum</button>` : ''}
        ${late ? '<div class="late-notice">Kitabı en kısa sürede kütüphaneye teslim et.</div>' : ''}
      </div>
    </article>`;
  }

  function emptyText() {
    if (state.view === 'bag') return 'Henüz teslim aldığın kitap yok. Görevli teslimi onayladığında kitapların ve teslim tarihlerin burada görünür.';
    if (state.view === 'requests') return 'Ödünç listende henüz kitap yok. Katalogdan “Ödünç iste” düğmesini kullanabilirsin.';
    if (isCatalogView()) return state.query || state.genre !== 'all' ? 'Aramana uygun kitap bulunamadı.' : 'Katalogda henüz kitap yok.';
    return 'Burada henüz kitap yok. Keşfet bölümünden kitap ekleyebilirsin.';
  }

  // ---------- Çizim ----------
  function render() {
    const [crumb, title, eyebrow] = state.view === 'author' ? [state.author, `${state.author} kitapları`, 'YAZARIN KİTAPLARI'] : titles[state.view];
    $('crumb').textContent = !eventsPage.hidden ? 'Etkinlikler' : !profilePage.hidden ? 'Profilim' : detailPage.hidden ? crumb : 'Kitap ayrıntısı';
    $('pageTitle').textContent = title;
    $('listEyebrow').textContent = eyebrow;
    $('hero').hidden = state.view !== 'discover';
    document.querySelectorAll('.nav-item').forEach(n => n.classList.toggle('active', eventsPage.hidden ? n.dataset.view === state.view : n.dataset.page === 'events'));
    $('nextEvent').hidden = state.view !== 'discover' || !state.upcomingEvents.some(e => e.status !== 'cancelled' && !e.past);
    $('requestCount').textContent = activeRequests().length;
    $('bagCount').textContent = state.loans.length;

    const limit = state.settings.requestLimit;
    const activeCount = activeRequests().length;
    const notice = $('viewNotice');
    const loanLimit = state.settings.loanLimit;
    notice.hidden = !(['requests', 'bag'].includes(state.view) || (state.view === 'discover' && (limitFull() || bagFull())));
    notice.textContent = state.view === 'requests'
      ? `Ödünç isteği oluşturduğunda kitap ${state.settings.holdHours} saat senin için ayrılır. Süre dolmadan kütüphaneden teslim alıp görevliye onaylat. Ödünç listende ${activeCount}/${limit} kitap var.`
      : state.view === 'bag'
        ? `Kitabı teslim aldığında görevli ödünç kaydını onaylar. Son teslim tarihi ve gecikme uyarısı burada görünür. Çantanda ${state.loans.length}/${loanLimit} kitap var; aynı anda en fazla ${loanLimit} kitap ödünç alabilirsin (bekleyen istekler dahil).`
        : limitFull() ? `Ödünç listen ${limit}/${limit} kitapla dolu. Yeni istek eklemek için Ödünç listem bölümünden bir isteği iptal et.`
          : bagFull() ? `Aynı anda en fazla ${loanLimit} kitap ödünç alabilirsin (Çantam ve bekleyen istekler dahil). Yeni istek için önce bir kitabı iade et.` : '';

    const list = shownBooks();
    const total = isCatalogView() ? state.catalog.total : list.length;
    $('bookTotal').textContent = `${String(total).padStart(2, '0')} kitap`;
    const cat = state.catalog;

    if (!list.length) {
      grid.innerHTML = isCatalogView() && cat.loading
        ? '<div class="load-more-indicator" role="status"><span class="loading-spinner" aria-hidden="true"></span><span>Kitaplar yükleniyor…</span></div>'
        : `<div class="empty-state">${emptyText()}</div>`;
    } else {
      let tail = '';
      if (isCatalogView() && cat.loading) tail = '<div class="load-more-indicator" role="status"><span class="loading-spinner" aria-hidden="true"></span><span>Yeni kitaplar yükleniyor…</span></div>';
      else if (isCatalogView() && !cat.done) tail = '<div class="load-more-sentinel" id="loadMoreSentinel" aria-hidden="true"></div>';
      grid.innerHTML = list.map(bookCard).join('') + tail;
    }
    renderNotifications();
    requestAnimationFrame(checkLoadMore);
  }

  // Sayfa sonuna yaklaşınca (veya sayfa kaydırılamayacak kadar kısaysa) sonraki kitaplar yüklenir.
  function checkLoadMore() {
    if (!isCatalogView() || state.catalog.loading || state.catalog.done || !detailPage.hidden || catalogPage.hidden) return;
    const sentinel = $('loadMoreSentinel');
    if (sentinel && sentinel.getBoundingClientRect().top <= window.innerHeight + 180) loadCatalogPage(false);
  }
  window.addEventListener('scroll', checkLoadMore, { passive: true });
  window.addEventListener('resize', checkLoadMore);

  // ---------- Bildirimler ----------
  const seenKey = () => `macka-notifications-seen-${state.user?.id}`;
  let seenNotifications = new Set();
  function loadSeen() {
    try { const v = JSON.parse(localStorage.getItem(seenKey()) || '[]'); seenNotifications = new Set(Array.isArray(v) ? v : []); } catch { seenNotifications = new Set(); }
  }
  function saveSeen(currentIds) {
    // Artık geçerli olmayan bildirimler listeden atılır; liste büyümez.
    const keep = [...seenNotifications].filter(id => currentIds.has(id));
    seenNotifications = new Set(keep);
    try { localStorage.setItem(seenKey(), JSON.stringify(keep)); } catch { /* özel pencere: okundu bilgisi saklanamaz */ }
  }

  function currentNotifications() {
    const now = Date.now();
    const items = [];
    for (const r of activeRequests()) {
      const b = state.books.get(r.bookId);
      if (!b) continue;
      const urgent = r.expiresAt - now <= 6 * 3600000;
      items.push({ id: `request-${r.id}-${urgent ? 'urgent' : 'active'}`, kind: urgent ? 'urgent' : 'request', target: 'requests',
        title: urgent ? 'Teslim alma süren dolmak üzere' : 'Ödünç isteğin aktif',
        message: `${b.title} için ${remainingText(r.expiresAt)}. Kitabı süre dolmadan teslim al.`, time: r.expiresAt, priority: urgent ? 1 : 2 });
    }
    for (const r of state.requests.filter(x => x.status === 'staff_cancelled')) {
      const b = state.books.get(r.bookId);
      if (b) items.push({ id: `staff-cancel-${r.id}`, kind: 'urgent', target: 'requests', title: 'Ödünç isteğin iptal edildi',
        message: `${b.title} isteğin görevli tarafından iptal edildi.${r.cancelReason ? ` Neden: ${r.cancelReason}` : ''}`, time: r.expiresAt, priority: 2 });
    }
    for (const l of state.loans) {
      const b = state.books.get(l.bookId);
      if (!b) continue;
      const left = l.dueAt - now;
      if (left < 0) items.push({ id: `overdue-${l.id}`, kind: 'overdue', target: 'bag', title: 'Teslim tarihi geçti', message: `${b.title} kitabını en kısa sürede kütüphaneye teslim et.`, time: l.dueAt, priority: 0 });
      else if (left <= 48 * 3600000) items.push({ id: `due-${l.id}-${l.dueAt}`, kind: 'due', target: 'bag', title: 'Teslim tarihi yaklaşıyor', message: `${b.title} için son teslim tarihi ${formatDate(l.dueAt)}.`, time: l.dueAt, priority: 3 });
    }
    for (const e of state.upcomingEvents.filter(x => x.attending && !x.past)) {
      if (e.status === 'cancelled') items.push({ id: `event-cancel-${e.id}`, kind: 'urgent', target: 'events', title: 'Etkinlik iptal edildi', message: `Katılacağını belirttiğin “${e.title}” iptal edildi.`, time: e.startsAt, priority: 2 });
      else if (e.startsAt - now <= 24 * 3600000) items.push({ id: `event-soon-${e.id}-${e.startsAt}`, kind: 'event', target: 'events', title: 'Etkinlik yaklaşıyor', message: `${e.title}: ${eventWhenShort(e)}${e.location ? `, ${e.location}` : ''}.`, time: e.startsAt, priority: 3 });
    }
    return items.sort((a, b) => a.priority - b.priority || a.time - b.time);
  }

  function renderNotifications() {
    const items = currentNotifications();
    const unread = items.filter(i => !seenNotifications.has(i.id));
    const badge = $('notificationBadge');
    badge.textContent = unread.length > 9 ? '9+' : String(unread.length);
    badge.hidden = unread.length === 0;
    $('notificationToggle').setAttribute('aria-label', unread.length ? `Bildirimler, ${unread.length} okunmamış` : 'Bildirimler');
    $('notificationSummary').textContent = unread.length ? `${unread.length} okunmamış bildirim` : 'Güncel uyarılar';
    $('markNotificationsRead').hidden = unread.length === 0;
    const icon = k => (k === 'overdue' ? '!' : k === 'due' ? '↩' : k === 'event' ? '✦' : '◷');
    $('notificationList').innerHTML = items.length
      ? items.map(i => `<button type="button" class="notification-item ${seenNotifications.has(i.id) ? 'read' : 'unread'} ${i.kind}" data-notification-id="${esc(i.id)}" data-notification-target="${i.target}"><span class="notification-item-icon" aria-hidden="true">${icon(i.kind)}</span><span class="notification-item-copy"><b>${esc(i.title)}</b><small>${esc(i.message)}</small></span>${seenNotifications.has(i.id) ? '' : '<i aria-label="Okunmadı"></i>'}</button>`).join('')
      : '<p class="notification-empty">Şu anda hatırlatma yok.</p>';
  }

  // ---------- Gezinme ----------
  function showCatalog() { profilePage.hidden = true; detailPage.hidden = true; eventsPage.hidden = true; catalogPage.hidden = false; }

  function switchView(view, { author, toTop = false } = {}) {
    showCatalog();
    state.view = view;
    state.genre = 'all';
    $('genreFilter').value = 'all';
    if (view === 'author') { state.author = author; state.query = ''; $('searchInput').value = ''; }
    if (isCatalogView()) { render(); loadCatalogPage(true); } else render();
    if (toTop) window.scrollTo({ top: 0, behavior: 'smooth' });
    else requestAnimationFrame(scrollToList);
  }

  // Menüdeki her bölüm (Kitapları keşfet, Ödünç listem, Çantam, listeler, Etkinlikler) kendi başlığına kayar.
  // Odak da başlığa taşınır: klavyeyle gezen veya ekran okuyucu kullanan öğrenci yeni bölümün başından devam eder.
  function scrollToSection(block, heading) {
    block.scrollIntoView({ behavior: 'smooth', block: 'start' });
    heading.setAttribute('tabindex', '-1');
    heading.focus({ preventScroll: true });
  }
  const scrollToList = () => scrollToSection(document.querySelector('.content .section-heading'), $('pageTitle'));

  // Logo ve site adı: ana sayfaya (Keşfet, aramasız, en üst) döner.
  function goHome() {
    closeProfileMenu();
    state.query = '';
    $('searchInput').value = '';
    switchView('discover', { toTop: true });
  }
  document.querySelector('.sidebar .brand').addEventListener('click', e => { e.preventDefault(); goHome(); });

  document.querySelectorAll('.nav-item[data-view]').forEach(btn => btn.addEventListener('click', () => switchView(btn.dataset.view)));
  document.querySelectorAll('[data-profile-view]').forEach(btn => btn.addEventListener('click', () => { closeProfileMenu(); switchView(btn.dataset.profileView); }));

  let searchTimer;
  $('searchInput').addEventListener('input', e => {
    state.query = e.target.value.trim();
    clearTimeout(searchTimer);
    if (isCatalogView()) searchTimer = setTimeout(() => loadCatalogPage(true), 250);
    else render();
  });
  $('genreFilter').addEventListener('change', e => {
    state.genre = e.target.value;
    if (isCatalogView()) loadCatalogPage(true); else render();
  });
  $('exploreBtn').addEventListener('click', scrollToList);

  // ---------- Kitap eylemleri ----------
  async function handleBookAction(btn) {
    const id = Number(btn.dataset.id);
    const action = btn.dataset.action;
    const book = state.books.get(id);
    if (!book) return;
    try {
      if (action === 'detail') return openDetail(id);
      if (action === 'author') return switchView('author', { author: book.author });
      if (action === 'rate') {
        const value = Number(btn.dataset.rating);
        const res = await api.put(`books/${id}/rating`, { value });
        state.ratings[id] = value;
        rememberBooks([res.book]);
        renderDetail();
        render();
        return notify(`${value} yıldız puanın kaydedildi.`);
      }
      if (action === 'borrow') {
        if (btn.getAttribute('aria-disabled') === 'true') {
          if (activeRequestFor(id)) { notify('Bu kitap zaten ödünç listende.'); return switchView('requests'); }
          if (loanFor(id)) { notify('Bu kitap şu anda Çantamda.'); return switchView('bag'); }
          if (limitFull()) return notify(`Ödünç listen ${state.settings.requestLimit}/${state.settings.requestLimit} dolu. Önce bir isteği iptal et.`);
          if (bagFull()) return notify(`Aynı anda en fazla ${state.settings.loanLimit} kitap ödünç alabilirsin. Yeni istek için önce bir kitabı iade et.`);
          return notify('Bu kitaptan şu an uygun kopya yok.');
        }
        btn.disabled = true;
        await api.post('requests', { bookId: id });
        await Promise.all([loadState(), refreshBook(id)]);
        notify(`${book.title} ödünç listene eklendi. ${state.settings.holdHours} saat içinde teslim al.`);
        return switchView('requests');
      }
      if (action === 'cancel') {
        await api.post(`requests/${btn.dataset.request}/cancel`);
        await Promise.all([loadState(), refreshBook(id)]);
        notify('Ödünç isteğin iptal edildi.');
        return render();
      }
      if (action === 'want') {
        const saved = state.want.has(id);
        if (saved) { await api.del(`lists/want/${id}`); state.want.delete(id); } else { await api.put(`lists/want/${id}`); state.want.add(id); }
        notify(saved ? 'Okuma listenden çıkarıldı.' : 'Okuma listene eklendi.');
        return render();
      }
      if (action === 'mark-read') {
        await api.put(`lists/read/${id}`);
        state.read.add(id);
        notify('Kitap Okuduklarım listene eklendi.');
        return render();
      }
    } catch (err) {
      notify(err.message, true);
      if (action === 'borrow' || action === 'cancel') { await Promise.all([loadState(), refreshBook(id)]).catch(() => {}); render(); renderDetail(); }
    } finally {
      btn.disabled = false;
    }
  }

  grid.addEventListener('click', e => { const btn = e.target.closest('[data-action]'); if (btn) handleBookAction(btn); });
  detailPage.addEventListener('click', e => { const btn = e.target.closest('[data-action]'); if (btn) handleBookAction(btn); });

  // ---------- Kitap ayrıntısı ----------
  let detailReviews = [];
  function renderDetail() {
    const b = state.books.get(state.detailId);
    if (!b || detailPage.hidden) return;
    const myRating = Number(state.ratings[b.id] || 0);
    const typed = $('reviewText')?.value || '';
    const meta = [b.publisher, b.publishYear, b.shelf ? `Raf: ${b.shelf}` : '', b.isbn ? `ISBN ${b.isbn}` : ''].filter(Boolean).map(esc).join(' · ');
    $('detailBody').innerHTML = `
      <div class="detail-cover cover-${b.cover}"><span>${esc(b.title)}</span><small>${esc(b.author)}</small></div>
      <div class="detail-copy">
        <span class="genre">${esc(b.genre)}</span>
        <h1 id="detailTitle">${esc(b.title)}</h1>
        <div class="author"><button type="button" class="author-link detail-author-link" data-action="author" data-id="${b.id}">${esc(b.author)}</button> · <span class="rating"><b>★</b> ${ratingText(b)}${b.ratingCount ? ` (${b.ratingCount} puan)` : ''}</span></div>
        ${b.summary ? `<p class="detail-summary">${esc(b.summary)}</p>` : ''}
        ${meta ? `<p class="detail-meta">${meta}</p>` : ''}
        <p class="detail-stock">${b.available} adet mevcut</p>
        ${borrowButton(b, 'detail-borrow')}
        <div class="book-rating-control"><span>Bu kitabı puanla</span><div class="rating-stars" role="group" aria-label="1 ile 5 yıldız arasında puan ver">${[1, 2, 3, 4, 5].map(n => `<button type="button" class="rating-star ${n <= myRating ? 'selected' : ''}" data-action="rate" data-id="${b.id}" data-rating="${n}" aria-label="${n} yıldız ver" aria-pressed="${myRating === n}">★</button>`).join('')}</div><small>${myRating ? `Puanın: ${myRating}/5` : 'Henüz puan vermedin'}</small></div>
      </div>
      <section class="detail-reviews"><h2>Öğrenci yorumları <span>(${detailReviews.length})</span></h2>${detailReviews.length ? `<ul class="review-list">${detailReviews.map(r => `<li><b>${esc(r.name)}${r.mine ? ' (sen)' : ''}</b><span>${esc(r.text)}</span></li>`).join('')}</ul>` : '<p class="detail-empty">Bu kitap için henüz yorum yok. İlk yorumu sen yaz.</p>'}</section>
      <form class="review-form" id="reviewForm"><label for="reviewText">Yorumunu yaz</label><textarea id="reviewText" maxlength="500" rows="3" required placeholder="Bu kitap hakkında düşüncelerini paylaş..."></textarea><button type="submit" class="borrow-btn">Yorum ekle</button></form>`;
    $('reviewText').value = typed;
  }

  async function openDetail(id) {
    try {
      const data = await api.get(`books/${id}`);
      rememberBooks([data.book]);
      detailReviews = data.reviews;
      state.detailId = id;
      catalogPage.hidden = true;
      profilePage.hidden = true;
      eventsPage.hidden = true;
      detailPage.hidden = false;
      $('detailBody').innerHTML = '';
      renderDetail();
      $('crumb').textContent = 'Kitap ayrıntısı';
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err) { notify(err.message, true); }
  }

  detailPage.addEventListener('submit', async e => {
    if (e.target.id !== 'reviewForm') return;
    e.preventDefault();
    const text = $('reviewText').value.trim();
    if (!text) return;
    const button = e.target.querySelector('button[type=submit]');
    button.disabled = true;
    try {
      await api.post(`books/${state.detailId}/reviews`, { text });
      const data = await api.get(`books/${state.detailId}`);
      rememberBooks([data.book]);
      detailReviews = data.reviews;
      $('reviewText').value = '';
      renderDetail();
      notify('Yorumun eklendi.');
    } catch (err) { notify(err.message, true); } finally { button.disabled = false; }
  });

  $('detailBack').addEventListener('click', () => { showCatalog(); render(); window.scrollTo({ top: 0, behavior: 'smooth' }); });

  // ---------- Profil menüsü, bildirim paneli, yardım ----------
  const profileMenuWrap = $('profileMenuWrap'), profileToggle = $('profileToggle'), profileMenu = $('profileMenu');
  function closeProfileMenu() { profileMenu.hidden = true; profileToggle.setAttribute('aria-expanded', 'false'); }
  profileToggle.addEventListener('click', () => { profileMenu.hidden = !profileMenu.hidden; profileToggle.setAttribute('aria-expanded', String(!profileMenu.hidden)); });
  $('logoutButton').addEventListener('click', logout);

  const notificationWrap = $('notificationWrap'), notificationToggle = $('notificationToggle'), notificationPanel = $('notificationPanel');
  function closeNotificationPanel() { notificationPanel.hidden = true; notificationToggle.setAttribute('aria-expanded', 'false'); }
  notificationToggle.addEventListener('click', () => { notificationPanel.hidden = !notificationPanel.hidden; notificationToggle.setAttribute('aria-expanded', String(!notificationPanel.hidden)); renderNotifications(); });
  $('markNotificationsRead').addEventListener('click', () => {
    const items = currentNotifications();
    items.forEach(i => seenNotifications.add(i.id));
    saveSeen(new Set(items.map(i => i.id)));
    renderNotifications();
  });
  $('notificationList').addEventListener('click', e => {
    const item = e.target.closest('[data-notification-id]');
    if (!item) return;
    seenNotifications.add(item.dataset.notificationId);
    saveSeen(new Set(currentNotifications().map(i => i.id)));
    closeNotificationPanel();
    state.query = '';
    $('searchInput').value = '';
    if (item.dataset.notificationTarget === 'events') openEventsPage();
    else switchView(item.dataset.notificationTarget);
  });

  const helpDialog = $('helpDialog');
  function openHelp() { closeProfileMenu(); if (!helpDialog.open) helpDialog.showModal(); }
  $('helpToggle').addEventListener('click', openHelp);
  document.querySelectorAll('[data-help-open]').forEach(btn => btn.addEventListener('click', openHelp));
  $('helpClose').addEventListener('click', () => helpDialog.close());
  helpDialog.addEventListener('click', e => { if (e.target === helpDialog) helpDialog.close(); });

  document.addEventListener('click', e => {
    if (!profileMenuWrap.contains(e.target)) closeProfileMenu();
    if (!notificationWrap.contains(e.target)) closeNotificationPanel();
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') { closeProfileMenu(); closeNotificationPanel(); }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); $('searchInput').focus(); }
  });
  if (/Mac|iPhone|iPad/.test(navigator.platform)) $('searchShortcut').textContent = '⌘ K';

  // ---------- Okul kültürü: etkinlikler ----------
  const evDay = new Intl.DateTimeFormat('tr-TR', { day: 'numeric' });
  const evMonth = new Intl.DateTimeFormat('tr-TR', { month: 'short' });
  const evWeekday = new Intl.DateTimeFormat('tr-TR', { weekday: 'long' });
  const evMonthYear = new Intl.DateTimeFormat('tr-TR', { month: 'long', year: 'numeric' });
  const evTime = new Intl.DateTimeFormat('tr-TR', { hour: '2-digit', minute: '2-digit' });
  const sameDay = (a, b) => toDateInput(a) === toDateInput(b);

  function eventTimeText(e) {
    let text = `${evWeekday.format(new Date(e.startsAt))} · ${evTime.format(new Date(e.startsAt))}`;
    if (e.endsAt) text += sameDay(e.startsAt, e.endsAt) ? `–${evTime.format(new Date(e.endsAt))}` : ` – ${formatDateTime(e.endsAt)}`;
    return text;
  }
  function eventWhenShort(e) {
    const now = Date.now();
    if (e.startsAt <= now) return 'Şu an devam ediyor';
    if (sameDay(e.startsAt, now)) return `Bugün ${evTime.format(new Date(e.startsAt))}`;
    if (sameDay(e.startsAt, now + 86400000)) return `Yarın ${evTime.format(new Date(e.startsAt))}`;
    return `${formatDate(e.startsAt)} · ${evTime.format(new Date(e.startsAt))}`;
  }

  async function loadUpcomingEvents() {
    const data = await api.get('events?scope=upcoming');
    state.upcomingEvents = data.items;
    state.eventCategories = data.categories;
  }

  function attendButton(e) {
    if (e.status === 'cancelled' || e.past) return '';
    return `<button type="button" class="attend-btn ${e.attending ? 'on' : ''}" data-attend="${e.id}" aria-pressed="${e.attending}">${e.attending ? '✓ Katılıyorum' : '+ Katılacağım'}</button>`;
  }

  function eventCard(e) {
    const start = new Date(e.startsAt);
    const live = !e.past && e.startsAt <= Date.now() && e.status !== 'cancelled';
    const badge = e.status === 'cancelled' ? '<span class="event-badge cancelled">İptal edildi</span>'
      : live ? '<span class="event-badge live">Devam ediyor</span>' : '';
    const count = e.attendCount ? `${e.attendCount} kişi ${e.past ? 'katıldı' : 'katılıyor'}` : (e.past || e.status === 'cancelled' ? '' : 'İlk katılan sen ol');
    return `<article class="event-card cat-${esc(e.category)} ${e.status === 'cancelled' ? 'is-cancelled' : ''} ${e.past ? 'is-past' : ''}">
      <div class="event-date" aria-hidden="true"><b>${evDay.format(start)}</b><span>${evMonth.format(start)}</span></div>
      <div class="event-body">
        <div class="event-meta"><span class="event-cat">${esc(e.categoryLabel)}</span>${badge}</div>
        <h3>${esc(e.title)}</h3>
        <p class="event-when"><span class="sr-only">${formatDate(e.startsAt)}, </span>${esc(eventTimeText(e))}${e.location ? ` · ${esc(e.location)}` : ''}</p>
        ${e.organizer ? `<p class="event-organizer">Düzenleyen: ${esc(e.organizer)}</p>` : ''}
        ${e.description ? `<p class="event-desc">${esc(e.description)}</p>` : ''}
      </div>
      <div class="event-side">${attendButton(e)}${count ? `<small>${count}</small>` : ''}</div>
    </article>`;
  }

  async function renderEvents({ silent = false } = {}) {
    const list = $('eventList');
    const { scope, category } = state.eventFilter;
    if (!silent) list.innerHTML = '<div class="load-more-indicator" role="status"><span class="loading-spinner" aria-hidden="true"></span><span>Etkinlikler yükleniyor…</span></div>';
    try {
      const data = await api.get(`events?scope=${scope}${category ? `&category=${encodeURIComponent(category)}` : ''}`);
      state.eventCategories = data.categories;
      if (scope === 'upcoming' && !category) { state.upcomingEvents = data.items; renderEventExtras(); }
      fillCategoryFilter();
      if (!data.items.length) {
        list.innerHTML = `<div class="empty-state">${scope === 'past' ? 'Henüz geçmiş etkinlik kaydı yok.' : category ? 'Bu türde yaklaşan etkinlik yok.' : 'Şu an planlanmış bir etkinlik yok. Yakında burada olacak!'}</div>`;
        return;
      }
      let lastMonth = '';
      list.innerHTML = data.items.map(e => {
        const month = evMonthYear.format(new Date(e.startsAt));
        const head = month !== lastMonth ? `<h2 class="event-month">${esc(month)}</h2>` : '';
        lastMonth = month;
        return head + eventCard(e);
      }).join('');
    } catch (err) {
      list.innerHTML = `<div class="empty-state">${esc(err.message)}</div>`;
    }
  }

  function fillCategoryFilter() {
    const sel = $('eventCategory');
    if (sel.options.length > 1) return;
    sel.insertAdjacentHTML('beforeend', Object.entries(state.eventCategories).map(([k, v]) => `<option value="${esc(k)}">${esc(v)}</option>`).join(''));
    sel.value = state.eventFilter.category;
  }

  // Menüdeki sayaç ve Keşfet sayfasındaki "sıradaki etkinlik" şeridi.
  function renderEventExtras() {
    const upcoming = state.upcomingEvents.filter(e => e.status !== 'cancelled' && !e.past);
    $('eventCount').textContent = upcoming.length;
    $('eventCount').hidden = upcoming.length === 0;
    const next = upcoming[0];
    const strip = $('nextEvent');
    strip.hidden = !next;
    if (next) strip.innerHTML = `<span class="next-event-icon" aria-hidden="true">✦</span><span class="next-event-copy"><small>SIRADAKİ ETKİNLİK · ${esc(next.categoryLabel.toLocaleUpperCase('tr'))}</small><b>${esc(next.title)}</b><span>${esc(eventWhenShort(next))}${next.location ? ` · ${esc(next.location)}` : ''}</span></span><span class="next-event-more">${upcoming.length > 1 ? `Tüm etkinlikler (${upcoming.length})` : 'Ayrıntılar'} →</span>`;
  }

  function openEventsPage() {
    closeProfileMenu();
    catalogPage.hidden = true;
    detailPage.hidden = true;
    profilePage.hidden = true;
    eventsPage.hidden = false;
    $('crumb').textContent = 'Etkinlikler';
    document.querySelectorAll('.nav-item').forEach(n => n.classList.toggle('active', n.dataset.page === 'events'));
    renderEvents();
    requestAnimationFrame(() => scrollToSection(document.querySelector('.events-heading'), document.querySelector('.events-heading h1')));
  }

  document.querySelectorAll('[data-page="events"], [data-profile-page="events"]').forEach(btn => btn.addEventListener('click', openEventsPage));
  $('nextEvent').addEventListener('click', openEventsPage);
  document.querySelectorAll('[data-event-scope]').forEach(tab => tab.addEventListener('click', () => {
    state.eventFilter.scope = tab.dataset.eventScope;
    document.querySelectorAll('[data-event-scope]').forEach(t => { t.classList.toggle('active', t === tab); t.setAttribute('aria-selected', String(t === tab)); });
    renderEvents();
  }));
  $('eventCategory').addEventListener('change', e => { state.eventFilter.category = e.target.value; renderEvents(); });
  $('eventList').addEventListener('click', async e => {
    const btn = e.target.closest('[data-attend]');
    if (!btn) return;
    const id = Number(btn.dataset.attend);
    const on = btn.getAttribute('aria-pressed') !== 'true';
    btn.disabled = true;
    try {
      const { event } = on ? await api.put(`events/${id}/attend`) : await api.del(`events/${id}/attend`);
      btn.closest('.event-card').outerHTML = eventCard(event);
      const i = state.upcomingEvents.findIndex(x => x.id === id);
      if (i >= 0) state.upcomingEvents[i] = event;
      renderNotifications();
      notify(on ? 'Katılımın kaydedildi. Etkinlik yaklaşınca hatırlatacağız.' : 'Katılımın geri alındı.');
    } catch (err) { notify(err.message, true); btn.disabled = false; }
  });

  // ---------- Profil sayfası ----------
  function setFormStatus(id, message, isError = false) { const el = $(id); el.textContent = message; el.classList.toggle('is-error', isError); }

  function openProfilePage() {
    const u = state.user;
    const isStudent = u.role === 'student';
    for (const el of document.querySelectorAll('.student-only')) el.hidden = !isStudent;
    $('profileGrade').disabled = !isStudent;
    $('profileEyebrow').textContent = isStudent ? 'ÖĞRENCİ HESABI' : `${ROLE_LABELS[u.role] || ''} HESABI`.toLocaleUpperCase('tr');
    $('profileInfoTitle').textContent = isStudent ? 'Sınıf ve iletişim bilgileri' : 'İletişim bilgileri';
    $('profileGrade').value = u.grade || '9';
    $('profileSection').value = u.section || '';
    $('profileEmail').value = u.email || '';
    $('profilePhone').value = u.phone || '';
    $('profilePasswordForm').reset();
    setFormStatus('profileInfoStatus', '');
    setFormStatus('profilePasswordStatus', '');
    closeProfileMenu();
    catalogPage.hidden = true;
    detailPage.hidden = true;
    eventsPage.hidden = true;
    profilePage.hidden = false;
    $('crumb').textContent = 'Profilim';
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
  document.querySelector('[data-profile-action="open"]').addEventListener('click', openProfilePage);
  $('profileBack').addEventListener('click', () => { showCatalog(); render(); window.scrollTo({ top: 0, behavior: 'smooth' }); });

  $('profileInfoForm').addEventListener('submit', async e => {
    e.preventDefault();
    try {
      const { profile } = await api.put('me/profile', {
        grade: $('profileGrade').value, section: $('profileSection').value, email: $('profileEmail').value, phone: $('profilePhone').value,
      });
      Object.assign(state.user, profile);
      updateProfileSummary();
      setFormStatus('profileInfoStatus', 'Bilgilerin kaydedildi.');
    } catch (err) { setFormStatus('profileInfoStatus', err.message, true); }
  });

  $('profilePasswordForm').addEventListener('submit', async e => {
    e.preventDefault();
    const currentPassword = $('currentPassword').value;
    const newPassword = $('newPassword').value;
    if (newPassword.length < 8) return setFormStatus('profilePasswordStatus', 'Yeni şifre en az 8 karakter olmalı.', true);
    if (newPassword !== $('confirmPassword').value) return setFormStatus('profilePasswordStatus', 'Yeni şifreler eşleşmiyor.', true);
    try {
      await api.post('auth/password', { currentPassword, newPassword });
      $('profilePasswordForm').reset();
      setFormStatus('profilePasswordStatus', 'Şifren güncellendi.');
    } catch (err) { setFormStatus('profilePasswordStatus', err.message, true); }
  });

  // ---------- Başlangıç ----------
  async function loadGenres() {
    const { genres } = await api.get('genres');
    $('genreFilter').innerHTML = '<option value="all">Tüm türler</option>' + genres.map(g => `<option>${esc(g)}</option>`).join('');
    $('genreFilter').value = genres.includes(state.genre) ? state.genre : 'all';
  }

  // ---------- Canlı güncelleme ----------
  // Personel kitap eklediğinde, teslim/iade yaptığında ya da etkinlik duyurduğunda sayfa yenilemeden güncellenir.
  async function refreshCatalogInPlace() {
    const cat = state.catalog;
    // Liste boş olsa da yenilenir: arama henüz sonuç vermemişken eklenen kitap da görünmeli.
    if (!isCatalogView() || cat.loading) return;
    const token = cat.token;
    const params = new URLSearchParams({ offset: '0', limit: String(Math.min(100, Math.max(cat.ids.length, PAGE_SIZE))) });
    if (state.query) params.set('q', state.query);
    if (state.genre !== 'all') params.set('genre', state.genre);
    if (state.view === 'author') params.set('author', state.author);
    const data = await api.get(`books?${params}`);
    if (token !== cat.token) return; // bu arada arama değişti
    rememberBooks(data.items);
    cat.ids = data.items.map(b => b.id);
    cat.total = data.total;
    cat.done = cat.ids.length >= data.total;
  }

  let detailDeferred = false;
  async function refreshDetail() {
    if (detailPage.hidden || !state.detailId) return;
    try {
      const data = await api.get(`books/${state.detailId}`);
      rememberBooks([data.book]);
      detailReviews = data.reviews;
    } catch { return; } // kitap arşivlenmiş olabilir; açık sayfa olduğu gibi kalır
    // Öğrenci yorum yazıyorsa ekran yazdığı yerde bozulmasın; alandan çıkınca güncellenir.
    if (document.activeElement?.id === 'reviewText') { detailDeferred = true; return; }
    detailDeferred = false;
    renderDetail();
  }
  detailPage.addEventListener('focusout', () => setTimeout(() => { if (detailDeferred && document.activeElement?.id !== 'reviewText') { detailDeferred = false; renderDetail(); } }, 0));

  async function liveRefresh(topics) {
    const has = (...names) => topics.has('*') || names.some(n => topics.has(n));
    const jobs = [];
    if (has('circulation', 'catalog', 'reviews', 'settings', 'me')) jobs.push(loadState());
    if (has('circulation', 'catalog', 'reviews')) jobs.push(refreshCatalogInPlace(), refreshDetail());
    if (has('catalog')) jobs.push(loadGenres());
    if (has('events')) jobs.push(loadUpcomingEvents().then(renderEventExtras));
    await Promise.allSettled(jobs);
    if (has('events') && !eventsPage.hidden) renderEvents({ silent: true });
    render();
  }

  async function start() {
    const { user } = await api.get('auth/me');
    state.user = user;
    loadSeen();
    updateProfileSummary();
    await Promise.all([loadState(), loadGenres(), loadUpcomingEvents().catch(() => {})]);
    renderEventExtras();
    render();
    loadCatalogPage(true);
    subscribeLive(liveRefresh);
  }

  // Geri sayımlar her dakika güncellenir; durum (ör. görevli teslimi onayladıysa) 2 dakikada bir sunucudan yenilenir.
  setInterval(() => { if (!document.hidden) render(); }, 60 * 1000);
  setInterval(async () => {
    if (document.hidden || !state.user) return;
    try { await Promise.all([loadState(), loadUpcomingEvents()]); renderEventExtras(); render(); } catch { /* bağlantı geçici olarak kopmuş olabilir */ }
  }, 2 * 60 * 1000);
  document.addEventListener('visibilitychange', async () => {
    if (document.hidden || !state.user) return;
    try { await loadState(); render(); } catch { /* yok say */ }
  });

  start().catch(err => { if (err.status !== 401 && err.status !== 403) notify(err.message, true); });
})();
