'use strict';
// Ahorro de datos: video a 360p en vez de HD y descargas más livianas. Solo en la app.
(() => {
  const app = window.Android?.mobileData ? window.Android : null;
  if (!app) return;
  const mode = () => store.get('berex.saver', 'off');
  const active = () => mode() === 'always' || (mode() === 'auto' && app.mobileData());
  window.Saver = { active, param: () => active() ? '&low=1' : '' };

  function paint() {
    const on = active();
    $('#saverMode').value = mode();
    $('#saverState').textContent = on ? 'Ahora está ahorrando datos.'
      : mode() === 'auto' ? 'Estás con WiFi: los videos salen en HD.' : 'Apagado: los videos salen en HD.';
  }
  // Calidad que aparece elegida al descargar.
  function preset() {
    if (!active()) return;
    const type = selectedType();
    if (type === 'mp4') $('#quality').value = '360';
    if (type === 'mp3') $('#quality').value = '128';
  }

  $('#saverMode').onchange = () => {
    store.set('berex.saver', $('#saverMode').value);
    fillQualities();
    preset();
    paint();
  };
  // app.js ya rellenó la lista cuando cambia el formato: aquí solo se elige la liviana.
  $$('input[name="type"]').forEach(r => r.addEventListener('change', preset));
  $$('[data-go="saver"]').forEach(b => b.addEventListener('click', paint));
  paint();
  preset();
})();
