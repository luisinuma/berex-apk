'use strict';
// Spots: tu frase (o tu propia voz) con efectos de radio. Solo en la app.
(() => {
  const app = window.Android?.spotVoice ? window.Android : null;
  if (!app) return;

  // tono y velocidad de la voz del celular; "cinta" cambia tu voz grabada
  const STYLES = {
    grave: { pitch: 0.65, speed: 0.95, tape: 0.86, echo: [0.11, 0.18], reverb: 0.18, bass: 9 },
    estadio: { pitch: 0.9, speed: 0.95, tape: 1, echo: [0.24, 0.45], reverb: 0.35, bass: 4 },
    radio: { pitch: 1, speed: 1.05, tape: 1, echo: [0.08, 0.1], reverb: 0, bass: 0, band: true },
    robot: { pitch: 0.9, speed: 1, tape: 1, echo: [0.05, 0.3], reverb: 0.1, bass: 3, ring: 55 },
    ardilla: { pitch: 1.9, speed: 1.1, tape: 1.45, echo: [0.1, 0.15], reverb: 0.1, bass: 0 }
  };

  const saved = store.get('berex.spot', { text: '¡BEREX TUBE! La radio que suena en Yurimaguas', style: 'grave', jingle: true, every: 0, own: false });
  const keep = () => store.set('berex.spot', saved);
  let context = null, playing = false, count = 0, nextId = 0, recorder = null, own = null;
  const waiting = new Map();   // pedidos de voz sin responder
  const voices = new Map();    // voces ya preparadas

  /* ---------- la voz ---------- */
  window.berexSpotFile = (id, url) => { waiting.get(id)?.(url); waiting.delete(id); };

  function voiceFile(text, style) {
    return new Promise((resolve, reject) => {
      const id = ++nextId;
      const late = setTimeout(() => { waiting.delete(id); reject(new Error()); }, 20000);
      waiting.set(id, url => { clearTimeout(late); url ? resolve(url) : reject(new Error()); });
      app.spotVoice(text, style.pitch, style.speed, id);
    });
  }

  async function voiceBuffer(ctx, style) {
    if (saved.own && own) return { buffer: await ctx.decodeAudioData(await own.arrayBuffer()), rate: style.tape };
    const key = [saved.text, style.pitch, style.speed].join('|');
    if (!voices.has(key)) {
      const url = await voiceFile(saved.text.trim(), style);
      voices.set(key, await ctx.decodeAudioData(await (await fetch(url)).arrayBuffer()));
    }
    return { buffer: voices.get(key), rate: 1 };
  }

  /* ---------- efectos ---------- */
  function whoosh(ctx, out, at) { // barrido y golpe de entrada
    const length = 0.7;
    const noise = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * length), ctx.sampleRate);
    const data = noise.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    const source = ctx.createBufferSource(), filter = ctx.createBiquadFilter(), gain = ctx.createGain();
    source.buffer = noise;
    filter.type = 'bandpass';
    filter.Q.value = 2;
    filter.frequency.setValueAtTime(300, at);
    filter.frequency.exponentialRampToValueAtTime(7000, at + length);
    gain.gain.setValueAtTime(0.001, at);
    gain.gain.exponentialRampToValueAtTime(0.5, at + length * 0.9);
    gain.gain.exponentialRampToValueAtTime(0.001, at + length);
    source.connect(filter).connect(gain).connect(out);
    source.start(at);
    const boom = ctx.createOscillator(), level = ctx.createGain();
    boom.frequency.setValueAtTime(160, at + length);
    boom.frequency.exponentialRampToValueAtTime(40, at + length + 0.5);
    level.gain.setValueAtTime(0.8, at + length);
    level.gain.exponentialRampToValueAtTime(0.001, at + length + 0.6);
    boom.connect(level).connect(out);
    boom.start(at + length);
    boom.stop(at + length + 0.65);
    return length + 0.2;
  }

  function chime(ctx, out, at) {
    [660, 880, 1320].forEach((frequency, i) => {
      const tone = ctx.createOscillator(), gain = ctx.createGain(), t = at + i * 0.12;
      tone.frequency.value = frequency;
      gain.gain.setValueAtTime(0.18, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.7);
      tone.connect(gain).connect(out);
      tone.start(t);
      tone.stop(t + 0.75);
    });
  }

  /** Arma la cadena de efectos y devuelve cuántos segundos dura. */
  function build(ctx, out, buffer, rate, name, jingle) {
    const style = STYLES[name] || STYLES.grave;
    const start = ctx.currentTime + 0.05;
    const master = ctx.createDynamicsCompressor();
    const limit = ctx.createGain();
    limit.gain.value = 0.85; // sin distorsión en los parlantes
    master.connect(limit).connect(out);
    const at = start + (jingle ? whoosh(ctx, master, start) : 0);

    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = rate;
    let node = source;
    const through = next => { node.connect(next); node = next; return next; };
    const filter = (type, frequency, gain = 0) => {
      const f = ctx.createBiquadFilter();
      f.type = type;
      f.frequency.value = frequency;
      f.gain.value = gain;
      return through(f);
    };
    if (style.band) { filter('highpass', 500); filter('lowpass', 2800); }
    if (style.bass) filter('lowshelf', 220, style.bass);
    if (style.ring) { // voz metálica: el volumen vibra muy rápido
      const ring = through(ctx.createGain()), wave = ctx.createOscillator();
      ring.gain.value = 0;
      wave.frequency.value = style.ring;
      wave.connect(ring.gain);
      wave.start(start);
      wave.stop(at + buffer.duration / rate + 1.5);
    }
    const loud = through(ctx.createGain());
    loud.gain.value = style.band || style.ring ? 2.2 : 1.4;
    loud.connect(master);

    const [time, feedback] = style.echo;
    const delay = ctx.createDelay(1), back = ctx.createGain(), wet = ctx.createGain();
    delay.delayTime.value = time;
    back.gain.value = feedback;
    wet.gain.value = 0.45;
    loud.connect(delay);
    delay.connect(back).connect(delay);
    delay.connect(wet).connect(master);

    if (style.reverb) {
      const room = ctx.createBuffer(2, Math.ceil(ctx.sampleRate * 1.4), ctx.sampleRate);
      for (let channel = 0; channel < 2; channel++) {
        const data = room.getChannelData(channel);
        for (let i = 0; i < data.length; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / data.length) ** 3;
      }
      const reverb = ctx.createConvolver(), amount = ctx.createGain();
      reverb.buffer = room;
      amount.gain.value = style.reverb;
      loud.connect(reverb).connect(amount).connect(master);
    }

    source.start(at);
    const end = at + buffer.duration / rate;
    if (jingle) chime(ctx, master, end + 0.15);
    return end - ctx.currentTime + 1.3;
  }

  /* ---------- lanzar ---------- */
  const lower = on => { window.DJ.duck(on); window.Radio.duck(on); };

  async function launch(inMixer) {
    if (playing) return;
    if (!saved.own && !saved.text.trim()) return toast('Escribe la frase de tu spot.', true);
    if (saved.own && !own) return toast('Primero graba tu voz.', true);
    playing = true;
    $('#spotPlay').disabled = true;
    try {
      let ctx, out;
      if (inMixer) ({ ctx, master: out } = window.Mixer.audio()); // así queda en la grabación del mix
      else { ctx = context ||= new AudioContext(); out = ctx.destination; await ctx.resume(); }
      const { buffer, rate } = await voiceBuffer(ctx, STYLES[saved.style] || STYLES.grave);
      lower(true);
      const seconds = build(ctx, out, buffer, rate, saved.style, saved.jingle);
      await new Promise(done => setTimeout(done, seconds * 1000));
    } catch {
      toast('No se pudo crear el spot. Revisa que el celular tenga la voz en español.', true);
    } finally {
      lower(false);
      playing = false;
      $('#spotPlay').disabled = false;
    }
  }

  /* ---------- mi propia voz ---------- */
  let dbPromise;
  const openDb = () => dbPromise ||= new Promise((resolve, reject) => {
    const request = indexedDB.open('berex-spot', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('voice');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  async function inStore(mode, action) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('voice', mode);
      const request = action(tx.objectStore('voice'));
      tx.oncomplete = () => resolve(request.result);
      tx.onerror = tx.onabort = () => reject(tx.error);
    });
  }

  async function record() {
    if (recorder) return recorder.state === 'recording' && recorder.stop();
    try {
      window.DJ.pause();
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      const chunks = [];
      recorder = new MediaRecorder(stream);
      const limit = setTimeout(record, 20000);
      recorder.ondataavailable = e => chunks.push(e.data);
      recorder.onstop = () => {
        clearTimeout(limit);
        stream.getTracks().forEach(t => t.stop());
        own = new Blob(chunks, { type: recorder.mimeType });
        recorder = null;
        inStore('readwrite', s => s.put(own, 'mine')).catch(() => {});
        saved.own = true;
        keep();
        paint();
        toast('Voz grabada. Toca Lanzar spot.');
      };
      recorder.start();
      paint();
    } catch {
      recorder = null;
      toast('Permite el micrófono para grabar tu voz.', true);
    }
  }

  function paint() {
    UI.set($('#spotRecord'), recorder ? 'stop' : 'mic', recorder ? 'Guardar mi voz' : 'Grabar mi voz');
    $('#spotFrom').value = saved.own ? 'own' : 'text';
    $('#spotText').hidden = saved.own;
  }

  /** El Auto DJ pregunta en cada canción si toca spot (así el locutor no se le encima). */
  function due() {
    if (!saved.every || ++count % saved.every) return false;
    launch(false);
    return true;
  }

  $('#spotText').value = saved.text;
  $('#spotStyle').value = saved.style;
  $('#spotJingle').checked = saved.jingle;
  $('#spotEvery').value = saved.every;
  $('#spotText').oninput = e => { saved.text = e.target.value; keep(); };
  $('#spotStyle').onchange = e => { saved.style = e.target.value; keep(); };
  $('#spotJingle').onchange = e => { saved.jingle = e.target.checked; keep(); };
  $('#spotEvery').onchange = e => { saved.every = Number(e.target.value); count = 0; keep(); };
  $('#spotFrom').onchange = e => { saved.own = e.target.value === 'own'; keep(); paint(); };
  $('#spotRecord').onclick = record;
  $('#spotPlay').onclick = () => launch(false);
  $('#spotPad').hidden = false;
  $('#spotPad').onclick = () => launch(true);
  inStore('readonly', s => s.get('mine')).then(blob => { own = blob || null; }).catch(() => {});
  paint();
  window.Spots = { due, build };
})();
