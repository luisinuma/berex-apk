'use strict';
// Aviso de versión nueva. Solo en la app del celular.
(() => {
  const app = window.Android?.checkUpdate ? window.Android : null;
  if (!app) return;
  let asked = false; // el usuario tocó "Buscar actualización"

  let preview = false; // la ventana se está viendo como prueba

  function show(newer, text) {
    $('#updateBox').hidden = !newer;
    $('#updateDot').hidden = !newer; // el icono amarillo se queda aunque toque "Luego"
    document.body.classList.toggle('has-update', newer);
    $('#updateText').textContent = text;
  }

  window.berexUpdate = (latest, installed) => {
    const newer = latest > installed;
    preview = false;
    show(newer, `Ya salió la 1.${latest}. Tienes la 1.${installed}.`);
    if (asked && !newer) toast(latest ? `Ya tienes la última versión (1.${installed}).` : 'No se pudo comprobar. Revisa tu internet.', !latest);
    asked = false;
  };
  window.berexUpdatePreview = () => {
    preview = true;
    show(true, 'Es una prueba: así avisará cuando salga una versión nueva.');
  };

  const close = () => { if (preview) show(false, ''); else $('#updateBox').hidden = true; preview = false; };
  $('#updateNow').onclick = () => { if (preview) close(); else app.downloadUpdate(); };
  $('#updateLater').onclick = close;
  $('#updateDot').onclick = () => { $('#updateBox').hidden = !$('#updateBox').hidden; };
  $('#checkUpdate').hidden = false;
  $('#checkUpdate').onclick = () => { asked = true; setDrawer(false); app.checkUpdate(); };
  if (app.testNotice) {
    $('#testNotice').hidden = false;
    $('#testNotice').onclick = () => { setDrawer(false); app.testNotice(); };
  }
  app.checkUpdate();
  // al volver a la app también se revisa, como mucho cada 10 minutos
  let last = Date.now();
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && Date.now() - last > 600000) { last = Date.now(); app.checkUpdate(); }
  });
})();
