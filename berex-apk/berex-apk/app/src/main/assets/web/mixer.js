'use strict';
/* Mi mix: mesa de DJ manual con dos platos y grabación. Usa $, el, toast, clock de app.js y DJ de dj.js. */
window.Mixer = (() => {
  let ctx = null, master, music, recordOut, recorder = null, chunks = [], recordStart = 0, mixUrl = '';
  let pickerDeck = null, frame = 0;
  const COLORS = ['#e9b64a', '#27c4c9'];
  const PEAKS_PER_SEC = 50;

  /* ---------- interfaz de cada plato ---------- */
  const template = letter => `
    <header><button type="button" class="load" aria-label="Cargar canción en el plato ${letter}">${UI.icon('plus')}</button>
      <b class="time">--:--</b><div><strong class="name">Plato ${letter}</strong><span class="bpm">-- BPM</span></div></header>
    <label class="tempo"><output>0.0%</output><input type="range" class="rate" min="-16" max="16" step="0.1" value="0" aria-label="Velocidad plato ${letter}">TEMPO</label>
    <div class="jog" role="slider" tabindex="0" aria-label="Plato ${letter}: girar para avanzar o retroceder" aria-valuenow="0">
      <div class="vinyl"><em>BEREX TUBE</em><em>PLATO ${letter}</em></div>
      <video class="clip" playsinline preload="auto"></video>
      <div class="hub"><button type="button" class="back" aria-label="Retroceder">${UI.icon('prev')}</button><i></i><button type="button" class="fwd" aria-label="Avanzar">${UI.icon('next')}</button></div>
      <button type="button" class="eject" aria-label="Quitar la canción del plato ${letter}" hidden>${UI.icon('trash')}</button>
    </div>
    <div class="transport"><button type="button" class="cue">CUE</button><button type="button" class="play" aria-label="Reproducir o pausar">${UI.icon('play')}</button><button type="button" class="sync">SYNC</button></div>
    <div class="pads"><button type="button" class="loop" aria-pressed="false">LOOP 4</button><button type="button" class="echo" aria-pressed="false">ECO</button><button type="button" class="voice" aria-pressed="false">SIN VOZ</button></div>
    <div class="eq">
      <label>Volumen<input type="range" class="vol" min="0" max="100" value="90"></label>
      <label>Agudos<input type="range" class="high" min="-24" max="6" value="0"></label>
      <label>Medios<input type="range" class="mid" min="-24" max="6" value="0"></label>
      <label>Bajos<input type="range" class="low" min="-24" max="6" value="0"></label>
      <label>Filtro<input type="range" class="filter" min="-100" max="100" value="0"></label>
    </div>`;

  const decks = ['A', 'B'].map((letter, index) => {
    const root = $('#deck' + letter + 'Box');
    root.innerHTML = template(letter);
    const q = s => root.querySelector(s);
    // Un <video> reproduce tanto MP3 como MP4; si trae imagen, se ve en el plato.
    const audio = q('.clip');
    // Como un vinilo: al cambiar la velocidad también cambia el tono.
    audio.preservesPitch = false;
    return { letter, index, root, q, audio, url: '', peaks: null, bpm: 0, cue: 0, loop: null, nodes: null, wave: $('#wave' + letter) };
  });
  const other = d => decks[1 - d.index];

  /* ---------- audio ---------- */
  function setup() {
    if (ctx) { if (ctx.state === 'suspended') ctx.resume(); return; }
    ctx = new AudioContext();
    master = ctx.createGain();
    recordOut = ctx.createMediaStreamDestination();
    const limiter = ctx.createDynamicsCompressor(); // evita que la suma sature
    limiter.threshold.value = -3;
    limiter.knee.value = 0;
    limiter.ratio.value = 20;
    limiter.attack.value = 0.003;
    master.connect(limiter);
    limiter.connect(ctx.destination);
    limiter.connect(recordOut);
    music = ctx.createGain(); // las canciones bajan cuando habla el locutor
    music.connect(master);
    for (const d of decks) {
      const n = {};
      const eq = (type, freq) => {
        const f = ctx.createBiquadFilter();
        f.type = type;
        f.frequency.value = freq;
        return f;
      };
      n.low = eq('lowshelf', 250);
      n.mid = eq('peaking', 1000);
      n.high = eq('highshelf', 4000);
      n.lowpass = eq('lowpass', 20000);
      n.highpass = eq('highpass', 20);
      n.vol = ctx.createGain();
      n.cross = ctx.createGain();
      n.meter = ctx.createAnalyser();
      n.meter.fftSize = 256;
      n.send = ctx.createGain();
      n.send.gain.value = 0;
      n.delay = ctx.createDelay(2);
      n.delay.delayTime.value = 0.375;
      const feedback = ctx.createGain();
      feedback.gain.value = 0.45;
      // "Sin voz": resta los dos canales (la voz suele estar al centro) y conserva los graves.
      const source = ctx.createMediaElementSource(d.audio);
      n.normal = ctx.createGain();
      n.karaoke = ctx.createGain();
      n.karaoke.gain.value = 0;
      source.connect(n.normal).connect(n.low);
      const split = ctx.createChannelSplitter(2);
      const invert = ctx.createGain();
      invert.gain.value = -1;
      const bass = eq('lowpass', 160);
      source.connect(split);
      split.connect(n.karaoke, 0);
      split.connect(invert, 1);
      invert.connect(n.karaoke);
      source.connect(bass).connect(n.karaoke);
      n.karaoke.connect(n.low);
      n.low.connect(n.mid).connect(n.high).connect(n.lowpass).connect(n.highpass).connect(n.vol).connect(n.cross).connect(music);
      n.highpass.connect(n.send).connect(n.delay).connect(n.vol);
      n.delay.connect(feedback).connect(n.delay);
      n.cross.connect(n.meter);
      d.nodes = n;
      applySound(d);
    }
    crossfade();
  }

  function applySound(d) {
    if (!d.nodes) return;
    d.nodes.vol.gain.value = d.q('.vol').value / 100;
    for (const band of ['low', 'mid', 'high']) d.nodes[band].gain.value = Number(d.q('.' + band).value);
    // Filtro: a la izquierda quita agudos, a la derecha quita graves.
    const x = d.q('.filter').value / 100;
    d.nodes.lowpass.frequency.value = x < 0 ? 20000 * Math.pow(0.01, -x) : 20000;
    d.nodes.highpass.frequency.value = x > 0 ? 20 * Math.pow(200, x) : 20;
  }

  function crossfade() {
    if (!ctx) return;
    const x = $('#xfader').value / 100;
    decks[0].nodes.cross.gain.value = Math.cos(x * Math.PI / 2);
    decks[1].nodes.cross.gain.value = Math.cos((1 - x) * Math.PI / 2);
  }

  /* ---------- análisis: forma de onda y BPM aproximado ---------- */
  function analyze(buffer) {
    const data = buffer.getChannelData(0);
    const rate = buffer.sampleRate;
    const size = Math.floor(rate / PEAKS_PER_SEC);
    const peaks = new Float32Array(Math.ceil(data.length / size));
    for (let i = 0; i < data.length; i += 4) {
      const slot = Math.floor(i / size);
      const value = Math.abs(data[i]);
      if (value > peaks[slot]) peaks[slot] = value;
    }
    // Golpes graves cada 5 ms durante los primeros 90 s.
    const hop = Math.floor(rate / 200);
    const count = Math.floor(Math.min(data.length, rate * 90) / hop);
    const onset = new Float32Array(count);
    const k = 1 - Math.exp(-2 * Math.PI * 150 / rate);
    let low = 0, last = 0;
    for (let i = 0; i < count; i++) {
      let energy = 0;
      for (let j = i * hop; j < (i + 1) * hop; j++) { low += k * (data[j] - low); energy += low * low; }
      onset[i] = Math.max(0, energy - last);
      last = energy;
    }
    // El desfase que mejor se repite (entre 70 y 180 BPM) es el pulso.
    const score = lag => {
      let sum = 0;
      for (let i = lag; i < count; i++) sum += onset[i] * (onset[i - lag] + 0.5 * ((onset[i - lag - 1] || 0) + (onset[i - lag + 1] || 0)));
      return sum;
    };
    let best = 0, bestScore = 0;
    for (let lag = 66; lag <= 171; lag++) {
      const s = score(lag);
      if (s > bestScore) { best = lag; bestScore = s; }
    }
    if (!best) return { peaks, bpm: 0 };
    // Afina midiendo cuatro pulsos seguidos.
    let long = best * 4, longScore = 0;
    for (let lag = best * 4 - 4; lag <= best * 4 + 4; lag++) {
      const s = score(lag);
      if (s > longScore) { long = lag; longScore = s; }
    }
    const a = score(long - 1), c = score(long + 1);
    const shift = (a - c) / (2 * (a - 2 * longScore + c) || 1);
    return { peaks, bpm: 48000 / (long + Math.max(-0.5, Math.min(0.5, shift))) };
  }

  async function load(d, track) {
    setup();
    d.audio.pause();
    if (d.url) URL.revokeObjectURL(d.url);
    d.url = URL.createObjectURL(track.blob);
    d.audio.src = d.url;
    d.cue = 0; d.loop = null; d.peaks = null; d.bpm = 0; d.track = track;
    d.q('.rate').value = 0;
    setRate(d);
    d.q('.name').textContent = track.name;
    d.q('.bpm').textContent = 'analizando…';
    d.q('.loop').setAttribute('aria-pressed', 'false');
    d.q('.jog').classList.remove('has-video');
    d.q('.eject').hidden = false;
    try {
      const buffer = await ctx.decodeAudioData(await track.blob.arrayBuffer());
      if (d.track !== track) return;
      Object.assign(d, analyze(buffer));
      d.q('.bpm').textContent = d.bpm ? `${d.bpm.toFixed(1)} BPM` : '-- BPM';
    } catch {
      if (d.track === track) d.q('.bpm').textContent = '-- BPM';
    }
  }

  // Quita la canción del plato (sigue guardada en Mi música).
  function eject(d) {
    if (!d.url) return;
    d.audio.pause();
    d.audio.removeAttribute('src');
    d.audio.load();
    URL.revokeObjectURL(d.url);
    Object.assign(d, { url: '', track: null, peaks: null, bpm: 0, cue: 0, loop: null });
    d.q('.rate').value = 0;
    setRate(d);
    d.q('.name').textContent = `Plato ${d.letter}`;
    d.q('.bpm').textContent = '-- BPM';
    d.q('.loop').setAttribute('aria-pressed', 'false');
    d.q('.jog').classList.remove('has-video');
    d.q('.eject').hidden = true;
  }

  /* ---------- controles ---------- */
  function setRate(d) {
    const percent = Number(d.q('.rate').value);
    d.audio.defaultPlaybackRate = d.audio.playbackRate = 1 + percent / 100;
    d.q('.tempo output').textContent = `${percent > 0 ? '+' : ''}${percent.toFixed(1)}%`;
    if (d.bpm) d.q('.bpm').textContent = `${(d.bpm * d.audio.playbackRate).toFixed(1)} BPM`;
  }

  function seek(d, seconds) {
    if (!Number.isFinite(d.audio.duration)) return;
    d.audio.currentTime = Math.max(0, Math.min(d.audio.duration, seconds));
  }

  function play(d) {
    if (!d.url) return openPicker(d);
    setup();
    window.DJ.pause();
    if (d.audio.paused) d.audio.play().catch(() => toast('No se pudo reproducir este archivo.', true));
    else d.audio.pause();
  }

  // CUE: en pausa marca el punto; sonando, vuelve a él y se detiene.
  function cue(d) {
    if (!d.url) return;
    if (d.audio.paused) { d.cue = d.audio.currentTime; toast(`CUE ${d.letter} marcado en ${clock(d.cue)}`); }
    else { d.audio.pause(); seek(d, d.cue); }
  }

  // Iguala la velocidad con el otro plato (no alinea los golpes).
  function sync(d) {
    const o = other(d);
    if (!d.bpm || !o.bpm) return toast('Carga dos canciones y espera el BPM.', true);
    let rate = (o.bpm * o.audio.playbackRate) / d.bpm;
    if (rate > 1.5) rate /= 2;
    if (rate < 0.67) rate *= 2;
    const percent = (rate - 1) * 100;
    if (Math.abs(percent) > 16) return toast('Los ritmos son muy distintos para igualarlos.', true);
    d.q('.rate').value = percent.toFixed(1);
    setRate(d);
  }

  function toggleLoop(d) {
    if (!d.url) return;
    const length = 4 * 60 / (d.bpm || 120);
    d.loop = d.loop ? null : { start: d.audio.currentTime, end: d.audio.currentTime + length };
    d.q('.loop').setAttribute('aria-pressed', String(!!d.loop));
  }

  function toggleEcho(d) {
    setup();
    const on = d.q('.echo').getAttribute('aria-pressed') !== 'true';
    d.q('.echo').setAttribute('aria-pressed', String(on));
    if (d.bpm) d.nodes.delay.delayTime.value = Math.min(2, 45 / (d.bpm * d.audio.playbackRate));
    d.nodes.send.gain.value = on ? 0.6 : 0;
  }

  function toggleVoice(d) {
    setup();
    const on = d.q('.voice').getAttribute('aria-pressed') !== 'true';
    d.q('.voice').setAttribute('aria-pressed', String(on));
    d.nodes.normal.gain.value = on ? 0 : 1;
    d.nodes.karaoke.gain.value = on ? 1 : 0;
  }

  function bindJog(d) {
    const jog = d.q('.jog');
    let angle = null;
    const angleOf = e => {
      const box = jog.getBoundingClientRect();
      return Math.atan2(e.clientY - box.top - box.height / 2, e.clientX - box.left - box.width / 2);
    };
    jog.onpointerdown = e => {
      if (e.target.closest('button')) return;
      angle = angleOf(e);
      jog.setPointerCapture(e.pointerId);
    };
    jog.onpointermove = e => {
      if (angle === null) return;
      const now = angleOf(e);
      let delta = now - angle;
      if (delta > Math.PI) delta -= 2 * Math.PI;
      if (delta < -Math.PI) delta += 2 * Math.PI;
      angle = now;
      seek(d, d.audio.currentTime + delta / (2 * Math.PI) * 1.8); // una vuelta = 1,8 s (33 rpm)
    };
    jog.onpointerup = jog.onpointercancel = () => { angle = null; };
    jog.onkeydown = e => {
      if (e.key === 'ArrowLeft') seek(d, d.audio.currentTime - 1);
      if (e.key === 'ArrowRight') seek(d, d.audio.currentTime + 1);
    };
  }

  /* ---------- animación ---------- */
  function draw(d) {
    const canvas = d.wave, g = canvas.getContext('2d');
    const { width, height } = canvas;
    g.clearRect(0, 0, width, height);
    if (d.peaks) {
      g.fillStyle = COLORS[d.index];
      for (let x = 0; x < width; x += 3) {
        const t = d.audio.currentTime + (x - width / 2) / 60; // 60 px por segundo
        const peak = d.peaks[Math.floor(t * PEAKS_PER_SEC)];
        if (peak !== undefined && t >= 0) {
          const h = Math.max(1, peak * height);
          g.fillRect(x, (height - h) / 2, 2, h);
        }
      }
    }
    g.fillStyle = '#fff';
    g.fillRect(width / 2 - 1, 0, 2, height);
  }

  const samples = new Uint8Array(256);
  function tick() {
    for (const d of decks) {
      const { audio } = d;
      if (d.loop && audio.currentTime >= d.loop.end) audio.currentTime = d.loop.start;
      d.q('.vinyl').style.transform = `rotate(${audio.currentTime * 200}deg)`;
      UI.set(d.q('.play'), audio.paused ? 'play' : 'pause');
      d.q('.time').textContent = Number.isFinite(audio.duration) ? '-' + clock(Math.max(0, audio.duration - audio.currentTime)) : '--:--';
      draw(d);
      let level = 0;
      if (d.nodes && !audio.paused) {
        d.nodes.meter.getByteTimeDomainData(samples);
        for (const s of samples) level = Math.max(level, Math.abs(s - 128) / 128);
      }
      $('#vu' + d.letter).style.height = Math.min(100, level * 100) + '%';
    }
    if (recorder?.state === 'recording') $('#recTime').textContent = clock((Date.now() - recordStart) / 1000);
    const busy = !$('#djManual').hidden && !$('#view-dj').hidden;
    frame = busy || recorder?.state === 'recording' || decks.some(d => !d.audio.paused) ? requestAnimationFrame(tick) : 0;
  }
  const wake = () => { if (!frame) frame = requestAnimationFrame(tick); };

  /* ---------- grabar y descargar ---------- */
  function toggleRecord() {
    setup();
    if (recorder?.state === 'recording') return recorder.stop();
    if (!window.MediaRecorder) return toast('Este navegador no permite grabar.', true);
    const type = ['audio/webm;codecs=opus', 'audio/mp4'].find(t => MediaRecorder.isTypeSupported(t));
    recorder = new MediaRecorder(recordOut.stream, { ...(type && { mimeType: type }), audioBitsPerSecond: 256000 });
    chunks = [];
    recorder.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
    recorder.onstop = finishRecording;
    recorder.start(1000);
    recordStart = Date.now();
    UI.set($('#recBtn'), 'stop', 'Parar');
    $('#recBtn').classList.add('on');
    $('#recResult').replaceChildren();
    wake();
  }

  async function finishRecording() {
    UI.set($('#recBtn'), 'record', 'Grabar');
    $('#recTime').textContent = '';
    $('#recBtn').classList.remove('on');
    const blob = new Blob(chunks, { type: recorder.mimeType });
    const ext = recorder.mimeType.includes('mp4') ? 'm4a' : 'webm';
    const name = `mi_mix_${new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '')}`;
    if (mixUrl) URL.revokeObjectURL(mixUrl);
    mixUrl = URL.createObjectURL(blob);
    const preview = el('audio', { controls: true, src: mixUrl, onplay: () => { pause(); window.DJ.pause(); } });
    const original = el('a', { className: 'btn ghost block', href: mixUrl, download: `${name}.${ext}`, textContent: `Descargar original (${ext.toUpperCase()})` });
    const status = el('p', { className: 'muted', textContent: 'Preparando tu MP3…' });
    const keep = el('button', { type: 'button', className: 'btn ghost block', textContent: 'Guardar en Mi música',
      onclick: () => { window.DJ.addBlob(name, blob, recorder.mimeType.split(';')[0]); keep.disabled = true; } });
    $('#recResult').replaceChildren(preview, status, original, keep);
    $('#dlMix').classList.add('ready');
    openMix();
    try {
      // El servidor convierte la grabación a MP3 con ffmpeg.
      const res = await fetch('/api/mix', { method: 'POST', headers: { 'Content-Type': blob.type || 'audio/webm' }, body: blob });
      const data = await res.json();
      if (!res.ok) throw new Error();
      status.replaceWith(UI.set(el('a', { className: 'btn accent block', href: data.url, download: `${name}.mp3` }), 'download', 'Descargar mi mix en MP3'));
    } catch {
      status.textContent = 'Sin servidor no hay MP3: descarga el archivo original.';
    }
  }

  function openMix() {
    if (!$('#mixModal').open) $('#mixModal').showModal();
  }
  $('#mixModal').onclose = () => $('#recResult audio')?.pause();
  $('#dlMix').onclick = () => {
    if (recorder?.state === 'recording') return toast('Toca Parar para terminar tu mix.');
    if (!mixUrl) return toast('Primero toca Grabar, haz tu mix y toca Parar.');
    openMix();
  };
  // Los paneles de ecualizador y efectos se abren solo cuando se necesitan.
  for (const [id, name] of [['#eqBtn', 'show-eq'], ['#fxBtn', 'show-fx']]) {
    $(id).onclick = () => $(id).setAttribute('aria-pressed', String($('.mixer').classList.toggle(name)));
  }

  /* ---------- elegir canción ---------- */
  function openPicker(d) {
    setup();
    pickerDeck = d;
    $('#pickTitle').textContent = `Cargar en el plato ${d.letter}`;
    fillPicker();
    $('#picker').showModal();
  }

  function fillPicker() {
    $('#pickList').replaceChildren(...window.DJ.tracks().map(track => {
      const video = track.type.startsWith('video');
      const pick = el('button', { type: 'button', className: 'name', innerHTML: UI.icon(video ? 'film' : 'music'),
        onclick: () => { $('#picker').close(); load(pickerDeck, track); } }, el('span', { textContent: track.name }));
      // Dos toques para borrar, así no se pierde nada sin querer.
      const erase = el('button', { type: 'button', className: 'btn ghost', innerHTML: UI.icon('trash'), ariaLabel: 'Eliminar ' + track.name,
        onclick: async () => {
          if (!erase.classList.contains('sure')) {
            erase.classList.add('sure');
            return toast('Toca otra vez el botón rojo para eliminarla de Mi música.');
          }
          await window.DJ.remove(track);
          fillPicker();
        } });
      return el('li', { className: 'item track' }, pick, erase);
    }));
  }

  $('#pickFile').onchange = async e => {
    const files = [...e.target.files];
    e.target.value = '';
    $('#picker').close();
    const before = window.DJ.tracks().length;
    await window.DJ.addFiles(files);
    const added = window.DJ.tracks()[before];
    if (added) load(pickerDeck, added);
  };

  for (const d of decks) {
    d.q('.load').onclick = () => openPicker(d);
    d.q('.eject').onclick = () => eject(d);
    d.audio.onloadedmetadata = () => d.q('.jog').classList.toggle('has-video', d.audio.videoWidth > 0);
    d.q('.play').onclick = () => play(d);
    d.q('.cue').onclick = () => cue(d);
    d.q('.sync').onclick = () => sync(d);
    d.q('.loop').onclick = () => toggleLoop(d);
    d.q('.echo').onclick = () => toggleEcho(d);
    d.q('.voice').onclick = () => toggleVoice(d);
    d.q('.back').onclick = () => seek(d, d.audio.currentTime - 2);
    d.q('.fwd').onclick = () => seek(d, d.audio.currentTime + 2);
    d.q('.rate').oninput = () => setRate(d);
    d.q('.rate').ondblclick = () => { d.q('.rate').value = 0; setRate(d); };
    d.q('.eq').oninput = () => applySound(d);
    d.audio.onplay = wake;
    bindJog(d);
  }
  $('#xfader').oninput = crossfade;
  $('#recBtn').onclick = toggleRecord;

  /* ---------- pestañas y pantalla completa ---------- */
  function show(manual) {
    $('#djAuto').hidden = manual;
    $('#djManual').hidden = !manual;
    $('#tabAuto').classList.toggle('active', !manual);
    $('#tabManual').classList.toggle('active', manual);
    if (manual) { window.DJ.pause(); wake(); } else pause();
  }
  $('#tabAuto').onclick = () => show(false);
  $('#tabManual').onclick = () => show(true);

  async function fullscreen() {
    const on = !document.body.classList.contains('mixing');
    document.body.classList.toggle('mixing', on);
    UI.set($('#fullBtn'), on ? 'close' : 'expand', on ? 'Salir' : 'Pantalla');
    try {
      if (on) { await document.documentElement.requestFullscreen(); await screen.orientation.lock('landscape'); }
      else if (document.fullscreenElement) await document.exitFullscreen();
    } catch { /* el navegador no permite girar: se usa como está */ }
  }
  $('#fullBtn').onclick = fullscreen;
  document.addEventListener('fullscreenchange', () => {
    if (!document.fullscreenElement && document.body.classList.contains('mixing')) fullscreen();
  });

  function pause() { decks.forEach(d => d.audio.pause()); }

  // Entradas de sonido para el locutor y los efectos (quedan en la grabación).
  const audio = () => { setup(); wake(); return { ctx, master, music, record: recordOut }; };

  // Si se borra de Mi música una canción que está en un plato, también sale del plato.
  const forget = track => decks.forEach(d => { if (d.track === track) eject(d); });

  return { pause, audio, forget };
})();
