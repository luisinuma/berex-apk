'use strict';
/* Ajustes para la APK: portapapeles, guardar archivos, compartir y botón atrás. */
(() => {
  const read = async () => Android.clipboard();
  if (navigator.clipboard) navigator.clipboard.readText = read;
  else Object.defineProperty(navigator, 'clipboard', { value: { readText: read, writeText: async () => {} } });

  // "Guardar archivo" copia a Descargas del celular.
  document.addEventListener('click', async e => {
    const link = e.target.closest?.('a[href]');
    const href = link?.getAttribute('href') || '';
    if (href.startsWith('/files/')) {
      e.preventDefault();
      Android.save(href);
    } else if (href.startsWith('blob:')) {
      e.preventDefault();
      const name = link.download || 'mi_mix.webm';
      const reader = new FileReader();
      reader.onload = () => Android.saveBlob(name, reader.result.split(',')[1]);
      reader.readAsDataURL(await (await fetch(href)).blob());
    }
  }, true);

  /* ----- controles de bloqueo y pantalla apagada ----- */
  const handlers = {};
  const session = { metadata: null, playbackState: 'none', setActionHandler: (name, fn) => { handlers[name] = fn; } };
  try {
    Object.defineProperty(navigator, 'mediaSession', { value: session, configurable: true });
  } catch { /* el navegador no deja reemplazarlo */ }
  window.MediaMetadata = class { constructor(data) { Object.assign(this, data); } };

  const known = new Set();
  let resume = [], timer = 0;
  const playingNow = () => [...known].filter(m => !m.paused && !m.ended);
  const inMixer = m => !!m.closest?.('#djManual');
  const report = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      const on = playingNow();
      const video = document.getElementById('player');
      const title = on.some(inMixer) ? 'Mesa de mezcla' : session.metadata?.title || 'BEREX TUBE';
      Android.media?.(on.length > 0, title, on.includes(video) && !video.hidden);
    }, 150);
  };
  const watch = m => {
    if (!(m instanceof HTMLMediaElement) || known.has(m)) return;
    known.add(m);
    for (const name of ['playing', 'pause', 'ended', 'emptied']) m.addEventListener(name, report);
  };
  const nativePlay = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function (...args) { watch(this); report(); return nativePlay.apply(this, args); };
  document.addEventListener('play', e => { watch(e.target); report(); }, true);

  window.berexMedia = command => {
    const on = playingNow();
    if (command === 'pause') {
      if (on.length) resume = on;
      if (handlers.pause && !on.some(inMixer)) handlers.pause();
      else on.forEach(m => m.pause());
    } else if (command === 'play') {
      if (handlers.play && !resume.some(inMixer)) handlers.play();
      else resume.forEach(m => m.play().catch(() => {}));
    } else if (!on.some(inMixer) && !resume.some(m => inMixer(m) && !on.length)) {
      handlers[command === 'next' ? 'nexttrack' : 'previoustrack']?.();
    }
    report();
  };

  /* ----- ventana flotante ----- */
  const css = document.createElement('style');
  css.textContent = `
    body.pip #playerModal { position: fixed; inset: 0; width: 100vw; height: 100vh; max-width: none; max-height: none; margin: 0; padding: 0; border: 0; border-radius: 0; background: #000; z-index: 99; }
    body.pip #playerModal > :not(#player) { display: none !important; }
    body.pip #player { width: 100vw; height: 100vh; max-height: none; margin: 0; border-radius: 0; object-fit: contain; }`;
  document.head.append(css);
  window.berexPip = on => {
    document.body.classList.toggle('pip', on);
    document.getElementById('player').controls = !on;
  };
  Object.defineProperty(document, 'pictureInPictureEnabled', { value: true, configurable: true });
  document.getElementById('pipBtn').onclick = () => Android.floatVideo();

  /* ----- cuánto tarda en cargar cada video y por qué vía ----- */
  const video = document.getElementById('player');
  const note = document.getElementById('playerNote');
  let started = 0, clock = 0;
  const elapsed = () => Math.round((Date.now() - started) / 1000);
  for (const element of [video, document.getElementById('audio')]) {
    element.addEventListener('loadstart', () => {
      clearInterval(clock);
      if (!element.getAttribute('src')?.includes('/api/stream')) return;
      video.poster = playlist[position]?.thumbnail || ''; // la miniatura mientras carga
      started = Date.now();
      const id = new URL(element.src).searchParams.get('id');
      clock = setInterval(async () => {
        const running = clock;
        const how = await fetch('/api/how?id=' + id).then(r => r.json()).then(d => d.how).catch(() => '');
        if (clock === running) note.textContent = `Cargando… ${elapsed()} s${how ? ' · ' + how : ''}`;
      }, 1000);
    });
    // mientras suena una canción, se prepara la siguiente
    element.addEventListener('playing', () => {
      const next = playlist[position + 1];
      if (next && element.getAttribute('src')?.includes('/api/stream')) fetch('/api/prepare?full=1&id=' + youtubeId(next.url));
    });
    element.addEventListener('canplay', async () => {
      if (!clock) return;
      clearInterval(clock);
      clock = 0;
      const total = elapsed();
      const id = new URL(element.src).searchParams.get('id');
      const { how } = await (await fetch('/api/how?id=' + id)).json();
      note.textContent = `Listo en ${total} s · ${how}`;
    });
    for (const name of ['error', 'emptied']) element.addEventListener(name, () => { clearInterval(clock); clock = 0; });
  }

  window.berexShare = url => {
    go('home');
    document.getElementById('url').value = url;
    onUrlInput();
    analyze();
  };

  window.berexBack = () => {
    const dialog = document.querySelector('dialog[open]:not(.mini)');
    if (dialog) { dialog.close(); return true; }
    if (document.getElementById('drawer').classList.contains('open')) { setDrawer(false); return true; }
    if (document.body.classList.contains('mixing')) { document.getElementById('fullBtn').click(); return true; }
    if (document.getElementById('view-home').hidden) { go('home'); return true; }
    return false;
  };

  document.getElementById('phoneBtn').hidden = true;
  if (!window.speechSynthesis) document.getElementById('djAnnounce').closest('label').hidden = true;
})();
