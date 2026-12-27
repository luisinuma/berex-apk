'use strict';
/* autoDjEngine.js — motor de Auto DJ.
   Analiza (BPM, clave Camelot, secciones, volumen LUFS, rejilla de golpes), decide cómo mezclar y maneja dos platos.
   Sirve en la página (window.AutoDj), como Web Worker (analiza sin trabar la pantalla) y en Node (require). */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else if (typeof window === 'undefined') {
    root.onmessage = e => {
      const { id, samples, rate } = e.data;
      let info = null;
      try { info = api.analyzeSamples(samples, rate); } catch { /* se mezcla sin datos */ }
      root.postMessage({ id, info });
    };
  } else root.AutoDj = api;
})(typeof self !== 'undefined' ? self : this, function () {
  const VERSION = 2;
  const HOP = 200;       // medidas por segundo
  const BLOCK = 30;      // el pulso se reajusta cada 30 s
  const PHRASE = 16;     // golpes por frase musical
  const RANGE = 0.08;    // cuánto se puede acelerar o frenar una canción (±8 %)
  const TARGET = -14;    // volumen parejo, en LUFS

  const MODES = {
    suave: { name: 'Suave', beats: 32, play: 120, seconds: 12 },
    club: { name: 'Club', beats: 16, play: 90, seconds: 8 },
    energia: { name: 'Energía', beats: 8, play: 60, seconds: 6 }
  };
  const KINDS = {
    larga: 'Mezcla larga con EQ', bajos: 'Cambio de bajos', filtro: 'Barrido de filtro', eco: 'Salida con eco',
    drop: 'Cambio en el drop', freno: 'Frenado de vinilo', corte: 'Corte con subida', fundido: 'Fundido'
  };

  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const median = list => (list.length ? [...list].sort((a, b) => a - b)[list.length >> 1] : 0);

  /* =================== análisis =================== */
  function tempo(onset, from, fps) {
    const to = Math.min(onset.length, from + Math.round(fps * 90));
    const score = lag => {
      let sum = 0;
      for (let i = from + lag; i < to; i++) sum += onset[i] * (onset[i - lag] + 0.5 * ((onset[i - lag - 1] || 0) + (onset[i - lag + 1] || 0)));
      return sum;
    };
    let best = 0, top = 0;
    for (let lag = Math.floor(fps * 60 / 200); lag <= fps; lag++) {
      // se prefiere lo que suena natural para bailar, para no confundir con la mitad o el doble
      const weight = Math.exp(-0.5 * (Math.log2((fps * 60 / lag) / 120) / 0.9) ** 2);
      const s = score(lag) * weight;
      if (s > top) { best = lag; top = s; }
    }
    if (!best) return 0;
    let long = best * 8, longScore = 0; // se afina midiendo ocho golpes seguidos
    for (let lag = best * 8 - 8; lag <= best * 8 + 8; lag++) {
      const s = score(lag);
      if (s > longScore) { long = lag; longScore = s; }
    }
    const a = score(long - 1), c = score(long + 1);
    const shift = (a - c) / (2 * (a - 2 * longScore + c) || 1);
    let period = (long + clamp(shift, -0.5, 0.5)) / 8;
    // segunda pasada con 32 golpes: en una mezcla larga, una décima de BPM ya se nota
    const wide = Math.round(period * 32);
    if (from + wide * 2 < to) {
      let far = wide, farScore = 0;
      for (let lag = wide - 8; lag <= wide + 8; lag++) {
        const s = score(lag);
        if (s > farScore) { far = lag; farScore = s; }
      }
      const x = score(far - 1), y = score(far + 1);
      period = (far + clamp((x - y) / (2 * (x - 2 * farScore + y) || 1), -0.5, 0.5)) / 32;
    }
    let bpm = fps * 60 / period;
    while (bpm < 85) bpm *= 2;
    while (bpm >= 175) bpm /= 2;
    return bpm;
  }

  function fft(re, im) {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
    }
    for (let size = 2; size <= n; size *= 2) {
      const angle = -2 * Math.PI / size, wr = Math.cos(angle), wi = Math.sin(angle);
      for (let start = 0; start < n; start += size) {
        let cr = 1, ci = 0;
        for (let k = start; k < start + size / 2; k++) {
          const m = k + size / 2;
          const tr = re[m] * cr - im[m] * ci, ti = re[m] * ci + im[m] * cr;
          re[m] = re[k] - tr; im[m] = im[k] - ti; re[k] += tr; im[k] += ti;
          const next = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = next;
        }
      }
    }
  }

  // Perfiles de Krumhansl: cuánto pesa cada nota en una tonalidad mayor o menor.
  const MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
  const MINOR = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

  function correlation(a, b) {
    const ma = a.reduce((s, v) => s + v, 0) / a.length, mb = b.reduce((s, v) => s + v, 0) / b.length;
    let top = 0, da = 0, db = 0;
    for (let i = 0; i < a.length; i++) {
      top += (a[i] - ma) * (b[i] - mb);
      da += (a[i] - ma) ** 2;
      db += (b[i] - mb) ** 2;
    }
    return top / (Math.sqrt(da * db) || 1);
  }

  /** Clave en la rueda Camelot ("8A" = La menor, "8B" = Do mayor), o "" si no está clara. */
  function detectKey(data, rate, from, to) {
    const size = 8192, chroma = new Array(12).fill(0);
    const re = new Float64Array(size), im = new Float64Array(size);
    const end = Math.min(to, from + rate * 150) - size;
    for (let at = from; at <= end; at += size) {
      for (let i = 0; i < size; i++) { re[i] = data[at + i] * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / size)); im[i] = 0; }
      fft(re, im);
      const low = Math.ceil(65 * size / rate), high = Math.floor(2000 * size / rate);
      const mag = k => Math.hypot(re[k], im[k]);
      for (let k = low; k <= high; k++) {
        const m = mag(k);
        if (m < 1 || m <= mag(k - 1) || m < mag(k + 1)) continue; // solo los picos son notas
        const note = Math.round(12 * Math.log2(k * rate / size / 440) + 69);
        chroma[((note % 12) + 12) % 12] += Math.sqrt(m);
      }
    }
    let best = '', top = 0.5;
    for (let tonic = 0; tonic < 12; tonic++) {
      const turned = chroma.map((_, i) => chroma[(tonic + i) % 12]);
      const major = correlation(turned, MAJOR), minor = correlation(turned, MINOR);
      if (major > top) { top = major; best = `${(tonic * 7 + 7) % 12 + 1}B`; }
      if (minor > top) { top = minor; best = `${((tonic + 3) * 7 + 7) % 12 + 1}A`; }
    }
    return best;
  }

  /** Volumen percibido (ITU-R BS.1770, sobre la señal en mono). */
  function loudness(data, rate) {
    const biquad = (b0, b1, b2, a1, a2) => {
      let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
      return x => { const y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2; x2 = x1; x1 = x; y2 = y1; y1 = y; return y; };
    };
    let K = Math.tan(Math.PI * 1681.974450955533 / rate), Q = 0.7071752369554196;
    const Vh = 10 ** (3.999843853973347 / 20), Vb = Vh ** 0.4996667741545416;
    let a0 = 1 + K / Q + K * K;
    const shelf = biquad((Vh + Vb * K / Q + K * K) / a0, 2 * (K * K - Vh) / a0, (Vh - Vb * K / Q + K * K) / a0, 2 * (K * K - 1) / a0, (1 - K / Q + K * K) / a0);
    K = Math.tan(Math.PI * 38.13547087602444 / rate); Q = 0.5003270373238773; a0 = 1 + K / Q + K * K;
    const high = biquad(1, -2, 1, 2 * (K * K - 1) / a0, (1 - K / Q + K * K) / a0);
    const step = Math.floor(rate / 10), parts = [];
    for (let at = 0; at + step <= data.length; at += step) {
      let sum = 0;
      for (let i = at; i < at + step; i++) { const y = high(shelf(data[i])); sum += y * y; }
      parts.push(sum / step);
    }
    const blocks = [];
    for (let i = 0; i + 4 <= parts.length; i++) blocks.push((parts[i] + parts[i + 1] + parts[i + 2] + parts[i + 3]) / 4);
    const lufs = v => -0.691 + 10 * Math.log10(v || 1e-12);
    const mean = list => list.reduce((s, v) => s + v, 0) / (list.length || 1);
    const audible = blocks.filter(v => lufs(v) > -70);
    if (!audible.length) return null;
    const gate = lufs(mean(audible)) - 10;
    return lufs(mean(audible.filter(v => lufs(v) > gate)));
  }

  function analyzeSamples(data, rate) {
    const hop = Math.floor(rate / HOP), count = Math.floor(data.length / hop);
    const fps = rate / hop; // medidas reales por segundo (no son exactamente 200)
    const onset = new Float32Array(count), rms = new Float32Array(count);
    const k = 1 - Math.exp(-2 * Math.PI * 150 / rate);
    let low = 0, lastLow = 0, lastAll = 0, peak = 0;
    for (let i = 0; i < count; i++) {
      let bass = 0, all = 0;
      for (let j = i * hop; j < (i + 1) * hop; j++) {
        const v = data[j];
        low += k * (v - low);
        bass += low * low;
        all += v * v;
        if (Math.abs(v) > peak) peak = Math.abs(v);
      }
      rms[i] = Math.sqrt(all / hop);
      // golpe = subida brusca de energía, sobre todo en los graves
      onset[i] = Math.max(0, bass - lastLow) + 0.25 * Math.max(0, all - lastAll);
      lastLow = bass; lastAll = all;
    }
    const meanOf = (from, to) => {
      const a = clamp(Math.round(from * fps), 0, count), b = clamp(Math.round(to * fps), 0, count);
      let sum = 0;
      for (let i = a; i < b; i++) sum += rms[i];
      return b > a ? sum / (b - a) : 0;
    };
    const duration = data.length / rate;
    const halves = [];
    for (let t = 0; t < duration; t += 0.5) halves.push(meanOf(t, t + 0.5));
    const usual = [...halves].sort((a, b) => a - b)[Math.floor(halves.length * 0.6)] || 0;
    const enter = Math.max(0, halves.findIndex(v => v > usual * 0.45)) / 2;
    let leave = halves.length - 1;
    while (leave > 0 && halves[leave] < usual * 0.2) leave--;
    const info = {
      v: VERSION, duration, bpm: 0, phases: [], downbeat: 0, phrase: 0, camelot: '', peak: peak || 1,
      cueIn: Math.min(30, enter), end: Math.min(duration, (leave + 1) / 2), lufs: loudness(data, rate),
      energy: 5, sections: {}, wave: []
    };
    info.camelot = detectKey(data, rate, Math.floor(enter * rate), Math.floor(info.end * rate));
    if (info.lufs !== null) info.energy = clamp((info.lufs + 24) / 1.8, 0, 10);
    const points = 120, most = Math.max(...halves, 1e-6);
    for (let i = 0; i < points; i++) info.wave.push(Math.round(100 * meanOf(i * duration / points, (i + 1) * duration / points) / most));

    info.bpm = tempo(onset, Math.min(count, Math.round(enter * fps)), fps);
    if (info.bpm) {
      const beat = 60 / info.bpm, period = beat * fps;
      const block = Math.round(fps * BLOCK);
      for (let from = 0; from < count; from += block) {
        const to = Math.min(count, from + block);
        let phase = 0, top = -1;
        for (let p = 0; p < period; p++) {
          let sum = 0;
          for (let x = from + p; x < to - 1; x += period) sum += onset[Math.round(x)] || 0;
          if (sum > top) { top = sum; phase = p; }
        }
        info.phases.push((from + phase) / fps);
      }
      // cuál de cada cuatro golpes es el "uno" del compás
      const strength = [0, 0, 0, 0];
      const first = info.phases[0] % beat;
      for (let n = 0, t = first; t < duration; n++, t = beatNear(info, first + (n) * beat)) {
        const at = Math.round(t * fps);
        let hit = 0;
        for (let i = at - 3; i <= at + 3; i++) hit = Math.max(hit, onset[i] || 0);
        strength[n % 4] += hit;
      }
      info.downbeat = first + strength.indexOf(Math.max(...strength)) * beat;
      // en qué compás empiezan las frases: donde más cambia la energía
      const bars = [];
      for (let t = info.downbeat; t + beat * 4 <= duration; t += beat * 4) bars.push(meanOf(t, t + beat * 4));
      let shift = 0, change = -1;
      for (let offset = 0; offset < 4; offset++) {
        let sum = 0;
        for (let b = offset || 4; b < bars.length; b += 4) sum += Math.abs(bars[b] - bars[b - 1]);
        if (sum > change) { change = sum; shift = offset; }
      }
      info.phrase = (info.downbeat + shift * 4 * beat) % (PHRASE * beat);
    }

    // secciones: intro, subida, drop y salida
    const unit = info.bpm ? 240 / info.bpm : 2, start = info.bpm ? info.downbeat : 0;
    const parts = [];
    for (let t = start; t + unit <= duration; t += unit) parts.push({ at: t, level: meanOf(t, t + unit) });
    const ref = median(parts.map(p => p.level).filter(v => v > most * 0.1));
    const full = parts.filter(p => p.level >= ref * 0.75);
    const introEnd = full.length ? full[0].at : info.cueIn;
    const outroStart = full.length ? full[full.length - 1].at + unit : info.end;
    let drop = introEnd, jump = ref * 0.2;
    const average = (a, b) => parts.slice(a, b).reduce((s, p) => s + p.level, 0) / (b - a);
    for (let i = 4; i + 4 <= parts.length; i++) {
      const rise = average(i, i + 4) - average(i - 4, i);
      if (rise > jump) { jump = rise; drop = parts[i].at; }
    }
    info.sections = { introEnd, buildUp: Math.max(0, drop - unit * 2), drop, outroStart };
    return info;
  }

  const emptyInfo = () => ({
    v: VERSION, duration: 0, bpm: 0, phases: [], downbeat: 0, phrase: 0, camelot: '', peak: 1,
    cueIn: 0, end: 0, lufs: null, energy: 5, sections: {}, wave: []
  });

  /* =================== golpes, compases y frases =================== */
  const beatLength = info => (info?.bpm ? 60 / info.bpm : 0);

  function beatNear(info, time) {
    const step = beatLength(info);
    if (!step) return time;
    const phase = info.phases[Math.min(info.phases.length - 1, Math.floor(time / BLOCK))] ?? 0;
    return phase + Math.round((time - phase) / step) * step;
  }

  // Límite de compás (size = 4) o de frase (size = 16): "floor", "ceil" o "round".
  function gridNear(info, time, size, way = 'round') {
    const step = beatLength(info);
    if (!step) return time;
    const length = step * size, anchor = (size >= PHRASE ? info.phrase : info.downbeat) % length;
    return beatNear(info, anchor + Math[way]((time - anchor) / length - (way === 'floor' ? -1e-3 : way === 'ceil' ? 1e-3 : 0)) * length);
  }

  /* =================== armonía y tempo =================== */
  function harmony(from, to) {
    const read = key => /^(\d{1,2})([AB])$/.exec(key || '');
    const a = read(from), b = read(to);
    const result = (score, name) => ({ score, name, ok: score >= 0.6 });
    if (!a || !b) return result(0.5, 'sin tonalidad clara');
    const turn = (b[1] - a[1] + 12) % 12, same = a[2] === b[2];
    if (!turn) return same ? result(1, 'misma clave') : result(0.9, 'relativa mayor/menor');
    if (same && (turn === 1 || turn === 11)) return result(0.85, 'clave vecina');
    if (same && turn === 7) return result(0.65, 'sube un semitono');
    if (same && turn === 5) return result(0.6, 'baja un semitono');
    if (same && turn === 2) return result(0.6, 'sube un tono');
    return result(0.2, 'claves que chocan');
  }

  /** Velocidad para que la que entra vaya al ritmo de la que sale. */
  function lockTempo(outBpm, inBpm) {
    if (!outBpm || !inBpm) return { rate: 1, locked: false };
    let ratio = outBpm / inBpm;
    while (ratio > 1.41) ratio /= 2;
    while (ratio < 0.71) ratio *= 2;
    return Math.abs(ratio - 1) <= RANGE ? { rate: ratio, locked: true } : { rate: 1, locked: false };
  }

  /** Qué tan mala es la pareja (menos es mejor): sirve para ordenar la sesión. */
  function cost(a, b) {
    const speed = a?.bpm && b?.bpm ? Math.min(...[0.5, 1, 2].map(x => Math.abs(b.bpm * x / a.bpm - 1))) / RANGE : 3;
    return speed + (1 - harmony(a?.camelot, b?.camelot).score) * 1.5 + Math.abs((b?.energy ?? 5) - (a?.energy ?? 5)) / 8;
  }

  /** Elige la técnica de mezcla según el modo, el ritmo, la clave y el salto de energía. */
  function plan(from, to, mode = 'club', { canFx = true, turn = 0, rate = 1 } = {}) {
    const base = MODES[mode] || MODES.club;
    const result = (kind, beats, reason) => ({ kind, beats, reason, seconds: base.seconds });
    if (!canFx) return result('fundido', base.beats, 'sin consola de audio');
    if (!from?.bpm || !to?.bpm) return result('bajos', base.beats, 'sin ritmo claro: cambio de EQ prudente');
    const { locked } = lockTempo(from.bpm * rate, to.bpm);
    const key = harmony(from.camelot, to.camelot), leap = Math.abs(to.energy - from.energy);
    if (!locked && (!key.ok || leap >= 2.5)) return result('corte', 8, 'estilos muy distintos');
    if (!locked) return result('eco', 8, 'ritmos distintos');
    if (!key.ok && key.score < 0.5) return result('filtro', 8, 'claves que chocan: sin juntar melodías');
    if (mode === 'suave') return leap >= 2.5 ? result('eco', 16, 'gran salto de energía') : result('larga', 32, 'transición de radio');
    if (mode === 'club') return leap >= 2.5 ? result('eco', 8, 'gran salto de energía') : result(turn % 2 ? 'filtro' : 'bajos', 16, 'mezcla de club');
    const kind = ['drop', 'eco', 'freno'][turn % 3];
    return result(kind, kind === 'drop' ? 8 : 4, 'cambio con fuerza');
  }

  /** Posición de la consola en el punto k (0 a 1) de la mezcla. No toca el audio: solo calcula. */
  function envelope(kind, k) {
    const side = () => ({ gain: 1, low: 0, mid: 0, high: 0, hpf: 10, send: 0, dry: 1 });
    const out = side(), enter = side();
    const up = Math.sin(clamp(k, 0, 1) * Math.PI / 2), down = Math.cos(clamp(k, 0, 1) * Math.PI / 2);
    let brake = 1, swap = 0.5;
    if (kind === 'larga') {
      enter.gain = Math.sin(clamp(k * 2, 0, 1) * Math.PI / 2);
      enter.low = k < swap ? -26 : 0;
      enter.mid = -9 * clamp(1 - k * 1.6, 0, 1);
      enter.high = -6 * clamp(1 - k * 2, 0, 1);
      out.gain = k < swap ? 1 : Math.cos((k - swap) * Math.PI);
      out.low = k < swap ? 0 : -26;
      out.mid = -12 * clamp((k - swap) * 2, 0, 1);
      out.high = -6 * k;
    } else if (kind === 'bajos') {
      enter.gain = Math.min(1, k * 2);
      enter.low = k < swap ? -26 : 0;
      out.gain = k < swap ? 1 : Math.max(0, (1 - k) * 2);
      out.low = k < swap ? 0 : -26;
    } else if (kind === 'filtro') {
      enter.gain = up;
      enter.low = k < swap ? -20 : 0;
      out.gain = down;
      out.hpf = 20 * 200 ** k;
      out.low = k < swap ? 0 : -26;
    } else if (kind === 'eco') {
      swap = 0.4;
      enter.gain = Math.min(1, k * 1.8);
      enter.low = k < swap ? -20 : 0;
      out.send = k >= 0.15 && k < 0.5 ? 0.85 : 0;
      out.dry = k < swap ? 1 : 0;
    } else if (kind === 'drop' || kind === 'corte') {
      swap = kind === 'drop' ? 0.75 : 0.8;
      const gap = k >= swap - 0.02 && k < swap; // silencio mínimo antes de soltar
      enter.gain = k >= swap ? 1 : 0;
      out.gain = 1;
      out.hpf = 20 * 75 ** clamp(k / swap, 0, 1);
      out.send = k >= swap - 0.2 && k < swap - 0.02 ? 0.8 : 0;
      out.dry = k >= swap - 0.02 ? 0 : 1;
      if (gap) out.gain = 0;
    } else if (kind === 'freno') {
      swap = 0.6;
      brake = Math.max(0.12, 1 - k / swap * 0.9);
      out.gain = k < 0.35 ? 1 : Math.max(0, (swap - k) / (swap - 0.35));
      enter.gain = k >= swap ? 1 : 0;
    } else {
      enter.gain = up;
      out.gain = down;
    }
    return { out, enter, brake, swap };
  }

  /* =================== en la página: análisis y platos =================== */
  const script = typeof document !== 'undefined' ? document.currentScript?.src : '';
  let worker = null, jobs = new Map(), lastJob = 0;

  function inWorker(samples, rate) {
    return new Promise((resolve, reject) => {
      if (!worker) {
        worker = new Worker(script);
        worker.onmessage = e => { jobs.get(e.data.id)?.resolve(e.data.info); jobs.delete(e.data.id); };
        worker.onerror = () => { jobs.forEach(job => job.reject(new Error())); jobs.clear(); worker = null; };
      }
      const id = ++lastJob;
      jobs.set(id, { resolve, reject });
      worker.postMessage({ id, samples, rate }, [samples.buffer]);
    });
  }

  async function analyzeBlob(blob) {
    if (blob.size > 90e6) return null; // videos muy largos: se mezclan sin análisis
    const buffer = await new OfflineAudioContext(1, 1, 22050).decodeAudioData(await blob.arrayBuffer());
    const mono = () => {
      const data = new Float32Array(buffer.length);
      for (let c = 0; c < buffer.numberOfChannels; c++) {
        const channel = buffer.getChannelData(c);
        for (let i = 0; i < data.length; i++) data[i] += channel[i] / buffer.numberOfChannels;
      }
      return data;
    };
    try { return await inWorker(mono(), buffer.sampleRate); } catch { return analyzeSamples(mono(), buffer.sampleRate); }
  }

  class Engine {
    /** options: stage (dónde van los videos), mode, onChange(), onTrack(track), onAnalyzed(track), onError(texto). */
    constructor(options = {}) {
      this.options = options;
      this.mode = MODES[options.mode] ? options.mode : 'club';
      this.tracks = [];
      this.shuffle = false;
      this.repeat = true;
      this.deck = null;     // lo que suena
      this.old = null;      // lo que se va apagando
      this.pending = null;  // la siguiente, lista en el otro plato
      this.kind = '';       // técnica de la mezcla en curso
      this.progress = 0;    // avance de la mezcla (0 a 1)
      this.duck = 1;
      this.turn = 0;
      this.failures = 0;
      this.trail = [];
      this.played = new Set();
      this.queue = Promise.resolve();
      this.ctx = null;
    }

    /* ----- lista ----- */
    load(tracks) { this.tracks = [...tracks]; tracks.forEach(t => this.analyze(t)); this.changed(); }

    add(track) { this.tracks.push(track); this.changed(); return this.analyze(track); }

    remove(id) {
      const track = this.tracks.find(t => t.id === id);
      if (!track) return;
      if (this.pending?.deck.track === track) this.discard();
      this.tracks = this.tracks.filter(t => t !== track);
      if (this.deck?.track === track) this.stop();
      this.changed();
    }

    // Una canción a la vez; lo que ya venga con "bpm" o "camelot" manda sobre lo detectado.
    analyze(track) {
      if (track.info?.v === VERSION) return Promise.resolve(track.info);
      return track.studying ||= this.queue = this.queue.then(async () => {
        let info = null;
        try {
          const blob = track.blob || await (await fetch(track.url)).blob();
          info = await analyzeBlob(blob);
        } catch { /* formato que no se puede leer: se mezcla por volumen */ }
        info ||= emptyInfo();
        if (track.bpm) { info.bpm = track.bpm; if (!info.phases.length) info.phases = [info.cueIn]; }
        if (track.camelot) info.camelot = track.camelot;
        track.info = info;
        if (this.tracks.includes(track)) {
          this.options.onAnalyzed?.(track);
          if (this.tracks.every(t => t.info?.v === VERSION)) this.arrange();
          this.changed();
        }
        return info;
      });
    }

    /** Ordena la sesión: cada canción seguida de la que mejor combina. Lo ya sonado no se mueve. */
    arrange() {
      const from = this.deck ? this.tracks.indexOf(this.deck.track) + 1 : 1;
      const set = this.tracks.slice(0, from), rest = this.tracks.slice(from);
      while (rest.length) {
        const last = set[set.length - 1]?.info;
        let best = 0;
        for (let i = 1; i < rest.length; i++) if (cost(last, rest[i].info) < cost(last, rest[best].info)) best = i;
        set.push(...rest.splice(best, 1));
      }
      this.tracks = set;
    }

    /* ----- consola de audio ----- */
    async wake() {
      try {
        if (!this.ctx) {
          const ctx = new AudioContext();
          const limiter = new DynamicsCompressorNode(ctx, { threshold: -3, knee: 0, ratio: 20, attack: 0.003, release: 0.25 });
          this.analyser = new AnalyserNode(ctx, { fftSize: 512 });
          limiter.connect(this.analyser).connect(ctx.destination);
          this.master = limiter;
          ctx.onstatechange = () => { if (ctx.state !== 'running') ctx.resume().catch(() => {}); };
          this.ctx = ctx;
        }
        if (this.ctx.state !== 'running') await Promise.race([this.ctx.resume(), new Promise(done => setTimeout(done, 300))]);
      } catch { /* sin consola: se mezcla solo con el volumen */ }
    }

    route(media) {
      const ctx = this.ctx;
      if (ctx?.state !== 'running') return null;
      try {
        const filter = (type, frequency, Q = 0.7) => new BiquadFilterNode(ctx, { type, frequency, Q });
        const nodes = {
          source: ctx.createMediaElementSource(media),
          trim: new GainNode(ctx),
          low: filter('lowshelf', 200), mid: filter('peaking', 1000), high: filter('highshelf', 4000), hpf: filter('highpass', 10),
          dry: new GainNode(ctx), send: new GainNode(ctx, { gain: 0 }),
          delay: new DelayNode(ctx, { maxDelayTime: 2, delayTime: 0.35 }),
          soft: filter('lowpass', 3500), feedback: new GainNode(ctx, { gain: 0.5 })
        };
        const { source, trim, low, mid, high, hpf, dry, send, delay, soft, feedback } = nodes;
        source.connect(trim).connect(low).connect(mid).connect(high).connect(hpf).connect(dry).connect(this.master);
        hpf.connect(send).connect(delay).connect(this.master);
        delay.connect(soft).connect(feedback).connect(delay); // cola de eco que se va apagando
        return nodes;
      } catch { return null; }
    }

    set(param, value) { param.setTargetAtTime(value, this.ctx.currentTime, 0.03); }

    console(d, side) {
      if (!d?.nodes) return;
      const n = d.nodes;
      this.set(n.low.gain, side.low); this.set(n.mid.gain, side.mid); this.set(n.high.gain, side.high);
      this.set(n.hpf.frequency, side.hpf); this.set(n.send.gain, side.send); this.set(n.dry.gain, side.dry);
    }

    riser(seconds) {
      const ctx = this.ctx;
      if (ctx?.state !== 'running') return;
      const buffer = new AudioBuffer({ length: Math.ceil(ctx.sampleRate * seconds), sampleRate: ctx.sampleRate });
      const data = buffer.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
      const source = new AudioBufferSourceNode(ctx, { buffer });
      const band = new BiquadFilterNode(ctx, { type: 'bandpass', frequency: 300, Q: 1.5 });
      const gain = new GainNode(ctx, { gain: 0.001 });
      band.frequency.exponentialRampToValueAtTime(8000, ctx.currentTime + seconds);
      gain.gain.exponentialRampToValueAtTime(0.14 * this.duck, ctx.currentTime + seconds);
      source.connect(band).connect(gain).connect(this.master);
      source.onended = () => gain.disconnect();
      source.start();
    }

    /** Fuerza de lo que está sonando (0 a 1), para las luces. */
    level() {
      if (!this.analyser) return 0;
      const data = new Uint8Array(this.analyser.fftSize);
      this.analyser.getByteTimeDomainData(data);
      let sum = 0;
      for (const v of data) sum += ((v - 128) / 128) ** 2;
      return Math.min(1, Math.sqrt(sum / data.length) * 3);
    }

    /* ----- platos ----- */
    volume(d, gain) {
      // sin consola el volumen parejo solo puede bajar, no subir
      d.gain = gain;
      d.media.volume = clamp(gain * this.duck * (d.nodes ? 1 : Math.min(1, this.trim(d))), 0, 1);
    }

    trim(d) {
      const info = d.track.info;
      if (!info || info.lufs === null) return 1;
      return Math.min(10 ** ((TARGET - info.lufs) / 20), 0.98 / info.peak, 2);
    }

    setDuck(value) {
      this.duck = value;
      for (const d of [this.deck, this.old]) if (d) this.volume(d, d.gain);
    }

    mount(track) {
      const media = document.createElement(String(track.type).startsWith('video') ? 'video' : 'audio');
      media.playsInline = true;
      media.preload = 'auto';
      media.preservesPitch = true; // cambiar la velocidad no cambia la clave
      media.src = track.blob ? URL.createObjectURL(track.blob) : track.url;
      media.volume = 0;
      media.style.opacity = 0;
      const d = { media, track, side: this.deck?.side === 'A' ? 'B' : 'A', nodes: this.route(media), mixed: false, gain: 0, cue: 0 };
      this.analyze(track);
      media.onloadedmetadata = () => { if (d.cue > 0.5) media.currentTime = d.cue; };
      media.ontimeupdate = () => { if (d === this.deck) this.check(); };
      media.onplaying = () => { this.failures = 0; };
      media.onplay = media.onpause = () => { if (d === this.deck) this.changed(); };
      media.onended = () => {
        if (d !== this.deck) return;
        if (this.pending) this.begin(); else this.step(1, false);
      };
      media.onerror = () => {
        if (d !== this.deck) { if (this.pending?.deck === d) this.discard(); return; }
        this.options.onError?.(`No se pudo abrir "${track.name || track.title}".`);
        if (++this.failures < this.tracks.length) this.step(1, false);
      };
      (this.options.stage || document.body).append(media);
      return d;
    }

    drop(d) {
      if (!d) return;
      const media = d.media;
      media.ontimeupdate = media.onended = media.onerror = media.onplay = media.onpause = media.onplaying = media.onloadedmetadata = null;
      media.pause();
      if (d.nodes) Object.values(d.nodes).forEach(node => node.disconnect());
      if (d.track.blob) URL.revokeObjectURL(media.src);
      media.remove();
    }

    endMix() {
      clearInterval(this.mixTimer);
      this.drop(this.old);
      this.old = null;
      this.kind = '';
      this.progress = 0;
      if (this.deck) {
        this.deck.media.style.opacity = 1;
        this.volume(this.deck, 1);
        this.console(this.deck, envelope('fundido', 1).enter);
      }
      this.glide();
    }

    // Tras la mezcla, la canción vuelve poco a poco a su velocidad original.
    glide() {
      clearInterval(this.glideTimer);
      this.glideTimer = setInterval(() => {
        const media = this.deck?.media;
        if (!media || Math.abs(media.playbackRate - 1) < 0.003) {
          if (media) media.playbackRate = 1;
          return clearInterval(this.glideTimer);
        }
        if (!media.paused) media.playbackRate += (1 - media.playbackRate) * 0.04;
      }, 250);
    }

    discard() {
      if (!this.pending) return;
      clearTimeout(this.pending.timer);
      this.drop(this.pending.deck);
      this.pending = null;
    }

    stop() {
      this.discard();
      this.endMix();
      this.drop(this.deck);
      this.deck = null;
      this.changed();
    }

    // Segundo en que empieza a sonar una canción que entra: el inicio de una frase.
    cueFor(info, choice) {
      if (!info?.bpm) return info?.cueIn || 0;
      const cue = info.cueIn > 1 ? gridNear(info, info.cueIn, 4, 'ceil') : Math.max(0, gridNear(info, info.cueIn, 4));
      const { swap } = envelope(choice.kind, 0);
      if (choice.kind !== 'drop' || !(info.sections.drop > cue)) return Math.max(0, cue);
      return Math.max(0, info.sections.drop - swap * choice.beats * beatLength(info)); // el drop cae justo en el cambio
    }

    prepare(track, choice) {
      this.discard();
      if (!track) return false;
      this.endMix();
      const d = this.mount(track);
      choice ||= plan(this.deck?.track.info, track.info, this.mode, { canFx: !!(d.nodes && this.deck?.nodes), turn: this.turn, rate: this.deck?.media.playbackRate });
      d.cue = this.cueFor(track.info, choice);
      this.pending = { deck: d, plan: choice, timer: null };
      this.changed();
      return true;
    }

    // Cuántos segundos dura una mezcla de tantos golpes.
    mixSeconds(d, choice) {
      const step = beatLength(d.track.info);
      const length = step ? choice.beats * step / d.media.playbackRate : choice.seconds;
      return Math.min(length, (d.media.duration || 30) / 3);
    }

    /** Segundo de la canción en que arranca la siguiente mezcla: siempre al empezar una frase. */
    mixPoint(d = this.deck) {
      const duration = d?.media.duration;
      if (!Number.isFinite(duration) || duration < 30) return Infinity;
      const mode = MODES[this.mode], info = d.track.info;
      const length = this.mixSeconds(d, this.pending?.plan || mode);
      const last = Math.min((info?.end || duration) - length - 0.3, duration - 2);
      const limit = Math.min(last, info?.sections?.outroStart > d.cue + 30 ? info.sections.outroStart : last, d.cue + mode.play);
      if (!info?.bpm) return limit;
      const floor = d.cue + 16 * beatLength(info);
      let at = gridNear(info, limit, PHRASE, 'floor');
      if (at < floor) at = gridNear(info, limit, 4, 'floor');
      return at < floor ? limit : at;
    }

    check() {
      const d = this.deck;
      if (d.mixed || d.media.paused || this.old) return;
      const at = this.mixPoint(d);
      if (d.media.currentTime >= at - 6 && !this.pending) this.prepare(this.pick());
      if (d.media.currentTime >= at - 0.8) this.schedule(at);
    }

    schedule(at) {
      if (!this.pending || this.pending.timer || !this.deck) return;
      const wait = Math.max(0, (at - this.deck.media.currentTime) / this.deck.media.playbackRate);
      this.pending.timer = setTimeout(() => {
        if (!this.pending) return;
        if (this.deck?.media.paused && !this.deck.media.ended) { this.pending.timer = null; return; }
        this.begin();
      }, wait * 1000);
    }

    // La preparada toma el mando; la anterior sale con la técnica elegida.
    begin(seconds) {
      const next = this.pending;
      if (!next) return;
      clearTimeout(next.timer);
      this.pending = null;
      this.endMix();
      clearInterval(this.glideTimer);
      const previous = this.deck && !this.deck.media.paused && !this.deck.media.ended ? this.deck : null;
      if (!previous) this.drop(this.deck);
      this.old = previous;
      const deck = this.deck = next.deck;
      this.played.add(deck.track.id);
      if (deck.nodes) deck.nodes.trim.gain.value = this.trim(deck);
      if (!previous || seconds === 0) {
        this.drop(this.old);
        this.old = null;
        this.volume(deck, 1);
        deck.media.style.opacity = 1;
      } else {
        previous.mixed = true;
        this.kind = next.plan.kind;
        this.turn++;
        const lock = lockTempo((previous.track.info?.bpm || 0) * previous.media.playbackRate, deck.track.info?.bpm);
        deck.media.playbackRate = lock.rate;
        this.volume(deck, 0);
        this.crossfade(seconds || this.mixSeconds(previous, next.plan), lock);
      }
      this.changed();
      this.options.onTrack?.(deck.track);
      deck.media.play().catch(() => { if (this.deck === deck) this.options.onError?.('Toca el botón de reproducir para empezar.'); });
    }

    crossfade(seconds, lock) {
      const rate = this.old.media.playbackRate;
      if (this.old.nodes) this.old.nodes.delay.delayTime.value = Math.min(2, (beatLength(this.old.track.info) || 0.47) * 0.75);
      if (this.kind === 'corte') this.riser(seconds * envelope('corte', 0).swap);
      if (this.kind === 'freno') this.old.media.preservesPitch = false;
      let elapsed = 0, last = performance.now();
      this.mixTimer = setInterval(() => {
        const now = performance.now(), passed = (now - last) / 1000;
        last = now;
        const { deck, old } = this;
        if (!deck || !old || deck.media.paused) return; // en pausa la mezcla espera
        elapsed += passed;
        const k = this.progress = Math.min(1, elapsed / seconds);
        const mix = envelope(this.kind, k);
        this.volume(deck, mix.enter.gain);
        this.volume(old, mix.out.gain);
        this.console(deck, mix.enter);
        this.console(old, mix.out);
        if (mix.brake < 1) old.media.playbackRate = Math.max(0.1, rate * mix.brake);
        deck.media.style.opacity = k;
        if (lock.locked && ['larga', 'bajos', 'filtro'].includes(this.kind) && k > 0.05 && k < 0.7) this.align(lock.rate);
        if (k >= 1 || old.media.ended && k > mix.swap) { this.endMix(); this.changed(); }
      }, 40);
    }

    // Corrige unas milésimas la velocidad para que los golpes caigan juntos.
    align(speed) {
      const { deck, old } = this, a = old.track.info, b = deck.track.info;
      const position = (d, info) => (d.media.currentTime - beatNear(info, d.media.currentTime)) / beatLength(info);
      let error = position(deck, b) - position(old, a);
      error -= Math.round(error);
      deck.media.playbackRate = speed * (1 - clamp(error * 0.08, -0.02, 0.02));
    }

    /* ----- mandos ----- */
    /** La que sigue, sin cambiar nada (al azar no se sabe). */
    upcoming() {
      if (this.pending) return this.pending.deck.track;
      if (this.shuffle) return null;
      const at = this.deck ? this.tracks.indexOf(this.deck.track) : -1;
      return this.tracks[at + 1] || (this.repeat ? this.tracks[0] : null) || null;
    }

    pick() {
      const { tracks, deck } = this;
      if (!tracks.length) return null;
      if (!this.shuffle || tracks.length < 2) {
        const at = deck ? tracks.indexOf(deck.track) : -1;
        return tracks[at + 1] || (this.repeat || at < 0 ? tracks[0] : null);
      }
      let rest = tracks.filter(t => t !== deck?.track && !this.played.has(t.id));
      if (!rest.length) {
        if (!this.repeat) return null;
        this.played.clear();
        rest = tracks.filter(t => t !== deck?.track);
      }
      return rest[Math.floor(Math.random() * rest.length)];
    }

    /** Pone una canción: desde el silencio entra al toque; si ya suena otra, con una mezcla corta. */
    async play(track, fade = true) {
      await this.wake();
      if (!track) return;
      const playing = this.deck && !this.deck.media.paused;
      if (!this.prepare(track)) return;
      if (!playing || !fade) return this.begin(0);
      this.begin(Math.min(4, this.mixSeconds(this.deck, this.pending.plan)) || 4);
    }

    step(move, fade = true) {
      const { tracks, deck } = this;
      if (!tracks.length) return;
      if (move < 0) {
        let previous = null;
        while (this.trail.length && !previous) { const id = this.trail.pop(); previous = tracks.find(t => t.id === id); }
        const at = deck ? tracks.indexOf(deck.track) : 0;
        return this.play(previous || tracks[(at - 1 + tracks.length) % tracks.length], fade);
      }
      const next = this.pending?.deck.track || this.pick();
      if (next && deck) this.trail.push(deck.track.id);
      return this.play(next, fade);
    }

    choose(track) {
      if (this.deck) this.trail.push(this.deck.track.id);
      return this.play(track);
    }

    /** Entra la siguiente en el próximo compás, con la mezcla completa. */
    async mixNow() {
      const deck = this.deck;
      if (!deck || deck.media.paused) return this.toggle();
      if (this.old) return;
      await this.wake();
      if (!this.pending && !this.prepare(this.pick())) return this.options.onError?.('No hay otra canción para mezclar.');
      this.trail.push(deck.track.id);
      deck.mixed = true;
      const next = this.pending, info = deck.track.info;
      const launch = () => {
        if (next !== this.pending) return;
        clearTimeout(next.timer);
        next.timer = null;
        this.schedule(info?.bpm ? gridNear(info, deck.media.currentTime + 0.4, 4, 'ceil') : deck.media.currentTime);
      };
      if (next.deck.media.readyState >= 2) launch(); else next.deck.media.addEventListener('canplay', launch, { once: true });
    }

    playing() { return !!this.deck && !this.deck.media.paused; }

    toggle() {
      if (!this.deck) return this.tracks.length ? this.step(1, false) : this.options.onError?.('Primero añade canciones.');
      if (this.deck.media.paused) { this.wake(); this.deck.media.play(); this.old?.media.play(); } else this.pause();
    }

    pause() {
      if (this.pending) { clearTimeout(this.pending.timer); this.pending.timer = null; if (this.deck) this.deck.mixed = false; }
      this.deck?.media.pause();
      this.old?.media.pause();
    }

    seek(fraction) {
      const d = this.deck;
      if (!d || !Number.isFinite(d.media.duration)) return;
      this.discard();
      if (this.old) this.endMix();
      d.mixed = false;
      d.media.currentTime = fraction * d.media.duration;
      d.cue = Math.min(d.cue, d.media.currentTime);
    }

    setMode(mode) {
      if (!MODES[mode]) return;
      this.mode = mode;
      this.discard();
      this.changed();
    }

    /** Datos para los indicadores: clave, ritmo y mezcla prevista. */
    match() {
      const from = this.old || this.deck, to = this.old ? this.deck : this.pending?.deck;
      const a = from ? from.track.info : this.tracks[0]?.info;
      const b = to ? to.track.info : (from ? this.upcoming()?.info : this.tracks[1]?.info);
      if (!a || !b) return null;
      const lock = lockTempo(a.bpm * (from?.media.playbackRate || 1), b.bpm);
      const next = this.old ? { kind: this.kind } : this.pending?.plan
        || plan(a, b, this.mode, { canFx: !this.deck || !!this.deck.nodes, turn: this.turn });
      return { from: a.camelot, to: b.camelot, ...harmony(a.camelot, b.camelot), locked: lock.locked, bpm: a.bpm * (from?.media.playbackRate || 1), kind: next.kind, reason: next.reason || '' };
    }

    changed() { this.options.onChange?.(); }
  }

  return { VERSION, MODES, KINDS, Engine, analyzeSamples, analyzeBlob, detectKey, loudness, harmony, lockTempo, plan, envelope, cost, beatLength, beatNear, gridNear };
});
