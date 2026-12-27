'use strict';
/* Efectos de consola para un plato (Web Audio). DeckFx(ctx) -> { input, output, set(id, ajustes), mix(nivel) }.
   ajustes: { time: segundos que dura el efecto según el ritmo, level: 0..1 }. Uno a la vez; set('') lo apaga. */
window.DeckFx = ctx => {
  const input = ctx.createGain(), output = ctx.createGain(), dry = ctx.createGain(), wet = ctx.createGain();
  input.connect(dry).connect(output);
  wet.gain.value = 0;
  wet.connect(output);
  let live = null, room = null;

  const gain = value => { const g = ctx.createGain(); g.gain.value = value; return g; };
  const delay = (max, time) => { const d = ctx.createDelay(max); d.delayTime.value = time; return d; };
  // Oscilador lento que mueve un parámetro: "period" es lo que tarda una vuelta.
  function wobble(fx, period, depth, params, type = 'sine') {
    const lfo = ctx.createOscillator(), amount = gain(depth);
    lfo.type = type;
    lfo.frequency.value = 1 / period;
    lfo.connect(amount);
    for (const p of params) amount.connect(p);
    lfo.start();
    fx.stops.push(lfo);
    fx.nodes.push(amount);
  }
  // Une los nodos en fila: de la canción a la salida del efecto.
  function chain(fx, ...nodes) {
    input.connect(nodes[0]);
    for (let i = 1; i < nodes.length; i++) nodes[i - 1].connect(nodes[i]);
    nodes[nodes.length - 1].connect(wet);
    fx.head = nodes[0];
    fx.nodes.push(...nodes);
  }
  function impulse() {
    if (room) return room;
    const length = Math.floor(ctx.sampleRate * 2.2);
    room = ctx.createBuffer(2, length, ctx.sampleRate);
    for (let c = 0; c < 2; c++) {
      const data = room.getChannelData(c);
      for (let i = 0; i < length; i++) data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / length, 3);
    }
    return room;
  }

  // Cada efecto arma sus nodos y dice cuánto queda de la canción limpia y cuánto del efecto.
  const EFFECTS = {
    reverb(fx) {
      const hall = ctx.createConvolver();
      hall.buffer = impulse();
      chain(fx, hall);
      fx.levels = l => [1, l * 1.3];
    },
    flanger(fx, { time }) {
      const line = delay(0.05, 0.006), back = gain(0.55);
      chain(fx, line);
      line.connect(back).connect(line);
      fx.nodes.push(back);
      wobble(fx, time * 4, 0.0028, [line.delayTime]);
      fx.levels = l => [1 - l * 0.4, l * 0.65];
    },
    phaser(fx, { time }) {
      const stages = [350, 700, 1400, 2800].map(freq => { const f = ctx.createBiquadFilter(); f.type = 'allpass'; f.frequency.value = freq; return f; });
      chain(fx, ...stages);
      wobble(fx, time * 4, 2400, stages.map(f => f.detune));
      fx.levels = l => [1 - l * 0.3, l];
    },
    sweep(fx, { time }) {
      const f = ctx.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.value = 1500;
      f.Q.value = 9;
      chain(fx, f);
      wobble(fx, time * 4, 3600, [f.detune]);
      fx.levels = l => [1 - l, l * 0.8];
    },
    gate(fx, { time }) {
      const g = gain(0.5);
      chain(fx, g);
      wobble(fx, time, 0.5, [g.gain], 'square');
      fx.levels = l => [1 - l, l];
    },
    // Roll: graba un tramo y lo repite; la canción sigue corriendo por debajo y vuelve donde iba.
    roll(fx, { time }) {
      const catcher = gain(1), back = gain(1), now = ctx.currentTime;
      const line = delay(4, time - 128 / ctx.sampleRate); // la vuelta del sonido añade 128 muestras
      catcher.gain.setValueAtTime(1, now);
      catcher.gain.setValueAtTime(0, now + time);
      chain(fx, catcher, line);
      line.connect(back).connect(line);
      fx.nodes.push(back);
      fx.levels = () => [0, 1];
      fx.after = time;
    },
    robot(fx) {
      const g = gain(0);
      chain(fx, g);
      wobble(fx, 1 / 90, 1.4, [g.gain]);
      fx.levels = l => [1 - l, l];
    },
    crush(fx, { level }) {
      const shaper = ctx.createWaveShaper(), steps = Math.round(3 + (1 - level) * 10);
      shaper.curve = Float32Array.from({ length: 1024 }, (_, i) => Math.round((i / 511.5 - 1) * steps) / steps);
      chain(fx, shaper);
      fx.levels = () => [0, 0.8];
    },
  };

  function fade(node, value, at = ctx.currentTime) {
    node.gain.cancelScheduledValues(ctx.currentTime);
    node.gain.setTargetAtTime(value, at, 0.008);
  }

  function off() {
    if (!live) return;
    const fx = live;
    live = null;
    input.disconnect(fx.head);
    for (const osc of fx.stops) osc.stop();
    for (const node of fx.nodes) node.disconnect();
    fade(dry, 1);
    wet.gain.cancelScheduledValues(ctx.currentTime);
    wet.gain.value = 0;
  }

  function mix(level) {
    if (!live) return;
    const [d, w] = live.levels(level), at = ctx.currentTime + (live.after || 0);
    if (live.after) {
      dry.gain.setValueAtTime(1, ctx.currentTime);
      wet.gain.setValueAtTime(0, ctx.currentTime);
    }
    fade(dry, d, at);
    fade(wet, w, at);
  }

  function set(id, options) {
    off();
    if (!EFFECTS[id]) return;
    live = { id, nodes: [], stops: [], head: null, after: 0 };
    EFFECTS[id](live, options);
    mix(options.level);
  }

  return { input, output, set, mix, active: () => live?.id || '' };
};

