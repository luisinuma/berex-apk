'use strict';
/* Lo que sabe un DJ de cada canción (ritmo, golpes, dónde entra y dónde acaba)
   y cómo pasa de una a otra. Lo usa dj.js. */
window.AutoMix = (() => {
  const VERSION = 1;
  const HOP = 200;          // medidas por segundo
  const BLOCK = 30;         // el pulso se vuelve a ajustar cada 30 s
  const KINDS = { bajos: 'Cambio de bajos', filtro: 'Barrido de filtro', eco: 'Salida con eco', fundido: 'Fundido' };
  const rest = () => new Promise(done => setTimeout(done)); // para no congelar la pantalla

  async function analyze(blob) {
    if (blob.size > 90e6) return null; // videos muy largos: se mezclan sin análisis
    const buffer = await new OfflineAudioContext(1, 1, 22050).decodeAudioData(await blob.arrayBuffer());
    const data = buffer.getChannelData(0), rate = buffer.sampleRate;
    const hop = Math.floor(rate / HOP), count = Math.floor(data.length / hop);
    const onset = new Float32Array(count), loud = new Float32Array(count);
    const k = 1 - Math.exp(-2 * Math.PI * 150 / rate);
    let low = 0, last = 0;
    for (let i = 0; i < count; i++) {
      let bass = 0, all = 0;
      for (let j = i * hop; j < (i + 1) * hop; j++) { low += k * (data[j] - low); bass += low * low; all += data[j] * data[j]; }
      onset[i] = Math.max(0, bass - last);
      last = bass;
      loud[i] = Math.sqrt(all / hop);
    }
    await rest();

    // dónde empieza de verdad la música y dónde termina
    const second = [];
    for (let i = 0; i < count; i += HOP / 2) {
      let sum = 0;
      const end = Math.min(count, i + HOP / 2);
      for (let j = i; j < end; j++) sum += loud[j];
      second.push(sum / (end - i));
    }
    const usual = [...second].sort((a, b) => a - b)[Math.floor(second.length * 0.6)] || 0;
    const enter = second.findIndex(v => v > usual * 0.55);
    let leave = second.length - 1;
    while (leave > 0 && second[leave] < usual * 0.2) leave--;
    const duration = buffer.duration;
    const info = { v: VERSION, bpm: 0, phases: [], cueIn: Math.min(30, Math.max(0, enter) / 2), end: Math.min(duration, (leave + 1) / 2), duration };

    // pulso: el desfase que mejor se repite entre 70 y 180 golpes por minuto
    const limit = Math.min(count, HOP * 90);
    const score = lag => {
      let sum = 0;
      for (let i = lag; i < limit; i++) sum += onset[i] * (onset[i - lag] + 0.5 * ((onset[i - lag - 1] || 0) + (onset[i - lag + 1] || 0)));
      return sum;
    };
    let best = 0, bestScore = 0;
    for (let lag = Math.floor(HOP * 60 / 180); lag <= Math.ceil(HOP * 60 / 70); lag++) {
      const s = score(lag);
      if (s > bestScore) { best = lag; bestScore = s; }
    }
    if (!best) return info;
    // se afina midiendo ocho pulsos seguidos
    let long = best * 8, longScore = 0;
    for (let lag = best * 8 - 8; lag <= best * 8 + 8; lag++) {
      const s = score(lag);
      if (s > longScore) { long = lag; longScore = s; }
    }
    const a = score(long - 1), c = score(long + 1);
    const shift = (a - c) / (2 * (a - 2 * longScore + c) || 1);
    const period = (long + Math.max(-0.5, Math.min(0.5, shift))) / 8; // en medidas
    info.bpm = HOP * 60 / period;
    await rest();

    // en qué instante cae el golpe en cada tramo
    for (let from = 0; from < count; from += HOP * BLOCK) {
      const to = Math.min(count, from + HOP * BLOCK);
      let phase = 0, top = -1;
      for (let p = 0; p < period; p++) {
        let sum = 0;
        for (let x = from + p; x < to - 1; x += period) sum += onset[Math.round(x)] || 0;
        if (sum > top) { top = sum; phase = p; }
      }
      info.phases.push((from + phase) / HOP);
    }
    return info;
  }

  const beat = info => (info?.bpm ? 60 / info.bpm : 0);

  /** El golpe más cercano a ese momento de la canción. */
  function beatNear(info, time) {
    const step = beat(info);
    if (!step) return time;
    const phase = info.phases[Math.min(info.phases.length - 1, Math.floor(time / BLOCK))] ?? 0;
    return phase + Math.round((time - phase) / step) * step;
  }

  /** Cuánto se acelera la canción que entra para ir al ritmo de la que sale (máximo 8 %). */
  function match(outBpm, inBpm) {
    if (!outBpm || !inBpm) return 1;
    let ratio = outBpm / inBpm;
    while (ratio > 1.41) ratio /= 2;
    while (ratio < 0.71) ratio *= 2;
    return Math.abs(ratio - 1) <= 0.08 ? ratio : 1;
  }

  /* ---------- la consola: ecualizador, filtro y eco ---------- */
  let ctx = null;
  async function wake() {
    try {
      if (!ctx) {
        ctx = new AudioContext();
        ctx.onstatechange = () => { if (ctx.state !== 'running') ctx.resume().catch(() => {}); };
      }
      if (ctx.state !== 'running') await Promise.race([ctx.resume(), new Promise(done => setTimeout(done, 300))]);
    } catch { /* sin consola: se mezcla solo con el volumen */ }
  }

  function route(media) {
    if (ctx?.state !== 'running') return null;
    try {
      const source = ctx.createMediaElementSource(media);
      const bass = new BiquadFilterNode(ctx, { type: 'lowshelf', frequency: 180 });
      const filter = new BiquadFilterNode(ctx, { type: 'highpass', frequency: 10, Q: 0.8 });
      const dry = new GainNode(ctx), send = new GainNode(ctx, { gain: 0 });
      const delay = new DelayNode(ctx, { maxDelayTime: 2, delayTime: 0.35 }), feedback = new GainNode(ctx, { gain: 0.55 });
      source.connect(bass).connect(filter).connect(dry).connect(ctx.destination);
      filter.connect(send).connect(delay).connect(ctx.destination);
      delay.connect(feedback).connect(delay);
      return { source, bass, filter, dry, send, delay, feedback };
    } catch { return null; }
  }

  function release(nodes) {
    if (!nodes) return;
    for (const node of Object.values(nodes)) node.disconnect();
  }

  const to = (param, value) => param.setTargetAtTime(value, ctx.currentTime, 0.04);

  function neutral(nodes) {
    if (!nodes) return;
    to(nodes.bass.gain, 0);
    to(nodes.filter.frequency, 10);
    to(nodes.dry.gain, 1);
    to(nodes.send.gain, 0);
  }

  /** Estado de la mezcla en el punto k (de 0 a 1). Devuelve el volumen de cada canción. */
  function shape(kind, k, out, enter, beatTime) {
    const up = Math.sin(k * Math.PI / 2), down = Math.cos(k * Math.PI / 2);
    if (kind === 'bajos' && out && enter) {
      // primero entra sin bajos; a la mitad se cambian los bajos, como en una consola
      to(enter.bass.gain, k < 0.5 ? -28 : 0);
      to(out.bass.gain, k < 0.5 ? 0 : -28);
      return { gIn: Math.min(1, k * 2), gOut: k < 0.5 ? 1 : Math.max(0, (1 - k) * 2) };
    }
    if (kind === 'filtro' && out && enter) {
      to(out.filter.frequency, 20 * 200 ** k); // la que sale se va quedando sin graves
      return { gIn: up, gOut: down };
    }
    if (kind === 'eco' && out && enter) {
      to(out.delay.delayTime, Math.min(2, (beatTime || 0.47) * 0.75));
      const cut = k >= 0.4;
      to(out.send.gain, k < 0.2 || k >= 0.5 ? 0 : 0.8);
      to(out.dry.gain, cut ? 0 : 1);
      return { gIn: Math.min(1, k * 1.8), gOut: 1 }; // el eco se apaga solo
    }
    return { gIn: up, gOut: down };
  }

  return { VERSION, KINDS, analyze, beat, beatNear, match, wake, route, release, neutral, shape };
})();
