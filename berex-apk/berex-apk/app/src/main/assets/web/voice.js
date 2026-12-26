'use strict';
// Órdenes por voz: se toca el botón, se habla y la app obedece.
(() => {
  const app = window.Android?.listen ? window.Android : null;
  if (!app) return;
  for (const button of $$('.phone-only')) button.hidden = false;
  const plain = text => String(text || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
  let before = { radio: false, dj: false };

  function listen() {
    setDrawer(false);
    // se calla todo para que el micrófono solo oiga la orden
    before = { radio: window.Radio.status().playing, dj: window.DJ.playing() };
    if (before.radio) window.Radio.toggle();
    window.DJ.pause();
    window.Mixer?.pause();
    app.listen();
  }

  function resume() {
    if (before.radio) window.Radio.toggle();
    else if (before.dj) $('#djPlay').click();
  }

  const answer = (text, then) => { toast(text); window.DJ.speak(text, then); };

  window.berexHeard = heard => {
    const said = plain(heard);
    if (!said) return resume();
    const songs = window.DJ.tracks().length;
    const inMusic = before.dj || (!before.radio && !!songs && (window.Car?.music() || !window.Radio.status().name));
    const onRadio = /\b(radio|emisora)\b/.test(said) || !inMusic;
    const music = () => { if (!songs) return answer('Primero añade canciones en Auto DJ.'); $('#djPlay').click(); };
    const station = name => window.Radio.find(name) || answer('No encontré esa radio.', resume);

    if (/^(pausa|pausar|para|detente|deten|detener|silencio|apaga|calla|stop)\b/.test(said)) return toast('En pausa.');
    if (/\bhora\b/.test(said)) return window.DJ.speak(window.DJ.timeWords(), resume);
    if (/\bmodo (de )?carro\b/.test(said)) { resume(); return window.Car?.open(); }
    const named = said.match(/\b(?:radio|emisora)\b(.*)/)?.[1].replace(/\b(siguiente|anterior|otra)\b/g, '').trim();
    if (named) return station(named);
    if (/\b(siguiente|otra|adelanta|cambia)\b/.test(said)) return onRadio ? window.Radio.step(1) : $('#djNext').click();
    if (/\b(anterior|atras|regresa)\b/.test(said)) return onRadio ? window.Radio.step(-1) : $('#djPrev').click();
    if (/\b(musica|canciones|auto ?dj)\b/.test(said)) return music();
    if (/\b(radio|emisora)\b/.test(said)) return window.Radio.toggle();
    if (/^(reproduce|reproducir|continua|continuar|sigue|play|dale)\b/.test(said)) {
      if (before.radio || before.dj) return resume();
      return inMusic ? music() : window.Radio.toggle();
    }
    if (/^(pon|poner|quiero escuchar|escuchar)\b/.test(said)) return station(said.replace(/^(pon|poner|quiero escuchar|escuchar)\b/, ''));
    answer('No entendí.', resume);
  };

  for (const button of $$('.voice-open')) button.onclick = listen;
})();
