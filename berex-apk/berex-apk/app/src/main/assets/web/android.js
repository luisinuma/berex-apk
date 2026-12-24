'use strict';
/* Ajustes para la APK: portapapeles, guardar archivos, compartir y botón atrás. */
(() => {
  const read = async () => Android.clipboard();
  if (navigator.clipboard) navigator.clipboard.readText = read;
  else Object.defineProperty(navigator, 'clipboard', { value: { readText: read, writeText: async () => {} } });

  // "Guardar archivo" copia a Descargas del celular.
  document.addEventListener('click', async e => {
    const link = e.target.closest?.('a[href]');
    const href = link?.getAttribute('href') || '';
    if (href.startsWith('/files/')) {
      e.preventDefault();
      Android.save(href);
    } else if (href.startsWith('blob:')) {
      e.preventDefault();
      const name = link.download || 'mi_mix.webm';
      const reader = new FileReader();
      reader.onload = () => Android.saveBlob(name, reader.result.split(',')[1]);
      reader.readAsDataURL(await (await fetch(href)).blob());
    }
  }, true);

  window.berexShare = url => {
    go('home');
    document.getElementById('url').value = url;
    onUrlInput();
    analyze();
  };

  window.berexBack = () => {
    const dialog = document.querySelector('dialog[open]:not(.mini)');
    if (dialog) { dialog.close(); return true; }
    if (document.getElementById('drawer').classList.contains('open')) { setDrawer(false); return true; }
    if (document.body.classList.contains('mixing')) { document.getElementById('fullBtn').click(); return true; }
    if (document.getElementById('view-home').hidden) { go('home'); return true; }
    return false;
  };

  document.getElementById('phoneBtn').hidden = true;
  if (!window.speechSynthesis) document.getElementById('djAnnounce').closest('label').hidden = true;
})();
