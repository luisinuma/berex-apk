'use strict';
// Radios del Perú en vivo. La lista sale del directorio público radio-browser.info.
(() => {
  const SERVERS = ['de1', 'de2', 'fi1'].map(n => `https://${n}.api.radio-browser.info`);
  const QUERY = '/json/stations/search?countrycode=PE&hidebroken=false&order=clickcount&reverse=true&limit=3000';
  const REGIONS = { costa: 'Costa', sierra: 'Sierra', selva: 'Selva' };
  // Primero las ciudades y después los departamentos, para acertar la región.
  const PLACES = [
    ['selva', 'tingo maria|satipo|chanchamayo|la merced|pichanaki|oxapampa|villa rica|quillabamba|jaen|bagua|iquitos|yurimaguas|nauta|requena|pucallpa|aguaytia|tarapoto|moyobamba|juanjui|tocache|puerto maldonado'],
    ['sierra', 'huaraz|caraz|chota|cutervo|huancayo|tarma|jauja|huanta|abancay|andahuaylas|sicuani|juliaca|ilave'],
    ['costa', 'chimbote|casma|huarmey|sullana|paita|talara|chiclayo|trujillo|chepen|huacho|huaral|barranca|canete|chincha|pisco|nazca|camana|mollendo|ilo'],
    ['costa', 'lima|callao|tumbes|piura|lambayeque|la libertad|ica|moquegua|tacna'],
    ['selva', 'loreto|ucayali|san martin|amazonas|madre de dios'],
    ['sierra', 'cajamarca|huanuco|pasco|junin|huancavelica|ayacucho|apurimac|cusco|cuzco|puno|arequipa|ancash']
  ];
  // Estas palabras también son nombres comunes de radios: solo valen si vienen como ubicación.
  const AMBIGUOUS = /^(la libertad|san martin|amazonas|la merced|junin|pasco|barranca|villa rica|ilo)$/;

  // Emisoras que no están en el directorio: el audio se busca en su página al tocarlas.
  const LOCAL = [
    ['oriente', 'Radio Oriente 99.5', 'Yurimaguas', 'http://app.roriente.org/'],
    ['rtvtotal', 'RTV Total 98.3', 'Yurimaguas', 'https://zeno.fm/radio/rtv-total-en-vivo/'],
    ['uranio', 'Uranio Radio 101.3', 'Yurimaguas', 'https://uranioradio.com/'],
    ['amazonia', 'Radio Amazonía 100.1', 'Yurimaguas', 'https://www.radioamazoniayurimaguas.com/'],
    ['lagunas', 'Radio Oriente Lagunas', 'Lagunas', 'https://app3.roriente.org/', 'http://app.roriente.org/'], // 5.º dato: de dónde sale el logo
    ['sanlorenzo', 'Radio Oriente San Lorenzo', 'San Lorenzo', 'https://app2.roriente.org/', 'http://app.roriente.org/'],
    ['ondat', 'Radio Onda T', 'Loreto', 'https://ondat.multiserviciospc911.com/'],
    ['caynarachi', 'La Voz del Caynarachi', 'San Martín', 'https://lvc.multiserviciospc911.com/']
  ];
  const found = store.get('berex.radio.found', {}); // direcciones de audio ya encontradas
  const local = LOCAL.map(([key, name, state, page, art]) => ({ id: 'local-' + key, name, state, page, art, url: found['local-' + key] || '', logo: '', region: 'selva' }));

  const plain = text => String(text || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

  function regionOf(station) {
    const location = [station.state, false], text = [`${station.name} ${station.tags}`, true];
    const cities = PLACES.slice(0, 3), areas = PLACES.slice(3);
    // Una ciudad (aunque venga en el nombre) es más precisa que el departamento.
    for (const [groups, [value, loose]] of [[cities, location], [cities, text], [areas, location], [areas, text]]) {
      const clean = plain(value);
      for (const [region, words] of groups) {
        for (const word of words.split('|')) {
          if (loose && AMBIGUOUS.test(word)) continue;
          if (new RegExp(`\\b${word}\\b`).test(clean)) return region;
        }
      }
    }
    return '';
  }

  const audio = new Audio();
  audio.preload = 'none';
  let stations = store.get('berex.radio.list', []);
  let favorites = store.get('berex.radio.fav', []); // se guardan completas
  let mine = store.get('berex.radio.mine', []); // las que agrega el usuario
  let filter = 'top', current = null, loading = false, loaded = false;
  let watchdog = 0, proxied = false, scanning = false;
  let inPage = false, captured = false; // suena desde la página de la emisora / ya se intentó sacar su audio
  const app = window.Android?.openStation ? window.Android : null; // solo en el celular

  function openPage(findIt) {
    clearTimeout(watchdog);
    audio.removeAttribute('src');
    audio.load();
    inPage = true;
    app.openStation(current.page, current.name, findIt);
    state('En su página. Toca aquí para verla.');
    paintBar();
  }

  function leavePage() {
    if (inPage) app.closeStation();
    inPage = false;
  }

  window.berexStation = url => {
    inPage = false;
    if (!current?.page) return;
    if (!url) return state('Detenida. Toca ▶ para volver a escuchar.');
    captured = true;
    found[current.id] = url;
    store.set('berex.radio.found', found);
    proxied = false;
    start(url);
  };

  let dead = new Set(store.get('berex.radio.dead', [])); // no respondieron la última vez
  const checked = store.get('berex.radio.checked', {}); // cuándo se probó cada una
  function mark(id, ok) {
    checked[id] = Date.now();
    if (ok === !dead.has(id)) return false;
    if (ok) dead.delete(id); else dead.add(id);
    store.set('berex.radio.dead', [...dead]);
    return true;
  }

  // Solo se muestran las que suenan. Las que no, se esconden hasta que vuelvan a responder.
  const shown = s => s.own || s.page || (!dead.has(s.id) && (!s.doubt || !!checked[s.id]));
  const playable = () => stations.filter(shown);
  const isFavorite = station => favorites.some(f => f.id === station.id);

  function clean(list) {
    const seen = new Set();
    return list.map(s => ({
      id: String(s.stationuuid), name: String(s.name || '').trim().slice(0, 60), url: s.url_resolved || s.url,
      logo: /^https?:\/\//.test(s.favicon) ? s.favicon : '', home: /^https?:\/\//.test(s.homepage) ? s.homepage : '', state: String(s.state || '').trim(), tags: String(s.tags || ''),
      doubt: s.lastcheckok === 0 // el directorio no la pudo abrir: solo se muestra si aquí sí responde
    })).filter(s => {
      const key = plain(s.name) + '|' + s.url;
      if (!s.name || !/^https?:\/\//.test(s.url) || seen.has(key)) return false;
      seen.add(key);
      return true;
    }).map(({ tags, ...s }) => ({ ...s, region: regionOf({ ...s, tags }) }));
  }

  async function load() {
    if (loading) return;
    if (loaded) return scan();
    loading = true;
    render();
    for (const server of SERVERS) {
      try {
        const reply = await fetch(server + QUERY, { signal: AbortSignal.timeout(10000) });
        if (!reply.ok) continue;
        const list = clean(await reply.json());
        if (!list.length) continue;
        stations = list;
        loaded = true;
        store.set('berex.radio.list', list);
        break;
      } catch { /* se prueba con otro servidor */ }
    }
    loading = false;
    render();
    scan();
  }

  /* ---------- cada emisora y cada icono, una sola vez ---------- */
  // "Radio Oxígeno 102.1 FM" y "Oxigeno" son la misma emisora.
  function sameName(name) {
    const full = plain(name).replace(/[^a-z0-9]+/g, ' ').trim();
    const short = plain(name).replace(/\b\d{2,3}[.,]\d{1,2}\b/g, ' ').replace(/[^a-z0-9]+/g, ' ')
      .replace(/\b(radio|emisora|fm|am|en vivo|online|on line|peru|lima)\b/g, ' ').replace(/\s+/g, ' ').trim().replace(/^la (?=\S{3})/, '');
    return short.length > 1 ? short : full;
  }
  const sameLink = url => String(url || '').toLowerCase().replace(/^https?:\/\/(www\.)?/, '').replace(/[/;]+$/, '');
  // Las redes sociales dan el mismo icono para todas: no sirven como logo.
  const SHARED = /(^|\.)(facebook|fb|instagram|twitter|x|youtube|youtu|tiktok|whatsapp|wa|google)\.(com|be|me|pe|com\.pe)$/;
  function ownPage(address) {
    try { return SHARED.test(new URL(address).hostname) ? '' : address; } catch { return ''; }
  }

  function unique(list) {
    const names = new Map(), links = new Map(), icons = new Set(), result = [];
    for (const one of list) {
      const name = sameName(one.name), url = sameLink(one.url);
      const kept = names.get(name) || (url && links.get(url));
      if (kept) { // repetida: solo se aprovecha lo que a la primera le falte
        if (!kept.logo && one.logo && !icons.has(sameLink(one.logo))) { kept.logo = one.logo; icons.add(sameLink(one.logo)); }
        if (!kept.region) kept.region = one.region;
        if (kept.page && !kept.url && one.url && ['', kept.region].includes(one.region)) kept.alt = one.url;
        continue;
      }
      const station = { ...one };
      names.set(name, station);
      if (url) links.set(url, station);
      result.push(station);
    }
    // Un mismo logo (o una misma página de donde sacarlo) solo se usa en la primera.
    icons.clear();
    const pages = new Set();
    for (const station of result) {
      const icon = sameLink(station.logo), page = ownPage(station.art || station.page || station.home || ''), at = sameLink(page);
      if (icon && icons.has(icon)) station.logo = '';
      else if (icon) icons.add(icon);
      station.picture = at && !pages.has(at) ? page : '';
      if (at) pages.add(at);
    }
    return result;
  }

  const everything = () => unique([...mine, ...local, ...playable()]);

  function logo(station) {
    // sin imagen: ficha de color propia de cada emisora, con sus iniciales y su frecuencia
    const words = station.name.replace(/^(la\s+)?radio\s+/i, '').replace(/\b\d{2,3}[.,]\d{1,2}\b|\b(fm|am|de|del|la|el)\b/gi, ' ')
      .split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    const initials = (words.length > 1 ? words[0][0] + words[1][0] : (words[0] || station.name).slice(0, 2)).toUpperCase();
    const dial = station.name.match(/\b\d{2,3}[.,]\d{1,2}\b/)?.[0];
    const box = el('span', { className: 'radio-logo' }, el('b', { textContent: initials }), el('small', { textContent: dial || 'RADIO' }));
    box.style.setProperty('--hue', [...station.name].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 360, 7));
    // primero la imagen directa; si no abre, la app la busca (también en la página de la emisora)
    const page = station.picture ?? ownPage(station.art || station.page || station.home || '');
    const query = (u, p) => u || p ? `/api/logo?u=${encodeURIComponent(u)}&page=${encodeURIComponent(p)}` : '';
    const sources = (station.official ? [query('', station.official), station.logo, query(station.logo, page)]
      : [station.logo, query(station.logo, page)]).filter(Boolean);
    let at = 0;
    if (sources.length) box.append(el('img', {
      src: sources[0], alt: '', loading: 'lazy', referrerPolicy: 'no-referrer',
      onerror: e => { if (++at < sources.length) e.target.src = sources[at]; else e.target.remove(); },
      onload: e => { if (e.target.naturalWidth < 16) e.target.remove(); } // imagen vacía: queda la ficha
    }));
    return box;
  }

  // Emisoras principales de la capital; la dirección de audio sale del directorio en vivo.
  // Las emisoras más reconocidas del país. El 3.er dato es su página oficial: de ahí salen el logo original
  // y, si el directorio no la tiene, también el audio. Se comparan sin "radio", "FM" ni frecuencia.
  const TOP = [
    ['RPP', 'rpp( noticias)?', 'https://rpp.pe/'], ['Onda Cero', 'onda ?cero', 'https://www.ondacero.com.pe/'],
    ['Radio Corazón', 'corazon', 'https://corazon.pe/'], ['Radio Moda', 'moda( te mueve)?', 'https://www.moda.com.pe/radioenvivo/'],
    ['La Zona', 'zona'], ['Studio 92', 'studio ?92', 'https://www.studio92.com/'],
    ['Ritmo Romántica', 'ritmo romantica', 'https://ritmoromantica.pe/radioenvivo'], ['La Karibeña', 'karibena'],
    ['Panamericana', 'panamericana', 'https://www.radiopanamericana.com/'], ['Nueva Q', 'nueva ?q'], ['Radiomar', '(radio)?mar( plus)?'],
    ['Exitosa', 'exitosa( noticias)?'], ['La Kalle', 'kalle'], ['Z Rock & Pop', 'z rock( (and )?pop)?'],
    ['La Inolvidable', 'inolvidable', 'https://www.lainolvidable.pe/radioenvivo/'], ['Oxígeno', 'oxigeno', 'https://www.oxigeno.com.pe/'],
    ['Radio Felicidad', 'felicidad', 'https://felicidad.com.pe/'], ['Radio Capital', 'capital', 'https://capital.com.pe/'],
    ['La Mega', 'mega( mix)?'], ['Radio Oasis', 'oasis( rock pop)?'], ['Doble Nueve', 'doble (nueve|9)'], ['Viva FM', 'viva'],
    ['Radio Mágica', 'magica'], ['Nuevo Tiempo', 'nuevo tiempo'], ['Perú Cumbia', 'peru cumbia'], ['Ovación', 'ovacion( deportes)?'],
    ['Radio Uno', 'uno'], ['Radio María', 'maria'], ['Perú Folk', 'peru ?folk'], ['Inca Sat', 'inca ?sat'], ['Radio Nova', 'nova'],
    ['San Borja', 'san borja( com)?'], ['Radio Éxito', 'exito'], ['RRi', 'rri'], ['Radio Nacional', 'nacional( del)?'],
    ['Radio Comas', 'comas'], ['Turbo Mix', '(grupo )?turbo mix'], ['Radio Élite', 'elite'], ['Filarmonía', 'filarmonia']
  ].map(([name, words, page]) => ({ name, match: new RegExp(`^(${words})$`), page }));
  const fromLima = s => /\b(lima|callao)\b/.test(plain(`${s.state} ${s.name}`));

  // De cada marca, una sola: primero la que suena y dice ser de Lima, y nunca la de sierra o selva.
  function top() {
    const pool = playable().filter(s => !['sierra', 'selva'].includes(s.region))
      .sort((a, b) => fromLima(b) - fromLima(a));
    const list = [], used = new Set();
    for (const { name, match, page } of TOP) {
      const same = pool.filter(s => match.test(sameName(s.name)));
      const one = same.find(s => !used.has(s.id));
      same.forEach(s => used.add(s.id));
      const art = page ? { official: page } : {};
      if (one) list.push({ ...one, ...art, name });
      // no está en el directorio: el audio se busca en su página al tocarla
      else if (page) {
        const id = 'top-' + plain(name).replace(/[^a-z0-9]+/g, '');
        list.push({ id, name, state: 'Lima', region: 'costa', page, url: found[id] || '', logo: '', ...art });
      }
    }
    return { list, used };
  }

  // La costa empieza por Lima: las principales, las demás de la capital y después el resto de la costa.
  function coast() {
    const { list, used } = top();
    const main = [...list, ...unique(playable().filter(s => fromLima(s) && !used.has(s.id)))];
    const have = new Set([...used, ...main.flatMap(s => [s.id, sameName(s.name)])]);
    const listed = s => have.has(s.id) || have.has(sameName(s.name));
    return [...main, ...everything().filter(s => s.region === 'costa' && !listed(s))];
  }

  function inFilter() {
    if (filter === 'fav') return unique(favorites);
    if (filter === 'top') return top().list;
    if (filter === 'costa') return coast();
    if (filter === 'all') return everything();
    if (filter !== 'other') return everything().filter(s => s.region === filter);
    const coastal = new Set(coast().flatMap(s => [s.id, sameName(s.name)])); // lo de Lima ya está en Costa
    return everything().filter(s => !s.region && !coastal.has(s.id) && !coastal.has(sameName(s.name)));
  }

  function visible() {
    const words = plain($('#radioSearch').value).trim();
    return inFilter().filter(s => !words || plain(`${s.name} ${s.state}`).includes(words));
  }

  let drawn = ''; // lo que ya está en pantalla, para no redibujar sin motivo

  function render() {
    const list = visible();
    drawn = list.map(s => s.id).join();
    $('#radioGrid').replaceChildren(...list.map(station => el('li', {},
      el('button', {
        type: 'button', className: station.id === current?.id ? 'on' : '',
        onclick: () => play(station)
      }, logo(station), el('span', { textContent: station.name })),
      station.own && el('button', {
        type: 'button', className: 'radio-del', textContent: '×', ariaLabel: 'Quitar ' + station.name, onclick: () => remove(station)
      }))));
    const status = loading ? 'Cargando emisoras…'
      : !stations.length && !list.length && filter !== 'fav' ? 'No se pudo cargar la lista. Revisa tu internet.'
        : !list.length ? (filter === 'fav' ? 'Aún no tienes favoritas. Toca la estrella mientras escuchas.' : 'No se encontraron emisoras.')
          : `${list.length} emisoras${scanning ? ' · buscando más señales…' : ''}`;
    $('#radioStatus').textContent = status;
    $('#radioRetry').hidden = loading || stations.length > 0;
  }

  const state = text => { if (current) $('#radioState').textContent = text; };

  function paintBar() {
    $('#radioBar').hidden = !current;
    document.body.classList.toggle('has-radio', !!current);
    if (!current) return;
    $('#radioName').textContent = current.name;
    $('#radioArt').replaceChildren(logo(current));
    UI.set($('#radioPlay'), audio.paused ? 'play' : 'pause', '');
    $('#radioPlay').setAttribute('aria-label', audio.paused ? 'Reproducir' : 'Pausar');
    $('#radioFav').setAttribute('aria-pressed', String(isFavorite(current)));
  }

  async function findAudio(link) {
    try {
      return (await (await fetch('/api/findstream?url=' + encodeURIComponent(link))).json()).url;
    } catch { return ''; }
  }

  async function connect() {
    const station = current;
    // las favoritas se guardan sin dirección fija: vale la última encontrada
    let url = station.page ? found[station.id] || station.alt : station.url;
    clearTimeout(watchdog);
    proxied = false;
    audio.removeAttribute('src');
    if (!url && station.page) {
      audio.load();
      state('Buscando el audio…');
      url = await findAudio(station.page);
      if (current !== station) return;
      if (!url) return app ? openPage(true) : state('No encontré el audio. Toca aquí para abrir su página.');
      found[station.id] = url;
      store.set('berex.radio.found', found);
    }
    start(url);
  }

  function start(url) {
    state('Conectando…');
    audio.src = url; // en vivo: siempre desde el momento actual
    audio.play().catch(() => { /* el error se muestra en la barra */ });
    clearTimeout(watchdog);
    watchdog = setTimeout(failed, 12000); // hay señales que se quedan calladas sin dar error
  }

  function failed() {
    clearTimeout(watchdog);
    if (!current || !audio.getAttribute('src')) return;
    if (!proxied) { // segundo intento: la app abre la señal como un reproductor de radio
      proxied = true;
      const url = current.page ? found[current.id] || current.alt : current.url;
      return start('/api/radio?url=' + encodeURIComponent(url));
    }
    audio.removeAttribute('src');
    audio.load();
    if (current.alt && !found[current.id]) { current.alt = ''; return connect(); } // queda buscar en su página
    if (mark(current.id, false)) render();
    if (!current.page) return state('Esta emisora no está transmitiendo. Prueba otra.');
    delete found[current.id]; // la próxima vez se vuelve a buscar
    store.set('berex.radio.found', found);
    // se busca dentro de su página; si esa dirección tampoco abre, se escucha desde la página
    if (app) return openPage(!captured);
    state('No responde. Toca aquí para abrir su página.');
  }

  function play(station) {
    window.DJ?.pause();
    window.Mixer?.pause();
    if ($('#playerModal').open) $('#playerModal').close();
    leavePage();
    captured = false;
    current = station;
    store.set('berex.radio.last', station);
    if ('mediaSession' in navigator) {
      navigator.mediaSession.metadata = new MediaMetadata({ title: station.name, artist: 'Radio en vivo',
        artwork: station.logo ? [{ src: station.logo }] : [] });
      const actions = { play: connect, pause: () => audio.pause(), previoustrack: () => step(-1), nexttrack: () => step(1) };
      for (const [name, handler] of Object.entries(actions)) navigator.mediaSession.setActionHandler(name, handler);
    }
    connect();
    paintBar();
    render();
  }

  function step(move) {
    const list = visible();
    if (!list.length) return;
    const at = list.findIndex(s => s.id === current?.id);
    play(list[at < 0 ? 0 : (at + move + list.length) % list.length]);
  }

  function remove(station) {
    mine = mine.filter(s => s.id !== station.id);
    favorites = favorites.filter(s => s.id !== station.id);
    store.set('berex.radio.mine', mine);
    store.set('berex.radio.fav', favorites);
    if (current?.id === station.id) close(); else render();
  }

  // La app prueba las señales sola: esconde las que no responden y suma las que vuelven.
  async function scan() {
    if (scanning) return;
    const old = Date.now() - 6 * 3600 * 1000;
    const first = new Set(visible().map(s => s.id));
    const list = stations.filter(s => s.url && !(checked[s.id] > old)).sort((a, b) => first.has(b.id) - first.has(a.id));
    if (!list.length) return;
    scanning = true;
    render();
    let next = 0, last = Date.now(), failed = [], offline = false, good = '';
    const answers = async url => (await (await fetch('/api/radiocheck?url=' + encodeURIComponent(url))).json()).ok;
    // Antes de dar por caídas a las que fallaron, se comprueba que la última buena siga respondiendo (hay internet).
    const settle = async () => {
      const ids = failed;
      failed = [];
      if (!ids.length) return;
      try {
        if (good && await answers(good)) return ids.forEach(id => mark(id, false));
      } catch { /* la app no respondió */ }
      offline = true;
    };
    const update = () => { if (visible().map(s => s.id).join() !== drawn) render(); };
    await Promise.all(Array.from({ length: 6 }, async () => {
      while (!offline && !document.hidden && next < list.length) {
        const station = list[next++];
        let ok = false;
        try {
          ok = await answers(station.url);
        } catch { offline = true; break; }
        if (ok) { good = station.url; mark(station.id, true); }
        else if (failed.push(station.id) >= 20) await settle();
        if (Date.now() - last > 2000) { last = Date.now(); update(); }
      }
    }));
    if (!offline) await settle();
    store.set('berex.radio.checked', checked);
    scanning = false;
    render();
  }

  function close() {
    clearTimeout(watchdog);
    leavePage();
    current = null;
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
    paintBar();
    render();
  }

  // Si empieza otro video o canción, la radio se detiene.
  const before = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function (...args) {
    if (this !== audio && !this.muted && current) { audio.pause(); leavePage(); }
    return before.apply(this, args);
  };

  audio.onplaying = () => {
    clearTimeout(watchdog);
    state('En vivo');
    paintBar();
    if (current && mark(current.id, true)) render();
  };
  audio.onwaiting = () => state('Conectando…');
  audio.onpause = () => {
    if (!audio.getAttribute('src')) return;
    clearTimeout(watchdog);
    state('En pausa');
    paintBar();
  };
  audio.onerror = () => { if (audio.getAttribute('src')) failed(); };
  $('.radio-info').onclick = () => {
    if (inPage) app.showStation();
    else if (current?.page && $('#radioState').textContent.includes('Toca aquí')) location.href = current.page;
  };

  $('#radioPlay').onclick = () => {
    if (inPage) app.showStation();
    else if (audio.paused) play(current); else audio.pause();
  };
  $('#radioPrev').onclick = () => step(-1);
  $('#radioNext').onclick = () => step(1);
  $('#radioClose').onclick = close;
  $('#radioFav').onclick = () => {
    favorites = isFavorite(current) ? favorites.filter(f => f.id !== current.id) : [...favorites, current];
    store.set('berex.radio.fav', favorites);
    paintBar();
    render();
  };
  $('#radioSearch').oninput = render;
  $('#radioRetry').onclick = load;
  for (const chip of $$('#radioChips button')) chip.onclick = () => {
    filter = chip.dataset.region;
    $$('#radioChips button').forEach(c => c.setAttribute('aria-pressed', String(c === chip)));
    render();
  };
  for (const button of $$('[data-go="radio"]')) button.addEventListener('click', load);

  // Para el Modo carro: la última escuchada, y adelante/atrás entre las favoritas.
  const car = {
    prepare: load,
    status: () => ({
      name: current?.name || '',
      text: current ? $('#radioState').textContent : '',
      playing: !!current && (inPage || (!audio.paused && !!audio.getAttribute('src')))
    }),
    toggle() {
      if (inPage) { leavePage(); return state('Detenida. Toca ▶ para volver a escuchar.'); }
      if (current && !audio.paused && audio.getAttribute('src')) return audio.pause();
      const station = current || store.get('berex.radio.last', null) || favorites[0] || visible()[0];
      if (station) play(station);
    },
    // Busca por nombre (o ciudad) entre favoritas, propias y todas, y la pone.
    find(query) {
      const words = plain(query).split(/\s+/).filter(w => w && !/^(radio|emisora|la|el|de|del|en|fm|pon)$/.test(w));
      if (!words.length) return '';
      const all = [...favorites, ...everything()];
      const has = text => words.every(w => plain(text).includes(w));
      const station = all.find(s => has(s.name)) || all.find(s => has(`${s.name} ${s.state}`));
      if (station) play(station);
      return station?.name || '';
    },
    step(move) {
      if (favorites.length < 2) return step(move);
      const at = favorites.findIndex(s => s.id === current?.id);
      play(favorites[at < 0 ? 0 : (at + move + favorites.length) % favorites.length]);
    }
  };

  car.duck = on => { audio.volume = on ? 0.2 : 1; };
  window.Radio = { play, close, regionOf, ...car };
})();
