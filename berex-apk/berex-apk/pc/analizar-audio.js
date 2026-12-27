'use strict';
/* Opcional, para la PC: analiza con ffmpeg la música de una carpeta y la sirve al Auto DJ.
   Uso:  node analizar-audio.js [carpeta]      (por defecto: downloads)
   Necesita Node 18 o más y ffmpeg. No instala nada con npm.

   GET  /api/pistas           lista: [{ id, title, url, bpm, camelot, info }]
   POST /api/analizar         vuelve a mirar la carpeta y analiza lo nuevo
   GET  /media/<archivo>      el audio o video (admite adelantar)                       */
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');
const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const path = require('path');

const web = path.join(__dirname, '../app/src/main/assets/web');
const AutoDj = require(path.join(web, 'autoDjEngine.js'));
const RATE = 22050;
const TYPES = { '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.opus': 'audio/ogg', '.flac': 'audio/flac', '.mp4': 'video/mp4', '.webm': 'video/webm' };

/* ---------- trabajador: decodifica y analiza una canción ---------- */
function decode(file) {
  return new Promise((resolve, reject) => {
    const ffmpeg = spawn('ffmpeg', ['-v', 'error', '-i', file, '-vn', '-ac', '1', '-ar', String(RATE), '-t', String(AutoDj.MAX_SECONDS + 1), '-f', 'f32le', '-']);
    const parts = [];
    let error = '';
    ffmpeg.stdout.on('data', d => parts.push(d));
    ffmpeg.stderr.on('data', d => { error += d; });
    ffmpeg.on('error', () => reject(new Error('No se encontró ffmpeg.')));
    ffmpeg.on('close', code => {
      const raw = Buffer.concat(parts);
      if (code || raw.length < RATE * 4) return reject(new Error(error.trim() || 'Sin audio.'));
      const samples = new Float32Array(Math.floor(raw.length / 4));
      for (let i = 0; i < samples.length; i++) samples[i] = raw.readFloatLE(i * 4);
      resolve(samples);
    });
  });
}

if (!isMainThread) {
  // igual que en el celular: las de más de 12 min no se analizan
  decode(workerData).then(s => parentPort.postMessage(s.length > AutoDj.MAX_SECONDS * RATE ? { long: true }
    : { info: AutoDj.analyzeSamples(s, RATE) }))
    .catch(e => parentPort.postMessage({ error: e.message }));
  return;
}

/* ---------- servidor ---------- */
const folder = path.resolve(process.argv[2] || 'downloads');
const cacheFile = path.join(folder, '.analisis.json');
fs.mkdirSync(folder, { recursive: true });
let cache = {};
try { cache = JSON.parse(fs.readFileSync(cacheFile, 'utf8')); } catch { /* primera vez */ }

const songs = () => fs.readdirSync(folder).filter(n => TYPES[path.extname(n).toLowerCase()]).sort();
const stamp = name => { const s = fs.statSync(path.join(folder, name)); return `${s.size}-${Math.round(s.mtimeMs)}`; };

const analyze = name => new Promise(resolve => {
  const worker = new Worker(__filename, { workerData: path.join(folder, name) });
  worker.once('message', resolve);
  worker.once('error', e => resolve({ error: e.message }));
});

let running = null;
function update() {
  return running ||= (async () => {
    for (const name of songs()) {
      const mark = stamp(name);
      const known = cache[name]?.info;
      if (cache[name]?.mark === mark && (cache[name].long === AutoDj.REV || known?.v === AutoDj.VERSION && known.rev === AutoDj.REV)) continue;
      const { info, error, long } = await analyze(name);
      if (long) {
        cache[name] = { mark, long: AutoDj.REV };
        fs.writeFileSync(cacheFile, JSON.stringify(cache));
        console.log(`  ${name}: más de 12 min, se mezcla sin análisis`);
        continue;
      }
      if (error) { console.warn(`  ${name}: ${error}`); continue; } // el motor mezclará sin datos
      cache[name] = { mark, info };
      fs.writeFileSync(cacheFile, JSON.stringify(cache));
      console.log(`  ${name}: ${info.bpm.toFixed(1)} BPM · ${info.camelot || 'sin clave'} · ${info.lufs?.toFixed(1)} LUFS`);
    }
  })().finally(() => { running = null; });
}

const list = () => songs().map(name => {
  const info = cache[name]?.info;
  return {
    id: name, title: path.parse(name).name, name: path.parse(name).name, type: TYPES[path.extname(name).toLowerCase()],
    url: '/media/' + encodeURIComponent(name), bpm: info?.bpm || undefined, camelot: info?.camelot || undefined, info
  };
});

function send(req, res, file, type) {
  const size = fs.statSync(file).size;
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  let from = 0, to = size - 1;
  if (range && (range[1] || range[2])) {
    from = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
    if (range[1] && range[2]) to = Math.min(to, Number(range[2]));
    if (from > to) { res.writeHead(416, { 'content-range': `bytes */${size}` }); return res.end(); }
    res.writeHead(206, { 'content-type': type, 'accept-ranges': 'bytes', 'content-range': `bytes ${from}-${to}/${size}`, 'content-length': to - from + 1 });
  } else res.writeHead(200, { 'content-type': type, 'accept-ranges': 'bytes', 'content-length': size });
  fs.createReadStream(file, { start: from, end: to }).pipe(res);
}

const port = Number(process.env.PORT) || 3720;
http.createServer(async (req, res) => {
  try {
    const url = decodeURIComponent(req.url.split('?')[0]);
    const json = data => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(data)); };
    if (url === '/api/pistas') { await update(); return json(list()); }
    if (url === '/api/analizar' && req.method === 'POST') { await update(); return json({ pistas: list().length }); }
    if (url.startsWith('/media/')) {
      const name = url.slice(7);
      if (songs().includes(name)) return send(req, res, path.join(folder, name), TYPES[path.extname(name).toLowerCase()]);
    }
    if (url === '/') return send(req, res, path.join(__dirname, 'ejemplo.html'), 'text/html; charset=utf-8');
    if (url === '/autoDjEngine.js') return send(req, res, path.join(web, 'autoDjEngine.js'), 'text/javascript');
    res.writeHead(404); res.end();
  } catch { res.writeHead(400); res.end(); }
}).listen(port, '127.0.0.1', () => {
  console.log(`Auto DJ en http://127.0.0.1:${port}  (carpeta: ${folder})`);
  update();
});
