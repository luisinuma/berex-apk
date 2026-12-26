'use strict';
// Cine: tráilers que cambian cada semana y clásicos de dominio público (usan el buscador y reproductor de la app).
(() => {
  const GENRES = {
    estrenos: 'películas', terror: 'películas de terror', accion: 'películas de acción',
    comedia: 'películas de comedia', drama: 'películas de drama', animacion: 'películas animadas', series: 'series'
  };
  // Obras en dominio público: se pueden ver completas libremente.
  const CLASSICS = [
    ['terror', 'La noche de los muertos vivientes', 'Night of the Living Dead', 1968],
    ['terror', 'La casa de la colina embrujada', 'House on Haunted Hill', 1959],
    ['terror', 'El carnaval de las almas', 'Carnival of Souls', 1962],
    ['terror', 'Nosferatu', 'Nosferatu', 1922],
    ['terror', 'El último hombre sobre la Tierra', 'The Last Man on Earth', 1964],
    ['accion', 'Charada', 'Charade', 1963],
    ['accion', 'El maquinista de La General', 'The General', 1926],
    ['drama', 'Con las horas contadas', 'D.O.A.', 1950],
    ['drama', 'El desvío', 'Detour', 1945],
    ['drama', 'Serenata nostálgica', 'Penny Serenade', 1941],
    ['comedia', 'Luna nueva', 'His Girl Friday', 1940],
    ['comedia', 'La tiendita de los horrores', 'The Little Shop of Horrors', 1960],
    ['comedia', 'El gran McLintock', 'McLintock!', 1963],
    ['comedia', 'El hombre mosca', 'Safety Last!', 1923],
    ['comedia', 'El moderno Sherlock Holmes', 'Sherlock Jr.', 1924],
    ['comedia', 'Al servicio de las damas', 'My Man Godfrey', 1936],
    ['animacion', 'Los viajes de Gulliver', "Gulliver's Travels", 1939]
  ];
  let genre = 'estrenos', request = 0;

  // Número de semana: con él cambia la búsqueda y el orden cada lunes.
  const week = () => Math.floor((Date.now() / 86400000 + 3) / 7);
  const rotate = list => list.length ? [...list.slice(week() % list.length), ...list.slice(0, week() % list.length)] : list;

  function query() {
    const year = new Date().getFullYear(), what = GENRES[genre];
    return [`tráiler oficial español latino ${what} ${year}`, `estrenos de ${what} ${year} tráiler oficial`,
      `nuevas ${what} ${year} tráiler doblado`, `próximos estrenos ${what} tráiler oficial ${year + 1}`][week() % 4];
  }

  const card = (item, label) => el('li', {}, el('button', { type: 'button', onclick: () => watchVideo(item) },
    el('span', { className: 'cine-thumb' }, item.thumbnail && el('img', { src: item.thumbnail, alt: '', loading: 'lazy', referrerPolicy: 'no-referrer' })),
    el('span', { textContent: label || item.title })));

  function classics() {
    const list = rotate(CLASSICS.filter(c => genre === 'estrenos' || c[0] === genre));
    $('#cineClassicsBox').hidden = !list.length;
    $('#cineClassics').replaceChildren(...list.map(([, title, original, year]) => el('li', {},
      el('button', { type: 'button', onclick: () => { $('#query').value = `${original} ${year} película completa subtitulada español`; go('videos'); choose($('#query').value); } },
        el('strong', { textContent: title }), el('span', { textContent: String(year) })))));
  }

  async function load() {
    const mine = ++request, key = `berex.cine.${genre}`, saved = store.get(key, null);
    classics();
    if (saved?.week === week()) return show(saved.items);
    $('#cineTrailers').replaceChildren();
    $('#cineNote').textContent = 'Cargando…';
    try {
      await checkBackend();
      const data = await fetchJson(`/api/search?kind=videos&page=1&q=${encodeURIComponent(query())}`);
      // solo tráilers: fuera videos largos, resúmenes y películas subidas sin permiso
      const items = data.items.filter(i => i.kind === 'video' && i.duration > 0 && i.duration <= 420).slice(0, 12);
      if (items.length) store.set(key, { week: week(), items });
      if (mine === request) show(items);
    } catch {
      if (mine === request) show(saved?.items || []);
    }
  }

  function show(items) {
    $('#cineNote').textContent = items.length ? '' : 'No se pudo cargar. Revisa tu internet y toca otra vez el género.';
    $('#cineTrailers').replaceChildren(...items.map(item => card(item)));
  }

  for (const chip of $$('#cineChips button')) chip.onclick = () => {
    genre = chip.dataset.genre;
    $$('#cineChips button').forEach(c => c.setAttribute('aria-pressed', String(c === chip)));
    load();
  };
  for (const button of $$('[data-go="cine"]')) button.addEventListener('click', load);
})();
