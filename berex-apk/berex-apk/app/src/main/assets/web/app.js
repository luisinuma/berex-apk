'use strict';
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];

const QUALITIES = {
  mp4: [['360', '360p'], ['480', '480p'], ['720', '720p HD'], ['1080', '1080p Full HD'], ['1440', '2K (1440p)'], ['2160', '4K (2160p)']],
  mp3: [['128', '128 kbps'], ['192', '192 kbps'], ['320', '320 kbps']],
  srt: [['es', 'Español'], ['en', 'Inglés'], ['pt', 'Portugués']]
};
const PLATFORMS = {
  youtube: ['youtube.com', 'youtu.be'], facebook: ['facebook.com', 'fb.watch'],
  instagram: ['instagram.com'], tiktok: ['tiktok.com'], pinterest: ['pinterest.com', 'pin.it'],
  soundcloud: ['soundcloud.com']
};
const HISTORY_KEY = 'berex.history';
const MAX_PARALLEL = 2;

let simulation = true;
let lanUrl = null;
let current = null; // metadatos del enlace analizado
const queue = [];

/* ---------- utilidades ---------- */
const store = {
  get(key, fallback) { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } },
  set(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* almacenamiento bloqueado */ } }
};

function detect(raw) {
  try {
    const u = new URL(raw.trim());
    if (!['http:', 'https:'].includes(u.protocol)) return null;
    const host = u.hostname.toLowerCase();
    const found = Object.entries(PLATFORMS).find(([, hs]) => hs.some(h => host === h || host.endsWith('.' + h)));
    return found ? found[0] : null;
  } catch { return null; }
}

function youtubeId(raw) {
  const m = raw.match(/(?:youtu\.be\/|[?&]v=|\/shorts\/|\/embed\/|\/live\/)([\w-]{11})/);
  return m ? m[1] : null;
}

function seconds(value) {
  const s = value.trim();
  if (!s) return null;
  if (!/^(\d{1,3}:)?([0-5]?\d:)?\d{1,6}(\.\d+)?$/.test(s)) return NaN;
  return s.split(':').reduce((a, p) => a * 60 + Number(p), 0);
}

const clock = s => new Date(s * 1000).toISOString().slice(s >= 3600 ? 11 : 14, 19);

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter(Boolean));
  return node;
}

let toastTimer;
function toast(message, isError = false) {
  const t = $('#toast');
  t.textContent = message;
  t.className = 'toast' + (isError ? ' error' : '');
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 3500);
}

/* ---------- navegación, menú y tema ---------- */
function setDrawer(open) {
  $('#drawer').classList.toggle('open', open);
  $('#drawer').inert = !open;
  $('#scrim').hidden = !open;
  $('#menuBtn').setAttribute('aria-expanded', String(open));
}

function go(view) {
  $$('.view').forEach(v => { v.hidden = v.id !== 'view-' + view; });
  $$('.bottombar button').forEach(b => b.classList.toggle('active', b.dataset.go === view));
  setDrawer(false);
  if (view === 'vault') renderHistory();
  if (view === 'videos' && !feed) runSearch('Música', false);
  window.scrollTo(0, 0);
}

function setTheme(theme) {
  document.documentElement.dataset.theme = theme;
  store.set('berex.look', theme);
}

/* ---------- conexión con el backend ---------- */
// En tu equipo o red local, un servidor apagado es un error: no se simula la descarga.
const isLocalServer = () => /^(localhost|127\.0\.0\.1|192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(location.hostname);
const OFFLINE = 'La aplicación todavía no está lista. Ciérrala y vuelve a abrirla.';
async function fetchJson(url, options = {}, timeout = 65000) {
  const res = await fetch(url, { ...options, signal: AbortSignal.timeout(timeout) });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Error del servidor');
  return data;
}

// Un estado correcto se recuerda 30 s para que tocar un botón responda al instante.
let checkedAt = 0, checking = null;
function checkBackend() {
  if (!simulation && Date.now() - checkedAt < 30000) return Promise.resolve();
  checking ||= probeBackend().finally(() => { checking = null; });
  return checking;
}

async function probeBackend() {
  const pill = $('#status');
  try {
    const h = await fetchJson('/api/health', {}, 130000);
    simulation = false;
    lanUrl = h.lanUrl;
    const ready = h.ytdlp && h.ffmpeg;
    checkedAt = ready ? Date.now() : 0;
    const missing = [!h.ytdlp && 'yt-dlp', !h.ffmpeg && 'ffmpeg'].filter(Boolean);
    pill.textContent = ready ? 'Conectado' : `Falta ${missing.join(' y ')}`;
    pill.className = 'pill' + (ready ? '' : ' warn');
  } catch {
    simulation = true;
    checkedAt = 0;
    pill.textContent = isLocalServer() ? 'Servidor apagado' : 'Simulación';
    pill.className = 'pill ' + (isLocalServer() ? 'warn' : 'sim');
  }
}

/* ---------- opciones y vista previa ---------- */
const selectedType = () => $('input[name="type"]:checked').value;

function fillQualities() {
  const type = selectedType();
  $('#qualityLabel').textContent = type === 'srt' ? 'Idioma' : 'Calidad';
  $('#quality').replaceChildren(...QUALITIES[type].map(([value, text]) => new Option(text, value)));
  $('#quality').value = { mp4: '720', mp3: '192', srt: 'es' }[type];
  updateTikTok();
}

function updateTikTok() {
  $('#nowmRow').hidden = !(detect($('#url').value) === 'tiktok' && selectedType() === 'mp4');
  $('#watchBtn').hidden = detect($('#url').value) !== 'youtube';
}

function onUrlInput() {
  const platform = detect($('#url').value);
  $$('#platforms button').forEach(s => s.classList.toggle('on', s.dataset.p === platform));
  updateTikTok();
  if (current && current.url !== $('#url').value.trim()) {
    current = null;
    $('#preview').hidden = true;
    $('#media').replaceChildren();
  }
}

async function analyze() {
  const url = $('#url').value.trim();
  const platform = detect(url);
  if (!platform) return toast('Pega un enlace de YouTube, Facebook, Instagram, TikTok, Pinterest o SoundCloud.', true);

  const button = $('#infoBtn');
  button.disabled = true;
  button.textContent = 'Analizando…';
  $('#preview').hidden = true;
  $('#skeleton').hidden = false;
  try {
    await checkBackend();
    if (simulation && isLocalServer()) throw new Error(OFFLINE);
    if (simulation) await new Promise(done => setTimeout(done, 1200));
    const ytId = youtubeId(url);
    const info = simulation
      ? { title: `Video de ejemplo (${platform})`, uploader: 'Modo simulación', duration: 212,
          thumbnail: ytId ? `https://i.ytimg.com/vi/${ytId}/hqdefault.jpg` : '', maxHeight: null }
      : await fetchJson('/api/info', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url }) });
    if ($('#url').value.trim() !== url) return;
    current = { ...info, url, platform };
    renderPreview();
  } catch (err) {
    toast(err.message, true);
  } finally {
    $('#skeleton').hidden = true;
    button.disabled = false;
    button.textContent = 'Analizar enlace';
  }
}

