'use strict';
// Aviso de versión nueva. Solo en la app del celular.
(() => {
  const app = window.Android?.checkUpdate ? window.Android : null;
  if (!app) return;
  let asked = false; // el usuario tocó "Actualizar app"
  let found = false; // ya se sabe que hay una nueva: no se vuelve a preguntar (ni a sonar)

  // La ventana y el fondo oscuro van siempre juntos.
  const popup = open => { $('#updateBox').hidden = !open; $('#updateShade').hidden = !open; };

  function show(newer, text) {
    popup(newer);
    $('#updateDot').hidden = !newer; // el icono amarillo se queda aunque toque "Luego"
    document.body.classList.toggle('has-update', newer);
    $('#updateText').textContent = text;
  }

  window.berexUpdate = (latest, installed) => {
    const newer = latest > installed;
    if (!latest && found && !asked) return; // sin internet: se deja la ventana como está
    found = newer;
    show(newer, `Ya salió la 1.${latest}. Tienes la 1.${installed}.`);
    $('#checkUpdate span').textContent = `Actualizar app (tienes la 1.${installed})`;
    if (asked && newer) { popup(false); app.downloadUpdate(); } // tocó el botón: se descarga de una vez
    if (asked && !newer) toast(latest ? `Ya tienes la última versión (1.${installed}).` : 'No se pudo comprobar. Revisa tu internet.', !latest);
    asked = false;
  };
  $('#updateNow').onclick = () => { popup(false); app.downloadUpdate(); };
  $('#updateLater').onclick = $('#updateShade').onclick = () => popup(false);
  $('#updateDot').onclick = () => popup($('#updateBox').hidden);
  $('#checkUpdate').hidden = false;
  $('#checkUpdate').onclick = () => { asked = true; setDrawer(false); app.checkUpdate(); };
  app.checkUpdate();
  // Con la app abierta se revisa cada medio minuto, y enseguida al volver a ella: la ventana sale junto con la notificación.
  let last = Date.now();
  const look = () => {
    if (document.hidden || found || Date.now() - last < 5000) return;
    last = Date.now();
    app.checkUpdate();
  };
  setInterval(look, 30000);
  document.addEventListener('visibilitychange', look);
})();
