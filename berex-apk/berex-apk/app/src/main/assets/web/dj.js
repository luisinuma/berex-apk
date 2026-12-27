'use strict';
/* Auto DJ: mezcla sola los MP3 y videos del propio equipo. Usa $, el, toast, clock y store de app.js. */
window.DJ = (() => {
  let tracks = [];
  let deck = null;      // lo que suena
  let old = null;       // lo que se va apagando durante la mezcla
  let pending = null;   // la siguiente, ya preparada en el otro plato
  let fadeTimer = null, glideTimer = null;
  let gainIn = 1, gainOut = 0; // volumen de cada plato durante la mezcla
  let mixing = '';      // tipo de mezcla en curso
  let turnKind = 0, side = 'B';
  let failures = 0;
  const trail = [];     // ids ya sonados, para "anterior"
  const played = new Set();
  let shuffle = store.get('berex.dj.shuffle', false);
  let repeat = store.get('berex.dj.repeat', true);
  let duck = 1;         // baja la música mientras habla el locutor
  let speakTimer = null;
  const SPAN = 90;      // segundos que suena cada canción antes de mezclar la siguiente

  let low = 1;          // baja mientras suena un spot
  function applyVolume() {
    if (deck) deck.media.volume = gainIn * duck * low;
    if (old) old.media.volume = gainOut * duck * low;
  }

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

  /* ---------- la hora dicha en palabras (alarma y comandos de voz) ---------- */
  function timeWords(now = new Date()) {
    const h24 = now.getHours(), minutes = now.getMinutes(), h = h24 % 12 || 12;
    const part = h24 === 12 ? 'del mediodía' : h24 === 0 ? 'de la noche' : h24 < 6 ? 'de la madrugada'
      : h24 < 12 ? 'de la mañana' : h24 < 19 ? 'de la tarde' : 'de la noche';
    return `${h === 1 ? 'Es la una' : `Son las ${h}`}${minutes ? ` y ${minutes}` : ' en punto'} ${part}`;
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
    study(track);
  }

  /* ---------- análisis de cada canción: una por una y se guarda ---------- */
  let queue = Promise.resolve();
  function study(track) {
    if (track.info?.v === AutoMix.VERSION) return Promise.resolve(track.info);
    return track.studying ||= queue = queue.then(async () => {
      try {
        const info = await AutoMix.analyze(track.blob);
        if (info && tracks.includes(track)) {
          track.info = info;
          if (Number.isInteger(track.id) && track.id < 1e9) {
            const { studying, ...saved } = track;
            await inStore('readwrite', s => s.put(saved));
          }
        }
      } catch { /* formato que no se puede analizar */ }
      // sin análisis: se mezcla solo con el volumen
      track.info ||= { v: AutoMix.VERSION, bpm: 0, phases: [], cueIn: 0, end: 0 };
      // cuando ya se conocen todos los ritmos, se arma la sesión
      if (tracks.every(t => t.info)) arrange();
      render();
      return track.info;
    });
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
    if (pending?.deck.track === track) discard();
    tracks = tracks.filter(t => t !== track);
    if (wasPlaying) stop();
    render();
    window.Mixer?.forget(track);
    try { await inStore('readwrite', s => s.delete(track.id)); } catch { /* solo estaba en memoria */ }
  }

  // Ordena la sesión como un set: cada canción seguida de la de ritmo más parecido.
  // Lo que ya sonó no se mueve.
  function arrange() {
    const from = deck ? tracks.indexOf(deck.track) + 1 : 1;
    const set = tracks.slice(0, from), rest = tracks.slice(from);
    let bpm = set.at(-1)?.info?.bpm;
    const far = t => (t.info?.bpm && bpm ? Math.min(...[0.5, 1, 2].map(x => Math.abs(t.info.bpm * x - bpm))) : 40);
    while (rest.length) {
      let best = 0;
      for (let i = 1; i < rest.length; i++) if (far(rest[i]) < far(rest[best])) best = i;
      const [next] = rest.splice(best, 1);
      set.push(next);
      bpm = next.info?.bpm || bpm;
    }
    tracks = set;
  }

  /* ---------- platos y mezcla ---------- */
  function drop(d) {
    if (!d) return;
    d.media.ontimeupdate = d.media.onended = d.media.onerror = d.media.onplay = d.media.onpause = d.media.onplaying = d.media.onloadedmetadata = null;
    d.media.pause();
    AutoMix.release(d.nodes);
    URL.revokeObjectURL(d.media.src);
    d.media.remove();
  }

  function endFade() {
    clearInterval(fadeTimer);
    drop(old);
    old = null;
    mixing = '';
    gainIn = 1;
    gainOut = 0;
    applyVolume();
    if (deck) { deck.media.style.opacity = 1; AutoMix.neutral(deck.nodes); }
    glide();
  }

  // Tras la mezcla, la canción vuelve poco a poco a su velocidad original.
  function glide() {
    clearInterval(glideTimer);
    glideTimer = setInterval(() => {
      const media = deck?.media;
      if (!media || Math.abs(media.playbackRate - 1) < 0.003) {
        if (media) media.playbackRate = 1;
        return clearInterval(glideTimer);
      }
      if (!media.paused) media.playbackRate += (1 - media.playbackRate) * 0.04;
    }, 250);
  }

  function discard() {
    if (!pending) return;
    clearTimeout(pending.timer);
    drop(pending.deck);
    pending = null;
  }

  function stop() {
    discard();
    endFade();
    drop(deck);
    deck = null;
    paint();
  }

  // Monta una canción en el plato libre, sin hacerla sonar todavía.
  function mount(track) {
    const media = document.createElement(track.type.startsWith('video') ? 'video' : 'audio');
    media.playsInline = true;
    media.preload = 'auto';
    media.preservesPitch = true; // cambiar la velocidad no cambia la voz
    media.src = URL.createObjectURL(track.blob);
    media.volume = 0;
    media.style.opacity = 0;
    const d = { media, track, mixed: false, side: deck?.side === 'A' ? 'B' : 'A', nodes: AutoMix.route(media) };
    study(track);
    media.onloadedmetadata = () => {
      // en mezcla automática se salta la introducción floja
      const from = track.info?.cueIn || 0;
      if (from > 1 && d.fromCue) media.currentTime = AutoMix.beatNear(track.info, from);
    };
    wire(d);
    $('#djStage').append(media);
    return d;
  }

  // Cuántos segundos dura la mezcla: 16 golpes (8 si la canción es corta).
  function mixLength(d) {
    const duration = d.media.duration;
    const step = AutoMix.beat(d.track.info);
    const length = step ? Math.min(16, Math.max(6, step * 16)) : 8;
    return Math.min(length, duration / 4);
  }

  // En qué segundo de la canción empieza a entrar la siguiente.
  function mixPoint(d) {
    const { duration } = d.media;
    if (!Number.isFinite(duration)) return Infinity;
    if (duration < 30) return Infinity;
    const info = d.track.info;
    let at = (info?.end || duration) - mixLength(d) - 0.5;
    at = Math.min(at, (info?.cueIn || 0) + SPAN);
    at = AutoMix.beatNear(info, Math.max(at, 10));
    return Math.min(at, duration - 2);
  }

  function chooseKind(from, to) {
    if (!from.nodes || !to.nodes) return 'fundido';
    return ['bajos', 'filtro', 'eco'][turnKind++ % 3];
  }

  // La que está preparada toma el mando y la anterior se va apagando.
  function begin(seconds) {
    const next = pending;
    if (!next) return;
    clearTimeout(next.timer);
    pending = null;
    endFade();
    clearInterval(glideTimer);
    const previous = deck && !deck.media.paused && !deck.media.ended ? deck : null;
    if (!previous) drop(deck);
    old = previous;
    deck = next.deck;
    deck.mixed = false;
    side = deck.side;
    played.add(deck.track.id);
    const { media, track } = deck;
    if (!previous || !seconds) {
      drop(old);
      old = null;
      gainIn = 1;
      media.style.opacity = 1;
    } else {
      old.mixed = true;
      mixing = chooseKind(old, deck);
      gainIn = 0;
      gainOut = 1;
      // al mismo ritmo y golpe con golpe
      const outBpm = (old.track.info?.bpm || 0) * old.media.playbackRate;
      const speed = AutoMix.match(outBpm, track.info?.bpm);
      media.playbackRate = speed;
      crossfade(seconds, speed);
    }
    applyVolume();
    paint();
    setSession(track);
    media.play().catch(() => { if (deck?.media === media) toast('Toca el botón de reproducir para empezar.'); });
  }

  // Corrige unas milésimas la velocidad para que los golpes caigan juntos.
  function align(speed) {
    const a = old.track.info, b = deck.track.info;
    if (!a?.bpm || !b?.bpm || Math.abs(a.bpm * old.media.playbackRate - b.bpm * speed) > 2) return;
    const position = (d, info) => (d.media.currentTime - AutoMix.beatNear(info, d.media.currentTime)) / AutoMix.beat(info);
    let error = position(deck, b) - position(old, a);
    error -= Math.round(error);
    deck.media.playbackRate = speed * (1 - Math.max(-0.02, Math.min(0.02, error * 0.08)));
  }

  function crossfade(seconds, speed) {
    let elapsed = 0, last = performance.now();
    fadeTimer = setInterval(() => {
      const now = performance.now(), passed = (now - last) / 1000;
      last = now;
      if (!deck || !old || deck.media.paused) return; // en pausa la mezcla espera
      elapsed += passed;
      const k = Math.min(1, elapsed / seconds);
      ({ gIn: gainIn, gOut: gainOut } = AutoMix.shape(mixing, k, old.nodes, deck.nodes, AutoMix.beat(old.track.info)));
      applyVolume();
      deck.media.style.opacity = k;
      if (speed && k > 0.1 && k < 0.6) align(speed);
      $('#djFader').style.left = `${(deck.side === 'B' ? k : 1 - k) * 100}%`;
      paintStatus();
      if (k >= 1 || old.media.ended && k > 0.5) { endFade(); paint(); }
    }, 40);
  }

  // Deja la siguiente en el otro plato; "when" es el segundo exacto en que entra.
  function prepare(track) {
    discard();
    if (!track) return false;
    endFade();
    const d = mount(track);
    d.fromCue = true;
    pending = { deck: d, timer: null };
    paint();
    return true;
  }

  function schedule(at) {
    if (!pending || pending.timer || !deck) return;
    const wait = Math.max(0, (at - deck.media.currentTime) / deck.media.playbackRate);
    pending.timer = setTimeout(() => {
      if (!pending) return;
      if (deck?.media.paused && !deck.media.ended) { pending.timer = null; return; }
      begin(mixLength(deck));
    }, wait * 1000);
  }

  async function playTrack(track, fade = true) {
    if (!track) return;
    if ($('#playerModal').open) $('#playerModal').close();
    window.Mixer?.pause();
    await AutoMix.wake();
    const playing = deck && !deck.media.paused;
    if (!prepare(track)) return;
    // cambio pedido a mano: mezcla corta
    begin(fade && playing ? Math.min(4, mixLength(deck)) || 4 : 0);
  }

  function wire(d) {
    d.media.ontimeupdate = () => {
      if (d !== deck) return;
      const { currentTime, duration } = d.media;
      if (!Number.isFinite(duration)) return;
      $('#djSeek').value = Math.round((currentTime / duration) * 1000);
      $('#djTime').textContent = `${clock(currentTime)} / ${clock(duration)}`;
      const at = mixPoint(d);
      paintStatus(at);
      if (d.mixed || d.media.paused || old) return;
      if (currentTime >= at - 6 && !pending) prepare(pick());
      if (currentTime >= at - 0.8) schedule(at);
    };
    d.media.onplaying = () => { failures = 0; };
    d.media.onended = () => {
      if (d !== deck) return;
      if (pending) begin(0); else advance(1, false);
    };
    d.media.onplay = d.media.onpause = () => { if (d === deck) paint(); };
    d.media.onerror = () => {
      if (d !== deck) { if (pending?.deck === d) discard(); return; }
      toast(`No se pudo abrir "${d.track.name}".`, true);
      if (++failures < tracks.length) advance(1, false);
    };
  }

  // La que sigue en la sesión, sin cambiar nada: es la que se ve en el otro plato.
  function upcoming() {
    if (shuffle) return null;
    const at = deck ? tracks.indexOf(deck.track) : -1;
    return tracks[at + 1] || (repeat ? tracks[0] : null) || null;
  }

  // Qué canción toca después.
  function pick() {
    if (!tracks.length) return null;
    if (!shuffle || tracks.length < 2) {
      const at = deck ? tracks.indexOf(deck.track) : -1;
      return tracks[at + 1] || (repeat || at < 0 ? tracks[0] : null);
    }
    let rest = tracks.filter(t => t !== deck?.track && !played.has(t.id));
    if (!rest.length) {
      if (!repeat) return null;
      played.clear();
      rest = tracks.filter(t => t !== deck?.track);
    }
    return rest[Math.floor(Math.random() * rest.length)];
  }

  function advance(step, fade = true) {
    if (!tracks.length) return;
    const at = deck ? tracks.indexOf(deck.track) : -1;
    if (step < 0) {
      let previous = null;
      while (trail.length && !previous) { const id = trail.pop(); previous = tracks.find(t => t.id === id); }
      return playTrack(previous || tracks[(Math.max(at, 0) - 1 + tracks.length) % tracks.length], fade);
    }
    const next = pending?.deck.track || pick();
    if (next && deck) trail.push(deck.track.id);
    return playTrack(next, fade);
  }

  // Botón "Mezclar ya": entra la siguiente en el próximo golpe, con la mezcla completa.
  async function mixNow() {
    if (!deck || deck.media.paused) return toggle();
    if (old) return;
    await AutoMix.wake();
    if (!pending && !prepare(pick())) return toast('No hay otra canción para mezclar.', true);
    trail.push(deck.track.id);
    deck.mixed = true;
    const info = deck.track.info;
    let at = AutoMix.beatNear(info, deck.media.currentTime + 0.6);
    if (at < deck.media.currentTime + 0.2) at += AutoMix.beat(info) || 0.6;
    const next = pending;
    const launch = () => { if (next === pending) { clearTimeout(next.timer); next.timer = null; schedule(at); } };
    // se espera a que la siguiente esté cargada
    if (next.deck.media.readyState >= 2) launch(); else next.deck.media.addEventListener('canplay', launch, { once: true });
  }

  function toggle() {
    if (!deck) return tracks.length ? advance(1, false) : toast('Primero añade canciones.', true);
    if (deck.media.paused) { AutoMix.wake(); deck.media.play(); old?.media.play(); } else pause();
  }

  function pause() {
    hush();
    if (pending) { clearTimeout(pending.timer); pending.timer = null; if (deck) deck.mixed = false; }
    deck?.media.pause();
    old?.media.pause();
  }

  function setSession(track) {
    if (!('mediaSession' in navigator)) return;
    navigator.mediaSession.metadata = new MediaMetadata({ title: track.name, artist: 'BEREX Auto DJ' }); // sin imagen: la notificación usa la portada de la app
    const actions = { play: toggle, pause, previoustrack: () => advance(-1), nexttrack: () => advance(1) };
    for (const [name, handler] of Object.entries(actions)) navigator.mediaSession.setActionHandler(name, handler);
  }

  /* ---------- pantalla ---------- */
  const tempo = d => (d.track.info?.bpm ? `${(d.track.info.bpm * d.media.playbackRate).toFixed(0)} BPM` : d.track.info ? 'sin ritmo claro' : 'analizando…');

  function paintPlates() {
    const next = !old && !pending ? upcoming() : null;
    const other = deck?.side === 'A' ? 'B' : 'A';
    for (const letter of ['A', 'B']) {
      const d = [deck, old, pending?.deck].find(x => x?.side === letter);
      // plato sin montar: se ve la canción que le toca
      const waiting = d ? null : !deck ? tracks[letter === 'A' ? 0 : 1] : letter === other && next !== deck.track ? next : null;
      const plate = $('#plate' + letter);
      plate.classList.toggle('loaded', !!d || !!waiting);
      plate.classList.toggle('live', !!d && d === deck);
      plate.classList.toggle('spin', !!d && d !== pending?.deck && !d.media.paused);
      plate.querySelector('strong').textContent = d ? d.track.name : waiting?.name || `Plato ${letter}`;
      plate.querySelector('small').textContent = d ? (d === pending?.deck ? `lista · ${tempo(d)}` : tempo(d))
        : waiting ? `en espera · ${waiting.info?.bpm ? `${waiting.info.bpm.toFixed(0)} BPM` : waiting.info ? 'lista' : 'analizando…'}` : 'libre';
    }
    if (!old) $('#djFader').style.left = !deck ? '50%' : side === 'A' ? '0%' : '100%';
  }

  function paintStatus(at = deck ? mixPoint(deck) : Infinity) {
    const duration = deck?.media.duration;
    const marked = Number.isFinite(at) && Number.isFinite(duration);
    $('#djMark').hidden = !marked;
    if (marked) $('#djMark').style.left = `${(at / duration) * 100}%`;
    const studied = tracks.filter(t => t.info).length;
    let text = !tracks.length ? 'Sube tus canciones y se arma la mezcla'
      : studied < tracks.length ? `Preparando la mezcla… ${studied} de ${tracks.length}`
        : 'Mezcla lista: toca ▶';
    if (mixing) text = `Mezclando: ${AutoMix.KINDS[mixing].toLowerCase()}`;
    else if (deck?.media.paused) text = 'En pausa';
    else if (deck) text = marked && at > deck.media.currentTime ? `Mezcla en ${clock(at - deck.media.currentTime)}` : 'Sonando';
    $('#djMixStatus').textContent = text;
    $('#djConsole').classList.toggle('mixing', !!mixing);
  }

  function paint() {
    const playing = !!deck && !deck.media.paused;
    UI.set($('#djPlay'), playing ? 'pause' : 'play');
    $('#djTitle').textContent = deck ? deck.track.name : 'Auto DJ';
    $('#djStage').classList.toggle('video', !!deck?.track.type.startsWith('video'));
    $('#djStage').classList.toggle('spin', playing); // lo consulta el Modo carro
    $('#djShuffle').classList.toggle('on', shuffle);
    $('#djRepeat').classList.toggle('on', repeat);
    $('#djShuffle').setAttribute('aria-pressed', String(shuffle));
    $('#djRepeat').setAttribute('aria-pressed', String(repeat));
    if (!deck) { $('#djTime').textContent = ''; $('#djSeek').value = 0; }
    const at = deck ? tracks.indexOf(deck.track) : 0;
    const first = deck?.side || 'A';
    [...$('#djList').children].forEach((row, i) => {
      row.classList.toggle('done', tracks[i] === deck?.track);
      // en qué plato le toca y a qué ritmo va
      const plate = Math.abs(i - at) % 2 ? (first === 'A' ? 'B' : 'A') : first;
      const bpm = tracks[i]?.info?.bpm;
      row.querySelector('em').textContent = `${plate}${bpm ? ` · ${bpm.toFixed(0)}` : ''}`;
    });
    paintPlates();
    paintStatus();
  }

  // Luces que marcan el golpe de lo que suena.
  setInterval(() => {
    if (!deck || deck.media.paused || $('#view-dj').hidden) return;
    const info = deck.track.info;
    if (!info?.bpm) return;
    const count = Math.floor((deck.media.currentTime - info.phases[0]) / AutoMix.beat(info));
    [...$('#djBeats').children].forEach((dot, i) => dot.classList.toggle('on', i === ((count % 4) + 4) % 4));
  }, 60);

  function render() {
    $('#djList').replaceChildren(...tracks.map(track => el('li', { className: 'item track' },
      el('button', { type: 'button', className: 'name', innerHTML: UI.icon(track.type.startsWith('video') ? 'film' : 'music'),
        onclick: () => { if (deck) trail.push(deck.track.id); playTrack(track); } }, el('span', { textContent: track.name }), el('em', { title: 'BPM' })),
      el('button', { type: 'button', className: 'btn ghost', innerHTML: UI.icon('close'), ariaLabel: 'Quitar ' + track.name, onclick: () => remove(track) }))));
    $('#djEmpty').hidden = tracks.length > 0;
    paint();
  }

  $('#djFiles').onchange = e => { addFiles([...e.target.files]); e.target.value = ''; };
  $('#djPlay').onclick = toggle;
  $('#djMixNow').onclick = mixNow;
  // al entrar al Auto DJ se analiza la biblioteca, para saber el ritmo de cada canción
  const studyAll = () => tracks.forEach(study);
  for (const button of $$('[data-go="dj"]')) button.addEventListener('click', studyAll);
  $('#djPrev').onclick = () => advance(-1);
  $('#djNext').onclick = () => advance(1);
  $('#djShuffle').onclick = () => { shuffle = !shuffle; store.set('berex.dj.shuffle', shuffle); paint(); };
  $('#djRepeat').onclick = () => { repeat = !repeat; store.set('berex.dj.repeat', repeat); paint(); };
  $('#djSeek').oninput = e => {
    if (!deck || !Number.isFinite(deck.media.duration)) return;
    discard();
    deck.mixed = false;
    deck.media.currentTime = (e.target.value / 1000) * deck.media.duration;
  };

  render();
  inStore('readonly', s => s.getAll()).then(saved => {
    tracks = [...saved, ...tracks.filter(t => !saved.some(s => s.id === t.id))];
    if (tracks.every(t => t.info)) arrange();
    render();
  }).catch(() => {});

  async function addBlob(name, blob, type) {
    await add(name, blob, type);
    toast('Guardado en Mi música.');
  }

  return { pause, addFromUrl, addFiles, addBlob, remove, tracks: () => tracks, speak, timeWords, duck: on => { low = on ? 0.2 : 1; applyVolume(); }, playing: () => !!deck && !deck.media.paused };
})();
