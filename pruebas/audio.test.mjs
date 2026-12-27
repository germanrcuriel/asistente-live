// Comprueba las medidas con señales de resultado conocido (varias de EBU Tech 3341/3342).
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { analyzeAudio, compareAudio } from "../conector/server/audio.mjs";

const folder = mkdtempSync(join(tmpdir(), "audio-"));
after(() => rmSync(folder, { recursive: true, force: true }));
const near = (actual, expected, margin, what) =>
  assert.ok(Math.abs(actual - expected) <= margin, `${what ?? ""} esperaba ${expected}, hay ${actual}`);

const amp = (db) => 10 ** (db / 20);
function wav(name, rate, channels, { bits = 24 } = {}) {
  const bytes = bits / 8;
  const frames = channels[0].length;
  const size = frames * channels.length * bytes;
  const b = Buffer.alloc(44 + size);
  b.write("RIFF", 0); b.writeUInt32LE(36 + size, 4); b.write("WAVEfmt ", 8); b.writeUInt32LE(16, 16);
  b.writeUInt16LE(bits === 32 ? 3 : 1, 20); b.writeUInt16LE(channels.length, 22); b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * channels.length * bytes, 28); b.writeUInt16LE(channels.length * bytes, 32); b.writeUInt16LE(bits, 34);
  b.write("data", 36); b.writeUInt32LE(size, 40);
  let at = 44;
  for (let i = 0; i < frames; i++) for (const c of channels) {
    if (bits === 32) b.writeFloatLE(c[i], at);
    else b.writeIntLE(Math.max(-(2 ** (bits - 1)), Math.min(2 ** (bits - 1) - 1, Math.round(c[i] * 2 ** (bits - 1)))), at, bytes);
    at += bytes;
  }
  const path = join(folder, name);
  writeFileSync(path, b);
  return path;
}
// tramos: [dB, segundos]
function sine(rate, freq, parts, phase = 0) {
  const out = [];
  for (const [level, seconds] of parts) {
    for (let i = 0; i < rate * seconds; i++) out.push(amp(level) * Math.sin((2 * Math.PI * freq * out.length) / rate + phase));
  }
  return out;
}

test("sonoridad integrada: EBU 3341, casos 1 a 3", async () => {
  for (const [name, parts, expected] of [
    ["c1", [[-23, 20]], -23],
    ["c2", [[-33, 20]], -33],
    ["c3", [[-36, 10], [-23, 60], [-36, 10]], -23],
  ]) {
    const s = sine(48000, 1000, parts);
    near((await analyzeAudio({ path: wav(`${name}.wav`, 48000, [s, s]) })).integrated_lufs, expected, 0.1, name);
  }
});

test("rango de sonoridad: EBU 3342, casos 1 y 2", async () => {
  for (const [name, parts, expected] of [["r1", [[-20, 20], [-30, 20]], 10], ["r2", [[-20, 20], [-15, 20]], 5]]) {
    const s = sine(48000, 1000, parts);
    near((await analyzeAudio({ path: wav(`${name}.wav`, 48000, [s, s]) })).loudness_range_lu, expected, 1, name);
  }
});

test("pico real entre muestras y formatos de 16, 24 y 32 bits", async () => {
  for (const bits of [16, 24, 32]) {
    // A un cuarto de la frecuencia de muestreo y 45°, las muestras quedan 3 dB por debajo del pico.
    const s = sine(44100, 11025, [[-6, 2]], Math.PI / 4);
    const m = await analyzeAudio({ path: wav(`tp${bits}.wav`, 44100, [s, s], { bits }) });
    near(m.true_peak_dbtp, -6, 0.3, `${bits} bits`);
    assert.equal(m.sample_rate, 44100);
  }
});

test("detecta recorte, graves fuera de fase y mono", async () => {
  const square = sine(48000, 100, [[12, 2]]).map((x) => Math.max(-1, Math.min(1, x)));
  const clipped = await analyzeAudio({ path: wav("clip.wav", 48000, [square, square], { bits: 32 }) });
  assert.match(clipped.warnings.join(), /recorte/);
  const low = sine(48000, 60, [[-12, 2]]);
  const phase = await analyzeAudio({ path: wav("fase.wav", 48000, [low, low.map((x) => -x)]) });
  near(phase.side_percent, 100, 0.1);
  assert.match(phase.warnings.join(), /mono/);
  const mono = await analyzeAudio({ path: wav("mono.wav", 48000, [low]) });
  assert.equal(mono.side_percent, 0);
  assert.match(mono.warnings.join(), /es mono/);
});

test("compara con referencias y propone una corrección moderada", async () => {
  const mix = (high) => {
    const low = sine(48000, 100, [[-20, 4]]);
    const top = sine(48000, 8000, [[high, 4]]);
    return low.map((x, i) => x + top[i]);
  };
  const [dull, bright] = [mix(-40), mix(-30)];
  const song = wav("apagada.wav", 48000, [dull, dull]);
  const reference = wav("brillante.wav", 48000, [bright, bright]);
  const result = await compareAudio({ path: song, references: [reference] });
  near(result.difference.tone_db.high, -9.6, 0.3);
  assert.equal(result.suggested_eq_db.high, 2);
  assert.equal(result.suggested_eq_db.bass, 0);
  const same = await compareAudio({ path: song, references: [song] });
  assert.ok(Object.values(same.suggested_eq_db).every((v) => v === 0));
});

test("lee AIFF", async () => {
  const rate = 48000;
  const s = sine(rate, 1000, [[-23, 3]]);
  const b = Buffer.alloc(54 + s.length * 4);
  b.write("FORM", 0); b.writeUInt32BE(b.length - 8, 4); b.write("AIFFCOMM", 8); b.writeUInt32BE(18, 16);
  b.writeUInt16BE(2, 20); b.writeUInt32BE(s.length, 22); b.writeUInt16BE(16, 26);
  b.writeUInt16BE(16383 + 15, 28); b.writeUInt32BE(rate * 2 ** 16, 30);
  b.write("SSND", 38); b.writeUInt32BE(8 + s.length * 4, 42);
  s.forEach((x, i) => { const v = Math.round(x * 32767); b.writeInt16BE(v, 54 + i * 4); b.writeInt16BE(v, 56 + i * 4); });
  const path = join(folder, "a.aif");
  writeFileSync(path, b);
  const m = await analyzeAudio({ path });
  assert.equal(m.sample_rate, rate);
  near(m.integrated_lufs, -23, 0.1);
});

test("errores claros", async () => {
  await assert.rejects(analyzeAudio({ path: "cancion.wav" }), /ruta completa/);
  await assert.rejects(analyzeAudio({ path: join(folder, "nada.wav") }), /No encuentro/);
  const silence = new Array(48000).fill(0);
  await assert.rejects(analyzeAudio({ path: wav("silencio.wav", 48000, [silence, silence]) }), /silencio/);
  await assert.rejects(compareAudio({ path: join(folder, "c1.wav"), references: [] }), /referencias/);
});
