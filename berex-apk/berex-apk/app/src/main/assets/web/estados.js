'use strict';
// Estados de WhatsApp dentro de la app. Solo en el celular: Android entrega los archivos.
(() => {
  const app = window.Android?.statusLoad ? window.Android : null;
  let kind = 'all', items = [];

  function render() {
    const list = items.filter(i => kind === 'all' || i.video === (kind === 'video'));
    $('#statusGrid').replaceChildren(...list.map(item => el('li', {},
      el('button', { type: 'button', ariaLabel: item.video ? 'Ver video' : 'Ver foto', onclick: () => open(item) },
        item.video ? el('video', { src: item.url + '?play=1#t=0.5', muted: true, playsInline: true, preload: 'metadata' })
          : el('img', { src: item.url + '?play=1', alt: '', loading: 'lazy' }),
        item.video && el('b', { textContent: '▶' })))));
  }

  function open(item) {
    const view = item.video ? el('video', { src: item.url + '?play=1', controls: true, autoplay: true, playsInline: true })
      : el('img', { src: item.url + '?play=1', alt: 'Estado' });
    $('#statusView').replaceChildren(view);
    $('#statusSave').onclick = () => app.save(item.url);
    $('#statusDialog').showModal();
  }

  window.berexStatuses = data => {
    items = data.items;
    $('#statusConnect').hidden = data.connected;
    $('#statusTools').hidden = !data.connected;
    $('#statusNote').textContent = data.error || (!data.connected ? ''
      : items.length ? `${items.length} estados` : 'No hay estados todavía. Ábrelos una vez en WhatsApp y vuelve aquí.');
    render();
  };

  function refresh() {
    if (!app) {
      $('#statusConnect').hidden = true;
      $('#statusNote').textContent = 'Los estados solo se pueden ver en la aplicación del celular.';
      return;
    }
    app.statusLoad();
  }

  for (const button of $$('[data-go="status"]')) button.addEventListener('click', refresh);
  document.addEventListener('visibilitychange', () => { if (!document.hidden && !$('#view-status').hidden) refresh(); });
  $('#statusAllow').onclick = () => app.statusAllow(false);
  $('#statusBusiness').onclick = () => app.statusAllow(true);
  $('#statusRefresh').onclick = refresh;
  $('#statusOther').onclick = () => { $('#statusConnect').hidden = false; };
  $('#statusClose').onclick = () => $('#statusDialog').close();
  $('#statusDialog').addEventListener('close', () => { $('#statusView video')?.pause(); $('#statusView').replaceChildren(); });
  for (const chip of $$('#statusChips button')) chip.onclick = () => {
    kind = chip.dataset.kind;
    $$('#statusChips button').forEach(c => c.setAttribute('aria-pressed', String(c === chip)));
    render();
  };
})();
