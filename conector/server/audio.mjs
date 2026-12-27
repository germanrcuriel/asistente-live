// Mide archivos de audio: sonoridad (ITU-R BS.1770 / EBU R128), picos, tono y estéreo.
import { execFile } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { promisify } from "node:util";

const MAX_MINUTES = 30;
const MAX_BYTES = 1.9 * 2 ** 30;
const FFT_SIZE = 8192;
const YOUTUBE_LUFS = -14;
export const BANDS = {
  sub: [20, 60],
  bass: [60, 150],
  low_mid: [150, 500],
  mid: [500, 2000],
  high_mid: [2000, 6000],
  high: [6000, 12000],
  air: [12000, 20000],
};

const dB = (power) => 10 * Math.log10(Math.max(power, 1e-20));
const round = (value, digits = 1) => Number(value.toFixed(digits));

// -- lectura -----------------------------------------------------------------

function* chunks(buffer, littleEndian) {
  let at = 12;
  while (at + 8 <= buffer.length) {
    const id = buffer.toString("latin1", at, at + 4);
    const size = littleEndian ? buffer.readUInt32LE(at + 4) : buffer.readUInt32BE(at + 4);
    // Los archivos escritos en streaming declaran un tamaño falso: se recorta al real.
    yield { id, body: buffer.subarray(at + 8, Math.min(at + 8 + size, buffer.length)) };
    at += 8 + size + (size % 2);
  }
}

function sampleReader(body, bits, { float, littleEndian }) {
  const view = new DataView(body.buffer, body.byteOffset, body.byteLength);
  if (float && bits === 32) return (at) => view.getFloat32(at, littleEndian);
  if (float && bits === 64) return (at) => view.getFloat64(at, littleEndian);
  if (float) throw new Error(`Formato de audio no admitido (${bits} bits en coma flotante)`);
  if (bits === 16) return (at) => view.getInt16(at, littleEndian) / 2 ** 15;
  if (bits === 24) {
    return littleEndian
      ? (at) => ((view.getInt8(at + 2) << 16) | view.getUint16(at, true)) / 2 ** 23
      : (at) => ((view.getInt8(at) << 16) | view.getUint16(at + 1, false)) / 2 ** 23;
  }
  if (bits === 32) return (at) => view.getInt32(at, littleEndian) / 2 ** 31;
  throw new Error(`Formato de audio no admitido (${bits} bits)`);
}

function build(body, { channels, rate, bits, ...format }) {
  if (channels !== 1 && channels !== 2) throw new Error("Solo se admite audio mono o estéreo");
  const bytes = bits / 8;
  const frames = Math.floor(body.length / (bytes * channels));
  if (frames < rate * 0.4) throw new Error("El audio es demasiado corto para medirlo");
  if (frames > rate * 60 * MAX_MINUTES) throw new Error(`El audio supera los ${MAX_MINUTES} minutos`);
  const read = sampleReader(body, bits, format);
  const data = Array.from({ length: channels }, () => new Float32Array(frames));
  for (let i = 0, at = 0; i < frames; i++) {
    for (let c = 0; c < channels; c++, at += bytes) data[c][i] = read(at);
  }
  return { rate, data, frames };
}

