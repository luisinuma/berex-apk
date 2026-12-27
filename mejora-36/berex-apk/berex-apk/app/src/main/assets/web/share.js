'use strict';
// Compartir la app: QR (fijo en index.html), enviar el enlace y copiarlo.
(() => {
  const link = $('#shareLink').textContent.trim();
  const note = text => { $('#shareInfo').textContent = text; };
  $('#shareSend').onclick = () => window.Android.share('Descarga BEREX TUBE: ' + link);
  $('#shareCopy').onclick = async () => {
    try {
      await navigator.clipboard.writeText(link);
      note('Enlace copiado.');
    } catch {
      getSelection().selectAllChildren($('#shareLink'));
      note('Mantén presionado el enlace y elige Copiar.');
    }
  };
})();
