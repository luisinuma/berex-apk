'use strict';
// Foto del artista de la canción que suena en Auto DJ. La pone la app sola: busca en Wikipedia y en YouTube,
// la guarda en el celular (así sale sin internet) y, mientras no la tenga, usa la portada que traiga el MP3.
(() => {
  const box = $('#djArtist'), front = $('#artistImg'), back = $('#artistBack'), another = $('#artistOther');
  const WEEK = 7 * 24 * 3600 * 1000;
  const MUSIC = /cantante|cantautor|músic|grupo|banda|orquesta|agrupación|dúo|trío|raper|compositor|disc ?jockey|\bdj\b|singer|band|musician|rapper|songwriter/i;
  const WORK = /^(canción|álbum|sencillo|disco|song|album|single)\b/i;
  const plain = text => String(text).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const squash = text => plain(text).replace(/ /g, '');
  const urls = new Map(), pending = new Map();
  let current = null, turn = 0, coverUrl = '';

  // "Artista - Tema (Video oficial)": el artista suele ir al principio; a veces, al final.
  function read(title) {
    const clean = title.replace(/_/g, ' ')
      .replace(/\([^)]*\)|\[[^\]]*\]|\{[^}]*\}/g, ' ')
      .replace(/^\s*\d{1,3}\s*[.\-)]\s*/, '')
      .replace(/\s+(official|oficial|video oficial|audio oficial|lyrics|con letra)\b.*$/i, '')
      .replace(/\s+/g, ' ').trim();
    const parts = clean.split(/\s*[|•]\s*|\s+[-–—]\s+/).map(p => p.trim()).filter(Boolean);
    const ends = parts.length > 1 ? [parts[0], parts[parts.length - 1]] : [];
    const names = ends.flatMap(p => [p, p.split(/\s*(?:,|&|\bft\b\.?|\bfeat\b\.?|\s+x\s+|\bvs\b\.?)\s*/i)[0]]);
    const list = [...new Set(names.map(n => n.trim()).filter(n => n.length > 1))];
    // con colaboración ("Grupo ft. Otro") se busca primero al principal
    if (list[1] && list[0].startsWith(list[1])) [list[0], list[1]] = [list[1], list[0]];
    return { whole: clean || title, names: list };
  }
  const keyOf = song => plain(song.names[0] || song.whole);

  /* ---------- fotos guardadas en el celular ---------- */
  let dbPromise;
  async function store_(mode, action) {
    dbPromise ||= new Promise((resolve, reject) => {
      const request = indexedDB.open('berex-photos', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('photos', { keyPath: 'key' });
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const db = await dbPromise;
    return new Promise((resolve, reject) => {
      const tx = db.transaction('photos', mode);
      const request = action(tx.objectStore('photos'));
      tx.oncomplete = () => resolve(request.result);
      tx.onerror = tx.onabort = () => reject(tx.error);
    });
  }
  const read_ = key => store_('readonly', s => s.get(key)).catch(() => undefined);
  const keep = entry => store_('readwrite', s => s.put(entry)).catch(() => {});

  /* ---------- dónde se busca ---------- */
  async function getJson(url, wait) {
    const reply = await fetch(url, { signal: AbortSignal.timeout(wait) });
    if (!reply.ok) throw new Error(reply.status);
    return reply.json();
  }

  async function wikipedia(lang, text) {
    const size = window.Saver?.active() ? 320 : 640;
    const data = await getJson(`https://${lang}.wikipedia.org/w/api.php?action=query&format=json&origin=*&generator=search&gsrlimit=8`
      + `&gsrsearch=${encodeURIComponent(text)}&prop=pageimages%7Cdescription&piprop=thumbnail&pithumbsize=${size}`, 8000);
    return Object.values(data.query?.pages || {}).sort((a, b) => a.index - b.index);
  }

  // Posibles fotos, de la más fiable a la menos. Si una fuente no responde, se anota y se sigue.
  async function* candidates({ whole, names }, state) {
    const tried = async ask => { try { return await ask(); } catch { state.failed = true; return null; } };
    const bare = title => title.replace(/\s*\([^)]*\)\s*$/, '');

    // 1) Wikipedia: solo la página de un músico o grupo con ese mismo nombre
    for (const lang of ['es', 'en']) {
      for (const name of names.length ? names : [whole]) {
        for (const page of await tried(() => wikipedia(lang, name)) || []) {
          const about = page.description || '', title = plain(bare(page.title));
          const fits = names.length ? title === plain(name) : title.length >= 4 && ` ${plain(whole)} `.includes(` ${title} `);
          if (page.thumbnail && fits && MUSIC.test(about) && !WORK.test(about)) {
            yield { source: page.thumbnail.source, name: bare(page.title), credit: 'Foto: Wikipedia' };
          }
        }
      }
    }
    // 2) el perfil del canal de YouTube de la agrupación
    for (const name of names) {
      const channel = (await tried(() => getJson('/api/channel?q=' + encodeURIComponent(name), 30000)))?.channel;
      if (!channel?.thumbnail) continue;
      const theirs = squash(channel.name), wanted = squash(name);
      if (theirs.startsWith(wanted) || (wanted.length >= 6 && theirs.includes(wanted))) {
        const source = channel.thumbnail.replace(/^\/\//, 'https://').replace(/=s\d+/, window.Saver?.active() ? '=s240' : '=s480');
        yield { source, name, credit: 'Foto: YouTube' };
      }
    }
    // 3) la imagen de un video suyo (sirve para grupos que no tienen lo anterior)
    const asked = names[0] || whole, wanted = plain(asked).split(' ').filter(w => w.length > 1);
    const items = (await tried(() => getJson('/api/search?kind=videos&q=' + encodeURIComponent(asked), 30000)))?.items || [];
    for (const video of items.slice(0, 8)) {
      const text = ` ${plain(video.title)} ${plain(video.channel)} `;
      if (video.thumbnail && wanted.length && wanted.every(w => text.includes(` ${w} `))) {
        yield { source: video.thumbnail, name: asked, credit: 'Imagen: YouTube' };
      }
    }
  }

  // La imagen se trae a través de la propia app para poder guardarla.
  async function picture(source) {
    try {
      const reply = await fetch('/api/logo?u=' + encodeURIComponent(source) + '&page=', { signal: AbortSignal.timeout(20000) });
      const blob = reply.ok ? await reply.blob() : null;
      return blob?.type.startsWith('image/') ? blob : null;
    } catch { return null; }
  }

  async function find(song, skip) {
    const state = { failed: false };
    for await (const candidate of candidates(song, state)) {
      if (skip.includes(candidate.source)) continue;
      const blob = await picture(candidate.source);
      if (blob) return { ...candidate, blob };
      state.failed = true;
    }
    return state.failed ? undefined : null; // undefined: no hubo conexión; null: no existe
  }

  // Busca una sola vez por artista y deja la foto guardada.
  function lookup(song) {
    const key = keyOf(song);
    if (!pending.has(key)) {
      pending.set(key, (async () => {
        const saved = await read_(key);
        if (saved?.blob || (saved && Date.now() - saved.when < WEEK)) return saved;
        const found = await find(song, []);
        if (found === undefined) return undefined; // se intenta de nuevo cuando haya internet
        const entry = { ...found, key, when: Date.now() };
        await keep(entry);
        return entry;
      })().finally(() => pending.delete(key)));
    }
    return pending.get(key);
  }

  /* ---------- portada que viene dentro del MP3 (sirve sin internet) ---------- */
  async function cover(blob) {
    const head = new Uint8Array(await blob.slice(0, 10).arrayBuffer());
    const version = head[3];
    if (String.fromCharCode(...head.subarray(0, 3)) !== 'ID3' || (version !== 3 && version !== 4)) return null;
    const safe = (a, i) => (a[i] << 21) | (a[i + 1] << 14) | (a[i + 2] << 7) | a[i + 3];
    const big = (a, i) => ((a[i] << 24) | (a[i + 1] << 16) | (a[i + 2] << 8) | a[i + 3]) >>> 0;
    const size = safe(head, 6);
    if (size > 8e6) return null;
    const tag = new Uint8Array(await blob.slice(10, 10 + size).arrayBuffer());
    let at = head[5] & 0x40 ? (version === 4 ? safe(tag, 0) : big(tag, 0) + 4) : 0;
    while (at + 10 <= tag.length && tag[at]) {
      const length = version === 4 ? safe(tag, at + 4) : big(tag, at + 4);
      if (length <= 0 || at + 10 + length > tag.length) return null;
      if (String.fromCharCode(...tag.subarray(at, at + 4)) === 'APIC') {
        const frame = tag.subarray(at + 10, at + 10 + length);
        const mimeEnd = frame.indexOf(0, 1);
        if (mimeEnd < 0) return null;
        const mime = String.fromCharCode(...frame.subarray(1, mimeEnd));
        let i = mimeEnd + 2; // fin del texto y tipo de imagen
        if (frame[0] === 1 || frame[0] === 2) {
          while (i + 1 < frame.length && (frame[i] || frame[i + 1])) i += 2;
          i += 2;
        } else i = frame.indexOf(0, i) + 1;
        return i > mimeEnd + 2 && i < frame.length ? new Blob([frame.slice(i)], { type: mime.startsWith('image/') ? mime : 'image/jpeg' }) : null;
      }
      at += 10 + length;
    }
    return null;
  }

  /* ---------- pantalla ---------- */
  function paint(url, name, credit, fromNet) {
    $('#artistName').textContent = name;
    $('#artistCredit').textContent = credit || '';
    $('#artistInitial').textContent = [...name][0]?.toUpperCase() || '♪';
    another.hidden = !fromNet;
    box.classList.toggle('empty', !url);
    for (const img of [back, front]) {
      if (!url) img.removeAttribute('src');
      else if (img.getAttribute('src') !== url) {
        img.classList.remove('in');
        img.src = url;
        void img.offsetWidth; // reinicia la aparición suave
        img.classList.add('in');
      }
    }
  }

  function paintEntry(entry) {
    if (!urls.has(entry.source)) urls.set(entry.source, URL.createObjectURL(entry.blob));
    paint(urls.get(entry.source), entry.name, entry.credit, true);
  }

  async function show(track) {
    if (track === current) return;
    current = track;
    const mine = ++turn;
    // los videos ya traen su propia imagen
    box.hidden = !track || String(track.type).startsWith('video');
    if (box.hidden) return;
    const song = read(track.name), label = song.names[0] || song.whole;
    const saved = await read_(keyOf(song));
    if (mine !== turn) return;
    if (saved?.blob) return paintEntry(saved);
    paint(null, label);
    const own = track.blob ? await cover(track.blob).catch(() => null) : null;
    if (mine !== turn) return;
    if (own) {
      URL.revokeObjectURL(coverUrl);
      coverUrl = URL.createObjectURL(own);
      paint(coverUrl, label, 'Portada del MP3');
    }
    const found = await lookup(song).catch(() => undefined);
    if (mine === turn && found?.blob) paintEntry(found);
  }

  front.onerror = () => box.classList.add('empty');

  // Al añadir canciones se buscan sus fotos de una vez, para tenerlas luego sin internet.
  let queue = Promise.resolve();
  function prepare(tracks) {
    for (const track of tracks) {
      if (String(track.type).startsWith('video')) continue;
      queue = queue.then(() => lookup(read(track.name))).catch(() => {});
    }
  }

  // Si la foto no es la correcta, la app busca la siguiente.
  another.onclick = async () => {
    const track = current;
    if (!track) return;
    const song = read(track.name), key = keyOf(song), saved = await read_(key);
    if (!saved?.blob) return;
    another.disabled = true;
    const skip = [...(saved.skip || []), saved.source];
    const found = await find(song, skip);
    another.disabled = false;
    if (!found) return toast(found === null ? 'No encontré otra foto.' : 'Sin internet no puedo buscar otra.', true);
    const entry = { ...found, key, skip, when: Date.now() };
    await keep(entry);
    if (track === current) paintEntry(entry);
  };

  window.addEventListener('online', () => {
    prepare(window.DJ?.tracks() || []);
    const track = current;
    current = null;
    show(track);
  });

  window.ArtistPhoto = { show, read, prepare };
})();