function renderPreview() {
  const media = $('#media');
  media.replaceChildren();
  if (current.thumbnail) media.append(el('img', { src: current.thumbnail, alt: 'Miniatura', referrerPolicy: 'no-referrer', onerror() { this.remove(); } }));
  $('#title').textContent = current.title;
  $('#meta').textContent = [current.uploader, current.duration ? clock(current.duration) : '',
    current.maxHeight ? `máx. ${current.maxHeight}p` : ''].filter(Boolean).join(' · ');
  $('#playBtn').hidden = !(current.platform === 'youtube' && youtubeId(current.url));
  // Oculta calidades que el video no tiene.
  $$('#quick [data-type="mp4"]').forEach(b => {
    b.hidden = Number(b.dataset.q) > 720 && !!current.maxHeight && current.maxHeight < Number(b.dataset.q);
  });
  $('#preview').hidden = false;
}

function play() {
  const range = trimValues();
  if (!range) return;
  const a = seconds(range.start), b = seconds(range.end);
  // "#t=inicio,fin" hace que el reproductor muestre solo el fragmento elegido.
  const fragment = a !== null || b !== null ? `#t=${a ?? 0}${b !== null ? ',' + b : ''}` : '';
  watchVideo({ url: current.url, title: current.title }, fragment);
}

function showQr(text) {
  const box = $('#qrBox');
  box.replaceChildren();
  if (window.QRCode) new QRCode(box, { text, width: 220, height: 220, correctLevel: QRCode.CorrectLevel.M });
  else box.textContent = 'No se cargó la librería QR (revisa tu internet).';
  $('#qrText').textContent = text;
  $('#qrModal').showModal();
}

/* ---------- reproductor sin anuncios ---------- */
let playerFallback = null;
let currentSource = '';
let playing = null;
let playlist = [], position = 0, failures = 0;
// Modo música: solo suena el audio, así sigue con la pantalla del celular apagada.
let audioMode = store.get('berex.audio', false);
let repeatOne = store.get('berex.loop', false); // repetir la canción que suena
const media = () => $(audioMode ? '#audio' : '#player');

function unload(element) {
  Tracks.stop(element);
  element.pause();
  element.removeAttribute('src');
  element.load();
}

function loadSource(at = 0) {
  unload($(audioMode ? '#player' : '#audio'));
  const element = media();
  Tracks.play(element, at ? `${currentSource.split('#')[0]}#t=${Math.floor(at)}` : currentSource);
}

function paintPlayer() {
  $('#player').hidden = audioMode || !currentSource;
  $('#audio').hidden = !audioMode || !currentSource;
  $('#cover').hidden = !(audioMode && playing?.thumbnail);
  if (playing?.thumbnail) $('#cover').src = playing.thumbnail;
  UI.set($('#modeBtn'), audioMode ? 'film' : 'music', audioMode ? 'Ver video' : 'Modo música');
  $('#loopBtn').hidden = !currentSource;
  $('#loopBtn').setAttribute('aria-pressed', String(repeatOne));
  UI.set($('#loopBtn'), 'repeat', repeatOne ? 'Repitiendo' : 'Repetir');
  $('#modeBtn').hidden = !currentSource;
  $('#pipBtn').hidden = audioMode || !currentSource || !document.pictureInPictureEnabled;
  $('#prevBtn').hidden = $('#nextBtn').hidden = !playing || playlist.length < 2;
  $('#playerDownload').hidden = !playing;
}

function openPlayer(title, source, onFail = null) {
  window.DJ?.pause();
  window.Mixer?.pause();
  const dialog = $('#playerModal');
  playerFallback = onFail;
  playing = null;
  currentSource = source && source.startsWith('/files/') ? source + '?play=1' : source || '';
  $('#playerTitle').textContent = title;
  $('#playerNote').textContent = currentSource ? 'Cargando…'
    : 'En la demo no hay video. Con el servidor en tu equipo, se reproduce aquí sin anuncios.';
  if (!dialog.open) dialog.showModal();
  paintPlayer();
  if (currentSource) loadSource();
}

