'use strict';
/* Iconos propios de BEREX TUBE (trazo de 2 px, cuadrícula de 24). */
const UI = (() => {
  const PATHS = {
    menu: 'M4 7h16M4 12h16M4 17h10',
    status: 'M12 3a9 9 0 019 9M21 12a9 9 0 01-9 9M12 21a9 9 0 01-9-9M3 12a9 9 0 019-9M12 8.5a3.5 3.5 0 100 7 3.5 3.5 0 000-7z',
    radio: 'M4 9h16v11H4zM4 9l13-5M8.5 12.5a2 2 0 100 4 2 2 0 000-4zM14 13h3M14 16h3',
    theme: 'M20 14.5A8 8 0 019.5 4a8 8 0 1010.5 10.5z',
    home: 'M4 11l8-7 8 7M6 10v10h12V10M10 20v-5h4v5',
    video: 'M3 6a2 2 0 012-2h14a2 2 0 012 2v12a2 2 0 01-2 2H5a2 2 0 01-2-2zM10 9l5 3-5 3z',
    disc: 'M12 3a9 9 0 100 18 9 9 0 000-18zM12 10a2 2 0 100 4 2 2 0 000-4z',
    layers: 'M12 3l9 5-9 5-9-5zM3 13l9 5 9-5',
    download: 'M12 4v11M7 11l5 5 5-5M5 20h14',
    lock: 'M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 017 0v3',
    paste: 'M9 5H6v16h12V5h-3M9 3h6v4H9z',
    search: 'M11 4a7 7 0 100 14 7 7 0 000-14zM16.5 16.5L21 21',
    play: 'M8 5l11 7-11 7z',
    pause: 'M8 5v14M16 5v14',
    prev: 'M6 5v14M19 5L9 12l10 7z',
    next: 'M18 5v14M5 5l10 7-10 7z',
    shuffle: 'M3 7h4l10 10h4M3 17h4l3-3M14 10l3-3h4M18 4l3 3-3 3M18 14l3 3-3 3',
    repeat: 'M17 3l3 3-3 3M20 6H8a4 4 0 00-4 4v1M7 21l-3-3 3-3M4 18h12a4 4 0 004-4v-1',
    mic: 'M9 6a3 3 0 016 0v5a3 3 0 01-6 0zM5 11a7 7 0 0014 0M12 18v3',
    music: 'M9 18V5l11-2v13M9 18a3 3 0 11-6 0 3 3 0 016 0zM20 16a3 3 0 11-6 0 3 3 0 016 0z',
    film: 'M4 4h16v16H4zM8 4v16M16 4v16M4 9h4M4 15h4M16 9h4M16 15h4',
    star: 'M12 4l2.4 5 5.6.8-4 3.9 1 5.5-5-2.6-5 2.6 1-5.5-4-3.9 5.6-.8z',
    timer: 'M12 6a7.5 7.5 0 100 15 7.5 7.5 0 000-15zM12 10v4l2.5 2M9 2h6',
    phone: 'M7 3h10v18H7zM11 18h2',
    help: 'M12 3a9 9 0 100 18 9 9 0 000-18zM9.5 9a2.5 2.5 0 114 2c-1 .7-1.5 1.2-1.5 2.5M12 17h.01',
    qr: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2v2h-2zM18 18h2v2h-2zM18 14h2M14 18v2',
    sliders: 'M5 4v7M5 15v5M12 4v3M12 11v9M19 4v10M19 18v2M3 13h4M10 9h4M17 16h4',
    scissors: 'M6 4a3 3 0 100 6 3 3 0 000-6zM6 14a3 3 0 100 6 3 3 0 000-6zM8.5 8.5L20 18M8.5 15.5L20 6',
    plus: 'M12 5v14M5 12h14',
    close: 'M6 6l12 12M18 6L6 18',
    expand: 'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5',
    minus: 'M5 18h14',
    pip: 'M3 5h18v14H3zM12 12h7v5h-7z',
    record: 'M12 6a6 6 0 100 12 6 6 0 000-12z',
    stop: 'M7 7h10v10H7z',
    headphones: 'M4 18v-6a8 8 0 0116 0v6M4 14h3v6H5a1 1 0 01-1-1zM20 14h-3v6h2a1 1 0 001-1z',
    horn: 'M4 10v4h3l9 5V5l-9 5zM19 9a4 4 0 010 6',
    siren: 'M7 18v-6a5 5 0 0110 0v6M4 21h16M12 3v1M4 6l1 1M20 6l-1 1',
    hands: 'M8 13V6a1.5 1.5 0 013 0v5V4.5a1.5 1.5 0 013 0V11V6a1.5 1.5 0 013 0v8a7 7 0 01-12 5l-3-5a1.5 1.5 0 012.5-1.5z',
    drum: 'M4 9c0-4 16-4 16 0s-16 4-16 0zM4 9v7c0 4 16 4 16 0V9M8 3l4 6M18 3l-5 6',
    bolt: 'M13 3L5 14h6l-1 7 9-12h-6z',
    trash: 'M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14M10 11v6M14 11v6',
    bell: 'M6 17V11a6 6 0 0112 0v6l2 2H4zM10 21h4',
    back: 'M19 12H5M11 6l-6 6 6 6',
    link: 'M10 14a4 4 0 006 0l3-3a4 4 0 00-6-6l-1 1M14 10a4 4 0 00-6 0l-3 3a4 4 0 006 6l1-1',
    external: 'M14 4h6v6M20 4l-9 9M18 14v6H4V6h6',
    camera: 'M4 7h4l2-3h4l2 3h4v13H4zM12 10a3.5 3.5 0 100 7 3.5 3.5 0 000-7z',
    users: 'M9 5a3.5 3.5 0 100 7 3.5 3.5 0 000-7zM3 20a6 6 0 0112 0M16 5a3.5 3.5 0 010 7M18 15a6 6 0 013 5',
    more: 'M5 12h.01M12 12h.01M19 12h.01',
    car: 'M3 17v-5l2-6h14l2 6v5zM3 12h18M6 17v2M18 17v2M7 14.5h.01M17 14.5h.01'
  };

  const icon = name => `<svg class="ic" data-ic="${name}" viewBox="0 0 24 24" aria-hidden="true"><path d="${PATHS[name] || ''}"/></svg>`;

  /** Pone icono y, si se indica, texto dentro de un botón. */
  function set(node, name, label = '') {
    // Si ya muestra eso no se toca: redibujar un botón mientras se pulsa hace perder el toque.
    const key = `${name}|${label}`;
    if (node.dataset.ui === key && node.querySelector(':scope > .ic')) return node;
    node.dataset.ui = key;
    node.innerHTML = icon(name);
    if (label) node.append(Object.assign(document.createElement('span'), { textContent: label }));
    return node;
  }

  // Los botones escritos en el HTML declaran su icono con data-icon="nombre".
  document.querySelectorAll('[data-icon]').forEach(node => node.insertAdjacentHTML('afterbegin', icon(node.dataset.icon)));

  return { icon, set };
})();
