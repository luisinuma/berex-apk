'use strict';
// Aviso de versión nueva. Solo en la app del celular.
(() => {
  const app = window.Android?.checkUpdate ? window.Android : null;
  if (!app) return;
  let asked = false; // el usuario tocó "Buscar actualización"

  window.berexUpdate = (latest, installed) => {
    const newer = latest > installed;
    $('#updateBox').hidden = !newer;
    $('#updateText').textContent = `Hay una nueva versión (1.${latest}). Tienes la 1.${installed}.`;
    if (asked && !newer) toast(latest ? `Ya tienes la última versión (1.${installed}).` : 'No se pudo comprobar. Revisa tu internet.', !latest);
    asked = false;
  };

  $('#updateNow').onclick = () => app.downloadUpdate();
  $('#updateLater').onclick = () => { $('#updateBox').hidden = true; };
  $('#checkUpdate').hidden = false;
  $('#checkUpdate').onclick = () => { asked = true; setDrawer(false); app.checkUpdate(); };
  if (app.testNotice) {
    $('#testNotice').hidden = false;
    $('#testNotice').onclick = () => { setDrawer(false); app.testNotice(); };
  }
  app.checkUpdate();
  // al volver a la app también se revisa, como mucho una vez por hora
  let last = Date.now();
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && Date.now() - last > 3600000) { last = Date.now(); app.checkUpdate(); }
  });
})();
