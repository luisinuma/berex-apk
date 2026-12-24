'use strict';
/* Animaciones de carga de BEREX TUBE. Uso: FX.splash(), FX.row(), FX.update(). */
const FX = (() => {
  const svg = inner => `<svg viewBox="0 0 100 100" aria-hidden="true">${inner}</svg>`;

  function particles() {
    const dots = Array.from({ length: 60 }, (_, i) => {
      const angle = (i / 60) * Math.PI * 2 - Math.PI / 2;
      const radius = 40 + ((i * 7) % 5) - 2;
      return `<circle cx="${(50 + Math.cos(angle) * radius).toFixed(1)}" cy="${(50 + Math.sin(angle) * radius).toFixed(1)}" r="${1.4 + (i % 3) * 0.6}"/>`;
    }).join('');
    return svg(`<g class="ring">${dots}</g>`) + '<b></b>';
  }

  function cube() {
    const s = 19, dx = s * 0.866, dy = s * 0.5;
    const blocks = [];
    for (let z = 0; z < 2; z++) for (let y = 0; y < 2; y++) for (let x = 0; x < 2; x++) blocks.push([x, y, z]);
    blocks.sort((a, b) => a[0] + a[1] + a[2] - (b[0] + b[1] + b[2])); // los del fondo se pintan primero
    return svg(blocks.map(([x, y, z], i) => {
      const px = 50 + (x - y) * dx;
      const py = 32 + (x + y) * dy - z * s;
      return `<g class="block3d" style="animation-delay:${i * 0.11}s" stroke="#fff" stroke-width=".6">
        <path fill="#8c8fd6" d="M${px} ${py}l${dx} ${dy}l${-dx} ${dy}l${-dx} ${-dy}z"/>
        <path fill="#5B5EA6" d="M${px - dx} ${py + dy}l${dx} ${dy}v${s}l${-dx} ${-dy}z"/>
        <path fill="#3f4180" d="M${px} ${py + 2 * dy}l${dx} ${-dy}v${s}l${-dx} ${dy}z"/></g>`;
    }).join(''));
  }

  function goo() {
    const drops = [[0, -34], [30, -17], [30, 19], [0, 34], [-30, 17], [-30, -19]]
      .map(([x, y], i) => `<circle cx="50" cy="50" r="${7 + (i % 3)}" fill="${i % 2 ? '#E74C3C' : '#F1C40F'}" style="--x:${x}px;--y:${y}px;animation-delay:${i * 0.08}s"/>`)
      .join('');
    return svg(`<g filter="url(#goo)">${drops}<circle cx="50" cy="50" r="12" fill="#E74C3C" style="--x:0px;--y:0px"/></g>`);
  }

  const mark = (color, path) => svg(`<circle cx="50" cy="50" r="38" fill="${color}" opacity=".16"/>
    <path d="${path}" fill="none" stroke="${color}" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"/>`);

  const VISUALS = {
    particles, cube, goo,
    check: () => mark('#2ECC71', 'M30 52l14 14l27-30'),
    error: () => mark('#E74C3C', 'M35 35l30 30M65 35l-30 30')
  };

  function kind(job) {
    if (job.state === 'done') return 'check';
    if (job.state === 'error') return 'error';
    if (/Uniendo/.test(job.stage)) return 'goo';
    if (/Recortando|Convirtiendo/.test(job.stage)) return 'cube';
    return 'particles';
  }

  function step(job) {
    if (job.state === 'done') return 4;
    if (/Uniendo|Convirtiendo/.test(job.stage)) return 3;
    if (/Descargando|Recortando/.test(job.stage) || (job.state === 'error' && job.percent > 0)) return 2;
    return 1;
  }

  /** Crea las piezas animadas de una tarjeta de descarga. */
  function row() {
    const visual = Object.assign(document.createElement('div'), { className: 'fx' });
    const steps = Object.assign(document.createElement('div'), { className: 'steps', innerHTML: '<i></i><i></i><i></i><i></i>' });
    const text = Object.assign(document.createElement('p'), { className: 'step-text' });
    return { visual, steps, text };
  }

  /** Cambia de animación según la etapa y refleja el porcentaje real. */
  function update(parts, job) {
    const { visual, steps, text } = parts;
    const next = kind(job);
    if (visual.dataset.kind !== next) {
      visual.dataset.kind = next;
      visual.className = 'fx fx-' + next;
      visual.innerHTML = VISUALS[next]();
    }
    const percent = job.percent ?? 0;
    if (next === 'particles') {
      const dots = visual.querySelectorAll('circle');
      dots.forEach((dot, i) => dot.classList.toggle('on', i < (percent / 100) * dots.length));
      visual.querySelector('b').textContent = `${Math.round(percent)}%`;
    }
    const current = step(job);
    [...steps.children].forEach((bar, i) => {
      let fill = i < current - 1 || job.state === 'done' ? 100 : 0;
      if (i === current - 1 && job.state !== 'done') fill = current === 2 ? percent : 50;
      bar.style.setProperty('--f', fill + '%');
    });
    text.textContent = `Paso ${current} de 4 · ${['Preparar', 'Descargar', 'Procesar', 'Listo'][current - 1]}`;
  }

  /** Logo líquido al abrir la app: una vez por sesión y sin bloquear toques. */
  function splash() {
    const node = document.getElementById('splash');
    if (!node) return;
    let seen = false;
    try {
      seen = sessionStorage.getItem('berex.splash') === '1';
      sessionStorage.setItem('berex.splash', '1');
    } catch { /* almacenamiento bloqueado */ }
    if (seen || matchMedia('(prefers-reduced-motion: reduce)').matches) return node.remove();
    const remove = () => { node.classList.add('out'); setTimeout(() => node.remove(), 200); };
    const liquid = node.querySelector('.level');
    const counter = node.querySelector('strong');
    let percent = 0;
    const timer = setInterval(() => {
      percent = Math.min(100, percent + 10);
      liquid.setAttribute('transform', `translate(0 ${100 - percent * 1.1})`);
      counter.textContent = percent + ' %';
      if (percent === 100) {
        clearInterval(timer);
        node.classList.add('ready');
        node.querySelector('span').textContent = 'Todo listo';
        setTimeout(remove, 200);
      }
    }, 40);
  }

  return { splash, row, update };
})();