function closePlayer() {
  if ($('#playerModal').open) return; // solo cambió entre grande y minimizado
  unload($('#player'));
  unload($('#audio'));
  playing = null;
  currentSource = '';
  $('#playerModal').classList.remove('mini');
  if ('mediaSession' in navigator) navigator.mediaSession.metadata = null;
}

function setMini(mini) {
  const dialog = $('#playerModal');
  dialog.close();
  dialog.classList.toggle('mini', mini);
  if (mini) dialog.show(); else dialog.showModal();
  UI.set($('#miniBtn'), mini ? 'expand' : 'minus', mini ? 'Ampliar' : 'Minimizar');
}

// Título y botones en la pantalla de bloqueo y en las notificaciones.
function setMediaSession(video) {
  if (!('mediaSession' in navigator)) return;
  navigator.mediaSession.metadata = new MediaMetadata({
    title: video.title, artist: video.channel || 'BEREX TUBE',
    artwork: video.thumbnail ? [{ src: video.thumbnail, sizes: '320x180', type: 'image/jpeg' }] : []
  });
  const actions = { play: () => media().play(), pause: () => media().pause(), previoustrack: () => playStep(-1), nexttrack: () => playStep(1) };
  for (const [name, handler] of Object.entries(actions)) navigator.mediaSession.setActionHandler(name, handler);
}

/* ---------- videos (YouTube sin anuncios) ---------- */
function prepareAndWatch(video) {
  // Alternativa si la reproducción al instante falla: descargar y luego abrir.
  addJob({ url: video.url, title: video.title, start: '', end: '', type: 'mp4', quality: '480', nowm: false, watch: true });
  go('downloads');
}

async function watchVideo(video, fragment = '') {
  // Si viene de los resultados, al terminar sigue con la siguiente.
  playlist = feed?.items.includes(video) ? feed.items : [video];
  position = playlist.indexOf(video);
  failures = 0;
  await playCurrent(fragment);
}

async function playCurrent(fragment = '', automatic = false) {
  const video = playlist[position];
  await checkBackend();
  if (simulation && isLocalServer()) return toast(OFFLINE, true);
  const source = simulation ? '' : `/api/stream?id=${youtubeId(video.url)}${window.Saver?.param() || ''}${fragment}`;
  openPlayer(video.title, source, simulation ? null : () => {
    if (automatic && ++failures <= 3) return playStep(1);
    $('#playerModal').close();
    toast('No se pudo abrir al instante. Preparando el video…');
    prepareAndWatch(video);
  });
  playing = video;
  paintPlayer();
  setMediaSession(video);
  const next = playlist[position + 1];
  if (next && !simulation && !window.Saver?.active()) fetch('/api/prepare?id=' + youtubeId(next.url)).catch(() => {});
}

async function playStep(step) {
  if (step > 0 && position + 1 >= playlist.length && playlist === feed?.items && feed.more) await loadMore();
  const target = position + step;
  if (target < 0 || target >= playlist.length) return;
  position = target;
  await playCurrent('', true);
}

const compact = new Intl.NumberFormat('es', { notation: 'compact' });
const ARROW = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M11 3h2v9.2l3.6-3.6L18 10l-6 6-6-6 1.4-1.4 3.6 3.6zM4 19h16v2H4z"/></svg>';

function resultRow(item) {
  const isList = item.kind === 'list';
  const meta = isList ? 'Lista de reproducción'
    : [item.duration ? clock(item.duration) : '', item.views ? `${compact.format(item.views)} visualizaciones` : ''].filter(Boolean).join(' · ');
  return el('li', { className: 'result' },
    el('button', { type: 'button', className: 'watch', onclick: () => isList ? openBrowse(item.id, item.title) : watchVideo(item) },
      el('span', { className: 'thumb' },
        item.thumbnail && el('img', { src: item.thumbnail, alt: '', loading: 'lazy', referrerPolicy: 'no-referrer', onerror() { this.remove(); } }),
        isList && el('small', { textContent: 'LISTA' })),
      el('span', { className: 'txt' },
        el('strong', { textContent: item.title }),
        el('span', { textContent: item.channel }),
        el('span', { textContent: meta }))),
    !isList && el('button', { type: 'button', className: 'dl', ariaLabel: 'Descargar ' + item.title, innerHTML: ARROW, onclick: () => openSheet(item) }),
    !isList && favButton(item));
}

/* ---------- favoritos ---------- */
const FAV_KEY = 'berex.favs';
const isFav = id => store.get(FAV_KEY, []).some(f => f.id === id);
function favButton(item) {
  const button = el('button', { type: 'button', className: 'fav', ariaLabel: 'Favorito: ' + item.title });
  const paint = () => {
    const on = isFav(item.id);
    UI.set(button, 'star');
    button.setAttribute('aria-pressed', String(on));
  };
  button.onclick = () => {
    const favs = store.get(FAV_KEY, []);
    store.set(FAV_KEY, isFav(item.id) ? favs.filter(f => f.id !== item.id) : [item, ...favs].slice(0, 200));
    paint();
  };
  paint();
  return button;
}

function showFavorites() {
  const favs = store.get(FAV_KEY, []);
  if (!favs.length) return toast('Toca la estrella de un video para guardarlo aquí.');
  previousFeed = null;
  hideSuggestions();
  feed = { endpoint: '', page: 1, more: false, busy: false, failed: false, seen: new Set(favs.map(f => f.id)), items: favs };
  setSearchChrome(false);
  $('#tabs').hidden = true;
  $('#channel').hidden = true;
  $('#searching').hidden = true;
  $('#loadMore').hidden = true;
  $('#results').replaceChildren(...favs.map(resultRow));
}

