'use strict';
/* Pantalla del Auto DJ: guarda la música, pinta los dos platos y usa el motor de autoDjEngine.js.
   Usa $, $$, el, toast, clock y store de app.js. */
window.DJ = (() => {
  const engine = new AutoDj.Engine({
    stage: $('#djStage'),
    mode: store.get('berex.dj.mode', 'club'),
    onChange: () => paintLater(),
    onTrack: track => { setSession(track); paintLater(); },
    onAnalyzed: track => save(track),
    onError: text => toast(text, true)
  });
  engine.shuffle = store.get('berex.dj.shuffle', false);
  engine.repeat = store.get('berex.dj.repeat', true);

  const fxPanel = FxPanel($('#autoFx'), {
    unit: () => engine.fx,
    tempo: () => (engine.deck?.track.info?.bpm || 0) * (engine.deck?.media.playbackRate || 1),
    check: () => (engine.playing() && engine.fx ? '' : 'Pon a sonar el Auto DJ y vuelve a tocar.')
  });

  let duck = 1, low = 1; // baja la música con la voz y con los spots
  let speaking = 0;      // número del anuncio en curso
  let speakTimer = null;
  let speakUntil = 0;    // tope del anuncio, por si el celular congela el temporizador
  const applyVolume = () => engine.setDuck(duck * low);

  let after = null;     // qué hacer cuando termine de hablar
  function quiet() {
    clearTimeout(speakTimer);
    speakUntil = 0;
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
    const limit = Math.min(30000, 4000 + text.length * 100);
    speakUntil = Date.now() + limit;
    speakTimer = setTimeout(quiet, limit); // por si no avisa al terminar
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

  const bare = name => name.replace(/\.[^.]+$/, '');

  // La misma canción ("tema", "tema (1)") va una sola vez: así no sale en los dos platos.
  const songKey = name => name.toLowerCase().replace(/[_\s]+/g, ' ').replace(/\s*\(\d+\)$/, '').trim();
  const has = name => engine.tracks.some(t => songKey(t.name) === songKey(name));
  let copies = []; // repetidas de antes: siguen guardadas, pero no se muestran ni suenan

  function unique(saved) {
    const mine = [...store.get('berex.mix.A', []), ...store.get('berex.mix.B', [])]; // mejor la que ya está en Mi mix
    const rank = t => (mine.includes(t.id) ? mine.indexOf(t.id) : mine.length);
    const kept = new Map();
    for (const t of [...saved].sort((a, b) => rank(a) - rank(b))) if (!kept.has(songKey(t.name))) kept.set(songKey(t.name), t);
    const keep = new Set(kept.values());
    copies = saved.filter(t => !keep.has(t));
    return saved.filter(t => keep.has(t));
  }

  async function add(name, blob, type, art) {
    if (has(bare(name))) return false;
    const track = { name: bare(name), type, blob, ...(art && { art }) };
    try {
      track.id = await inStore('readwrite', s => s.add(track));
    } catch {
      track.id = Date.now() + Math.random();
      toast('No hay espacio para guardarla: solo estará hasta cerrar la app.', true);
    }
    engine.add(track);
    render();
    window.ArtistPhoto?.prepare([track]);
    return true;
  }

  // El análisis se guarda con la canción, para hacerlo una sola vez.
  function save({ id, name, type, blob, info, art }) {
    if (Number.isInteger(id) && id < 1e9) inStore('readwrite', s => s.put({ id, name, type, blob, info, ...(art && { art }) })).catch(() => {});
  }

  const typeOf = file => file.type || (/\.(mp4|webm|mkv|mov)$/i.test(file.name) ? 'video/mp4' : 'audio/mpeg');

  async function addFiles(files) {
    const media = [...files].filter(f => /^(audio|video)\//.test(typeOf(f)));
    let added = 0;
    for (const file of media) if (await add(file.name, file, typeOf(file))) added++;
    const again = media.length - added;
    if (added) foldList(true);
    toast(!media.length ? 'Elige archivos de audio o video.' : [added && `Añadidas: ${added}`, again && `Ya estaban: ${again}`].filter(Boolean).join(' · '), !media.length);
  }

  // Desde una descarga: con su portada y sin repetir. "auto" es cuando entra sola al terminar de bajar.
  const adding = new Set();
  async function addFromUrl(url, name, picture, auto) {
    const key = songKey(bare(name));
    if (adding.has(key) || has(bare(name))) { if (!auto) toast('Ya está en el Auto DJ.'); return; }
    adding.add(key);
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error();
      const art = picture ? await window.ArtistPhoto?.picture(picture) : null;
      await add(name, await res.blob(), /\.mp4$/i.test(name) ? 'video/mp4' : 'audio/mpeg', art);
      toast(auto ? 'También está en Auto DJ: suena sin internet.' : 'Añadida al Auto DJ.');
    } catch {
      if (!auto) toast('El archivo ya expiró. Descárgalo otra vez.', true);
    } finally { adding.delete(key); }
  }

  async function remove(track) {
    engine.remove(track.id);
    render();
    window.Mixer?.forget(track);
    window.ArtistPhoto?.forget(track);
    // al quitarla se van también sus copias escondidas, para que no vuelva a aparecer
    const twins = copies.filter(t => songKey(t.name) === songKey(track.name));
    copies = copies.filter(t => !twins.includes(t));
    for (const { id } of [track, ...twins]) {
      try { await inStore('readwrite', s => s.delete(id)); } catch { /* solo estaba en memoria */ }
    }
  }

  // Antes de que suene el Auto DJ se callan el reproductor y los platos manuales.
  const clear = () => { if ($('#playerModal').open) $('#playerModal').close(); window.Mixer?.pause(); };
  const start = action => { clear(); action(); };

  function toggle() {
    if (engine.playing()) return pause();
    if (engine.tracks.length) clear();
    engine.toggle();
  }

  function pause() {
    hush();
    engine.pause();
  }

  const OWNER = 'BEREX Auto DJ';
  function setSession(track) {
    if (!('mediaSession' in navigator)) return;
    navigator.mediaSession.metadata = new MediaMetadata({ title: track.name, artist: OWNER }); // sin imagen: la notificación usa la portada de la app
    const actions = { play: () => { if (!engine.playing()) toggle(); }, pause,
      previoustrack: () => start(() => engine.step(-1)), nexttrack: () => start(() => engine.step(1)) };
    for (const [name, handler] of Object.entries(actions)) navigator.mediaSession.setActionHandler(name, handler);
  }

  /* ---------- pantalla ---------- */
  let painting = false, listed = '';
  function paintLater() {
    if (painting) return;
    painting = true;
    queueMicrotask(() => { painting = false; render(); });
  }

  const tag = info => (info ? [info.bpm ? info.bpm.toFixed(0) + ' BPM' : 'sin ritmo', info.camelot].filter(Boolean).join(' · ') : 'analizando…');

  function paintPlates() {
    const { deck, old, pending, tracks } = engine;
    const next = !old && !pending ? engine.upcoming() : null;
    const free = deck?.side === 'A' ? 'B' : 'A';
    const at = deck && !old ? engine.mixPoint() : Infinity;
    for (const letter of ['A', 'B']) {
      const d = [deck, old, pending?.deck].find(x => x?.side === letter);
      // plato sin montar: se ve la canción que le toca
      const waiting = d ? null : !deck ? tracks[letter === 'A' ? 0 : 1] : letter === free && next !== deck.track ? next : null;
      const plate = $('#plate' + letter);
      plate.classList.toggle('loaded', !!d || !!waiting);
      plate.classList.toggle('live', !!d && d === deck);
      plate.classList.toggle('spin', !!d && d !== pending?.deck && !d.media.paused);
      plate.querySelector('strong').textContent = d ? d.track.name : waiting?.name || `Plato ${letter}`;
      plate.querySelector('small').textContent = d ? (d === pending?.deck ? 'lista · ' : '') + tag(d.track.info && { ...d.track.info, bpm: d.track.info.bpm * d.media.playbackRate })
        : waiting ? tag(waiting.info) : 'libre';
      paintWave(letter, d, d?.track || waiting, d === deck ? at : Infinity);
    }
  }

  const COLOR = { A: '#e9b64a', B: '#27c4c9' };
  const lengthOfDeck = d => (Number.isFinite(d?.media.duration) ? d.media.duration : d?.track.info?.duration);

  // Forma de onda de un plato, con lo ya sonado y el punto de mezcla.
  function paintWave(letter, d, track, at) {
    const plate = $('#plate' + letter), canvas = plate.querySelector('canvas'), g = canvas.getContext('2d');
    g.clearRect(0, 0, canvas.width, canvas.height);
    const wave = track?.info?.wave, duration = d ? lengthOfDeck(d) : track?.info?.duration;
    const done = d && duration ? d.media.currentTime / duration : 0;
    plate.querySelector('.left').textContent = duration ? `-${clock(Math.max(0, duration * (1 - done)))}` : '';
    if (!wave?.length) return;
    const width = canvas.width / wave.length;
    wave.forEach((v, i) => {
      const h = Math.max(2, v / 100 * canvas.height);
      g.fillStyle = i / wave.length < done ? COLOR[letter] : '#3a4560';
      g.fillRect(i * width, (canvas.height - h) / 2, width, h);
    });
    if (Number.isFinite(at) && duration) {
      g.fillStyle = '#fff';
      g.fillRect(at / duration * canvas.width - 2, 0, 3, canvas.height);
    }
  }

  // La mesa del centro enseña lo que hace el Auto DJ: perillas, volúmenes y BPM.
  function paintBoard() {
    const { deck, old, sides } = engine;
    for (const letter of ['A', 'B']) {
      const d = [deck, old].find(x => x?.side === letter);
      const side = d && sides ? sides[d === deck ? 'enter' : 'out'] : null;
      const turn = { mid: (side?.mid || 0) / 26, low: (side?.low || 0) / 26, hpf: Math.log((side?.hpf || 10) / 10) / Math.log(400) };
      for (const [name, value] of Object.entries(turn)) $(`#knob${letter}${name}`).style.setProperty('--turn', `${Math.max(-1, Math.min(1, value)) * 135}deg`);
      $('#vol' + letter).style.bottom = `${(d && !d.media.paused ? d.gain : 0) * 100}%`;
    }
    const bpm = deck?.track.info?.bpm * deck?.media.playbackRate;
    $('#djBpm').textContent = bpm ? bpm.toFixed(1) : '---';
  }

  function paintLive() {
    const { deck, old, tracks, kind, progress } = engine;
    const duration = deck?.media.duration;
    const at = deck ? engine.mixPoint() : Infinity;
    const match = engine.match();
    const known = tracks.filter(t => t.info).length;
    let text = !tracks.length ? 'Sube tus canciones y se arma la mezcla'
      : known < tracks.length ? `Analizando tu música… ${known} de ${tracks.length}` : 'Mezcla lista: toca ▶';
    let bar = 0;
    if (old) { text = `${AutoDj.KINDS[kind]} · ${Math.round(progress * 100)} %`; bar = progress; }
    else if (deck?.media.paused) text = 'En pausa';
    else if (engine.pending?.forced) text = 'Entra en el próximo compás…';
    else if (deck) {
      const left = at - deck.media.currentTime;
      text = Number.isFinite(at) && left > 0 ? `${match ? AutoDj.KINDS[match.kind] : 'Mezcla'} en ${clock(left)}` : 'Sonando';
      if (Number.isFinite(at)) bar = Math.min(1, Math.max(0, (deck.media.currentTime - deck.cue) / (at - deck.cue)));
    }
    $('#djMixStatus').textContent = text;
    $('#djBar').style.width = `${bar * 100}%`;
    $('#djFader').style.left = !deck ? '50%' : `${(deck.side === 'B' ? (old ? progress : 1) : (old ? 1 - progress : 0)) * 100}%`;
    $('#djConsole').classList.toggle('mixing', !!old);
    $('#djMixNow').disabled = !!old || !!engine.pending?.forced;
    const key = $('#djKey'), lock = $('#djLock');
    key.textContent = !match || !match.from || !match.to ? 'Clave: —' : `${match.from} → ${match.to} · ${match.name}`;
    key.className = 'chip' + (match?.from && match.to ? (match.ok ? ' good' : ' bad') : '');
    lock.textContent = !match?.bpm ? 'BPM: —' : match.locked ? `BPM lock ${match.bpm.toFixed(0)}` : `${match.bpm.toFixed(0)} BPM · sin lock`;
    lock.className = 'chip' + (match?.bpm ? (match.locked ? ' good' : ' bad') : '');
    $('#djSeek').value = deck && Number.isFinite(duration) ? Math.round(deck.media.currentTime / duration * 1000) : 0;
    $('#djTime').textContent = deck && Number.isFinite(duration) ? `${clock(deck.media.currentTime)} / ${clock(duration)}` : '';
    paintPlates();
    paintBoard();
    // la foto cambia a mitad de la mezcla, cuando la nueva canción toma el mando
    window.ArtistPhoto?.show(old && progress < 0.5 ? old.track : deck?.track || null);
  }

  function paint() {
    // el roll repite un tramo: en pausa se apaga para que no siga sonando
    if (!engine.playing() && engine.fx?.active() === 'roll') { engine.fx.set(''); fxPanel.paint(); }
    const playing = engine.playing(), deck = engine.deck;
    UI.set($('#djPlay'), playing ? 'pause' : 'play');
    $('#djTitle').textContent = deck ? deck.track.name : 'Auto DJ';
    $('#djStage').classList.toggle('video', !!deck?.track.type.startsWith('video'));
    $('#djStage').classList.toggle('spin', playing); // lo consulta el Modo carro
    for (const [name, button] of [['shuffle', $('#djShuffle')], ['repeat', $('#djRepeat')]]) {
      button.classList.toggle('on', engine[name]);
      button.setAttribute('aria-pressed', String(engine[name]));
    }
    for (const button of $$('#djModes button')) button.setAttribute('aria-pressed', String(button.dataset.mode === engine.mode));
    const at = deck ? engine.tracks.indexOf(deck.track) : 0;
    const first = deck?.side || 'A';
    [...$('#djList').children].forEach((row, i) => {
      const track = engine.tracks[i];
      row.classList.toggle('done', track === deck?.track);
      // en qué plato le toca, a qué ritmo va y en qué clave
      const plate = Math.abs(i - at) % 2 ? (first === 'A' ? 'B' : 'A') : first;
      const info = track?.info;
      row.querySelector('em').textContent = [plate, info?.bpm ? info.bpm.toFixed(0) : '', info?.camelot, info?.duration ? clock(info.duration) : ''].filter(Boolean).join(' · ');
    });
    paintLive();
  }

  function render() {
    const order = engine.tracks.map(t => t.id).join();
    if (order !== listed || $('#djList').children.length !== engine.tracks.length) {
      listed = order;
      $('#djList').replaceChildren(...engine.tracks.map(track => el('li', { className: 'item track' },
        el('button', { type: 'button', className: 'name', innerHTML: UI.icon(track.type.startsWith('video') ? 'film' : 'music'),
          onclick: () => { foldList(true); start(() => engine.choose(track)); } }, el('span', { textContent: track.name }), el('em', { title: 'Plato, BPM, clave y duración' })),
        el('button', { type: 'button', className: 'btn ghost', innerHTML: UI.icon('close'), ariaLabel: 'Quitar ' + track.name, onclick: () => remove(track) }))));
      [...$('#djList').children].forEach((row, i) => window.ArtistPhoto?.decorate(engine.tracks[i], row.firstElementChild));
    }
    $('#djEmpty').hidden = engine.tracks.length > 0;
    $('#djListHead').hidden = !engine.tracks.length;
    $('#djListTitle').textContent = `Tu lista (${engine.tracks.length})`;
    paint();
    // si antes mandaba la radio o un video, los controles de bloqueo vuelven al Auto DJ
    if (engine.playing() && navigator.mediaSession?.metadata?.artist !== OWNER) setSession(engine.deck.track);
    window.Mixer?.refresh(); // las listas de los platos usan las mismas canciones
  }

  // Mientras se ve la mesa: barra, onda y luces al golpe.
  setInterval(() => {
    // si la voz no avisó que terminó, el volumen vuelve igual (en el celular puede no haber "regreso" a la app)
    if (speakUntil && Date.now() > speakUntil) quiet();
    if ($('#view-dj').hidden || $('#djAuto').hidden) return;
    paintLive();
    const deck = engine.deck, info = deck?.track.info;
    $('#djConsole').style.setProperty('--level', engine.playing() ? engine.level().toFixed(2) : 0);
    if (!engine.playing() || !info?.bpm) return;
    const count = Math.floor(AutoDj.beatPosition(info, deck.media.currentTime) + 0.05);
    [...$('#djBeats').children].forEach((dot, i) => dot.classList.toggle('on', i === ((count % 4) + 4) % 4));
  }, 100);

  // La lista se pliega cuando ya elegiste; se abre con "Ver lista".
  function foldList(on) {
    $('#djList').hidden = on;
    $('#djListToggle').textContent = on ? 'Ver lista' : 'Ocultar';
    $('#djListToggle').setAttribute('aria-expanded', String(!on));
  }
  $('#djListToggle').onclick = () => foldList(!$('#djList').hidden);
  foldList(true);

  $('#djFiles').onchange = e => { addFiles([...e.target.files]); e.target.value = ''; };
  $('#djPlay').onclick = toggle;
  $('#djMixNow').onclick = () => (engine.playing() ? engine.mixNow() : toggle());
  $('#djPrev').onclick = () => start(() => engine.step(-1));
  $('#djNext').onclick = () => start(() => engine.step(1));
  $('#djShuffle').onclick = () => { engine.shuffle = !engine.shuffle; store.set('berex.dj.shuffle', engine.shuffle); paint(); };
  $('#djRepeat').onclick = () => { engine.repeat = !engine.repeat; store.set('berex.dj.repeat', engine.repeat); paint(); };
  for (const button of $$('#djModes button')) button.onclick = () => { engine.setMode(button.dataset.mode); store.set('berex.dj.mode', engine.mode); paint(); };
  $('#djSeek').oninput = e => engine.seek(e.target.value / 1000);

  // Al volver a la app se repinta la mesa y se retoma el audio sin perder el plato.
  const comeBack = () => {
    if (document.hidden) return;
    if (speakUntil && Date.now() > speakUntil) quiet();
    engine.refresh().then(render);
  };
  document.addEventListener('visibilitychange', comeBack);
  window.addEventListener('focus', comeBack);

  render();
  inStore('readonly', s => s.getAll()).then(saved => {
    engine.load([...unique(saved), ...engine.tracks.filter(t => !saved.some(s => s.id === t.id))]);
    if (engine.tracks.every(t => t.info?.v === AutoDj.VERSION)) engine.arrange();
    render();
    window.ArtistPhoto?.prepare(engine.tracks);
  }).catch(() => {});

  async function addBlob(name, blob, type) {
    toast((await add(name, blob, type)) ? 'Guardado en Mi música.' : 'Ya está en Mi música.');
  }

  return { songKey, pause, addFromUrl, addFiles, addBlob, remove, tracks: () => engine.tracks, speak, timeWords, duck: on => { low = on ? 0.2 : 1; applyVolume(); }, playing: () => engine.playing(), rest: () => engine.sleep() };
})();
