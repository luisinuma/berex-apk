'use strict';
// Cine: plataforma propia con películas y series de dominio público. Los videos son archivos de
// Internet Archive que se reproducen aquí dentro, en el reproductor de Cine.
(() => {
  const GENRES = [['terror', 'Terror'], ['accion', 'Acción y suspenso'], ['comedia', 'Comedia'], ['drama', 'Drama'],
    ['ficcion', 'Ciencia ficción'], ['oeste', 'Oeste'], ['animacion', 'Animación'], ['series', 'Series']];
  // género, título en español, título original, año, de qué trata
  const FILMS = [
    ['terror', 'La noche de los muertos vivientes', 'Night of the Living Dead', 1968, 'Un grupo se atrinchera en una casa mientras los muertos se levantan.'],
    ['terror', 'La casa de la colina embrujada', 'House on Haunted Hill', 1959, 'Un millonario paga a quien pase la noche en una mansión.'],
    ['terror', 'El carnaval de las almas', 'Carnival of Souls', 1962, 'Tras un accidente, una organista es perseguida por una presencia.'],
    ['terror', 'Nosferatu', 'Nosferatu', 1922, 'El vampiro que inició el cine de terror. Muda.'],
    ['terror', 'El último hombre sobre la Tierra', 'The Last Man on Earth', 1964, 'El único sobreviviente de una plaga lucha cada noche.'],
    ['terror', 'La legión de los hombres sin alma', 'White Zombie', 1932, 'Un hechicero convierte a sus víctimas en zombis.'],
    ['terror', 'Demencia 13', 'Dementia 13', 1963, 'Crímenes en un castillo familiar.'],
    ['terror', 'El fantasma de la ópera', 'The Phantom of the Opera', 1925, 'Un hombre desfigurado acecha el teatro. Muda.'],
    ['accion', 'Charada', 'Charade', 1963, 'Una viuda es perseguida por una fortuna escondida.'],
    ['accion', 'El maquinista de La General', 'The General', 1926, 'Persecución en tren durante una guerra. Muda.'],
    ['accion', 'Con las horas contadas', 'D.O.A.', 1950, 'Un hombre envenenado busca a su asesino.'],
    ['accion', 'El extraño', 'The Stranger', 1946, 'Un investigador sigue a un criminal escondido en un pueblo.'],
    ['accion', 'El autoestopista', 'The Hitch-Hiker', 1953, 'Dos amigos recogen a un asesino en la carretera.'],
    ['accion', 'El malvado Zaroff', 'The Most Dangerous Game', 1932, 'Un cazador persigue personas en su isla.'],
    ['comedia', 'Luna nueva', 'His Girl Friday', 1940, 'Un editor intenta recuperar a su mejor reportera.'],
    ['comedia', 'La tiendita de los horrores', 'The Little Shop of Horrors', 1960, 'Una planta que come personas en una florería.'],
    ['comedia', 'El gran McLintock', 'McLintock', 1963, 'Comedia vaquera con John Wayne.'],
    ['comedia', 'El hombre mosca', 'Safety Last', 1923, 'Harold Lloyd trepa un edificio. Muda.'],
    ['comedia', 'El moderno Sherlock Holmes', 'Sherlock Jr', 1924, 'Buster Keaton entra en la pantalla de cine. Muda.'],
    ['comedia', 'La quimera del oro', 'The Gold Rush', 1925, 'Chaplin busca fortuna en la nieve. Muda.'],
    ['drama', 'Serenata nostálgica', 'Penny Serenade', 1941, 'La historia de un matrimonio y su hija.'],
    ['drama', 'El desvío', 'Detour', 1945, 'Un viaje por carretera que se tuerce.'],
    ['drama', 'Juan Nadie', 'Meet John Doe', 1941, 'Un hombre común se vuelve símbolo de un país.'],
    ['drama', 'Nace una estrella', 'A Star Is Born', 1937, 'El ascenso de una actriz en Hollywood.'],
    ['ficcion', 'El cerebro que no quería morir', 'The Brain That Wouldn\'t Die', 1962, 'Un cirujano mantiene viva una cabeza.'],
    ['ficcion', 'Adolescentes del espacio', 'Teenagers from Outer Space', 1959, 'Unos visitantes quieren criar monstruos en la Tierra.'],
    ['ficcion', 'Plan 9 del espacio exterior', 'Plan 9 from Outer Space', 1957, 'Extraterrestres que reviven muertos.'],
    ['oeste', 'El ángel y el pistolero', 'Angel and the Badman', 1947, 'Un forajido herido es cuidado por una joven.'],
    ['oeste', 'El forajido', 'The Outlaw', 1943, 'La leyenda de Billy the Kid.'],
    ['animacion', 'Los viajes de Gulliver', 'Gulliver\'s Travels', 1939, 'El gigante que llega al país de los diminutos.'],
    ...[['The Mad Scientist', 1], ['The Mechanical Monsters', 2], ['Billion Dollar Limited', 3], ['The Arctic Giant', 4], ['The Bulleteers', 5], ['The Magnetic Telescope', 6]]
      .map(([name, n]) => ['series', `Superman, capítulo ${n}`, `Superman ${name}`, 1941, 'Dibujos animados clásicos de Superman.', 240]),
    ...[['Cunningham Heritage', 1], ['Lady Beryl', 2], ['Pennsylvania Gun', 3], ['Texas Cowgirl', 4], ['Belligerent Ghost', 5]]
      .map(([name, n]) => ['series', `Sherlock Holmes, capítulo ${n}`, `Sherlock Holmes ${name}`, 1954, 'Serie de detectives de los años 50.', 1000])
  ].map(([genre, title, original, year, about, seconds]) => ({
    genre, title, original, year, about, key: `${original} ${year}`,
    min: seconds || 2400, episode: genre === 'series'
  }));

  const art = store.get('berex.cine.art', {});      // portada: identificador en el archivo
  const files = store.get('berex.cine.files', {});  // video ya encontrado
  let seen = store.get('berex.cine.seen', {});      // minuto donde quedó cada película
  let genre = 'all', current = null, choices = [], turn = 0;

  // Cada semana cambian la portada y el orden.
  const week = () => Math.floor((Date.now() / 86400000 + 3) / 7);
  const rotate = (list, by = week()) => list.length ? [...list.slice(by % list.length), ...list.slice(0, by % list.length)] : list;
  const simple = text => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

  const json = async url => {
    const reply = await fetch(url, { signal: AbortSignal.timeout(15000) });
    if (!reply.ok) throw new Error('sin respuesta');
    return reply.json();
  };

  /** Copias de la película en el archivo, de la más vista a la menos. */
  async function search(film) {
    const words = simple(film.original);
    const title = film.episode ? `title:(${words.split(' ').join(' AND ')})` : `title:("${words}")`;
    const queries = film.episode ? [title] : [`${title} AND collection:feature_films`, `${title} AND year:${film.year}`];
    const found = [];
    for (const q of queries) {
      const url = 'https://archive.org/advancedsearch.php?fl[]=identifier&fl[]=title&sort[]=downloads+desc&rows=8&output=json&q='
        + encodeURIComponent(`${q} AND mediatype:movies`);
      const docs = (await json(url)).response.docs.filter(d => !/trailer|preview|clip|review|riff|remix/i.test(`${d.identifier} ${d.title}`));
      for (const d of docs) if (!found.includes(d.identifier)) found.push(d.identifier);
      if (found.length >= 3) break;
    }
    return found;
  }

  const length = text => String(text || '').split(':').reduce((t, n) => t * 60 + Number(n), 0);

  /** El MP4 completo más liviano (abre antes en el celular). */
  async function videoOf(id, film) {
    const data = await json('https://archive.org/metadata/' + encodeURIComponent(id));
    const full = (data.files || []).filter(f => /\.mp4$/i.test(f.name) && f.private !== 'true'
      && (f.length ? length(f.length) >= film.min : Number(f.size) >= film.min * 40000));
    if (!full.length) return '';
    full.sort((a, b) => Number(a.size) - Number(b.size));
    const file = full.find(f => Number(f.size) >= film.min * 40000) || full[full.length - 1];
    return `https://archive.org/download/${encodeURIComponent(id)}/${file.name.split('/').map(encodeURIComponent).join('/')}`;
  }

  /* ---------- portadas: se buscan de a pocas y se recuerdan ---------- */
  const waiting = [];
  let workers = 0;
  function paintArt(film) {
    for (const box of $$(`#view-cine [data-film="${CSS.escape(film.key)}"]`)) {
      if (!art[film.key] || box.querySelector('img')) continue;
      box.append(el('img', { src: 'https://archive.org/services/img/' + encodeURIComponent(art[film.key]), alt: '', loading: 'lazy', onerror() { this.remove(); } }));
    }
  }
  async function work() {
    while (waiting.length) {
      const film = waiting.shift();
      try {
        const [first] = await search(film);
        if (first) { art[film.key] = first; store.set('berex.cine.art', art); paintArt(film); }
      } catch { /* queda la portada de color */ }
    }
    workers--;
  }
  function wantArt(film) {
    if (art[film.key] || waiting.includes(film)) return;
    waiting.push(film);
    if (workers < 3) { workers++; work(); }
  }

  /* ---------- catálogo ---------- */
  function poster(film) {
    const box = el('span', { className: 'poster' }, el('b', { textContent: film.title }));
    box.dataset.film = film.key;
    box.style.setProperty('--hue', [...film.title].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 360, 7));
    return box;
  }

  const card = film => el('li', {}, el('button', { type: 'button', ariaLabel: film.title, onclick: () => open(film) },
    poster(film), el('span', { className: 'poster-title', textContent: film.title }), el('small', { textContent: String(film.year) })));

  const row = (name, list) => list.length
    ? el('section', {}, el('h3', { textContent: name }), el('ul', { className: genre === 'all' ? 'cine-row' : 'cine-wall' }, ...list.map(card)))
    : null;

  function render() {
    const featured = rotate(FILMS.filter(f => !f.episode), week() * 7)[0];
    $('#cineHero').hidden = genre !== 'all';
    $('#cineHeroArt').replaceChildren(poster(featured));
    $('#cineHeroTitle').textContent = featured.title;
    $('#cineHeroAbout').textContent = `${featured.year} · ${featured.about}`;
    $('#cineHeroPlay').onclick = () => open(featured);
    const rows = [];
    if (genre === 'all') {
      rows.push(row('Seguir viendo', FILMS.filter(f => seen[f.key])));
      rows.push(row('Destacadas de la semana', rotate(FILMS.filter(f => !f.episode), week() * 7 + 1).slice(0, 8)));
    }
    for (const [id, name] of GENRES) {
      if (genre === 'all' || genre === id) {
        const list = FILMS.filter(f => f.genre === id);
        rows.push(row(name, id === 'series' ? list : rotate(list)));
      }
    }
    $('#cineRows').replaceChildren(...rows.filter(Boolean));
    for (const film of new Set([featured, ...FILMS.filter(f => genre === 'all' || f.genre === genre)])) { wantArt(film); paintArt(film); }
  }

  /* ---------- reproductor de Cine ---------- */
  const video = $('#cineVideo');
  const note = text => { $('#cineStatus').textContent = text; };

  async function open(film) {
    window.DJ?.pause();
    window.Mixer?.pause();
    if ($('#playerModal').open) $('#playerModal').close();
    current = film;
    choices = [];
    turn = 0;
    $('#cineTitle').textContent = `${film.title} (${film.year})`;
    $('#cineAbout').textContent = film.about;
    video.removeAttribute('src');
    video.load();
    if (!$('#cineDialog').open) $('#cineDialog').showModal();
    note('Cargando…');
    if (files[film.key]) return start(files[film.key]);
    try {
      choices = await search(film);
    } catch { return current === film && note('No se pudo cargar. Revisa tu internet e inténtalo otra vez.'); }
    if (current === film) next();
  }

  /** Prueba con la siguiente copia hasta que una abra. */
  async function next() {
    const film = current;
    while (turn < choices.length && turn < 6) {
      const id = choices[turn++];
      let url = '';
      try { url = await videoOf(id, film); } catch { /* se prueba con otra */ }
      if (current !== film) return;
      if (!url) continue;
      art[film.key] ||= id;
      return start(url);
    }
    note('Esta película no está disponible ahora. Prueba con otra.');
  }

  function start(url) {
    video.dataset.url = url;
    if ('mediaSession' in navigator) {
      navigator.mediaSession.metadata = new MediaMetadata({ title: current.title, artist: 'Cine' });
      const actions = { play: () => video.play(), pause: () => video.pause(), previoustrack: null, nexttrack: null };
      for (const [name, handler] of Object.entries(actions)) navigator.mediaSession.setActionHandler(name, handler);
    }
    video.src = url;
    if (seen[current.key]) video.currentTime = seen[current.key];
    video.play().catch(() => { /* queda el botón de reproducir */ });
  }

  video.onplaying = () => {
    note('');
    files[current.key] = video.dataset.url;
    store.set('berex.cine.files', files);
  };
  video.onwaiting = () => note('Cargando…');
  video.onerror = async () => {
    if (!current || !video.getAttribute('src')) return;
    const film = current;
    delete files[film.key];
    store.set('berex.cine.files', files);
    if (!choices.length) {
      try { choices = await search(film); turn = 0; } catch { /* sin lista */ }
      if (current !== film) return;
    }
    next();
  };
  let saved = 0;
  video.ontimeupdate = () => {
    if (!current || Math.abs(video.currentTime - saved) < 5) return;
    saved = video.currentTime;
    const almostDone = video.duration && saved > video.duration * 0.95;
    if (saved < 60 || almostDone) delete seen[current.key]; else seen[current.key] = Math.floor(saved);
    store.set('berex.cine.seen', seen);
  };

  $('#cineClose').onclick = () => $('#cineDialog').close();
  $('#cineFull').onclick = () => video.requestFullscreen?.().catch(() => {});
  $('#cineDialog').addEventListener('close', () => {
    current = null;
    video.pause();
    video.removeAttribute('src');
    video.load();
    render();
  });
  for (const chip of $$('#cineChips button')) chip.onclick = () => {
    genre = chip.dataset.genre;
    $$('#cineChips button').forEach(c => c.setAttribute('aria-pressed', String(c === chip)));
    render();
  };
  for (const button of $$('[data-go="cine"]')) button.addEventListener('click', render);
})();
