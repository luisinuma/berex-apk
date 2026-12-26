'use strict';
/* Auto DJ: mezcla sola los MP3 y videos del propio equipo. Usa $, el, toast, clock y store de app.js. */
window.DJ = (() => {
  let tracks = [];
  let deck = null;      // lo que suena
  let old = null;       // lo que se va apagando durante la mezcla
  let fadeTimer = null;
  let failures = 0;
  const trail = [];     // ids ya sonados, para "anterior"
  const played = new Set();
  let shuffle = store.get('berex.dj.shuffle', false);
  let repeat = store.get('berex.dj.repeat', true);
  let mix = store.get('berex.dj.mix', 6);
  let announce = store.get('berex.dj.announce', false);
  let duck = 1;         // baja la música mientras habla el locutor
  let level = 1;        // avance de la mezcla (0 a 1)
  let speakTimer = null;

  let low = 1;          // baja mientras suena un spot
  function applyVolume() {
    if (deck) deck.media.volume = level * duck * low;
    if (old) old.media.volume = (1 - level) * duck * low;
  }

  const PHRASES = [
    'Sigue la fiesta en BEREX TUBE, ahora con {cancion}',
    'A continuación: {cancion}',
    'Estás escuchando BEREX TUBE. Suena {cancion}',
    'Subimos el volumen con {cancion}',
    'Para ti, con mucho cariño: {cancion}',
  ].join('\n');
  let phrases = store.get('berex.dj.phrases', PHRASES);
  let turn = 0;         // siguiente frase de la lista
  let speaking = 0;     // número del anuncio en curso

  let after = null;     // qué hacer cuando termine de hablar
  function quiet() {
    clearTimeout(speakTimer);
    duck = 1;
    applyVolume();
    const next = after;
    after = null;
    next?.();
  }

  function hush() {
    speaking++;
    if (window.Android?.stopSpeaking) window.Android.stopSpeaking();
    else window.speechSynthesis?.cancel();
    after = null; // se interrumpió: no se hace lo que venía después
    quiet();
  }

  // Quita lo que suena mal leído en voz alta: (Official Video), [HD], 1080p, guiones…
  const spokenName = name => name.replace(/[([{][^)\]}]*[)\]}]/g, ' ').replace(/\b\d{3,4}p\b|\b\d{2,3} ?kbps\b/gi, ' ')
    .replace(/[_\-|#]+/g, ' ').replace(/\s+/g, ' ').trim() || 'la siguiente canción';

  function nextPhrase(name) {
    const list = phrases.split('\n').map(line => line.trim()).filter(Boolean);
    const lines = list.length ? list : PHRASES.split('\n');
    return lines[turn++ % lines.length].replace(/\{canci[oó]n\}/gi, () => spokenName(name));
  }

  function voiceFailed() {
    toast('No se pudo usar la voz. En Ajustes del celular busca "Salida de texto a voz" e instala la voz en español.', true);
  }

  function speak(text, then) {
    hush();
    after = then || null;
    const id = speaking;
    duck = 0.25; // la música baja mientras habla
    applyVolume();
    speakTimer = setTimeout(quiet, Math.min(30000, 4000 + text.length * 100)); // por si no avisa al terminar
    if (window.Android?.speak) return window.Android.speak(text, id);
    if (!window.speechSynthesis) { quiet(); return voiceFailed(); }
    const speech = new SpeechSynthesisUtterance(text);
    speech.lang = 'es-ES';
    speech.onend = speech.onerror = () => { if (id === speaking) quiet(); };
    speechSynthesis.speak(speech);
  }

  window.berexSpoke = (id, ok) => {
    if (id !== speaking) return; // era un anuncio anterior
    quiet();
    if (!ok) voiceFailed();
  };

  /* ---------- "Mi propia radio": la hora y saludos entre canciones ---------- */
  let station = store.get('berex.dj.station', false);
  let stationName = store.get('berex.dj.stationName', 'Radio BEREX');
  let every = store.get('berex.dj.every', 3);
  let greetings = store.get('berex.dj.greetings', 'Saludos a toda nuestra gente de Yurimaguas\nGracias por acompañarnos\nEstás en la mejor sintonía');
  let songs = 0, greeted = 0;

  function timeWords(now = new Date()) {
    const h24 = now.getHours(), minutes = now.getMinutes(), h = h24 % 12 || 12;
    const part = h24 === 12 ? 'del mediodía' : h24 === 0 ? 'de la noche' : h24 < 6 ? 'de la madrugada'
      : h24 < 12 ? 'de la mañana' : h24 < 19 ? 'de la tarde' : 'de la noche';
    return `${h === 1 ? 'Es la una' : `Son las ${h}`}${minutes ? ` y ${minutes}` : ' en punto'} ${part}`;
  }

  function jingle() {
    const lines = greetings.split('\n').map(line => line.trim()).filter(Boolean);
    const hello = lines.length ? '. ' + lines[greeted++ % lines.length] : '';
    return `${timeWords()} en ${stationName.trim() || 'BEREX TUBE'}${hello}`;
  }

  function say(name) {
    if (window.Spots?.due()) return; // en esta canción va el spot
    const parts = [];
    if (station && songs++ % every === 0) parts.push(jingle());
    if (announce) parts.push(nextPhrase(name));
    if (parts.length) speak(parts.join('. '));
  }

  /* ---------- "Mi música": queda guardada en este equipo ---------- */
  let dbPromise;
  const openDb = () => dbPromise ||= new Promise((resolve, reject) => {
    const request = indexedDB.open('berex-dj', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('tracks', { keyPath: 'id', autoIncrement: true });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

  async function inStore(mode, action) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('tracks', mode);
      const request = action(tx.objectStore('tracks'));
      tx.oncomplete = () => resolve(request.result);
      tx.onerror = tx.onabort = () => reject(tx.error);
    });
  }

  async function add(name, blob, type) {
    const track = { name: name.replace(/\.[^.]+$/, ''), type, blob };
    try {
      track.id = await inStore('readwrite', s => s.add(track));
    } catch {
      track.id = Date.now() + Math.random();
      toast('No hay espacio para guardarla: solo estará hasta cerrar la app.', true);
    }
    tracks.push(track);
    render();
  }

  const typeOf = file => file.type || (/\.(mp4|webm|mkv|mov)$/i.test(file.name) ? 'video/mp4' : 'audio/mpeg');

  async function addFiles(files) {
    const media = [...files].filter(f => /^(audio|video)\//.test(typeOf(f)));
    for (const file of media) await add(file.name, file, typeOf(file));
    toast(media.length ? `Añadidas: ${media.length}` : 'Elige archivos de audio o video.', !media.length);
  }

  async function addFromUrl(url, name) {
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error();
      await add(name, await res.blob(), /\.mp4$/i.test(name) ? 'video/mp4' : 'audio/mpeg');
      toast('Añadida al Auto DJ.');
    } catch { toast('El archivo ya expiró. Descárgalo otra vez.', true); }
  }

  async function remove(track) {
    const wasPlaying = deck?.track === track;
    tracks = tracks.filter(t => t !== track);
    if (wasPlaying) stop();
    render();
    window.Mixer?.forget(track);
    try { await inStore('readwrite', s => s.delete(track.id)); } catch { /* solo estaba en memoria */ }
  }

  /* ---------- platos y mezcla ---------- */
  function drop(d) {
    if (!d) return;
    d.media.ontimeupdate = d.media.onended = d.media.onerror = d.media.onplay = d.media.onpause = null;
    d.media.pause();
    URL.revokeObjectURL(d.media.src);
    d.media.remove();
  }

  function endFade() {
    clearInterval(fadeTimer);
    drop(old);
    old = null;
    level = 1;
    applyVolume();
    if (deck) deck.media.style.opacity = 1;
  }

  function crossfade(seconds) {
    let elapsed = 0;
    fadeTimer = setInterval(() => {
      if (!deck || deck.media.paused) return; // en pausa la mezcla espera
      elapsed += 0.1;
      const k = Math.min(1, elapsed / seconds);
      level = k;
      applyVolume();
      deck.media.style.opacity = k;
      if (k >= 1) endFade();
    }, 100);
  }

  function stop() {
    endFade();
    drop(deck);
    deck = null;
    paint();
  }

  async function playTrack(track, fade = true) {
    if (!track) return;
    if ($('#playerModal').open) $('#playerModal').close();
    window.Mixer?.pause();
    endFade();
    const previous = deck;
    const media = document.createElement(track.type.startsWith('video') ? 'video' : 'audio');
    media.playsInline = true;
    media.src = URL.createObjectURL(track.blob);
    deck = { media, track, mixed: false };
    played.add(track.id);
    wire(deck);
    const seconds = fade && previous && !previous.media.paused ? mix : 0;
    level = seconds ? 0 : 1;
    media.volume = level * duck * low;
    media.style.opacity = seconds ? 0 : 1;
    $('#djStage').append(media);
    if (seconds) { old = previous; crossfade(seconds); } else drop(previous);
    paint();
    setSession(track);
    say(track.name);
    try { await media.play(); } catch { if (deck?.media === media) toast('Toca el botón de reproducir para empezar.'); }
  }

  function wire(d) {
    d.media.ontimeupdate = () => {
      if (d !== deck) return;
      const { currentTime, duration } = d.media;
      if (!Number.isFinite(duration)) return;
      $('#djSeek').value = Math.round((currentTime / duration) * 1000);
      $('#djTime').textContent = `${clock(currentTime)} / ${clock(duration)}`;
      // Empieza a mezclar la siguiente antes de que termine esta.
      if (mix && !d.mixed && duration > mix * 2 && duration - currentTime <= mix) {
        d.mixed = true;
        advance(1);
      }
    };
    d.media.onplaying = () => { failures = 0; };
    d.media.onended = () => { if (d === deck && !d.mixed) advance(1, false); };
    d.media.onplay = d.media.onpause = paint;
    d.media.onerror = () => {
      if (d !== deck) return;
      toast(`No se pudo abrir "${d.track.name}".`, true);
      if (++failures < tracks.length) advance(1, false);
    };
  }

  function advance(step, fade = true) {
    if (!tracks.length) return;
    const at = deck ? tracks.indexOf(deck.track) : -1;
    if (step < 0) {
      let previous = null;
      while (trail.length && !previous) { const id = trail.pop(); previous = tracks.find(t => t.id === id); }
      return playTrack(previous || tracks[(Math.max(at, 0) - 1 + tracks.length) % tracks.length], fade);
    }
    let next;
    if (shuffle && tracks.length > 1) {
      let rest = tracks.filter(t => t !== deck?.track && !played.has(t.id));
      if (!rest.length) {
        if (!repeat) return;
        played.clear();
        rest = tracks.filter(t => t !== deck?.track);
      }
      next = rest[Math.floor(Math.random() * rest.length)];
    } else {
      next = tracks[at + 1] || (repeat || at < 0 ? tracks[0] : null);
    }
    if (next && deck) trail.push(deck.track.id);
    return playTrack(next, fade);
  }

  function toggle() {
    if (!deck) return tracks.length ? advance(1, false) : toast('Primero añade canciones.', true);
    if (deck.media.paused) { deck.media.play(); old?.media.play(); } else pause();
  }

  function pause() {
    hush();
    deck?.media.pause();
    old?.media.pause();
  }

  function setSession(track) {
    if (!('mediaSession' in navigator)) return;
    navigator.mediaSession.metadata = new MediaMetadata({ title: track.name, artist: 'BEREX Auto DJ' });
    const actions = { play: toggle, pause, previoustrack: () => advance(-1), nexttrack: () => advance(1) };
    for (const [name, handler] of Object.entries(actions)) navigator.mediaSession.setActionHandler(name, handler);
  }

  /* ---------- pantalla ---------- */
  function paint() {
    const playing = !!deck && !deck.media.paused;
    UI.set($('#djPlay'), playing ? 'pause' : 'play');
    $('#djTitle').textContent = deck ? deck.track.name : 'Auto DJ';
    $('#djStage').classList.toggle('video', !!deck?.track.type.startsWith('video'));
    $('#djStage').classList.toggle('spin', playing);
    $('#djShuffle').classList.toggle('on', shuffle);
    $('#djRepeat').classList.toggle('on', repeat);
    $('#djShuffle').setAttribute('aria-pressed', String(shuffle));
    $('#djRepeat').setAttribute('aria-pressed', String(repeat));
    $('#djMixText').textContent = mix ? `${mix} s` : 'sin mezcla';
    if (!deck) { $('#djTime').textContent = ''; $('#djSeek').value = 0; }
    [...$('#djList').children].forEach((row, i) => row.classList.toggle('done', tracks[i] === deck?.track));
  }

  function render() {
    $('#djList').replaceChildren(...tracks.map(track => el('li', { className: 'item track' },
      el('button', { type: 'button', className: 'name', innerHTML: UI.icon(track.type.startsWith('video') ? 'film' : 'music'),
        onclick: () => { if (deck) trail.push(deck.track.id); playTrack(track); } }, el('span', { textContent: track.name })),
      el('button', { type: 'button', className: 'btn ghost', innerHTML: UI.icon('close'), ariaLabel: 'Quitar ' + track.name, onclick: () => remove(track) }))));
    $('#djEmpty').hidden = tracks.length > 0;
    paint();
  }

  $('#djFiles').onchange = e => { addFiles([...e.target.files]); e.target.value = ''; };
  $('#djPlay').onclick = toggle;
  $('#djPrev').onclick = () => advance(-1);
  $('#djNext').onclick = () => advance(1);
  $('#djShuffle').onclick = () => { shuffle = !shuffle; store.set('berex.dj.shuffle', shuffle); paint(); };
  $('#djRepeat').onclick = () => { repeat = !repeat; store.set('berex.dj.repeat', repeat); paint(); };
  $('#djAnnounce').checked = announce;
  $('#djAnnounce').onchange = e => {
    announce = e.target.checked;
    store.set('berex.dj.announce', announce);
    if (!announce) hush();
  };
  $('#djStation').checked = station;
  $('#djStation').onchange = e => { station = e.target.checked; songs = 0; store.set('berex.dj.station', station); if (!station) hush(); };
  $('#djStationName').value = stationName;
  $('#djStationName').oninput = e => { stationName = e.target.value; store.set('berex.dj.stationName', stationName); };
  $('#djEvery').value = every;
  $('#djEvery').onchange = e => { every = Number(e.target.value); songs = 0; store.set('berex.dj.every', every); };
  $('#djGreetings').value = greetings;
  $('#djGreetings').oninput = e => { greetings = e.target.value; greeted = 0; store.set('berex.dj.greetings', greetings); };
  $('#djStationTry').onclick = () => speak(jingle());
  $('#djPhrases').value = phrases;
  $('#djPhrases').oninput = e => { phrases = e.target.value; turn = 0; store.set('berex.dj.phrases', phrases); };
  $('#djTry').onclick = () => speak(nextPhrase(deck?.track.name || tracks[0]?.name || 'tu canción favorita'));
  $('#djMix').value = mix;
  $('#djMix').oninput = e => { mix = Number(e.target.value); store.set('berex.dj.mix', mix); paint(); };
  $('#djSeek').oninput = e => {
    if (!deck || !Number.isFinite(deck.media.duration)) return;
    deck.media.currentTime = (e.target.value / 1000) * deck.media.duration;
  };

  render();
  inStore('readonly', s => s.getAll()).then(saved => { tracks = [...saved, ...tracks.filter(t => !saved.some(s => s.id === t.id))]; render(); }).catch(() => {});

  async function addBlob(name, blob, type) {
    await add(name, blob, type);
    toast('Guardado en Mi música.');
  }

  return { pause, addFromUrl, addFiles, addBlob, remove, tracks: () => tracks, speak, timeWords, duck: on => { low = on ? 0.2 : 1; applyVolume(); }, playing: () => !!deck && !deck.media.paused };
})();