/* ---------- temporizador de apagado ---------- */
let sleepAt = 0, sleepClock = null;
function setTimer(minutes) {
  clearInterval(sleepClock);
  sleepAt = minutes ? Date.now() + minutes * 60_000 : 0;
  const label = () => {
    const left = Math.ceil((sleepAt - Date.now()) / 60_000);
    UI.set($('#timerBtn'), 'timer', sleepAt ? `Temporizador (${left} min)` : 'Temporizador');
  };
  label();
  if (!sleepAt) return;
  sleepClock = setInterval(() => {
    if (Date.now() < sleepAt) return label();
    setTimer(0);
    if ($('#playerModal').open) $('#playerModal').close();
    window.DJ?.pause();
    window.Mixer?.pause();
    toast('Temporizador: música apagada.');
  }, 1000);
}

/* Una "lista de resultados" que se va llenando por páginas. */
let feed = null;
let lastQuery = '';
let previousFeed = null; // resultados guardados al entrar a un canal o lista

function openFeed(endpoint) {
  feed = { endpoint, page: 0, more: true, busy: false, failed: false, seen: new Set(), items: [] };
  $('#results').replaceChildren();
  return loadMore();
}

// Deja listos los primeros videos para que abran casi al instante (de uno en uno).
async function prepareFirst(f) {
  if (simulation || !f) return;
  for (const video of f.items.slice(0, 3)) {
    if (f !== feed || $('#playerModal').open || window.Saver?.active()) return;
    await fetch(`/api/prepare?wait=1&id=${youtubeId(video.url)}`).catch(() => {});
  }
}

function samplePage() {
  return { more: false, items: [1, 2, 3, 4].map(n => ({ kind: 'video', id: `ejemplo012${n}`, title: `Resultado de ejemplo ${n}: ${lastQuery}`,
    channel: 'Modo simulación', duration: 180 + n * 25, views: n * 12500, url: `https://youtu.be/ejemplo012${n}`, thumbnail: '' })) };
}

async function loadMore() {
  const f = feed;
  if (!f || f.busy || !f.more) return;
  f.busy = true;
  f.failed = false;
  $('#searching').hidden = false;
  $('#loadMore').hidden = true;
  try {
    await checkBackend();
    if (simulation && isLocalServer()) throw new Error(OFFLINE);
    const data = simulation ? samplePage() : await fetchJson(`${f.endpoint}&page=${f.page + 1}`);
    if (f !== feed) return; // ya se pidió otra cosa
    f.page++;
    f.more = data.more;
    const fresh = data.items.filter(item => !f.seen.has(item.id));
    fresh.forEach(item => f.seen.add(item.id));
    f.items.push(...fresh.filter(item => item.kind === 'video'));
    $('#results').append(...fresh.map(resultRow));
    if (!f.seen.size) toast('No se encontraron resultados.');
  } catch (err) {
    if (f !== feed) return;
    f.failed = true; // no reintenta solo; se toca "Cargar más"
    toast(err.message, true);
  } finally {
    f.busy = false;
    if (f === feed) {
      $('#searching').hidden = true;
      $('#loadMore').hidden = !f.more;
    }
  }
}

const plain = text => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

async function showChannel(q) {
  const box = $('#channel');
  box.hidden = true;
  if (simulation) return;
  try {
    const { channel } = await fetchJson('/api/channel?q=' + encodeURIComponent(q));
    // Solo se muestra si el nombre del canal coincide con lo buscado.
    if (q !== lastQuery || previousFeed || !channel || !channel.name) return;
    if (!plain(channel.name).includes(plain(q)) && !plain(q).includes(plain(channel.name))) return;
    box.replaceChildren(
      channel.thumbnail ? el('img', { src: channel.thumbnail, alt: '', referrerPolicy: 'no-referrer' }) : el('i'),
      el('span', {}, el('strong', { textContent: channel.name }),
        el('span', { className: 'muted', textContent: channel.followers ? `${compact.format(channel.followers)} suscriptores` : 'Canal' })),
      el('em', { textContent: 'VER TODO ›' }));
    box.onclick = () => openBrowse(channel.id, `Todos los videos de ${channel.name}`);
    box.hidden = false;
  } catch { /* sin canal: quedan los videos */ }
}

function setSearchChrome(browsing, title = '') {
  $('#backBtn').hidden = !browsing;
  $('#feedTitle').hidden = !browsing;
  $('#feedTitle').textContent = title;
  $('#tabs').hidden = browsing;
  $('#topics').hidden = browsing || !!$('#query').value;
}

async function runSearch(q, tabs = true) {
  lastQuery = q;
  previousFeed = null;
  hideSuggestions();
  setSearchChrome(false);
  $('#tabs').hidden = !tabs;
  $$('#tabs [data-tab]').forEach(b => b.classList.toggle('active', b.dataset.tab === 'videos'));
  $('#channel').hidden = true;
  // Primero los resultados; el canal y la preparación van después para no estorbarlos.
  await openFeed('/api/search?kind=videos&q=' + encodeURIComponent(q));
  if (lastQuery !== q) return;
  if (tabs) showChannel(q);
  prepareFirst(feed);
}

function openBrowse(id, title) {
  previousFeed ||= { feed, rows: [...$('#results').children], channel: !$('#channel').hidden };
  $('#channel').hidden = true;
  setSearchChrome(true, title);
  openFeed('/api/browse?id=' + encodeURIComponent(id));
  window.scrollTo(0, 0);
}