export function decode(buffer) {
  const magic = buffer.toString("latin1", 0, 4);
  const kind = buffer.toString("latin1", 8, 12);
  if ((magic === "RIFF" || magic === "RF64") && kind === "WAVE") {
    let format = null;
    for (const { id, body } of chunks(buffer, true)) {
      if (id === "fmt ") {
        const tag = body.readUInt16LE(0);
        const code = tag === 0xfffe ? body.readUInt16LE(24) : tag;
        if (code !== 1 && code !== 3) return null;
        format = {
          channels: body.readUInt16LE(2),
          rate: body.readUInt32LE(4),
          bits: body.readUInt16LE(14),
          float: code === 3,
          littleEndian: true,
        };
      } else if (id === "data" && format) {
        return build(body, format);
      }
    }
  }
  if (magic === "FORM" && (kind === "AIFF" || kind === "AIFC")) {
    let format = null;
    let sound = null;
    for (const { id, body } of chunks(buffer, false)) {
      if (id === "COMM") {
        const code = kind === "AIFC" ? body.toString("latin1", 18, 22) : "NONE";
        if (!["NONE", "sowt", "fl32", "FL32"].includes(code)) return null;
        // Frecuencia en coma flotante de 80 bits; para un entero basta con esto.
        const rate = body.readUInt32BE(10) / 2 ** (31 - (body.readUInt16BE(8) - 16383));
        format = {
          channels: body.readUInt16BE(0),
          rate,
          bits: body.readUInt16BE(6),
          float: code.toLowerCase() === "fl32",
          littleEndian: code === "sowt",
        };
      } else if (id === "SSND") {
        sound = body.subarray(8 + body.readUInt32BE(0));
      }
    }
    if (format && sound) return build(sound, format);
  }
  return null; // otro formato: lo intentará ffmpeg
}

async function load(path) {
  if (!isAbsolute(path)) throw new Error("Indica la ruta completa del archivo de audio");
  const info = await stat(path).catch(() => null);
  if (!info?.isFile()) throw new Error(`No encuentro el archivo ${path}`);
  if (info.size > MAX_BYTES) throw new Error("El archivo es demasiado grande");
  const audio = decode(await readFile(path));
  if (audio) return audio;
  try {
    const { stdout } = await promisify(execFile)(
      "ffmpeg",
      ["-v", "error", "-i", path, "-map", "0:a:0", "-c:a", "pcm_f32le", "-f", "wav", "pipe:1"],
      { encoding: "buffer", maxBuffer: MAX_BYTES, windowsHide: true },
    );
    return decode(stdout);
  } catch (error) {
    throw new Error(
      error.code === "ENOENT"
        ? "Solo leo WAV y AIFF. Exporta el archivo a WAV, o instala ffmpeg para leer MP3, FLAC y otros"
        : "No he podido leer el audio de ese archivo",
    );
  }
}

// -- sonoridad ---------------------------------------------------------------

function kWeighting(rate) {
  const shelf = Math.tan((Math.PI * 1681.974450955533) / rate);
  const gain = 10 ** (3.999843853973347 / 20);
  const middle = gain ** 0.4996667741545416;
  const q1 = shelf / 0.7071752369554196;
  const n1 = 1 + q1 + shelf * shelf;
  const pass = Math.tan((Math.PI * 38.13547087602444) / rate);
  const q2 = pass / 0.5003270373238773;
  const n2 = 1 + q2 + pass * pass;
  return [
    [
      (gain + middle * q1 + shelf * shelf) / n1,
      (2 * (shelf * shelf - gain)) / n1,
      (gain - middle * q1 + shelf * shelf) / n1,
      (2 * (shelf * shelf - 1)) / n1,
      (1 - q1 + shelf * shelf) / n1,
    ],
    [1, -2, 1, (2 * (pass * pass - 1)) / n2, (1 - q2 + pass * pass) / n2],
  ];
}

/** Potencia ponderada de cada tramo de 100 ms, sumando canales. */
function loudnessSteps({ data, rate, frames }) {
  const step = Math.round(rate / 10);
  const steps = new Float64Array(Math.floor(frames / step));
  const [[b0, b1, b2, a1, a2], [, , , c1, c2]] = kWeighting(rate);
  for (const samples of data) {
    let s1 = 0, s2 = 0, t1 = 0, t2 = 0;
    for (let n = 0, i = 0; n < steps.length; n++) {
      let sum = 0;
      for (const end = i + step; i < end; i++) {
        const x = samples[i];
        const y = b0 * x + s1;
        s1 = b1 * x - a1 * y + s2;
        s2 = b2 * x - a2 * y;
        const z = y + t1;
        t1 = -2 * y - c1 * z + t2;
        t2 = y - c2 * z;
        sum += z * z;
      }
      steps[n] += sum / step;
    }
  }
  return steps;
}

const lufs = (power) => -0.691 + dB(power);
const mean = (values) => values.reduce((a, b) => a + b, 0) / values.length;

