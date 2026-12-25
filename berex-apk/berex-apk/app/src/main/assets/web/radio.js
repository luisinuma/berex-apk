'use strict';
// Radios del Perú en vivo. La lista sale del directorio público radio-browser.info.
(() => {
  const SERVERS = ['de1', 'de2', 'fi1'].map(n => `https://${n}.api.radio-browser.info`);
  const QUERY = '/json/stations/search?countrycode=PE&hidebroken=true&order=clickcount&reverse=true&limit=3000';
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
  let filter = 'all', current = null, loading = false, loaded = false;

  const isFavorite = station => favorites.some(f => f.id === station.id);

  function clean(list) {
    const seen = new Set();
    return list.map(s => ({
      id: String(s.stationuuid), name: String(s.name || '').trim().slice(0, 60), url: s.url_resolved || s.url,
      logo: /^https?:\/\//.test(s.favicon) ? s.favicon : '', state: String(s.state || '').trim(), tags: String(s.tags || '')
    })).filter(s => {
      const key = plain(s.name) + '|' + s.url;
      if (!s.name || !/^https?:\/\//.test(s.url) || seen.has(key)) return false;
      seen.add(key);
      return true;
    }).map(({ tags, ...s }) => ({ ...s, region: regionOf({ ...s, tags }) }));
  }

  async function load() {
    if (loading || loaded) return;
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
  }

  function logo(station) {
    const box = el('span', { className: 'radio-logo' }, el('b', { textContent: station.name.replace(/^radio\s+/i, '').slice(0, 2).toUpperCase() }));
    if (station.logo) box.append(el('img', { src: station.logo, alt: '', loading: 'lazy', onerror: e => e.target.remove() }));
    return box;
  }

  function visible() {
    const words = plain($('#radioSearch').value).trim();
    const pool = filter === 'fav' ? favorites : stations;
    return pool.filter(s => (filter === 'all' || filter === 'fav' || s.region === (filter === 'other' ? '' : filter))
      && (!words || plain(`${s.name} ${s.state}`).includes(words)));
  }

  function render() {
    const list = visible();
    $('#radioGrid').replaceChildren(...list.map(station => el('li', {},
      el('button', {
        type: 'button', className: station.id === current?.id ? 'on' : '', onclick: () => play(station)
      }, logo(station), el('span', { textContent: station.name })))));
    const status = loading ? 'Cargando emisoras…'
      : !stations.length && filter !== 'fav' ? 'No se pudo cargar la lista. Revisa tu internet.'
        : !list.length ? (filter === 'fav' ? 'Aún no tienes favoritas. Toca la estrella mientras escuchas.' : 'No se encontraron emisoras.')
          : `${list.length} emisoras`;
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

  function connect() {
    state('Conectando…');
    audio.src = current.url; // en vivo: siempre desde el momento actual
    audio.play().catch(() => { /* el error se muestra en la barra */ });
  }

  function play(station) {
    window.DJ?.pause();
    window.Mixer?.pause();
    if ($('#playerModal').open) $('#playerModal').close();
    current = station;
    if ('mediaSession' in navigator) {
      navigator.mediaSession.metadata = new MediaMetadata({ title: station.name, artist: 'Radio en vivo' });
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

  function close() {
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
    if (this !== audio && !this.muted && current) audio.pause();
    return before.apply(this, args);
  };

  audio.onplaying = () => { state('En vivo'); paintBar(); };
  audio.onwaiting = () => state('Conectando…');
  audio.onpause = () => { state('En pausa'); paintBar(); };
  audio.onerror = () => { if (audio.getAttribute('src')) state('Esta emisora no responde. Prueba otra.'); };

  $('#radioPlay').onclick = () => { if (audio.paused) play(current); else audio.pause(); };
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

  window.Radio = { play, close, regionOf };
})();
