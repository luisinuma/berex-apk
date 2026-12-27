'use strict';
/* Sonido de scratch: lee la canción a la velocidad y dirección del dedo, como una aguja sobre el vinilo.
   Corre en el hilo de audio (AudioWorklet) para que no se entrecorte. */
const SOURCE = 22050; // muestras por segundo de la copia que se usa para rayar

registerProcessor('berex-scratch', class extends AudioWorkletProcessor {
  constructor() {
    super();
    this.data = null;
    this.on = false;
    this.port.onmessage = ({ data: m }) => {
      const step = SOURCE / sampleRate;
      if ('data' in m) {
        this.data = m.data;
        this.scale = m.data instanceof Int16Array ? 1 / 32767 : 1;
        this.on = false;
      }
      else if (m.start !== undefined) {
        this.pos = m.start * SOURCE;
        this.speed = m.speed * step;
        this.target = this.pos + this.speed * 0.025 * sampleRate; // frena sin irse hacia atrás
        this.amp = Math.min(1, Math.abs(m.speed) * 3);
        this.back = null;
        this.count = 0;
        this.on = !!this.data;
      } else if (m.move !== undefined) this.target += m.move * SOURCE;
      else if (m.release !== undefined) this.back = m.release; // vuelve a girar solo: 1 = normal, 0 = quieto
      else if (m.stop) this.on = false;
    };
  }

  process(inputs, outputs) {
    if (!this.on) return true;
    const out = outputs[0], step = SOURCE / sampleRate, last = this.data.length - 2;
    const follow = 1 / (0.025 * sampleRate), limit = 8 * step;
    for (let i = 0; i < out[0].length; i++) {
      if (this.back === null) {
        const want = Math.max(-limit, Math.min(limit, (this.target - this.pos) * follow));
        this.speed += (want - this.speed) * 0.02;
      } else {
        // si se soltó con impulso, tarda más en recuperarse (spinback)
        const time = Math.abs(this.speed) > 3 * step ? 0.35 : 0.12;
        this.speed += (this.back * step - this.speed) / (time * sampleRate);
      }
      this.pos = Math.max(0, Math.min(last, this.pos + this.speed));
      this.amp += (Math.min(1, Math.abs(this.speed / step) * 3) - this.amp) * 0.01; // quieto = silencio
      const at = Math.floor(this.pos), part = this.pos - at;
      const value = (this.data[at] * (1 - part) + this.data[at + 1] * part) * this.scale * this.amp;
      for (const channel of out) channel[i] = value;
    }
    if (this.back !== null && Math.abs(this.speed - this.back * step) < 0.04 * step) {
      this.on = false;
      this.port.postMessage({ done: this.pos / SOURCE });
    } else if ((this.count += out[0].length) >= 1024) {
      this.count = 0;
      this.port.postMessage({ at: this.pos / SOURCE });
    }
    return true;
  }
});
