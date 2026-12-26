'use strict';
// Modo carro: pocos botones y muy grandes para la radio y la música. Solo en la app del celular.
(() => {
  const app = window.Android?.keepScreenOn ? window.Android : null;
  if (!app) return;
  const box = $('#carMode');
  let music = false, clock = 0, shown = '';

  function paint() {
    const radio = window.Radio.status();
    const empty = !window.DJ.tracks().length;
    const playing = music ? $('#djStage').classList.contains('spin') : radio.playing;
    const title = music ? (empty ? 'Sin canciones' : $('#djTitle').textContent.replace(/^Auto DJ$/, 'Tu música'))
      : radio.name || 'Radio';
    const text = music ? (empty ? 'Sal y añádelas en Auto DJ.' : playing ? 'Sonando' : 'Toca ▶ para escuchar')
      : radio.name ? radio.text : 'Toca ▶ para escuchar';
    $('#carTitle').textContent = title;
    $('#carText').textContent = text;
    const state = playing ? 'pause' : 'play';
    if (state !== shown) UI.set($('#carPlay'), shown = state, '');
    $('#carRadio').setAttribute('aria-pressed', String(!music));
    $('#carMusic').setAttribute('aria-pressed', String(music));
  }

  const act = (onRadio, onMusic) => () => {
    if (!music) window.Radio[onRadio[0]](...onRadio.slice(1));
    else if (window.DJ.tracks().length) $(onMusic).click();
    setTimeout(paint, 100);
  };

  function open(source) {
    setDrawer(false);
    // empieza en lo que está sonando, o en lo que pida el despertador
    music = typeof source === 'string' ? source === 'music' : $('#djStage').classList.contains('spin');
    window.Radio.prepare();
    paint();
    if (box.open) return;
    box.showModal();
    app.keepScreenOn(true);
    clock = setInterval(paint, 500);
  }

  box.addEventListener('close', () => { // también con el botón atrás del celular
    clearInterval(clock);
    app.keepScreenOn(false);
  });
  for (const button of $$('.car-open')) { button.hidden = false; button.onclick = open; }
  window.Car = { open, music: () => box.open && music };
  $('#carExit').onclick = () => box.close();
  $('#carRadio').onclick = () => { music = false; paint(); };
  $('#carMusic').onclick = () => { music = true; paint(); };
  $('#carPlay').onclick = act(['toggle'], '#djPlay');
  $('#carPrev').onclick = act(['step', -1], '#djPrev');
  $('#carNext').onclick = act(['step', 1], '#djNext');
})();
