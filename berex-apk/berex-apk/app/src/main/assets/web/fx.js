'use strict';
/* Locutor y botones de efectos de la mesa de DJ. Usa $, el, toast de app.js y Mixer de mixer.js. */
(() => {
  /* ---------- micrófono ---------- */
  let mic = null;   // { stream, nodes } mientras se habla
  let opening = false;

  const micAvailable = () => !!navigator.mediaDevices?.getUserMedia;
  const MIC_HELP = 'Permite el micrófono cuando la aplicación lo pida.';

  async function getMic() {
    if (!micAvailable()) throw new Error(MIC_HELP);
    try {
      return await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch { throw new Error('No hay permiso o no se encontró el micrófono.'); }
  }

  function stopTalk() {
    if (!mic) return;
    mic.stream.getTracks().forEach(t => t.stop());
    mic.nodes.forEach(n => n.disconnect());
    mic = null;
    const { ctx, music } = window.Mixer.audio();
    music.gain.setTargetAtTime(1, ctx.currentTime, 0.2); // la música vuelve a subir
    UI.set($('#talkBtn'), 'mic', 'Hablar');
    $('#talkBtn').setAttribute('aria-pressed', 'false');
  }

  async function toggleTalk() {
    if (mic) return stopTalk();
    if (opening) return;
    opening = true;
    try {
      const { ctx, master, record, music } = window.Mixer.audio();
      const stream = await getMic();
      const source = ctx.createMediaStreamSource(stream);
      const gain = ctx.createGain();
      gain.gain.value = 1.4;
      source.connect(gain);
      // Siempre queda en la grabación; los parlantes son opcionales para evitar acoples.
      gain.connect($('#talkSpeakers').checked ? master : record);
      mic = { stream, nodes: [source, gain] };
      music.gain.setTargetAtTime(0.25, ctx.currentTime, 0.1);
      UI.set($('#talkBtn'), 'record', 'Al aire: toca para cortar');
      $('#talkBtn').setAttribute('aria-pressed', 'true');
    } catch (err) {
      toast(err.message, true);
    } finally {
      opening = false;
    }
  }

  /* ---------- efectos generados (no necesitan archivos) ---------- */
  function tone(ctx, out, { type = 'sine', from, to = from, at = 0, length = 0.3, level = 0.25 }) {
    const t = ctx.currentTime + at;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(from, t);
    osc.frequency.exponentialRampToValueAtTime(to, t + length);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(level, t + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + length);
    osc.connect(gain).connect(out);
    osc.start(t);
    osc.stop(t + length + 0.05);
  }

  function noise(ctx, out, { at = 0, length = 0.1, level = 0.3, frequency = 1500, q = 0.8 }) {
    const t = ctx.currentTime + at;
    const buffer = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * length), ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    const source = ctx.createBufferSource();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();
    source.buffer = buffer;
    filter.type = 'bandpass';
    filter.frequency.value = frequency;
    filter.Q.value = q;
    gain.gain.setValueAtTime(level, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + length);
    source.connect(filter).connect(gain).connect(out);
    source.start(t);
  }

  const EFFECTS = {
    'Bocina': (ctx, out) => [[0, 0.16], [0.22, 0.16], [0.44, 0.8]].forEach(([at, length]) =>
      [440, 554, 660].forEach(from => tone(ctx, out, { type: 'sawtooth', from, to: from * 0.98, at, length, level: 0.14 }))),
    'Sirena': (ctx, out) => [0, 1, 2, 3].forEach(i =>
      tone(ctx, out, { from: i % 2 ? 1200 : 600, to: i % 2 ? 600 : 1200, at: i * 0.5, length: 0.55 })),
    'Aplausos': (ctx, out) => {
      for (let i = 0; i < 220; i++) noise(ctx, out, { at: Math.random() * 2.5, length: 0.04, level: 0.25 * Math.random() + 0.05, frequency: 900 + Math.random() * 1800 });
    },
    'Redoble': (ctx, out) => {
      for (let at = 0, gap = 0.09; at < 1.3; at += gap, gap *= 0.95) noise(ctx, out, { at, length: 0.06, level: 0.5, frequency: 250 });
      noise(ctx, out, { at: 1.35, length: 1.1, level: 0.6, frequency: 6000, q: 0.3 });
    },
    'Láser': (ctx, out) => [0, 0.2, 0.4].forEach(at => tone(ctx, out, { type: 'square', from: 1800, to: 120, at, length: 0.18, level: 0.12 })),
    'Campana': (ctx, out) => [880, 1320, 1760].forEach((from, i) => tone(ctx, out, { from, length: 1.8, level: 0.2 / (i + 1) }))
  };

  $('#fxPads').replaceChildren(...Object.entries(EFFECTS).map(([name, effect]) =>
    UI.set(el('button', { type: 'button', onclick: () => { const { ctx, master } = window.Mixer.audio(); effect(ctx, master); } }),
      { Bocina: 'horn', Sirena: 'siren', Aplausos: 'hands', Redoble: 'drum', 'Láser': 'bolt', Campana: 'bell' }[name], name)));

  /* ---------- mis sonidos y saludos ---------- */
  let pads = [];
  let dbPromise;
  const openDb = () => dbPromise ||= new Promise((resolve, reject) => {
    const request = indexedDB.open('berex-fx', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('pads', { keyPath: 'id', autoIncrement: true });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  async function inStore(mode, action) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('pads', mode);
      const request = action(tx.objectStore('pads'));
      tx.oncomplete = () => resolve(request.result);
      tx.onerror = tx.onabort = () => reject(tx.error);
    });
  }

  async function playPad(pad) {
    const { ctx, master } = window.Mixer.audio();
    try {
      pad.buffer ||= await ctx.decodeAudioData(await pad.blob.arrayBuffer());
      const source = ctx.createBufferSource();
      source.buffer = pad.buffer;
      source.connect(master);
      source.start();
    } catch { toast('No se pudo reproducir ese sonido.', true); }
  }

  function renderPads() {
    $('#myPads').replaceChildren(...pads.map(pad => el('span', { className: 'mypad' },
      el('button', { type: 'button', textContent: pad.name, onclick: () => playPad(pad) }),
      el('button', { type: 'button', innerHTML: UI.icon('close'), ariaLabel: 'Borrar ' + pad.name, onclick: async () => {
        pads = pads.filter(p => p !== pad);
        renderPads();
        try { await inStore('readwrite', s => s.delete(pad.id)); } catch { /* solo estaba en memoria */ }
      } }))));
  }

  async function addPad(name, blob) {
    if (pads.length >= 8) return toast('Máximo 8 sonidos propios. Borra uno.', true);
    const pad = { name, blob };
    try { pad.id = await inStore('readwrite', s => s.add({ name, blob })); }
    catch { pad.id = Date.now(); }
    pads.push(pad);
    renderPads();
  }

  let greeting = null;
  async function recordGreeting() {
    if (greeting) return greeting.stop();
    if (opening) return;
    opening = true;
    stopTalk();
    try {
      const stream = await getMic();
      const chunks = [];
      greeting = new MediaRecorder(stream);
      const limit = setTimeout(() => greeting?.stop(), 15000);
      greeting.ondataavailable = e => chunks.push(e.data);
      greeting.onstop = () => {
        clearTimeout(limit);
        stream.getTracks().forEach(t => t.stop());
        addPad(`Saludo ${pads.length + 1}`, new Blob(chunks, { type: greeting.mimeType }));
        greeting = null;
        UI.set($('#recPad'), 'mic', 'Grabar saludo');
      };
      greeting.start();
      UI.set($('#recPad'), 'stop', 'Guardar saludo');
    } catch (err) {
      greeting = null;
      toast(err.message, true);
    } finally {
      opening = false;
    }
  }

  $('#talkBtn').onclick = toggleTalk;
  $('#talkSpeakers').onchange = stopTalk;
  $('#recPad').onclick = recordGreeting;
  $('#padFile').onchange = e => {
    const file = e.target.files[0];
    e.target.value = '';
    if (file) addPad(file.name.replace(/\.[^.]+$/, '').slice(0, 18), file);
  };
  // Al salir de la mesa se corta el micrófono.
  [$('#tabAuto'), ...$$('[data-go]')].forEach(b => b.addEventListener('click', stopTalk));

  inStore('readonly', s => s.getAll()).then(saved => { pads = saved; renderPads(); }).catch(() => {});
})();