function goBack() {
  if (!previousFeed) return;
  feed = previousFeed.feed;
  $('#results').replaceChildren(...previousFeed.rows);
  $('#channel').hidden = !previousFeed.channel;
  previousFeed = null;
  setSearchChrome(false);
  $('#searching').hidden = true;
  $('#loadMore').hidden = !feed.more;
}

/* ---------- sugerencias al escribir ---------- */
let suggestTimer;
function hideSuggestions() {
  clearTimeout(suggestTimer);
  $('#suggestions').hidden = true;
}

function choose(q) {
  $('#query').value = q;
  $('#query').blur();
  runSearch(q);
}

function onQueryInput() {
  clearTimeout(suggestTimer);
  const q = $('#query').value.trim();
  if (!q) $('#topics').hidden = false;
  if (!q || detect(q)) return hideSuggestions();
  suggestTimer = setTimeout(async () => {
    if (simulation) return;
    try {
      const { suggestions } = await fetchJson('/api/suggest?q=' + encodeURIComponent(q), {}, 6000);
      if ($('#query').value.trim() !== q) return;
      $('#suggestions').replaceChildren(...suggestions.map(text =>
        el('li', {}, el('button', { type: 'button', innerHTML: UI.icon('search'), onclick: () => choose(text) }, el('span', { textContent: text })))));
      $('#suggestions').hidden = !suggestions.length;
    } catch { hideSuggestions(); }
  }, 250);
}

function searchVideos(event) {
  event.preventDefault();
  const q = $('#query').value.trim();
  if (!q) return toast('Escribe qué quieres buscar.', true);
  if (detect(q)) { $('#url').value = q; onUrlInput(); go('home'); return analyze(); }
  choose(q);
}

/* ---------- cola de descargas ---------- */
function options(url, title, start = '', end = '') {
  return {
    url, title, start, end,
    type: selectedType(), quality: $('#quality').value,
    nowm: detect(url) === 'tiktok' && $('#nowm').checked
  };
}

function addJob(opts) {
  queue.unshift({ ...opts, id: Date.now() + Math.random(), state: 'waiting', stage: 'En espera', percent: 0, source: null, timer: null });
  renderQueue();
  pumpQueue();
  return queue.find(j => j.state !== 'removed' && j.url === opts.url && j.type === opts.type && j.quality === opts.quality);
}

/* ---------- ventana "Descargando…" ---------- */
let shown = null; // la descarga que se ve en la ventana

function showDownload(job) {
  shown = job;
  paintDownload(job);
  if (job.state !== 'removed' && !$('#dlBox').open) $('#dlBox').showModal();
}

function paintDownload(job) {
  if (job !== shown) return;
  const done = job.state === 'done', failed = job.state === 'error';
  if (done && job.watch) return $('#dlBox').close(); // se abre el reproductor
  const percent = Math.round(job.percent || 0);
  $('#dlHead').textContent = done ? '¡Descarga completada!' : failed ? 'No se pudo descargar'
    : job.watch ? 'Preparando el video…' : 'Descargando…';
  $('#dlName').textContent = job.title === job.url && job.name ? job.name : job.title;
  $('#dlBox').dataset.state = done ? 'done' : failed ? 'error' : percent ? 'busy' : 'wait';
  $('#dlFill').style.width = done ? '100%' : percent ? `${percent}%` : '';
  $('#dlPercent').textContent = done ? '100%' : failed || !percent ? '' : `${percent}%`;
  $('#dlInfo').textContent = done ? (window.Android ? 'Guardado en Descargas/BerexTube' : 'Archivo listo en Descargas')
    : [job.type.toUpperCase() + ' ' + job.quality + (job.type === 'mp3' ? 'k' : job.type === 'mp4' ? 'p' : ''), job.stage, job.extra].filter(Boolean).join(' · ');
  $('#dlCancel').textContent = done || failed ? 'Cerrar' : 'Cancelar';
  $('#dlOk').textContent = done ? 'Ver en Descargas' : failed ? 'Reintentar' : 'Ocultar';
}

$('#dlCancel').onclick = () => {
  if (shown && shown.state !== 'done' && shown.state !== 'error') removeJob(shown);
  $('#dlBox').close();
};
$('#dlOk').onclick = () => {
  const job = shown;
  if (job?.state === 'error') { removeJob(job); return showDownload(addJob({ ...job, row: null })); }
  $('#dlBox').close();
  if (job?.state === 'done') {
    if ($('#playerModal').open) $('#playerModal').close();
    go('downloads');
  }
};

// Lee y valida el recorte; devuelve null si está mal escrito.
function trimValues() {
  const start = $('#start').value.trim(), end = $('#end').value.trim();
  const a = seconds(start), b = seconds(end);
  if (Number.isNaN(a) || Number.isNaN(b)) return toast('Usa el formato mm:ss o hh:mm:ss.', true), null;
  if (b !== null && b <= (a ?? 0)) return toast('El fin debe ser mayor que el inicio.', true), null;
  if (current?.duration && a !== null && a >= current.duration) return toast('El inicio supera la duración.', true), null;
  return { start, end };
}

function downloadOne(watch = false) {
  const url = $('#url').value.trim();
  if (!detect(url)) return toast('Pega un enlace válido.', true);
  const range = trimValues();
  if (!range) return;
  const job = options(url, current?.url === url ? current.title : url, range.start, range.end);
  job.thumbnail = current?.url === url ? current.thumbnail : '';
  if (watch) {
    // MP4 de hasta 1080p para que cualquier navegador pueda reproducirlo.
    const quality = job.type === 'mp4' ? String(Math.min(Number(job.quality), 1080)) : '720';
    Object.assign(job, { type: 'mp4', quality, watch: true });
    toast('Preparando el video. Se abrirá al terminar.');
  }
  go('downloads');
  showDownload(addJob(job));
}