/* El tablero de botones, el mismo en el Auto DJ y en Mi mix.
   unit(plato) -> DeckFx o undefined · tempo(plato) -> golpes por minuto · check(plato, id) -> aviso si no se puede.
   sides: elegir plato A o B · extra: botones de un solo golpe, que se atienden con tap(id, plato). */
window.FxPanel = (root, { sides = false, extra = [], unit, tempo, check, tap }) => {
  const PADS = [['reverb', 'REVERB', '#4aa8ff'], ['flanger', 'FLANGER', '#b36bff'], ['phaser', 'PHASER', '#ff5fc4'], ['sweep', 'BARRIDO', '#27d3d8'],
    ['gate', 'CORTE', '#ffd23f'], ['roll', 'ROLL', '#46e08a'], ['robot', 'ROBOT', '#8f9bff'], ['crush', 'CRUSH', '#ff8a3d']];
  const button = (text, data) => `<button type="button" ${data}>${text}</button>`;
  root.innerHTML = `<div class="djfx-head"><b>EFECTOS</b>${sides ? `<span role="group" aria-label="Plato que recibe el efecto">${button('PLATO A', 'data-side="0"')}${button('PLATO B', 'data-side="1"')}</span>` : ''}</div>
    <div class="djfx-pads">${PADS.map(([id, name, color]) => button(name, `data-fx="${id}" aria-pressed="false" style="--c:${color}"`)).join('')
      }${extra.map(([id, name, color]) => button(name, `data-fx="${id}" style="--c:${color}"`)).join('')}</div>
    <div class="djfx-row"><span role="group" aria-label="Tiempo del efecto, en golpes">${[['1/4', 0.25], ['1/2', 0.5], ['1', 1], ['2', 2]].map(([text, v]) => button(text, `data-beats="${v}"`)).join('')}</span>
      <label>NIVEL<input class="djfx-level" type="range" min="10" max="100" value="70"></label></div>`;
  const all = s => [...root.querySelectorAll(s)];
  const level = root.querySelector('.djfx-level');
  const platos = sides ? [0, 1] : [0];
  let side = 0, beats = 1;
  const settings = plate => ({ time: beats * 60 / (tempo(plate) || 120), level: level.value / 100 });

  function paint() {
    const on = unit(side)?.active();
    for (const pad of all('[aria-pressed][data-fx]')) pad.setAttribute('aria-pressed', String(pad.dataset.fx === on));
    for (const b of all('[data-side]')) b.setAttribute('aria-pressed', String(Number(b.dataset.side) === side));
    for (const b of all('[data-beats]')) b.setAttribute('aria-pressed', String(Number(b.dataset.beats) === beats));
  }

  for (const pad of all('[data-fx]')) pad.onclick = () => {
    const id = pad.dataset.fx;
    const on = unit(side)?.active() === id;
    const problem = on ? '' : check(side, id); // apagar siempre se puede
    if (problem) return toast(problem, true);
    if (!pad.hasAttribute('aria-pressed')) return tap(id, side);
    unit(side)?.set(on ? '' : id, settings(side));
    paint();
  };
  for (const b of all('[data-side]')) b.onclick = () => { side = Number(b.dataset.side); paint(); };
  // cambiar el tiempo vuelve a armar el efecto que está puesto
  for (const b of all('[data-beats]')) b.onclick = () => {
    beats = Number(b.dataset.beats);
    for (const plate of platos) if (unit(plate)?.active()) unit(plate).set(unit(plate).active(), settings(plate));
    paint();
  };
  level.oninput = () => {
    for (const plate of platos) {
      const id = unit(plate)?.active();
      if (id === 'crush') unit(plate).set(id, settings(plate));
      else if (id && id !== 'roll') unit(plate).mix(settings(plate).level);
    }
  };
  paint();
  return { paint };
};
