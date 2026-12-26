'use strict';
// YouTube entrega la imagen y el audio en dos pistas: aquí se van pidiendo por trozos y se reproducen juntas.
window.Tracks = (() => {
  const AHEAD = 40, BEHIND = 30;
  const jobs = new WeakMap();
  const wait = ms => new Promise(done => setTimeout(done, ms));

  function stop(element) {
    element.dataset.stream = '';
    const job = jobs.get(element);
    if (!job) return;
    jobs.delete(element);
    job.abort.abort();
    if (job.blob) URL.revokeObjectURL(job.blob);
  }

  function direct(element, url) {
    element.src = url;
    element.play().catch(() => { /* el usuario toca reproducir */ });
  }

  // Si las pistas fallan, se sigue por el método anterior desde el mismo punto.
  function recover(element) {
    const job = jobs.get(element);
    if (!job?.split) return false;
    const at = Math.floor(element.currentTime || job.at);
    stop(element);
    element.dataset.stream = job.id;
    element.removeAttribute('src');
    element.load();
    direct(element, `/api/stream?id=${job.id}&plain=1${at ? '#t=' + at : ''}`);
    return true;
  }

  async function play(element, url) {
    stop(element);
    const match = url.match(/^\/api\/stream\?id=([\w-]{11})(&low=1)?(?:#t=([\d.]+))?/);
    if (!match) return direct(element, url);
    const id = match[1];
    // ahorro de datos; la música solo baja la pista de sonido, así que no lo necesita
    const low = element.tagName === 'AUDIO' ? '' : match[2] || '';
    const job = { id, low, at: Number(match[3]) || 0, abort: new AbortController() };
    jobs.set(element, job);
    element.dataset.stream = id;
    element.dispatchEvent(new Event('streamstart'));
    const alive = () => jobs.get(element) === job;
    let info = {};
    try {
      info = await (await fetch('/api/tracks?id=' + id + low, { signal: job.abort.signal })).json();
    } catch { /* se intenta del modo normal */ }
    if (!alive()) return;
    if (!info.split) return direct(element, url);
    if (element.tagName === 'AUDIO') {
      job.split = true; // si la pista falla, se vuelve al archivo único
      return direct(element, `/api/stream?id=${id}&track=a${job.at ? '#t=' + job.at : ''}`);
    }
    job.split = true;
    try {
      await both(element, job, info, alive);
    } catch (error) {
      if (!alive()) return;
      console.warn('Pistas:', error.message);
      recover(element);
    }
  }

  async function bytes(url, from, to, signal) {
    for (let attempt = 1; ; attempt++) {
      try {
        const response = await fetch(url, { headers: { Range: `bytes=${from}-${to}` }, signal });
        if (response.status !== 206) throw new Error('respuesta ' + response.status);
        return new Uint8Array(await response.arrayBuffer());
      } catch (error) {
        if (signal.aborted || attempt === 3) throw error;
        await wait(700 * attempt);
      }
    }
  }

  // La tabla "sidx" del inicio dice en qué bytes está cada tramo de tiempo.
  async function readIndex(url, signal) {
    let data = await bytes(url, 0, 65535, signal);
    for (let offset = 0; offset + 8 <= data.length;) {
      let view = new DataView(data.buffer);
      const size = view.getUint32(offset);
      const type = String.fromCharCode(...data.subarray(offset + 4, offset + 8));
      if (size < 8) break;
      if (type !== 'sidx') { offset += size; if (offset + 8 > data.length) data = await bytes(url, 0, offset + 65535, signal); continue; }
      if (offset + size > data.length) { data = await bytes(url, 0, offset + size - 1, signal); view = new DataView(data.buffer); }
      const long = data[offset + 8] === 1;
      let p = offset + 16;
      const scale = view.getUint32(p);
      p += 4;
      const read = () => { const value = long ? Number(view.getBigUint64(p)) : view.getUint32(p); p += long ? 8 : 4; return value; };
      let time = read() / scale;
      let start = offset + size + read();
      const count = view.getUint16(p + 2);
      p += 4;
      const parts = [];
      for (let i = 0; i < count; i++, p += 12) {
        const length = view.getUint32(p) & 0x7fffffff, duration = view.getUint32(p + 4) / scale;
        parts.push({ time, end: time + duration, from: start, to: start + length - 1 });
        start += length;
        time += duration;
      }
      if (!parts.length) break;
      return { init: data.slice(0, offset), parts, duration: time };
    }
    throw new Error('sin índice');
  }

  const change = (buffer, action) => new Promise((done, fail) => {
    buffer.addEventListener('updateend', done, { once: true });
    try { action(); } catch (error) { fail(error); }
  });

  function bufferedEnd(buffer, now) {
    const ranges = buffer.buffered;
    for (let i = 0; i < ranges.length; i++) if (ranges.start(i) - 0.5 <= now && now <= ranges.end(i) + 0.1) return ranges.end(i);
    return null;
  }

  async function both(element, job, info, alive) {
    const source = new MediaSource(), signal = job.abort.signal;
    job.blob = URL.createObjectURL(source);
    element.src = job.blob;
    element.play().catch(() => { /* el usuario toca reproducir */ });
    await new Promise(done => source.addEventListener('sourceopen', done, { once: true }));
    const tracks = await Promise.all([['v', info.videoType], ['a', info.audioType]].map(async ([name, type]) => {
      const url = `/api/stream?id=${job.id}&track=${name}${job.low}`;
      return { url, type, index: await readIndex(url, signal), last: -1 };
    }));
    if (!alive()) return;
    source.duration = Math.max(...tracks.map(t => t.index.duration));
    for (const t of tracks) t.buffer = source.addSourceBuffer(t.type);
    await Promise.all(tracks.map(t => change(t.buffer, () => t.buffer.appendBuffer(t.index.init))));
    if (job.at) element.currentTime = job.at;

    while (alive()) {
      const now = element.currentTime;
      const worked = await Promise.all(tracks.map(async t => {
        const end = bufferedEnd(t.buffer, now), { parts } = t.index;
        if (end !== null && (end >= now + AHEAD || end >= t.index.duration - 0.5)) return false;
        const time = end === null ? now : end + 0.1;
        let i = parts.findIndex(part => time < part.end);
        if (i < 0) return false;
        if (end !== null && i <= t.last) i = t.last + 1; // el tramo anterior quedó unas décimas corto
        if (i >= parts.length) return false;
        const data = await bytes(t.url, parts[i].from, parts[i].to, signal);
        if (!alive()) return false;
        if (t.buffer.buffered.length && t.buffer.buffered.start(0) < now - BEHIND - 10) {
          await change(t.buffer, () => t.buffer.remove(0, now - BEHIND));
        }
        await change(t.buffer, () => t.buffer.appendBuffer(data));
        t.last = i;
        return true;
      }));
      if (worked.some(Boolean)) continue;
      const complete = tracks.every(t => bufferedEnd(t.buffer, element.currentTime) >= t.index.duration - 0.5);
      if (complete && alive() && source.readyState === 'open') source.endOfStream();
      await wait(400);
    }
  }

  return { play, stop, recover };
})();
