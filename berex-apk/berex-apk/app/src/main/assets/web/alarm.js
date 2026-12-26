'use strict';
// Despertador con locutor: saluda, dice la hora y pone la radio o tu música.
(() => {
  const app = window.Android?.alarmSet ? window.Android : null;
  if (!app) return;
  const box = $('#carMode');
  let active = false, watchdog = 0;
  const two = n => String(n).padStart(2, '0');
  const saved = () => JSON.parse(app.alarmState());

  function paint() {
    const alarm = saved();
    const time = `${two(alarm.hour)}:${two(alarm.minute)}`;
    $('#alarmTime').value = time;
    $('#alarmSource').value = alarm.source;
    $('#alarmToggle').textContent = alarm.on ? 'Desactivar despertador' : 'Activar despertador';
    $('#alarmInfo').textContent = !alarm.on ? 'Desactivado.'
      : `Activado: todos los días a las ${time}.` + (alarm.opensAlone ? '' : ' Tu celular no deja que la app se abra sola: toca el aviso cuando suene.');
  }

  function set() {
    const [hour, minute] = $('#alarmTime').value.split(':').map(Number);
    if (!Number.isInteger(minute)) return toast('Elige la hora.', true);
    const problem = app.alarmSet(hour, minute, $('#alarmSource').value);
    if (problem) toast(problem, true);
    paint();
  }

  function done() {
    active = false;
    clearTimeout(watchdog);
    $('#carStop').hidden = true;
    app.alarmDone();
  }

  window.berexAlarm = (source, test = false) => {
    for (const dialog of $$('dialog[open]')) if (dialog !== box) dialog.close();
    window.DJ.pause();
    window.Mixer?.pause();
    if (window.Radio.status().playing) window.Radio.toggle();
    window.Car.open(source);
    active = true;
    $('#carStop').hidden = false;
    if (!test) app.alarmQuiet(); // la app ya responde: el tono deja paso a la voz

    let waited = 0;
    const start = () => {
      if (!active) return;
      // al abrirse de cero, las canciones guardadas tardan un momento en cargar
      if (source === 'music' && !window.DJ.tracks().length && waited++ < 10) return setTimeout(start, 500);
      if (source === 'music' && window.DJ.tracks().length) { if (!window.DJ.playing()) $('#djPlay').click(); }
      else if (!window.Radio.status().playing) window.Radio.toggle();
    };
    const hour = new Date().getHours();
    const hello = hour < 12 ? 'Buenos días' : hour < 19 ? 'Buenas tardes' : 'Buenas noches';
    window.DJ.speak(`${hello}. ${window.DJ.timeWords()}. Es hora de levantarse.`, start);

    // si al rato no suena nada (sin internet, por ejemplo), vuelve el tono
    clearTimeout(watchdog);
    if (!test) {
      watchdog = setTimeout(() => {
        if (active && !window.DJ.playing() && window.Radio.status().text !== 'En vivo') app.alarmRing();
      }, 35000);
    }
  };

  $('#carStop').onclick = () => {
    done();
    window.DJ.pause();
    if (window.Radio.status().playing) window.Radio.toggle();
    box.close();
  };
  box.addEventListener('click', () => clearTimeout(watchdog)); // si toca la pantalla, ya despertó
  box.addEventListener('close', () => { if (active) done(); });

  $('#alarmToggle').onclick = () => {
    if (!saved().on) return set();
    app.alarmOff();
    paint();
  };
  $('#alarmTime').onchange = $('#alarmSource').onchange = () => { if (saved().on) set(); };
  $('#alarmTest').onclick = () => window.berexAlarm($('#alarmSource').value, true);
  for (const button of $$('[data-go="alarm"]')) button.addEventListener('click', () => { if (saved().on) paint(); });
  paint();
})();
