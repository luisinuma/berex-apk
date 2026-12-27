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
  const REV = 3;          // revisión del análisis: si sube, se vuelve a medir sin cambiar VERSION
  const MAX_SECONDS = 720; // canciones de más de 12 min no se analizan (memoria del celular)
  const OVERLAP = ['larga', 'bajos', 'filtro']; // mezclas donde las dos suenan juntas un buen rato
  const HOP = 200;       // medidas por segundo
  const BLOCK = 30;      // el pulso se reajusta cada 30 s
  const PHRASE = 16;     // golpes por frase musical
  const RANGE = 0.08;    // cuánto se puede acelerar o frenar una canción bailable (±8 %)
  const SOFT = 0.05;     // lo mismo si hay una melódica: la voz estirada se nota antes (±5 %)
  const GROOVE = 2.5;    // claridad mínima del golpe para tratarla como bailable
  const SWING = 0.28;    // cuánto puede variar el volumen entre compases de una bailable
  const TARGET = -14;    // volumen parejo, en LUFS
  const CLEAR = 2;       // por debajo de esto el golpe se distingue mal: no se enciman dos canciones

  const MODES = {
    suave: { name: 'Suave', beats: 32, play: 150, seconds: 14 },
    club: { name: 'Club', beats: 32, play: 130, seconds: 12 },
    energia: { name: 'Energía', beats: 8, play: 120, seconds: 6 }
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
    const onset = new Float32Array(count), rms = new Float32Array(count), middle = new Float32Array(count);
    const k = 1 - Math.exp(-2 * Math.PI * 150 / rate);
    const k1 = 1 - Math.exp(-2 * Math.PI * 400 / rate), k2 = 1 - Math.exp(-2 * Math.PI * 3000 / rate);
    let low = 0, lastLow = 0, lastAll = 0, peak = 0, under = 0, over = 0;
    for (let i = 0; i < count; i++) {
      let bass = 0, all = 0, mid = 0;
      for (let j = i * hop; j < (i + 1) * hop; j++) {
        const v = data[j];
        low += k * (v - low);
        bass += low * low;
        all += v * v;
        under += k1 * (v - under);
        over += k2 * (v - over);
        mid += (over - under) * (over - under); // de 400 a 3000 Hz, donde viven las voces
        if (Math.abs(v) > peak) peak = Math.abs(v);
      }
      rms[i] = Math.sqrt(all / hop);
      middle[i] = Math.sqrt(mid / hop);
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
      v: VERSION, rev: REV, vocalIn: 0, duration, bpm: 0, phases: [], downbeat: 0, phrase: 0, camelot: '', peak: peak || 1,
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
      const clear = []; // cuánto sobresale el golpe del resto, tramo por tramo
      for (let from = 0; from < count; from += block) {
        const to = Math.min(count, from + block);
        let phase = 0, top = -1;
        for (let p = 0; p < period; p++) {
          let sum = 0;
          for (let x = from + p; x < to - 1; x += period) sum += onset[Math.round(x)] || 0;
          if (sum > top) { top = sum; phase = p; }
        }
        info.phases.push((from + phase) / fps);
        let total = 0;
        for (let i = from; i < to; i++) total += onset[i];
        if (total > 0 && to - from >= fps * 8) clear.push(top * period / total);
      }
      info.confidence = Math.round(median(clear) * 100) / 100;
      // cuál de cada cuatro golpes es el "uno" del compás
      const strength = [0, 0, 0, 0];
      const first = info.phases[0] % beat;
      for (let n = 0, t = first; t < duration; n++, t = beatTime(info, n)) {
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
    // perfil: "bailable" (golpe claro y parejo) o "melodico" (volumen que sube y baja, o golpe suave)
    const body = parts.filter(p => p.at >= introEnd && p.at < outroStart).map(p => p.level);
    const flat = body.reduce((s, v) => s + v, 0) / (body.length || 1);
    info.dynamics = flat ? Math.round(Math.sqrt(body.reduce((s, v) => s + (v - flat) ** 2, 0) / body.length) / flat * 100) / 100 : 1;
    info.profile = info.bpm && steady(info) && info.confidence >= GROOVE && info.dynamics <= SWING ? 'bailable' : 'melodico';
    // estimación: compás en que entra algo fuerte en la zona de la voz, comparado con el arranque
    const share = p => {
      const a = clamp(Math.round(p.at * fps), 0, count), b = clamp(Math.round((p.at + unit) * fps), 0, count);
      let m = 0, t = 0;
      for (let i = a; i < b; i++) { m += middle[i]; t += rms[i]; }
      return t ? m / t : 0;
    };
    const heard = parts.filter(p => p.at >= info.cueIn - 0.1);
    if (heard.length > 4) {
      const usualMid = (share(heard[0]) + share(heard[1])) / 2;
      const rises = p => p.level > ref * 0.4 && share(p) > usualMid + 0.15;
      for (let i = 2; i + 1 < heard.length; i++) if (rises(heard[i]) && rises(heard[i + 1])) { info.vocalIn = heard[i].at; break; }
    }
    return info;
  }

  const emptyInfo = () => ({
    v: VERSION, rev: REV, vocalIn: 0, duration: 0, bpm: 0, phases: [], downbeat: 0, phrase: 0, camelot: '', peak: 1,
    cueIn: 0, end: 0, lufs: null, energy: 5, sections: {}, wave: [], profile: ''
  });

  const fresh = info => info?.v === VERSION && info.rev === REV;

  /* =================== golpes, compases y frases =================== */
  const beatLength = info => (info?.bpm ? 60 / info.bpm : 0);

  /* La rejilla se cuenta en golpes. Lo que el pulso se corre entre tramos de 30 s se reparte poco a poco,
     para que no haya saltos al cruzar de un tramo al siguiente. */
  function driftAt(info, time) {
    const step = beatLength(info), phases = info.phases;
    if (!step || !phases || phases.length < 2) return 0;
    // un último tramo muy corto no alcanza para medir
    const count = info.duration && info.duration - (phases.length - 1) * BLOCK < 8 ? phases.length - 1 : phases.length;
    const at = clamp(time / BLOCK - 0.5, 0, count - 1), low = Math.floor(at), high = Math.min(count - 1, low + 1);
    let drift = 0, atLow = 0;
    for (let i = 1; i <= high; i++) {
      let next = (phases[i] - phases[0]) / step;
      next -= Math.round(next - drift); // el desvío sigue al del tramo anterior, sin brincar un golpe
      drift = next;
      if (i === low) atLow = drift;
    }
    return atLow + ((high === low ? atLow : drift) - atLow) * (at - low);
  }

  const beatTime = (info, n) => {
    const step = beatLength(info), plain = (info.phases[0] || 0) + n * step;
    return plain + driftAt(info, plain) * step;
  };
  const beatIndex = (info, time) => (time - (info.phases[0] || 0)) / beatLength(info) - driftAt(info, time);
  // número del golpe donde empieza un compás (size = 4) o una frase (size = 16)
  const anchorBeat = (info, size) => {
    const step = beatLength(info), anchor = (size >= PHRASE ? info.phrase : info.downbeat) % (step * size);
    return Math.round((anchor - (info.phases[0] || 0)) / step);
  };
  /** Golpes (con decimales) contados desde el inicio de un compás o de una frase. */
  const beatPosition = (info, time, size = 4) => (beatLength(info) ? beatIndex(info, time) - anchorBeat(info, size) : 0);

  const beatNear = (info, time) => (beatLength(info) ? beatTime(info, Math.round(beatIndex(info, time))) : time);

  // Límite de compás (size = 4) o de frase (size = 16): "floor", "ceil" o "round".
  function gridNear(info, time, size, way = 'round') {
    if (!beatLength(info)) return time;
    const at = beatPosition(info, time, size) / size + (way === 'floor' ? 1e-3 : way === 'ceil' ? -1e-3 : 0);
    return beatTime(info, anchorBeat(info, size) + Math[way](at) * size);
  }

  /** false si el pulso se corre de un tramo a otro (grabación en vivo, ritmo irregular). */
  function steady(info) {
    const step = beatLength(info), phases = info?.phases;
    if (!step || !phases || phases.length < 3) return true;
    let moved = 0;
    for (let i = 1; i < phases.length - 1; i++) {
      let drift = (phases[i] - phases[i - 1]) / step;
      drift -= Math.round(drift);
      if (Math.abs(drift) > 0.15) moved++;
    }
    return moved <= (phases.length - 2) / 3;
  }

  /** Ritmo en el que se puede confiar para encimar dos canciones. */
  const solid = info => steady(info) && !(info?.confidence < CLEAR);

  /* =================== armonía y tempo =================== */
  const readKey = key => /^(\d{1,2})([AB])$/.exec(key || '');

  /** Cuántos semitonos habría que mover a la que entra para que combine (0 = ya combina; null = sin clave).
      El motor no cambia el tono: este dato solo sirve para elegir cómo mezclar. */
  function semitoneGap(from, to) {
    const a = readKey(from), b = readKey(to);
    if (!a || !b) return null;
    for (const shift of [0, 1, -1, 2, -2, 3, -3, 4, -4, 5, -5, 6]) {
      const number = ((b[1] - 1 + 7 * shift) % 12 + 12) % 12 + 1; // un semitono = 7 casillas en la rueda
      const turn = (number - a[1] + 12) % 12;
      if (!turn || (a[2] === b[2] && (turn === 1 || turn === 11))) return shift;
    }
    return null;
  }

  // Solo se juntan melodías con la misma clave, la relativa o una vecina.
  function harmony(from, to) {
    const a = readKey(from), b = readKey(to);
    const result = (score, keyMatch, name) => ({ score, keyMatch, name, ok: score >= 0.8, clash: score < 0.5, semitoneGap: semitoneGap(from, to) });
    if (!a || !b) return result(0.5, 'desconocida', 'sin tonalidad clara');
    const turn = (b[1] - a[1] + 12) % 12, same = a[2] === b[2];
    if (!turn) return same ? result(1, 'exacta', 'misma clave') : result(0.9, 'relativa', 'relativa mayor/menor');
    if (same && (turn === 1 || turn === 11)) return result(0.85, 'vecina', 'clave vecina');
    if (same && turn === 2) return result(0.4, 'choque', 'sube un tono');
    if (same && turn === 7) return result(0.15, 'choque', 'sube un semitono');
    if (same && turn === 5) return result(0.15, 'choque', 'baja un semitono');
    return result(0.2, 'choque', 'claves que chocan');
  }

  const melodic = (a, b) => a?.profile === 'melodico' || b?.profile === 'melodico';
  const rangeFor = (a, b) => (melodic(a, b) ? SOFT : RANGE);
  /** Qué conviene hacer con cada técnica: juntar, cambiar en la frase, salir con eco o cortar en el "uno". */
  const ACTION = { larga: 'blend', bajos: 'phrase-swap', filtro: 'phrase-swap', eco: 'echo-out', freno: 'echo-out', fundido: 'echo-out', corte: 'hard-cut-1', drop: 'hard-cut-1' };

  /** Velocidad para que la que entra vaya al ritmo de la que sale. */
  function lockTempo(outBpm, inBpm, range = RANGE) {
    if (!outBpm || !inBpm) return { rate: 1, locked: false };
    let ratio = outBpm / inBpm;
    while (ratio > 1.41) ratio /= 2;
    while (ratio < 0.71) ratio *= 2;
    return Math.abs(ratio - 1) <= range ? { rate: ratio, locked: true } : { rate: 1, locked: false };
  }

  /** Velocidad a la que debe llegar la que suena para que las dos se encuentren a medio camino, o 0. */
  function meetRate(outBpm, inBpm, range = RANGE) {
    let ratio = outBpm / inBpm;
    if (!Number.isFinite(ratio) || !ratio) return 0;
    while (ratio > 1.41) ratio /= 2;
    while (ratio < 0.71) ratio *= 2;
    const out = 1 / Math.sqrt(ratio), enter = Math.sqrt(ratio), most = range * 0.9;
    return Math.abs(out - 1) <= most && Math.abs(enter - 1) <= most ? out : 0;
  }

  /** Qué tan mala es la pareja (menos es mejor): sirve para ordenar la sesión. */
  function cost(a, b) {
    const speed = a?.bpm && b?.bpm ? Math.min(...[0.5, 1, 2].map(x => Math.abs(b.bpm * x / a.bpm - 1))) / RANGE : 3;
    // la clave pesa por escalones: exacta, relativa, vecina, sin dato y, muy lejos, los choques
    const { score } = harmony(a?.camelot, b?.camelot);
    const key = score === 1 ? 0 : score === 0.9 ? 0.2 : score === 0.85 ? 0.4 : score === 0.5 ? 1.2 : 3;
    return speed + key + Math.abs((b?.energy ?? 5) - (a?.energy ?? 5)) / 8;
  }

  /** Elige la técnica de mezcla según el modo, el ritmo, la clave y el salto de energía. */
  function plan(from, to, mode = 'club', { canFx = true, turn = 0, rate = 1 } = {}) {
    const base = MODES[mode] || MODES.club;
    const result = (kind, beats, reason) => ({ kind, beats, reason, seconds: base.seconds });
    // dos canciones juntas: corto si el ritmo se mueve, y antes de que cante la que entra
    const fit = choice => {
      if (!OVERLAP.includes(choice.kind)) return choice;
      if (to.vocalIn > to.cueIn) {
        const room = (to.vocalIn - to.cueIn) / beatLength(to);
        let { beats } = choice;
        while (beats > 8 && room < beats / 2) beats /= 2;
        if (beats < choice.beats) return { ...choice, beats, reason: 'para no pisar la voz' };
      }
      return choice;
    };
    if (!canFx) return result('fundido', base.beats, 'sin consola de audio');
    // "clean": la que sale se va con eco y la otra entra limpia en el "uno"; nunca suenan juntas
    const clean = (beats, reason) => ({ ...result('eco', beats, reason), clean: true });
    if (!from?.bpm || !to?.bpm) return clean(8, 'sin ritmo claro: cambio limpio');
    if (!solid(from) || !solid(to)) return clean(8, 'ritmo poco claro: cambio limpio');
    const { locked } = lockTempo(from.bpm * rate, to.bpm, rangeFor(from, to));
    const key = harmony(from.camelot, to.camelot), leap = Math.abs(to.energy - from.energy);
    if (!locked && (key.clash || leap >= 2.5)) return result('corte', 8, 'estilos muy distintos');
    if (!locked) return clean(8, 'ritmos distintos');
    if (key.clash) return mode === 'energia' ? result('corte', 8, 'claves que chocan: corte en el 1') : clean(8, 'claves que chocan: sin juntar melodías');
    if (melodic(from, to)) return mode === 'energia' ? result('corte', 8, 'melódica: corte en el 1') : clean(mode === 'suave' ? 16 : 8, 'melódica: sin encimar coros');
    if (mode === 'suave') return leap >= 4 ? result('eco', 16, 'gran salto de energía') : fit(result('larga', 32, 'transición de radio'));
    if (mode === 'club') return leap >= 4 ? result('eco', 8, 'gran salto de energía') : fit(result(turn % 2 ? 'filtro' : 'bajos', 32, 'mezcla de club'));
    return result(['drop', 'eco', 'freno'][turn % 3], 8, 'cambio con fuerza');
  }

  /* Posición de la consola en el punto k (0 a 1) de la mezcla. No toca el audio: solo calcula.
     El cambio (swap) cae a la mitad, así siempre coincide con el inicio de un compás. */
  function envelope(kind, k, clash = false) {
    const side = () => ({ gain: 1, low: 0, mid: 0, high: 0, hpf: 10, send: 0, dry: 1 });
    const out = side(), enter = side();
    const up = Math.sin(clamp(k, 0, 1) * Math.PI / 2), down = Math.cos(clamp(k, 0, 1) * Math.PI / 2);
    const swap = 0.5, after = clamp((k - swap) / 0.2, 0, 1); // 0 antes del cambio, 1 poco después
    let brake = 1;
    const fade = clamp((k - (swap - 0.15)) / 0.3, 0, 1); // los medios de la que sale se apartan antes del cambio
    // una sola voz y un solo bajo al frente: la que entra espera con medios y graves recortados
    const trade = mids => {
      enter.low = k < swap ? -26 : 0;
      out.low = k < swap ? 0 : -26;
      enter.mid = -mids * (1 - after);
      out.mid = fade ? -18 * fade : 0;
    };
    if (kind === 'larga') {
      trade(12);
      enter.gain = Math.sin(clamp(k * 2, 0, 1) * Math.PI / 2);
      enter.high = -6 * clamp(1 - k * 2, 0, 1);
      out.gain = k < swap ? 1 : Math.cos((k - swap) * Math.PI);
      out.high = -6 * k;
    } else if (kind === 'bajos') {
      trade(10);
      enter.gain = Math.min(1, k * 2);
      out.gain = k < 0.6 ? 1 : Math.max(0, (1 - k) / 0.4);
    } else if (kind === 'filtro') {
      trade(9);
      enter.gain = up;
      out.gain = down;
      out.hpf = k < swap ? 10 : 10 * 400 ** ((k - swap) / (1 - swap)); // sube después del cambio de bajos
    } else if (kind === 'eco') {
      if (clash) enter.gain = clamp((k - swap) / 0.12, 0, 1); // ritmos distintos: no se oyen dos baterías a la vez
      else {
        enter.gain = Math.min(1, k * 1.8);
        enter.low = k < swap ? -26 : 0;
        enter.mid = -10 * (1 - after);
      }
      out.hpf = 10 * 30 ** clamp((k - 0.25) / (swap - 0.25), 0, 1); // el eco sale sin graves
      out.send = k >= 0.25 && k < swap ? 0.8 : 0;
      out.dry = k < swap ? 1 : 0;
    } else if (kind === 'drop' || kind === 'corte') {
      const gap = k >= swap - 0.02 && k < swap; // silencio mínimo antes de soltar
      enter.gain = k >= swap ? 1 : 0;
      out.gain = gap ? 0 : 1;
      out.hpf = 20 * 75 ** clamp(k / swap, 0, 1);
      out.send = k >= swap - 0.2 && k < swap - 0.02 ? 0.7 : 0;
      out.dry = k >= swap - 0.02 ? 0 : 1;
    } else if (kind === 'freno') {
      brake = Math.max(0.12, 1 - k / swap * 0.9);
      out.gain = k < 0.3 ? 1 : Math.max(0, (swap - k) / (swap - 0.3));
      enter.gain = k >= swap ? 1 : 0;
    } else {
      enter.gain = up;
      out.gain = down;
    }
    return { out, enter, brake, swap };
  }

  /* =================== en la página: análisis y platos =================== */
  const script = typeof document !== 'undefined' ? document.currentScript?.src : '';
  let worker = null, jobs = new Map(), lastJob = 0, rest = 0;

  const closeWorker = () => { worker?.terminate(); worker = null; };

  function inWorker(samples, rate, control) {
    return new Promise((resolve, reject) => {
      clearTimeout(rest);
      if (!worker) {
        worker = new Worker(script);
        worker.onmessage = e => {
          jobs.get(e.data.id)?.resolve(e.data.info);
          jobs.delete(e.data.id);
          if (!jobs.size) rest = setTimeout(closeWorker, 8000); // suelta la memoria cuando no hay trabajo
        };
        worker.onerror = () => { jobs.forEach(job => job.reject(new Error())); jobs.clear(); closeWorker(); };
      }
      const id = ++lastJob;
      jobs.set(id, { resolve, reject });
      control.abort = () => { jobs.delete(id); closeWorker(); reject(new Error('cancelado')); };
      worker.postMessage({ id, samples, rate }, [samples.buffer]);
    });
  }

  // Duración sin decodificar, para no cargar en memoria un video de una hora.
  const lengthOf = blob => new Promise(done => {
    const probe = new Audio(), url = URL.createObjectURL(blob);
    const end = seconds => {
      clearTimeout(limit);
      probe.onloadedmetadata = probe.onerror = null;
      probe.removeAttribute('src');
      URL.revokeObjectURL(url);
      done(seconds);
    };
    const limit = setTimeout(() => end(0), 4000);
    probe.preload = 'metadata';
    probe.onloadedmetadata = () => end(Number.isFinite(probe.duration) ? probe.duration : 0);
    probe.onerror = () => end(0);
    probe.src = url;
  });

  /** ¿Se puede decodificar entera sin agotar la memoria del celular? */
  async function fits(blob) {
    if (blob.size > 90e6) return false;
    const seconds = await lengthOf(blob);
    // sin duración legible (grabaciones) o si tarda en contestar, manda el peso
    return seconds ? seconds <= MAX_SECONDS : blob.size <= 30e6;
  }

  async function analyzeBlob(blob, control = {}) {
    if (!await fits(blob) || control.cancelled) return null; // se mezcla sin análisis
    const buffer = await new OfflineAudioContext(1, 1, 22050).decodeAudioData(await blob.arrayBuffer());
    if (control.cancelled) return null;
    const mono = () => {
      const data = new Float32Array(buffer.length);
      for (let c = 0; c < buffer.numberOfChannels; c++) {
        const channel = buffer.getChannelData(c);
        for (let i = 0; i < data.length; i++) data[i] += channel[i] / buffer.numberOfChannels;
      }
      return data;
    };
    try { return await inWorker(mono(), buffer.sampleRate, control); } catch {
      return control.cancelled ? null : analyzeSamples(mono(), buffer.sampleRate);
    }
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
      this.waiting = [];    // canciones por analizar
      this.current = null;  // la que se está analizando
      this.busy = false;
      this.ctx = null;
      this.lag = 0.08;      // lo que tarda el celular en arrancar el audio (se va midiendo)
      this.sides = null;    // cómo está la consola de cada plato durante la mezcla
    }

    /* ----- lista ----- */
    load(tracks) { this.tracks = [...tracks]; tracks.forEach(t => this.analyze(t)); this.changed(); }

    add(track) { this.tracks.push(track); this.changed(); return this.analyze(track); }

    remove(id) {
      const track = this.tracks.find(t => t.id === id);
      if (!track) return;
      if (this.current?.track === track) this.current.cancel();
      this.waiting = this.waiting.filter(job => {
        if (job.track !== track) return true;
        delete track.studying;
        job.done(null);
        return false;
      });
      if (this.pending?.deck.track === track) this.discard();
      this.tracks = this.tracks.filter(t => t !== track);
      if (this.deck?.track === track) this.stop();
      this.changed();
    }

    // Una canción a la vez; la que está por sonar pasa primero (urgent).
    analyze(track, urgent = false) {
      if (fresh(track.info)) return Promise.resolve(track.info);
      const promise = track.studying ||= new Promise(done => this.waiting.push({ track, done }));
      if (urgent) {
        const i = this.waiting.findIndex(job => job.track === track);
        if (i > 0) this.waiting.unshift(...this.waiting.splice(i, 1));
      }
      this.study();
      return promise;
    }

    // Lo que ya venga con "bpm" o "camelot" manda sobre lo detectado.
    async study() {
      if (this.busy) return;
      this.busy = true;
      while (this.waiting.length) {
        const { track, done } = this.waiting.shift();
        const control = { track, cancelled: false, cancel() { this.cancelled = true; this.abort?.(); } };
        let info = null;
        if (this.tracks.includes(track)) {
          this.current = control;
          try {
            const blob = track.blob || await (await fetch(track.url)).blob();
            info = await analyzeBlob(blob, control);
          } catch { /* formato que no se puede leer: se mezcla por volumen */ }
          this.current = null;
        }
        delete track.studying;
        if (control.cancelled || !this.tracks.includes(track)) { done(null); continue; }
        info ||= track.info || emptyInfo();
        info.v = VERSION;
        info.rev = REV;
        if (track.bpm) { info.bpm = track.bpm; if (!info.phases.length) info.phases = [info.cueIn]; }
        if (track.camelot) info.camelot = track.camelot;
        track.info = info;
        this.options.onAnalyzed?.(track);
        if (this.deck?.track === track && this.deck.nodes && this.ctx) this.deck.nodes.trim.gain.setTargetAtTime(this.trim(this.deck), this.ctx.currentTime, 0.5);
        const waiting = this.pending;
        if (waiting?.deck.track === track && !waiting.timer && !waiting.forced) this.discard();
        if (this.tracks.every(t => fresh(t.info))) this.arrange();
        this.changed();
        done(info);
        await new Promise(next => setTimeout(next, this.playing() ? 700 : 30)); // un respiro: menos calor mientras suena
      }
      this.busy = false;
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
      this.sleeping = false;
      try {
        if (!this.ctx) {
          const ctx = new AudioContext();
          const limiter = new DynamicsCompressorNode(ctx, { threshold: -3, knee: 0, ratio: 20, attack: 0.003, release: 0.25 });
          this.analyser = new AnalyserNode(ctx, { fftSize: 512 });
          // el limitador del navegador sube el volumen al compensar: se baja un poco después
          limiter.connect(new GainNode(ctx, { gain: 0.8 })).connect(this.analyser).connect(ctx.destination);
          this.master = limiter;
          if (window.DeckFx) { // efectos de consola: toman toda la mezcla antes del limitador
            this.fx = window.DeckFx(ctx);
            this.master = new GainNode(ctx);
            this.master.connect(this.fx.input);
            this.fx.output.connect(limiter);
          }
          ctx.onstatechange = () => { if (ctx.state !== 'running' && !this.sleeping) ctx.resume().catch(() => {}); };
          this.ctx = ctx;
        }
        if (this.ctx.state !== 'running') await Promise.race([this.ctx.resume(), new Promise(done => setTimeout(done, 300))]);
      } catch { /* sin consola: se mezcla solo con el volumen */ }
    }

    /** Suelta el audio del celular mientras no suena (por ejemplo, al pasar a Mi mix). */
    sleep() {
      if (!this.ctx || this.playing()) return;
      this.discard(); // suelta la canción que esperaba en el otro plato
      this.sleeping = true;
      this.ctx.suspend().catch(() => {});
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
          soft: filter('lowpass', 3500), feedback: new GainNode(ctx, { gain: 0.5 }),
          fader: new GainNode(ctx, { gain: 0 })
        };
        const { source, trim, low, mid, high, hpf, dry, send, delay, soft, feedback, fader } = nodes;
        source.connect(trim).connect(low).connect(mid).connect(high).connect(hpf).connect(dry).connect(fader).connect(this.master);
        hpf.connect(send).connect(delay).connect(fader);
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
      const buffer = new AudioBuffer({ length: Math.ceil(ctx.sampleRate * (seconds + 0.06)), sampleRate: ctx.sampleRate });
      const data = buffer.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
      const source = new AudioBufferSourceNode(ctx, { buffer });
      const band = new BiquadFilterNode(ctx, { type: 'bandpass', frequency: 300, Q: 1.5 });
      const gain = new GainNode(ctx, { gain: 0.001 });
      const end = ctx.currentTime + seconds;
      band.frequency.exponentialRampToValueAtTime(8000, end);
      gain.gain.exponentialRampToValueAtTime(Math.max(0.002, 0.12 * this.duck), end);
      gain.gain.linearRampToValueAtTime(0, end + 0.05); // se apaga sin chasquido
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
    // Con consola, el volumen va por un fader de audio (sin escalones); sin ella, por el elemento.
    volume(d, gain, smooth = 0.012) {
      d.gain = gain;
      if (d.nodes) {
        d.media.volume = 1;
        d.nodes.fader.gain.setTargetAtTime(gain * this.duck, this.ctx.currentTime, smooth);
      } else d.media.volume = clamp(gain * this.duck * Math.min(1, this.trim(d)), 0, 1); // solo puede bajar
    }

    trim(d) {
      const info = d.track.info;
      if (!info || info.lufs === null) return 1;
      return Math.min(10 ** ((TARGET - info.lufs) / 20), 0.98 / info.peak, 2);
    }

    setDuck(value) {
      this.duck = value;
      for (const d of [this.deck, this.old]) if (d) this.volume(d, d.gain, 0.08); // baja y sube suave
    }

    mount(track) {
      const media = document.createElement(String(track.type).startsWith('video') ? 'video' : 'audio');
      media.playsInline = true;
      media.preload = 'auto';
      media.preservesPitch = true; // cambiar la velocidad no cambia la clave
      media.src = track.blob ? URL.createObjectURL(track.blob) : track.url;
      media.volume = 0;
      media.style.opacity = 0;
      const d = { media, track, side: this.deck?.side === 'A' ? 'B' : 'A', nodes: this.route(media), mixed: false, gain: 0, cue: 0, from: 0 };
      this.analyze(track, true);
      media.onloadedmetadata = () => { if (d.cue > 0.01) media.currentTime = d.cue; };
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
      media.style.opacity = 0;
      const free = () => {
        media.pause();
        if (d.nodes) Object.values(d.nodes).forEach(node => node.disconnect());
        if (d.track.blob) URL.revokeObjectURL(media.src);
        media.removeAttribute('src'); // suelta el decodificador y su memoria
        media.load();
        media.remove();
      };
      // si todavía se oye, se apaga en un instante para no cortar en seco (ni la cola del eco)
      if (d.nodes && this.ctx.state === 'running' && !media.paused && d.gain > 0.01) {
        d.nodes.fader.gain.setTargetAtTime(0, this.ctx.currentTime, 0.12);
        setTimeout(free, 600);
      } else free();
    }

    endMix() {
      clearInterval(this.mixTimer);
      this.drop(this.old);
      this.old = null;
      this.kind = '';
      this.progress = 0;
      this.sides = null;
      if (this.deck) {
        this.deck.media.style.opacity = 1;
        this.volume(this.deck, 1);
        this.console(this.deck, envelope('fundido', 1).enter);
      }
      this.glide();
    }

    // Tras la mezcla vuelve a su velocidad original en pasos que no se notan (0,2 % cada medio segundo).
    glide() {
      clearInterval(this.glideTimer);
      let hold = 4;
      this.glideTimer = setInterval(() => {
        const media = this.deck?.media;
        if (!media) return clearInterval(this.glideTimer);
        if (media.paused || this.old || hold-- > 0) return;
        const off = media.playbackRate - 1;
        if (Math.abs(off) <= 0.0021) {
          if (off) media.playbackRate = 1;
          return clearInterval(this.glideTimer);
        }
        media.playbackRate -= Math.sign(off) * 0.002;
      }, 500);
    }

    discard() {
      if (!this.pending) return;
      clearTimeout(this.pending.timer);
      const { meet } = this.pending;
      this.drop(this.pending.deck);
      this.pending = null;
      if (this.deck) this.deck.mixed = false; // la mezcla automática vuelve a quedar armada
      if (meet) this.glide(); // la que suena recupera su velocidad
    }

    stop() {
      this.discard();
      this.endMix();
      this.drop(this.deck);
      this.deck = null;
      this.changed();
    }

    // Segundo en que empieza a sonar una canción que entra: el "uno" de un compás, y de una frase si está cerca.
    cueFor(info, choice) {
      if (!info?.bpm) return info?.cueIn || 0;
      const step = beatLength(info);
      let cue = gridNear(info, info.cueIn, 4, info.cueIn > 1 ? 'ceil' : 'round');
      if (cue < -0.02) cue = gridNear(info, cue + 4 * step, 4); // nunca antes del principio ni fuera del compás
      const phrase = gridNear(info, Math.max(0, info.cueIn - 0.1), PHRASE, 'ceil');
      if (phrase >= cue && phrase - info.cueIn <= 8 * step) cue = phrase;
      const { swap } = envelope(choice.kind, 0);
      if (choice.kind !== 'drop' || !(info.sections.drop > cue)) return Math.max(0, cue);
      return Math.max(0, gridNear(info, info.sections.drop - swap * choice.beats * step, 4)); // el drop cae en el cambio
    }

    // "early": falta bastante para la mezcla y hay tiempo de acercar las velocidades sin que se note.
    prepare(track, early) {
      this.discard();
      if (!track) return false;
      this.endMix();
      const d = this.mount(track);
      const out = this.deck, a = out?.track.info, b = track.info;
      let rate = out?.media.playbackRate, meet = 0;
      // si no se van a encimar (clave que choca o melódica) no hace falta acercar las velocidades
      if (early && a?.bpm && b?.bpm && solid(a) && solid(b) && !melodic(a, b) && !harmony(a.camelot, b.camelot).clash && !lockTempo(a.bpm * rate, b.bpm).locked) {
        meet = meetRate(a.bpm, b.bpm);
        if (meet) rate = meet;
      }
      const choice = plan(a, b, this.mode, { canFx: !!(d.nodes && out?.nodes), turn: this.turn, rate });
      d.cue = this.cueFor(b, choice);
      this.pending = { deck: d, plan: choice, meet, timer: null };
      this.changed();
      return true;
    }

    // Cuántos segundos dura una mezcla; si no cabe, se parte a la mitad para no salir del compás.
    mixSeconds(d, choice) {
      const step = beatLength(d.track.info), most = (d.media.duration || 30) / 3;
      if (!step) return Math.min(choice.seconds, most);
      let { beats } = choice;
      while (beats > 4 && beats * step / d.media.playbackRate > most) beats /= 2;
      return Math.min(beats * step / d.media.playbackRate, most);
    }

    /** Segundo en que arranca la siguiente mezcla: tras sonar lo mínimo del modo, al empezar una frase.
        Con la siguiente ya preparada queda fijo, aunque cambie la velocidad de la que suena. */
    mixPoint(d = this.deck) {
      const next = d && d === this.deck ? this.pending : null;
      if (next?.point && next.point.info === d.track.info) return next.point.at;
      const at = this.findPoint(d);
      if (next && Number.isFinite(at)) next.point = { at, info: d.track.info };
      return at;
    }

    findPoint(d) {
      // las grabaciones propias dicen "duración infinita": vale la que midió el análisis
      const duration = Number.isFinite(d?.media.duration) ? d.media.duration : d?.track.info?.duration;
      if (!duration || duration < 30) return Infinity;
      const mode = MODES[this.mode], info = d.track.info;
      // lo que ocupa la mezcla, medido en segundos de la canción (no cambia con la velocidad)
      const length = this.mixSeconds(d, this.pending?.plan || mode) * d.media.playbackRate;
      const last = Math.max(0, Math.min((info?.end || duration) - length - 0.3, duration - 2)); // lo más tarde posible
      const final = () => { const at = gridNear(info, last, 4, 'floor'); return at > d.cue ? at : last; };
      // una sesión de más de 12 min no se corta a los 2: suena entera y se mezcla al final
      if (duration > MAX_SECONDS) return final();
      const want = Math.max(d.cue + mode.play, d.from || 0);
      if (!info?.bpm) return Math.min(want, last);
      if (want >= last) return final(); // canción corta: suena hasta el final
      let at = gridNear(info, want, PHRASE, 'ceil');
      if (at > last) at = gridNear(info, want, 4, 'ceil');
      return at > last ? final() : at;
    }

    // El siguiente "uno" de compás de la que suena, con margen para que la otra alcance a arrancar.
    nextBar(d) {
      const info = d.track.info, now = d.media.currentTime;
      return info?.bpm ? gridNear(info, now + this.lag * d.media.playbackRate + 0.35, 4, 'ceil') : now;
    }

    check() {
      const d = this.deck;
      if (d.mixed || d.media.paused || this.old) return;
      let at = this.mixPoint(d);
      if (d.media.currentTime >= at - 30 && !this.pending) { this.prepare(this.pick(), true); at = this.mixPoint(d); }
      const next = this.pending;
      // si el punto ya quedó atrás (se preparó tarde), se entra en el compás que viene, no a destiempo
      if (next && !next.timer && d.media.currentTime > at + 0.15) { at = this.nextBar(d); next.point = { at, info: d.track.info }; }
      const meet = next?.meet;
      if (meet && Math.abs(d.media.playbackRate - meet) > 0.001) { // pasitos de 0,2 %
        clearInterval(this.glideTimer);
        d.media.playbackRate += clamp(meet - d.media.playbackRate, -0.002, 0.002);
      }
      if (d.media.currentTime >= at - 0.8) this.schedule(at);
    }

    schedule(at) {
      if (!this.pending || this.pending.timer || !this.deck) return;
      // se da la orden un poco antes: lo que tarda en arrancar
      const wait = Math.max(0, (at - this.deck.media.currentTime) / this.deck.media.playbackRate - this.lag);
      this.pending.at = at;
      this.pending.timer = setTimeout(() => {
        if (!this.pending) return;
        if (this.deck?.media.paused && !this.deck.media.ended) { this.pending.timer = null; return; }
        const next = this.pending, deck = this.deck;
        // si la otra todavía no cargó en su punto de entrada, se espera un compás (tres como mucho)
        if (deck && !deck.media.ended && !this.ready(next.deck) && (next.waits = (next.waits || 0) + 1) <= 3) {
          if (next.deck.media.readyState >= 1 && !next.deck.media.seeking && next.deck.cue > 0.01) next.deck.media.currentTime = next.deck.cue;
          next.timer = null;
          const later = deck.track.info?.bpm ? this.nextBar(deck) : deck.media.currentTime + 0.3;
          next.point = { at: later, info: deck.track.info };
          return this.schedule(later);
        }
        this.begin();
      }, wait * 1000);
    }

    // Cargada con margen y parada justo en su punto de entrada.
    ready(d) {
      const media = d.media;
      return media.readyState >= 3 && !media.seeking && (d.cue <= 0.01 || Math.abs(media.currentTime - d.cue) < 0.05);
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
        this.turn++;
        const a = previous.track.info, b = deck.track.info;
        let lock = lockTempo((a?.bpm || 0) * previous.media.playbackRate, b?.bpm, rangeFor(a, b));
        // no se enciman si los ritmos no quedaron juntos, ni en un cambio pedido a mano (no cae en el compás)
        if (a?.bpm && b?.bpm && (seconds || next.plan.clean || (!lock.locked && OVERLAP.includes(next.plan.kind)))) {
          const clean = !!(seconds || next.plan.clean);
          next.plan = { ...next.plan, kind: 'eco', beats: 8, clean };
          if (clean) lock = { rate: 1, locked: false };
        }
        this.kind = next.plan.kind;
        deck.media.playbackRate = lock.rate;
        this.volume(deck, 0);
        this.crossfade(seconds || this.mixSeconds(previous, next.plan), lock, seconds ? null : next.at);
      }
      // al empezar desde el silencio, una canción que arranca de frente suena desde el primer segundo
      const info = deck.track.info;
      if (!previous && info?.bpm && info.cueIn <= 1 && deck.cue <= 8 * beatLength(info) + 0.5) deck.cue = 0;
      this.changed();
      this.options.onTrack?.(deck.track);
      const asked = performance.now();
      deck.media.addEventListener('playing', () => {
        this.lag = clamp(this.lag * 0.5 + (performance.now() - asked) / 2000, 0, 0.35);
      }, { once: true });
      deck.media.play().catch(() => { if (this.deck === deck) this.options.onError?.('Toca el botón de reproducir para empezar.'); });
    }

    crossfade(seconds, lock, at = null) {
      const rate = this.old.media.playbackRate;
      if (this.old.nodes) this.old.nodes.delay.delayTime.value = Math.min(2, (beatLength(this.old.track.info) || 0.47) * 0.75);
      if (this.kind === 'corte') this.riser(seconds * envelope('corte', 0).swap);
      if (this.kind === 'freno') this.old.media.preservesPitch = false;
      let elapsed = 0, last = performance.now();
      const tight = lock.locked && OVERLAP.includes(this.kind) && solid(this.old.track.info) && solid(this.deck.track.info);
      this.drift = null;
      this.fixing = false;
      this.aligned = 0;
      this.jumped = false;
      let free = tight; // al final del cruce la que entra recupera su velocidad exacta
      const clash = !lock.locked;
      // estas salidas dejan muda a la que entra hasta el cambio: en ese momento vuelve a su inicio
      let rewind = this.kind === 'corte' || this.kind === 'freno' || (this.kind === 'eco' && clash);
      // el cambio se cuenta sobre los compases de la que sale, no sobre el reloj del celular
      const anchor = at !== null && this.kind !== 'freno' && Math.abs(at - this.old.media.currentTime) < 0.8 ? at : null;
      let off = 0, bail = null; // tiempo desfasada y compás donde se corta si no se arregla
      this.mixTimer = setInterval(() => {
        const now = performance.now(), passed = (now - last) / 1000;
        last = now;
        const { deck, old } = this;
        if (!deck || !old || deck.media.paused) return; // en pausa la mezcla espera
        if (anchor !== null && !old.media.ended && !old.media.paused) elapsed = Math.max(elapsed, (old.media.currentTime - anchor) / rate);
        else elapsed += passed;
        if (bail !== null && (old.media.ended || old.media.currentTime >= bail)) elapsed = seconds;
        const k = this.progress = clamp(elapsed / seconds, 0, 1);
        const mix = this.sides = envelope(this.kind, k, clash);
        if (rewind && k >= mix.swap - 0.02) {
          rewind = false;
          if (deck.media.currentTime > deck.cue + 0.3) deck.media.currentTime = deck.cue;
        }
        this.volume(deck, mix.enter.gain);
        this.volume(old, mix.out.gain);
        this.console(deck, mix.enter);
        this.console(old, mix.out);
        if (mix.brake < 1) old.media.playbackRate = Math.max(0.1, rate * mix.brake);
        deck.media.style.opacity = k;
        if (tight && k < 0.8 && bail === null) {
          this.align(lock.rate);
          off = deck.gain >= 0.35 && Math.abs(this.drift || 0) > 0.2 ? off + passed : 0;
          if (off > 1.5) { // en vez de "bombear": velocidad fija y cambio limpio en el compás que viene
            bail = gridNear(old.track.info, old.media.currentTime + 0.1, 4, 'ceil');
            deck.media.playbackRate = lock.rate;
          }
        } else if (free) { free = false; deck.media.playbackRate = lock.rate; }
        if (k >= 1 || old.media.ended && k > mix.swap) { this.endMix(); this.changed(); }
      }, 40);
    }

    /* Junta los golpes. Mientras la que entra casi no se oye, la alcanza rápido (hasta ±8 %);
       cuando ya suena, solo retoques cortos (±1,5 %) y si el desfase se nota. */
    align(speed) {
      const now = performance.now();
      if (now - this.aligned < 100) return;
      this.aligned = now;
      const { deck, old } = this, a = old.track.info, b = deck.track.info;
      if (deck.media.seeking || deck.media.readyState < 3) return;
      // golpes de la que entra por cada golpe de la que sale: 1, 2 (doble tempo) o 0,5 (mitad)
      const scale = 2 ** Math.round(Math.log2(b.bpm * speed / (a.bpm * old.media.playbackRate)));
      const size = scale === 1 ? 4 : 2; // con el mismo pulso se cuida además el "uno" del compás
      const wrap = x => x - size * Math.round(x / size);
      const error = wrap(beatPosition(b, deck.media.currentTime) - scale * beatPosition(a, old.media.currentTime));
      let rate = speed;
      if (deck.gain < 0.35 && Math.abs(error) > 0.04) {
        this.drift = null;
        if (Math.abs(error) > 0.6 && !this.jumped) { // muy lejos: un salto, una sola vez
          this.jumped = true;
          deck.media.currentTime = Math.max(0, deck.media.currentTime - error * beatLength(b));
          return;
        }
        rate = speed * (1 - clamp(error * 0.6, -0.08, 0.08));
      } else {
        this.drift = this.drift === null ? error : this.drift + 0.3 * wrap(error - this.drift);
        // zona muerta con histéresis: empieza a corregir en 0,035 golpes y suelta en 0,012
        this.fixing = Math.abs(this.drift) > (this.fixing ? 0.012 : 0.035);
        if (this.fixing) rate = speed * (1 - clamp(this.drift * 0.12, -0.015, 0.015));
      }
      if (Math.abs(deck.media.playbackRate - rate) > 0.0015) deck.media.playbackRate = rate;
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
      if (this.old || this.pending?.forced) return; // ya está en camino
      await this.wake();
      if (this.deck !== deck || this.old || this.pending?.forced) return;
      if (!this.pending && !this.prepare(this.pick())) return this.options.onError?.('No hay otra canción para mezclar.');
      this.trail.push(deck.track.id);
      deck.mixed = true;
      const next = this.pending;
      clearTimeout(next.timer);
      next.timer = null;
      next.forced = true;
      this.changed();
      let tries = 0;
      // no se cruza hasta que la otra esté cargada y parada justo en su punto de entrada
      const launch = () => {
        if (next !== this.pending || this.deck !== deck) return;
        next.timer = null;
        const media = next.deck.media, cue = next.deck.cue;
        const ready = this.ready(next.deck);
        const off = next.meet ? next.meet - deck.media.playbackRate : 0;
        if ((!ready || Math.abs(off) > 0.001) && ++tries < 50) {
          if (!ready && media.readyState >= 1 && !media.seeking && cue > 0.01) media.currentTime = cue;
          if (Math.abs(off) > 0.001) { clearInterval(this.glideTimer); deck.media.playbackRate += clamp(off, -0.006, 0.006); }
          next.timer = setTimeout(launch, 100);
          return;
        }
        const at = this.nextBar(deck);
        next.point = { at, info: deck.track.info };
        this.schedule(at);
      };
      launch();
    }

    playing() { return !!this.deck && !this.deck.media.paused; }

    toggle() {
      if (!this.deck) return this.tracks.length ? this.step(1, false) : this.options.onError?.('Primero añade canciones.');
      if (this.deck.media.paused) { this.wake(); this.deck.media.play(); this.old?.media.play(); } else this.pause();
    }

    pause() {
      if (this.pending) { clearTimeout(this.pending.timer); this.pending.timer = null; this.pending.forced = false; if (this.deck) this.deck.mixed = false; }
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
      d.from = d.media.currentTime + 8; // si se adelantó mucho, se mezcla en la frase siguiente
    }

    setMode(mode) {
      if (!MODES[mode] || mode === this.mode) return;
      const forced = this.pending?.forced;
      this.mode = mode;
      this.discard(); // lo que suena no se toca; solo se vuelve a preparar la siguiente
      if (forced) this.mixNow();
      this.changed();
    }

    /** Al volver a la app: despierta el audio y repone volúmenes y platos. */
    async refresh() {
      if (this.playing()) {
        await this.wake();
        if (this.old?.media.paused && !this.old.media.ended) this.old.media.play().catch(() => {});
        if (this.deck) this.check();
      }
      for (const d of [this.deck, this.old]) if (d) this.volume(d, d.gain);
      this.changed();
    }

    /** Datos para los indicadores: clave, ritmo y mezcla prevista. */
    match() {
      const from = this.old || this.deck, to = this.old ? this.deck : this.pending?.deck;
      const a = from ? from.track.info : this.tracks[0]?.info;
      const b = to ? to.track.info : (from ? this.upcoming()?.info : this.tracks[1]?.info);
      if (!a || !b) return null;
      const lock = lockTempo(a.bpm * (from?.media.playbackRate || 1), b.bpm, rangeFor(a, b));
      // antes de preparar la siguiente ya se anuncia que las velocidades se van a encontrar
      const meet = !this.old && !this.pending && !lock.locked && a.bpm && b.bpm && solid(a) && solid(b) ? meetRate(a.bpm, b.bpm, rangeFor(a, b)) : 0;
      const next = this.old ? { kind: this.kind } : this.pending?.plan
        || plan(a, b, this.mode, { canFx: !this.deck || !!this.deck.nodes, turn: this.turn, rate: meet || 1 });
      return { from: a.camelot, to: b.camelot, ...harmony(a.camelot, b.camelot), recommendedAction: ACTION[next.kind], profile: b.profile || '', locked: lock.locked || !!(meet || this.pending?.meet), bpm: a.bpm * (from?.media.playbackRate || 1), kind: next.kind, reason: next.reason || '' };
    }

    changed() { this.options.onChange?.(); }
  }

  return { VERSION, REV, MAX_SECONDS, MODES, KINDS, Engine, fits, analyzeSamples, analyzeBlob, detectKey, loudness, harmony, semitoneGap, lockTempo, meetRate, plan, envelope, cost, steady, solid, beatLength, beatPosition, beatNear, gridNear };
});