function windows(steps, size) {
  const result = [];
  let sum = 0;
  for (let i = 0; i < steps.length; i++) {
    sum += steps[i];
    if (i >= size) sum -= steps[i - size];
    if (i >= size - 1) result.push(Math.max(sum, 0) / size);
  }
  return result;
}

function gated(powers, relative) {
  const audible = powers.filter((p) => lufs(p) > -70);
  if (!audible.length) return [];
  const threshold = lufs(mean(audible)) + relative;
  return audible.filter((p) => lufs(p) > threshold);
}

function loudness(audio) {
  const steps = loudnessSteps(audio);
  const loud = gated(windows(steps, 4), -10);
  if (!loud.length) throw new Error("El audio está en silencio");
  const short = windows(steps, 30);
  const range = gated(short, -20).map(lufs).sort((a, b) => a - b);
  const at = (p) => range[Math.round((range.length - 1) * p)];
  return {
    integrated: lufs(mean(loud)),
    shortTermMax: short.length ? lufs(short.reduce((a, b) => Math.max(a, b))) : null,
    range: range.length ? at(0.95) - at(0.1) : null,
  };
}

// -- picos -------------------------------------------------------------------

const HALF = 12;
const PHASES = [0.25, 0.5, 0.75].map((offset) =>
  Float64Array.from({ length: HALF * 2 }, (_, i) => {
    const x = i - HALF + 1 - offset;
    const window = 0.5 + 0.5 * Math.cos((Math.PI * x) / HALF);
    return (Math.sin(Math.PI * x) / (Math.PI * x)) * window;
  }),
);

function peaks({ data, frames }) {
  let peak = 0;
  let clipped = 0;
  for (const samples of data) {
    let run = 0;
    for (let i = 0; i < frames; i++) {
      const level = Math.abs(samples[i]);
      if (level > peak) peak = level;
      run = level >= 0.9999 ? run + 1 : 0;
      if (run === 3) clipped++;
    }
  }
  // Picos entre muestras: se interpola solo donde la señal se acerca al máximo.
  let truePeak = peak;
  const near = peak / 2;
  for (const samples of data) {
    for (let i = HALF - 1; i < frames - HALF; i++) {
      if (Math.abs(samples[i]) < near && Math.abs(samples[i + 1]) < near) continue;
      for (const taps of PHASES) {
        let sum = 0;
        for (let k = 0, at = i - HALF + 1; k < HALF * 2; k++, at++) sum += samples[at] * taps[k];
        const level = Math.abs(sum);
        if (level > truePeak) truePeak = level;
      }
    }
  }
  return { truePeak: 2 * dB(truePeak), samplePeak: 2 * dB(peak), clipped };
}

// -- tono y estéreo ----------------------------------------------------------

function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let size = 2; size <= n; size *= 2) {
    const half = size / 2;
    for (let k = 0; k < half; k++) {
      const wr = Math.cos((-2 * Math.PI * k) / size);
      const wi = Math.sin((-2 * Math.PI * k) / size);
      for (let a = k, b = k + half; b < n; a += size, b += size) {
        const xr = re[b] * wr - im[b] * wi;
        const xi = re[b] * wi + im[b] * wr;
        re[b] = re[a] - xr;
        im[b] = im[a] - xi;
        re[a] += xr;
        im[a] += xi;
      }
    }
  }
}