/* ---------- descarga en un toque ---------- */
function quickDownload(video, type, quality) {
  // El recorte solo se aplica al enlace que está en Inicio.
  const fromHome = $('#url').value.trim() === video.url && !$('#view-home').hidden;
  const range = fromHome ? trimValues() : { start: '', end: '' };
  if (!range) return;
  if (fromHome) go('downloads');
  showDownload(addJob({ url: video.url, title: video.title, thumbnail: video.thumbnail, ...range, type, quality,
    nowm: detect(video.url) === 'tiktok' && $('#nowm').checked }));
}

function openSheet(video) {
  const choice = (type, quality, text) => {
    const b = el('button', { type: 'button', textContent: text, onclick: () => { $('#sheet').close(); quickDownload(video, type, quality); } });
    b.dataset.type = type;
    return b;
  };
  $('#sheetTitle').textContent = video.title;
  $('#sheetAudio').replaceChildren(...QUALITIES.mp3.map(([q, text]) => choice('mp3', q, 'MP3 ' + text)));
  $('#sheetVideo').replaceChildren(...QUALITIES.mp4
    .filter(([q]) => !video.maxHeight || Number(q) <= Math.max(720, video.maxHeight))
    .map(([q, text]) => choice('mp4', q, text)));
  $('#sheet').showModal();
}

const batchLinks = () => [...new Set($('#batch').value.split(/\s+/).filter(detect))];

function downloadBatch() {
  const links = batchLinks();
  if (!links.length) return toast('No hay enlaces válidos.', true);
  if (links.length > 20) return toast('Máximo 20 enlaces por lote.', true);
  links.reverse().forEach(url => addJob(options(url, url)));
  $('#batch').value = '';
  $('#batchCount').textContent = '0 enlaces válidos';
  go('downloads');
}

function pumpQueue() {
  let active = queue.filter(j => j.state === 'active').length;
  for (let i = queue.length - 1; i >= 0 && active < MAX_PARALLEL; i--) {
    if (queue[i].state !== 'waiting') continue;
    active++;
    startJob(queue[i]);
  }
}

async function startJob(job) {
  job.state = 'active';
  job.stage = 'Conectando';
  renderQueue();
  await checkBackend();
  if (job.state !== 'active') return; // cancelada mientras conectaba
  if (simulation && isLocalServer()) return failJob(job, OFFLINE);
  if (simulation) return simulate(job);

  const params = new URLSearchParams({
    url: job.url, type: job.type, start: job.start, end: job.end,
    ...(job.type === 'srt' ? { lang: job.quality } : { quality: job.quality }),
    nowm: job.nowm ? '1' : '0'
  });
  const source = new EventSource('/api/download?' + params);
  job.source = source;
  const update = e => {
    const data = JSON.parse(e.data);
    Object.assign(job, { stage: data.stage, percent: data.percent, extra: data.speed ? `${data.speed} · ETA ${data.eta}` : '' });
    updateRow(job);
  };
  source.addEventListener('status', update);
  source.addEventListener('progress', update);
  source.addEventListener('done', e => {
    const data = JSON.parse(e.data);
    source.close();
    finishJob(job, { name: data.name, fileUrl: data.url, size: data.size });
  });
  source.addEventListener('fail', e => { source.close(); failJob(job, JSON.parse(e.data).message); });
  // Sin close(), EventSource reconectaría y repetiría la descarga.
  source.onerror = () => { source.close(); failJob(job, 'Se perdió la conexión con el servidor.'); };
}

function simulate(job) {
  // Recorre las mismas etapas que el servidor para mostrar cada animación.
  const stageFor = p => {
    if (p < 8) return 'Preparando';
    if (p < 60) return job.start || job.end ? 'Recortando' : 'Descargando';
    if (p < 80 && job.type === 'mp4') return 'Uniendo audio y video';
    return 'Convirtiendo con ffmpeg';
  };
  job.timer = setInterval(() => {
    job.percent = Math.min(100, job.percent + 1 + Math.random() * 2);
    job.stage = stageFor(job.percent);
    updateRow(job);
    if (job.percent >= 100) {
      clearInterval(job.timer);
      finishJob(job, { name: `demo_${job.type}_${job.quality}.txt`, simulated: true });
    }
  }, 180);
}

function finishJob(job, result) {
  Object.assign(job, result, { state: 'done', percent: 100, stage: result.simulated ? 'Simulación completada' : 'Completada', extra: '' });
  const history = store.get(HISTORY_KEY, []);
  history.unshift({
    id: job.id, title: job.title === job.url && job.name && !job.simulated ? job.name : job.title,
    url: job.url, type: job.type, quality: job.quality, date: new Date().toISOString(),
    fileUrl: job.fileUrl || '', simulated: !!job.simulated
  });
  store.set(HISTORY_KEY, history.slice(0, 200));
  renderQueue();
  renderHistory();
  pumpQueue();
  if (job.watch) openPlayer(job.title, job.fileUrl);
  else if (job.fileUrl) window.Android?.save(job.fileUrl); // queda en Descargas
  if (job.type === 'mp3' && job.fileUrl && !job.watch) toAutoDj(job, true); // y lista en Auto DJ
}

// Nombre y portada con los que una descarga entra al Auto DJ.
function toAutoDj(job, auto) {
  const id = youtubeId(job.url), title = job.title === job.url ? job.name.replace(/\.[^.]+$/, '') : job.title;
  window.DJ.addFromUrl(job.fileUrl, `${title}.${job.type}`, id ? `https://i.ytimg.com/vi/${id}/mqdefault.jpg` : job.thumbnail, auto);
}

