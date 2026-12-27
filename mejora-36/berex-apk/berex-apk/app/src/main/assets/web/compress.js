'use strict';
// Comprimir un video del celular para que pese menos. Solo en la app.
(() => {
  const app = window.Android?.listen ? window.Android : null;
  if (!app) return;
  const mb = bytes => (bytes / 1048576).toFixed(1) + ' MB';
  let file = null, job = '', busy = false;

  const note = text => { $('#sqInfo').textContent = text; };
  function paint() {
    $('#sqStart').disabled = busy || !file;
    $('#sqCancel').hidden = !busy || !job;
    $('#sqFile').disabled = busy;
  }

  $('#sqFile').onchange = e => {
    const picked = e.target.files[0];
    e.target.value = '';
    if (!picked) return;
    if (picked.type && !picked.type.startsWith('video/')) return toast('Elige un archivo de video.', true);
    file = picked;
    $('#sqSave').hidden = true;
    note(`${file.name} · pesa ${mb(file.size)}`);
    paint();
  };

  async function run() {
    busy = true;
    job = '';
    $('#sqSave').hidden = true;
    app.keepScreenOn(true);
    paint();
    note('Preparando el video…');
    try {
      const level = $('#sqLevel').value;
      const sent = await (await fetch(`/api/compress?level=${level}&name=${encodeURIComponent(file.name)}`, { method: 'POST', body: file })).json();
      if (!sent.job) throw new Error(sent.error || 'No se pudo comprimir.');
      job = sent.job;
      paint();
      const started = Date.now();
      let state;
      do {
        note(`Comprimiendo… ${Math.round((Date.now() - started) / 1000)} s. Puede tardar varios minutos; no cierres la app.`);
        await new Promise(done => setTimeout(done, 2000));
        state = await (await fetch('/api/compress?job=' + job)).json();
        if (state.done === undefined) throw new Error(state.error || 'No se pudo comprimir.');
      } while (!state.done);
      if (state.error) throw new Error(state.error);
      if (state.after >= state.before) return note(`Este video ya pesa poco (${mb(state.before)}). Usa el original.`);
      note(`Antes: ${mb(state.before)} · Ahora: ${mb(state.after)} (${Math.round(100 - (state.after / state.before) * 100)} % menos)`);
      $('#sqSave').href = state.url;
      $('#sqSave').hidden = false;
    } catch (error) {
      note(error.message === 'Failed to fetch' ? 'No se pudo comprimir. Prueba con un video más corto.' : error.message);
    } finally {
      busy = false;
      job = '';
      app.keepScreenOn(false);
      paint();
    }
  }

  $('#sqStart').onclick = run;
  $('#sqCancel').onclick = () => fetch(`/api/compress?job=${job}&cancel=1`);
  paint();
})();
