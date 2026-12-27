'use strict';
// SoundCloud dentro del Auto DJ: buscar (o pegar un enlace) y añadir la canción.
// Se descarga como MP3 con el mismo camino de siempre, así queda en Auto DJ y suena sin internet.
(() => {
  const form = $('#scForm'), note = $('#scNote'), list = $('#scList');
  let turn = 0;

  const isTrack = url => {
    const u = new URL(url), parts = u.pathname.split('/').filter(Boolean);
    if (u.hostname === 'on.soundcloud.com') return parts.length === 1; // enlace corto de "Compartir"
    return u.hostname === 'api.soundcloud.com' || (parts.length >= 2 && !['sets', 'likes', 'tracks', 'albums', 'reposts', 'popular-tracks'].includes(parts[1]));
  };

  // "Autor - Canción": así la app encuentra la foto del artista.
  const songTitle = track => (track.uploader && !/\s[-–—]\s/.test(track.title) ? `${track.uploader} - ${track.title}` : track.title);

  // la portada "original" puede pesar varios MB: basta una mediana
  const cover = url => (url || '').replace(/-original\.\w+$/, '-t500x500.jpg');

  function row(found) {
    const track = { ...found, thumbnail: cover(found.thumbnail) };
    const art = track.thumbnail && el('img', { src: track.thumbnail, alt: '', loading: 'lazy', referrerPolicy: 'no-referrer', onerror() { this.remove(); } });
    const add = el('button', { type: 'button', className: 'btn primary', textContent: 'Añadir', onclick: () => {
      add.disabled = true;
      add.textContent = 'Bajando';
      quickDownload({ url: track.url, title: songTitle(track), thumbnail: track.thumbnail }, 'mp3', '192');
    } });
    const length = track.duration ? ` · ${clock(track.duration)}` : '';
    return el('li', { className: 'item sc-item' }, art || el('i'),
      el('div', {}, el('strong', { textContent: track.title }), el('p', { className: 'muted', textContent: (track.uploader || 'SoundCloud') + length })), add);
  }

  async function search(text) {
    const link = detect(text) === 'soundcloud';
    if (!link && detect(text)) throw new Error('Ese enlace no es de SoundCloud. Pégalo en Inicio.');
    if (link && !isTrack(text)) throw new Error('Pega el enlace de una sola canción, no de una lista ni de un perfil.');
    if (!link) return (await fetchJson('/api/search?source=soundcloud&q=' + encodeURIComponent(text))).items;
    const info = await fetchJson('/api/info', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url: text }) });
    if (!info.duration) throw new Error('Ese enlace no es de una sola canción.');
    return [{ url: text, title: info.title, uploader: info.uploader, duration: info.duration, thumbnail: info.thumbnail }];
  }

  // Al borrar lo escrito en el buscador se quita la lista.
  $('#scQuery').oninput = () => {
    if ($('#scQuery').value.trim()) return;
    turn++;
    list.replaceChildren();
    note.textContent = '';
  };

  form.onsubmit = async event => {
    event.preventDefault();
    const text = $('#scQuery').value.trim(), mine = ++turn;
    if (!text) return;
    $('#scQuery').blur();
    list.replaceChildren();
    note.textContent = 'Buscando en SoundCloud…';
    try {
      const items = await search(text);
      if (mine !== turn) return;
      note.textContent = items.length ? 'Toca Añadir: se guarda en Auto DJ. Algunas canciones solo dejan 30 segundos.' : 'No encontré canciones con ese nombre.';
      list.replaceChildren(...items.map(row));
    } catch (error) {
      if (mine === turn) note.textContent = navigator.onLine ? error.message : 'Sin internet no se puede buscar en SoundCloud.';
    }
  };
})();