function spectrum({ data, frames, rate }) {
  const [left, right = left] = data;
  const mid = new Float64Array(FFT_SIZE / 2);
  const side = new Float64Array(FFT_SIZE / 2);
  const re = new Float64Array(FFT_SIZE);
  const im = new Float64Array(FFT_SIZE);
  const window = Float64Array.from(re, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / FFT_SIZE));
  for (let start = 0; start + FFT_SIZE <= frames; start += FFT_SIZE) {
    // Una sola FFT compleja da a la vez el centro (real) y los laterales (imaginaria).
    for (let i = 0; i < FFT_SIZE; i++) {
      const l = left[start + i];
      const r = right[start + i];
      re[i] = ((l + r) / 2) * window[i];
      im[i] = ((l - r) / 2) * window[i];
    }
    fft(re, im);
    for (let k = 1; k < FFT_SIZE / 2; k++) {
      const m = FFT_SIZE - k;
      mid[k] += ((re[k] + re[m]) ** 2 + (im[k] - im[m]) ** 2) / 4;
      side[k] += ((im[k] + im[m]) ** 2 + (re[k] - re[m]) ** 2) / 4;
    }
  }
  const sum = (values, from, to) => {
    let total = 0;
    for (let k = Math.ceil((from * FFT_SIZE) / rate); k < Math.min((to * FFT_SIZE) / rate, values.length); k++) total += values[k];
    return total;
  };
  const total = sum(mid, 20, 20000) + sum(side, 20, 20000);
  const tone = {};
  for (const [name, [from, to]] of Object.entries(BANDS)) {
    tone[name] = dB((sum(mid, from, to) + sum(side, from, to)) / total);
  }
  const share = (from, to) => {
    const s = sum(side, from, to);
    return (100 * s) / Math.max(s + sum(mid, from, to), 1e-20);
  };
  return { tone, width: share(20, 20000), bassWidth: share(20, 120) };
}

// -- resultado ---------------------------------------------------------------

async function measure(path) {
  const audio = await load(path);
  const level = loudness(audio);
  const peak = peaks(audio);
  return { audio, level, peak, ...spectrum(audio) };
}

function report({ audio, level, peak, tone, width, bassWidth }) {
  const warnings = [];
  if (peak.clipped) warnings.push(`Posible recorte digital en ${peak.clipped} puntos`);
  if (peak.truePeak > -1) warnings.push("El pico real supera -1 dBTP: puede distorsionar al comprimirse en streaming");
  if (bassWidth > 20) warnings.push("Hay mucho contenido lateral por debajo de 120 Hz: puede perder graves en mono");
  if (audio.data.length === 1) warnings.push("El archivo es mono");
  return {
    duration_seconds: round(audio.frames / audio.rate),
    sample_rate: audio.rate,
    integrated_lufs: round(level.integrated),
    short_term_max_lufs: level.shortTermMax === null ? null : round(level.shortTermMax),
    loudness_range_lu: level.range === null ? null : round(level.range),
    true_peak_dbtp: round(peak.truePeak),
    peak_to_loudness_db: round(peak.truePeak - level.integrated),
    tone_db: Object.fromEntries(Object.entries(tone).map(([name, value]) => [name, round(value)])),
    side_percent: round(width),
    bass_side_percent: round(bassWidth),
    youtube_gain_db: round(Math.min(0, YOUTUBE_LUFS - level.integrated)),
    warnings,
  };
}

export async function analyzeAudio({ path }) {
  return report(await measure(path));
}

export async function compareAudio({ path, references }) {
  if (!Array.isArray(references) || !references.length || references.length > 5) {
    throw new Error("Indica entre 1 y 5 referencias");
  }
  const song = await measure(path);
  const others = [];
  for (const reference of references) {
    const { audio, ...rest } = await measure(reference); // sin guardar el audio en memoria
    others.push(rest);
  }
  const average = (pick) => mean(others.map(pick));
  const difference = (pick) => round(pick(song) - average(pick));
  const tone = {};
  const eq = {};
  for (const name of Object.keys(BANDS)) {
    tone[name] = difference((m) => m.tone[name]);
    // Se corrige la mitad de la diferencia, con tope, e ignorando lo inaudible.
    eq[name] = Math.abs(tone[name]) < 1 ? 0 : round(Math.max(-2, Math.min(2, -tone[name] / 2)));
  }
  return {
    song: report(song),
    references: references.length,
    difference: {
      integrated_lufs: difference((m) => m.level.integrated),
      peak_to_loudness_db: difference((m) => m.peak.truePeak - m.level.integrated),
      side_percent: difference((m) => m.width),
      tone_db: tone,
    },
    suggested_eq_db: eq,
  };
}
