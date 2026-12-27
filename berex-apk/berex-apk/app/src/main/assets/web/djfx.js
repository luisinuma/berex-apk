'use strict';
/* Efectos de consola para un plato (Web Audio). DeckFx(ctx) -> { input, output, set(id, ajustes), mix(nivel) }.
   ajustes: { time: segundos que dura el efecto según el ritmo, level: 0..1 }. Uno a la vez; set('') lo apaga.
   Los ecos y la reverb dejan su cola al apagarse. */
window.DeckFx = ctx => {
  const input = ctx.createGain(), output = ctx.createGain(), dry = ctx.createGain();
  input.connect(dry).connect(output);
  let live = null, room = null, hiss = null;

  const gain = value => { const g = ctx.createGain(); g.gain.value = value; return g; };
  const delay = time => { const d = ctx.createDelay(4); d.delayTime.value = time; return d; };
  const filter = (type, freq, q = 0.7) => { const f = ctx.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q; return f; };
  const pan = value => { const p = ctx.createStereoPanner(); p.pan.value = value; return p; };
  const feed = (fx, node) => { input.connect(node); fx.heads.push(node); }; // por aquí entra la canción
  const keep = (fx, ...nodes) => fx.nodes.push(...nodes);
  // Une los nodos en fila: de la canción a la salida del efecto.
  function chain(fx, ...nodes) {
    feed(fx, nodes[0]);
    for (let i = 1; i < nodes.length; i++) nodes[i - 1].connect(nodes[i]);
    nodes[nodes.length - 1].connect(fx.out);
    keep(fx, ...nodes);
  }
  // Oscilador lento que mueve un parámetro: "period" es lo que tarda una vuelta.
  function wobble(fx, period, depth, params, type = 'sine') {
    const lfo = ctx.createOscillator(), amount = gain(depth);
    lfo.type = type;
    lfo.frequency.value = 1 / period;
    lfo.connect(amount);
    for (const p of params) amount.connect(p);
    lfo.start();
    fx.sources.push(lfo);
    keep(fx, amount);
    return amount;
  }
  function loop(fx, buffer) {
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    source.start();
    fx.sources.push(source);
    keep(fx, source);
    return source;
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
  const hall = () => { const c = ctx.createConvolver(); c.buffer = impulse(); return c; };
  function noise() {
    if (hiss) return hiss;
    hiss = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const data = hiss.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    return hiss;
  }

  // Cada efecto arma sus nodos y dice cuánto queda de la canción limpia y cuánto del efecto.
  // "tail": segundos que sigue sonando su cola después de apagarlo.
  const EFFECTS = {
    // Eco que salta de un parlante al otro y se va apagando.
    echo(fx, { time }) {
      const a = delay(time), b = delay(time), left = pan(-0.8), right = pan(0.8), soft = filter('lowpass', 3800), back = gain(0.62);
      feed(fx, a);
      a.connect(left).connect(fx.out);
      a.connect(b).connect(right).connect(fx.out);
      b.connect(soft).connect(back).connect(a);
      keep(fx, a, b, left, right, soft, back);
      fx.tail = Math.min(9, time * 16);
      fx.levels = l => [1, l * 0.85];
    },
    // Ecos que suben de tono, como una espiral.
    spiral(fx, { time }) {
      const line = delay(time), soft = filter('lowpass', 6000), thin = filter('highpass', 280), back = gain(0.74), now = ctx.currentTime;
      line.delayTime.setValueAtTime(time, now);
      line.delayTime.linearRampToValueAtTime(Math.max(0.03, time * 0.3), now + time * 16);
      chain(fx, line);
      line.connect(soft).connect(thin).connect(back).connect(line);
      keep(fx, soft, thin, back);
      fx.tail = Math.min(8, time * 10);
      fx.levels = l => [1, l * 0.85];
    },
    reverb(fx) {
      chain(fx, hall());
      fx.tail = 2.5;
      fx.levels = l => [1, l * 1.3];
    },
    // Subida de discoteca: se van los graves y crece un soplido; al apagarlo "revienta" la canción.
    riser(fx, { time, level }) {
      const now = ctx.currentTime, end = now + time * 8;
      const thin = filter('highpass', 30, 1.4), band = filter('bandpass', 300, 1.3), swell = gain(0.001);
      thin.frequency.setValueAtTime(30, now);
      thin.frequency.exponentialRampToValueAtTime(2400, end);
      band.frequency.setValueAtTime(300, now);
      band.frequency.exponentialRampToValueAtTime(9000, end);
      swell.gain.setValueAtTime(0.001, now);
      swell.gain.exponentialRampToValueAtTime(0.55 * level, end);
      chain(fx, thin);
      loop(fx, noise()).connect(band).connect(swell).connect(fx.out);
      keep(fx, band, swell);
      fx.levels = () => [0, 1];
    },
    // Sonido 8D: la música da vueltas alrededor (se nota con audífonos).
    orbit(fx, { time }) {
      const spin = pan(0), wall = hall(), air = gain(0.3);
      chain(fx, spin);
      spin.connect(wall).connect(air).connect(fx.out);
      keep(fx, wall, air);
      const amount = wobble(fx, time * 8, 1, [spin.pan]);
      fx.levels = l => { amount.gain.value = 0.4 + 0.6 * l; return [0, 1]; };
    },
    // La música "respira" con cada golpe, como en las fiestas electrónicas.
    pump(fx, { time }) {
      const shape = ctx.createBuffer(1, Math.max(128, Math.round(time * ctx.sampleRate)), ctx.sampleRate);
      const data = shape.getChannelData(0), attack = Math.round(0.006 * ctx.sampleRate);
      for (let i = 0; i < data.length; i++) data[i] = -Math.pow(1 - Math.min(1, i / data.length / 0.7), 1.5) * Math.min(1, i / attack);
      const g = gain(1), amount = gain(0.8);
      chain(fx, g);
      loop(fx, shape).connect(amount).connect(g.gain);
      keep(fx, amount);
      fx.levels = l => { amount.gain.value = l; return [0, 1.1]; };
    },
    bass(fx) {
      const shelf = filter('lowshelf', 120), punch = filter('peaking', 62, 1.2);
      chain(fx, shelf, punch);
      fx.levels = l => { shelf.gain.value = 13 * l; punch.gain.value = 6 * l; return [0, 0.75]; };
    },
    flanger(fx, { time }) {
      const line = delay(0.006), back = gain(0.55);
      chain(fx, line);
      line.connect(back).connect(line);
      keep(fx, back);
      wobble(fx, time * 4, 0.0028, [line.delayTime]);
      fx.levels = l => [1 - l * 0.4, l * 0.65];
    },
    phaser(fx, { time }) {
      const stages = [350, 700, 1400, 2800].map(freq => filter('allpass', freq));
      chain(fx, ...stages);
      wobble(fx, time * 4, 2400, stages.map(f => f.detune));
      fx.levels = l => [1 - l * 0.3, l];
    },
    sweep(fx, { time }) {
      const f = filter('lowpass', 1500, 9);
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
      const line = delay(time - 128 / ctx.sampleRate); // la vuelta del sonido añade 128 muestras
      catcher.gain.setValueAtTime(1, now);
      catcher.gain.setValueAtTime(0, now + time);
      chain(fx, catcher, line);
      line.connect(back).connect(line);
      keep(fx, back);
      fx.levels = () => [0, 1];
      fx.after = time;
    },
  };

  function fade(node, value) {
    node.gain.cancelScheduledValues(ctx.currentTime);
    node.gain.setTargetAtTime(value, ctx.currentTime, 0.008);
  }

  function off() {
    if (!live) return;
    const fx = live;
    live = null;
    for (const head of fx.heads) input.disconnect(head);
    fade(dry, 1);
    if (!fx.tail) fade(fx.out, 0);
    // los ecos se quedan sonando hasta apagarse solos
    setTimeout(() => {
      for (const source of fx.sources) source.stop();
      for (const node of [...fx.nodes, fx.out]) node.disconnect();
    }, (fx.tail || 0.1) * 1000);
  }

  function mix(level) {
    if (!live) return;
    const [clean, wet] = live.levels(level), now = ctx.currentTime;
    if (!live.after) {
      fade(dry, clean);
      fade(live.out, wet);
      return;
    }
    // primero suena limpio mientras se graba el tramo que se va a repetir
    for (const [node, before, then] of [[dry, 1, clean], [live.out, 0, wet]]) {
      node.gain.cancelScheduledValues(now);
      node.gain.setValueAtTime(before, now);
      node.gain.setTargetAtTime(then, now + live.after, 0.008);
    }
  }

  function set(id, options) {
    off();
    if (!EFFECTS[id]) return;
    live = { id, heads: [], nodes: [], sources: [], out: gain(0), after: 0, tail: 0 };
    live.out.connect(output);
    EFFECTS[id](live, options);
    mix(options.level);
  }

  return { input, output, set, mix, active: () => live?.id || '' };
};
window.DeckFx.HOLD = ['roll', 'riser']; // repiten o soplan: se apagan si la música se pausa

/* El tablero de botones, el mismo en el Auto DJ y en Mi mix.
   unit(plato) -> DeckFx o undefined · tempo(plato) -> golpes por minuto · check(plato, id) -> aviso si no se puede.
   sides: elegir plato A o B · extra: botones de un solo golpe, que se atienden con tap(id, plato). */
window.FxPanel = (root, { sides = false, extra = [], unit, tempo, check, tap }) => {
  const PADS = [['echo', 'ECO', '#4aa8ff'], ['spiral', 'ESPIRAL', '#b36bff'], ['reverb', 'REVERB', '#7fd8ff'], ['riser', 'SUBIDA', '#ff8a3d'],
    ['orbit', '8D', '#27d3d8'], ['pump', 'BOMBEO', '#ff4d8d'], ['bass', 'SÚPER BAJO', '#ff5d5d'], ['flanger', 'FLANGER', '#8f9bff'],
    ['phaser', 'PHASER', '#ff5fc4'], ['sweep', 'BARRIDO', '#3ee6b0'], ['gate', 'CORTE', '#ffd23f'], ['roll', 'ROLL', '#46e08a']];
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
      if (id && !DeckFx.HOLD.includes(id)) unit(plate).mix(settings(plate).level);
    }
  };
  paint();
  return { paint };
};