function failJob(job, message) {
  if (job.state !== 'active') return;
  Object.assign(job, { state: 'error', stage: message, extra: '' });
  renderQueue();
  pumpQueue();
}

function removeJob(job) {
  job.source?.close();
  clearInterval(job.timer);
  job.state = 'removed';
  queue.splice(queue.indexOf(job), 1);
  renderQueue();
  pumpQueue();
}

function demoFile(job) {
  const text = `ARCHIVO DE SIMULACIÓN (no es multimedia real)\nEnlace: ${job.url}\nFormato: ${job.type} ${job.quality}\n`;
  const href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
  el('a', { href, download: job.name }).click();
  setTimeout(() => URL.revokeObjectURL(href), 1000);
}

const button = (text, onclick, style = 'ghost', icon = '') => {
  const node = el('button', { className: 'btn ' + style, textContent: text, onclick });
  return icon ? UI.set(node, icon, text) : node;
};

function updateRow(job) {
  paintDownload(job);
  if (!job.row) return;
  FX.update(job.parts, job);
  job.row.querySelector('.info').textContent =
    [job.type.toUpperCase(), job.quality, job.stage, job.percent && job.state === 'active' ? `${Math.round(job.percent)}%` : '', job.extra]
      .filter(Boolean).join(' · ');
}

function renderQueue() {
  $('#queue').replaceChildren(...queue.map(job => {
    const actions = el('div', { className: 'actions' });
    if (job.state === 'done') {
      if (job.type === 'mp4' && (job.fileUrl || job.watch)) {
        actions.append(button('Ver', () => openPlayer(job.title, job.fileUrl), 'primary', 'play'));
      }
      actions.append(job.simulated
        ? button('Bajar archivo de prueba', () => demoFile(job), 'accent')
        : UI.set(el('a', { className: 'btn accent', href: job.fileUrl, download: '' }), 'download', 'Guardar archivo'));
      if (job.fileUrl && job.type !== 'srt') actions.append(button('Al Auto DJ', () => toAutoDj(job), 'ghost', 'headphones'));
      if (lanUrl && job.fileUrl) actions.append(button('QR archivo', () => showQr(lanUrl + job.fileUrl), 'ghost', 'qr'));
    }
    if (job.state === 'error') actions.append(button('Reintentar', () => { removeJob(job); addJob({ ...job, row: null }); }, 'primary'));
    actions.append(button(job.state === 'active' || job.state === 'waiting' ? 'Cancelar' : 'Quitar', () => removeJob(job)));
    job.parts = FX.row();
    job.row = el('li', { className: 'item ' + job.state },
      el('div', { className: 'job-head' }, job.parts.visual,
        el('div', {}, el('strong', { textContent: job.title }), el('p', { className: 'muted info' }))),
      job.parts.steps, job.parts.text, actions);
    updateRow(job);
    return job.row;
  }));
  $('#queueEmpty').hidden = queue.length > 0;
  const pending = queue.filter(j => j.state === 'active' || j.state === 'waiting').length;
  $('#badge').textContent = pending;
  $('#badge').hidden = !pending;
}

/* ---------- bóveda ---------- */
function renderHistory() {
  const term = $('#search').value.trim().toLowerCase();
  const type = $('#filter').value;
  const all = store.get(HISTORY_KEY, []);
  const items = all.filter(h => (!type || h.type === type) && h.title.toLowerCase().includes(term));
  $('#history').replaceChildren(...items.map(h => el('li', { className: 'item' },
    el('strong', { textContent: h.title }),
    el('p', { className: 'muted', textContent: `${h.type.toUpperCase()} · ${h.quality} · ${new Date(h.date).toLocaleString('es')}${h.simulated ? ' · Simulado' : ''}` }),
    el('div', { className: 'actions' },
      button('Usar de nuevo', () => { $('#url').value = h.url; onUrlInput(); go('home'); }, 'primary'),
      button('QR', () => showQr(h.url), 'ghost', 'qr'),
      h.type === 'mp4' && h.fileUrl && button('Ver', () => openPlayer(h.title, h.fileUrl), 'ghost', 'play'),
      h.fileUrl && el('a', { className: 'btn ghost', href: h.fileUrl, textContent: 'Archivo (temporal)' }),
      button('Eliminar', () => { store.set(HISTORY_KEY, store.get(HISTORY_KEY, []).filter(x => x.id !== h.id)); renderHistory(); })
    ))));
  $('#historyEmpty').hidden = items.length > 0;
}

