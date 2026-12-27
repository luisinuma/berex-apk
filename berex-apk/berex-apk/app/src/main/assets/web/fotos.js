'use strict';
// Foto del artista de la canción que suena en Auto DJ: la que tú pongas o una libre de Wikipedia.
(() => {
  const box = $('#djArtist'), front = $('#artistImg'), back = $('#artistBack');
  const WEEK = 7 * 24 * 3600 * 1000;
  const MUSIC = /cantante|cantautor|músic|grupo|banda|orquesta|agrupación|dúo|trío|raper|compositor|disc ?jockey|\bdj\b|singer|band|musician|rapper|songwriter/i;
  const WORK = /^(canción|álbum|sencillo|disco|song|album|single)\b/i;
  const plain = text => String(text).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  let current = null, turn = 0, key = '';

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
    return { whole: clean || title, names: [...new Set(names.map(n => n.trim()).filter(n => n.length > 1))] };
  }

  async function search(lang, text) {
    const size = window.Saver?.active() ? 320 : 640;
    const stop = new AbortController(), timer = setTimeout(() => stop.abort(), 8000);
    try {
      const reply = await fetch(`https://${lang}.wikipedia.org/w/api.php?action=query&format=json&origin=*&generator=search&gsrlimit=8`
        + `&gsrsearch=${encodeURIComponent(text)}&prop=pageimages%7Cdescription&piprop=thumbnail&pithumbsize=${size}`, { signal: stop.signal });
      if (!reply.ok) throw new Error(reply.status);
      return Object.values((await reply.json()).query?.pages || {}).sort((a, b) => a.index - b.index);
    } finally { clearTimeout(timer); }
  }

  // Solo vale una página de un músico o grupo cuyo nombre coincida con el de la canción.
  async function find({ whole, names }) {
    const asks = names.length
      ? names.map(name => ({ text: name, fits: title => title === plain(name) }))
      : [{ text: whole, fits: title => title.length >= 4 && ` ${plain(whole)} `.includes(` ${title} `) }];
    for (const lang of ['es', 'en']) {
      for (const ask of asks) {
        const page = (await search(lang, ask.text)).find(p => {
          const about = p.description || '';
          return p.thumbnail && MUSIC.test(about) && !WORK.test(about) && ask.fits(plain(p.title.replace(/\s*\([^)]*\)\s*$/, '')));
        });
        if (page) return { url: page.thumbnail.source, name: page.title.replace(/\s*\([^)]*\)\s*$/, '') };
      }
    }
    return null;
  }

  function paint(url, name, credit) {
    $('#artistName').textContent = name;
    $('#artistCredit').textContent = credit || '';
    $('#artistInitial').textContent = [...name][0]?.toUpperCase() || '♪';
    $('#artistPickText').textContent = url ? 'Cambiar foto' : 'Poner foto';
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

  async function show(track) {
    if (track === current) return;
    current = track;
    const mine = ++turn;
    // los videos ya traen su propia imagen
    box.hidden = !track || String(track.type).startsWith('video');
    if (box.hidden) return;
    const song = read(track.name), label = song.names[0] || song.whole;
    key = plain(label);
    const own = store.get('berex.photo.' + key, null);
    if (own) return paint(own, label);
    const saved = store.get('berex.photos', {})[plain(song.whole)];
    if (saved?.url) return paint(saved.url, saved.name, 'Foto: Wikipedia');
    paint(null, label);
    if (saved && Date.now() - saved.when < WEEK) return;
    let found;
    try { found = await find(song); } catch { return; } // sin internet: se intenta otra vez luego
    const all = store.get('berex.photos', {});
    all[plain(song.whole)] = { ...found, when: Date.now() };
    store.set('berex.photos', all);
    if (mine === turn && found) paint(found.url, found.name, 'Foto: Wikipedia');
  }

  front.onerror = () => box.classList.add('empty');

  // Foto elegida por la persona: vale para todas las canciones de ese artista.
  $('#artistFile').onchange = async event => {
    const file = event.target.files[0];
    event.target.value = '';
    const forKey = key;
    if (!file || !forKey) return;
    try {
      const picture = await createImageBitmap(file);
      const scale = Math.min(1, 640 / Math.max(picture.width, picture.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(picture.width * scale);
      canvas.height = Math.round(picture.height * scale);
      canvas.getContext('2d').drawImage(picture, 0, 0, canvas.width, canvas.height);
      localStorage.setItem('berex.photo.' + forKey, JSON.stringify(canvas.toDataURL('image/jpeg', 0.8)));
    } catch { return toast('No se pudo guardar esa foto.', true); }
    const track = current;
    current = null;
    show(track);
  };

  window.ArtistPhoto = { show, read };
})();
