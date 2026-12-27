'use strict';
// Aviso de versión nueva. Solo en la app del celular.
(() => {
  const app = window.Android?.checkUpdate ? window.Android : null;
  if (!app) return;
  let asked = false; // el usuario tocó "Actualizar app"

  function show(newer, text) {
    $('#updateBox').hidden = !newer;
    $('#updateDot').hidden = !newer; // el icono amarillo se queda aunque toque "Luego"
    document.body.classList.toggle('has-update', newer);
    $('#updateText').textContent = text;
  }

  window.berexUpdate = (latest, installed) => {
    const newer = latest > installed;
    show(newer, `Ya salió la 1.${latest}. Tienes la 1.${installed}.`);
    $('#checkUpdate span').textContent = `Actualizar app (tienes la 1.${installed})`;
    if (asked && newer) { $('#updateBox').hidden = true; app.downloadUpdate(); } // tocó el botón: se descarga de una vez
    if (asked && !newer) toast(latest ? `Ya tienes la última versión (1.${installed}).` : 'No se pudo comprobar. Revisa tu internet.', !latest);
    asked = false;
  };
  $('#updateNow').onclick = () => app.downloadUpdate();
  $('#updateLater').onclick = () => { $('#updateBox').hidden = true; };
  $('#updateDot').onclick = () => { $('#updateBox').hidden = !$('#updateBox').hidden; };
  $('#checkUpdate').hidden = false;
  $('#checkUpdate').onclick = () => { asked = true; setDrawer(false); app.checkUpdate(); };
  app.checkUpdate();
  // al volver a la app también se revisa, como mucho cada 10 minutos
  let last = Date.now();
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && Date.now() - last > 600000) { last = Date.now(); app.checkUpdate(); }
  });
})();