/* ---------- eventos ---------- */
$('#menuBtn').onclick = () => setDrawer(true);
$('#scrim').onclick = () => setDrawer(false);
document.addEventListener('keydown', e => { if (e.key === 'Escape') setDrawer(false); });
$$('[data-go]').forEach(b => { b.onclick = () => go(b.dataset.go); });
$('#themeBtn').onclick = $('#themeQuick').onclick = () => setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
$('#url').oninput = onUrlInput;
$('#pasteBtn').onclick = async () => {
  try {
    $('#url').value = (await navigator.clipboard.readText()).trim();
    onUrlInput();
    analyze();
  } catch { toast('Mantén presionado el campo del enlace y elige Pegar.', true); }
};
$('#url').onpaste = () => setTimeout(() => { if (detect($('#url').value)) analyze(); });
$('#url').onkeydown = e => { if (e.key === 'Enter') analyze(); };
const SITES = { tiktok: 'https://www.tiktok.com/', instagram: 'https://www.instagram.com/', facebook: 'https://www.facebook.com/' };
$$('#platforms button[data-p]').forEach(b => {
  b.onclick = () => {
    if (b.dataset.p === 'youtube') return go('videos'); // YouTube se explora dentro de la app
    window.open(SITES[b.dataset.p], '_blank', 'noopener');
    toast('Copia el enlace del video, vuelve aquí y toca Pegar.');
  };
});
$$('#quick button').forEach(b => { b.onclick = () => quickDownload(current, b.dataset.type, b.dataset.q); });
$('#moreBtn').onclick = () => openSheet(current);
$('#playerDownload').onclick = () => openSheet(playing);
$('#infoBtn').onclick = analyze;
$('#playBtn').onclick = play;
$('#qrBtn').onclick = () => showQr(current.url);
$$('input[name="type"]').forEach(r => { r.onchange = fillQualities; });
$('#searchForm').onsubmit = searchVideos;
$('#downloadBtn').onclick = () => downloadOne();
$('#watchBtn').onclick = () => {
  const url = $('#url').value.trim();
  if (!youtubeId(url)) return downloadOne(true);
  watchVideo({ url, title: current?.url === url ? current.title : 'Video de YouTube' });
};
$('#playerClose').onclick = () => $('#playerModal').close();
$('#playerModal').onclose = closePlayer;
for (const element of [$('#player'), $('#audio')]) {
  element.onerror = () => {
    if (!element.getAttribute('src') || Tracks.recover(element)) return;
    if (playerFallback) return playerFallback();
    $('#playerNote').textContent = 'No se pudo reproducir. El archivo pudo expirar: descárgalo otra vez.';
  };
  element.oncanplay = () => { failures = 0; $('#playerNote').textContent = audioMode ? 'Modo música: puedes apagar la pantalla.'
      : [element.videoHeight && `Calidad ${Math.min(element.videoWidth, element.videoHeight)}p`, currentSource.includes('&low=1') && 'ahorro de datos'].filter(Boolean).join(' · '); };
  element.onended = () => {
    if (!repeatOne) return playStep(1);
    element.currentTime = 0;
    element.play().catch(() => { });
  };
}
$('#cover').onerror = () => { $('#cover').hidden = true; };
$('#prevBtn').onclick = () => playStep(-1);
$('#nextBtn').onclick = () => playStep(1);
$('#miniBtn').onclick = () => setMini(!$('#playerModal').classList.contains('mini'));
$('#loopBtn').onclick = () => {
  repeatOne = !repeatOne;
  store.set('berex.loop', repeatOne);
  paintPlayer();
};
$('#modeBtn').onclick = () => {
  const at = media().currentTime;
  audioMode = !audioMode;
  store.set('berex.audio', audioMode);
  paintPlayer();
  loadSource(at);
};
$('#pipBtn').onclick = async () => {
  try {
    await $('#player').requestPictureInPicture();
    setMini(true);
  } catch { toast('Espera a que el video empiece y vuelve a tocar Flotante.', true); }
};
$('#phoneBtn').onclick = async () => {
  setDrawer(false);
  await checkBackend();
  if (lanUrl) showQr(lanUrl);
  else toast('En la computadora cierra la ventana negra y abre CELULAR.', true);
};
$$('#topics button').forEach(b => { b.onclick = () => choose(b.textContent); });
$('#favBtn').onclick = showFavorites;
$('#timerBtn').onclick = () => { setDrawer(false); $('#timerModal').showModal(); };
$$('#timerModal [data-min]').forEach(b => { b.onclick = () => {
  setTimer(Number(b.dataset.min));
  $('#timerModal').close();
  toast(b.dataset.min === '0' ? 'Temporizador quitado.' : `La música se apagará en ${b.textContent}.`);
}; });
$('#query').oninput = onQueryInput;
$('#query').onkeydown = e => { if (e.key === 'Escape') hideSuggestions(); };
$('#backBtn').onclick = goBack;
$('#loadMore').onclick = loadMore;
// Carga la página siguiente al llegar al final.
new IntersectionObserver(entries => {
  if (entries[0].isIntersecting && feed && !feed.failed) loadMore();
}, { rootMargin: '200px' }).observe($('#loadMore'));
$$('#tabs button').forEach(b => {
  b.onclick = () => {
    if (b.dataset.ext) return void window.open(b.dataset.ext + encodeURIComponent(lastQuery), '_blank', 'noopener');
    $$('#tabs [data-tab]').forEach(x => x.classList.toggle('active', x === b));
    $('#channel').hidden = true;
    openFeed(`/api/search?kind=${b.dataset.tab}&q=${encodeURIComponent(lastQuery)}`);
    if (b.dataset.tab === 'videos') showChannel(lastQuery);
  };
});
$('#batch').oninput = () => { $('#batchCount').textContent = `${batchLinks().length} enlaces válidos`; };
$('#batchBtn').onclick = downloadBatch;
$('#clearDone').onclick = () => queue.filter(j => j.state === 'done' || j.state === 'error').forEach(removeJob);
$('#search').oninput = renderHistory;
$('#filter').onchange = renderHistory;
$('#clearHistory').onclick = () => {
  if (confirm('¿Borrar todo el historial de este navegador?')) { store.set(HISTORY_KEY, []); renderHistory(); }
};

FX.splash();
setTheme(store.get('berex.look', 'dark'));
fillQualities();
renderQueue();
renderHistory();
checkBackend();
// Accesos directos del icono instalado (#videos, #downloads…).
const startView = location.hash.slice(1);
if (['videos', 'batch', 'downloads', 'vault', 'more', 'dj'].includes(startView)) go(startView);
if (false) { // dentro de la APK no hace falta
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
