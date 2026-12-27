// Modifica el set: solo contra el simulador. Se lanza con npm test.
import assert from "node:assert/strict";
import net from "node:net";
import { after, before, test } from "node:test";
import { connect } from "../conector/server/cliente.mjs";

let live;
before(async () => (live = await connect({ timeout: 5000 })));
after(() => live.close());

test("lee el set, con acentos", async () => {
  assert.equal((await live.call("get_song")).live_version, "12.4.17");
  const tracks = await live.call("list_tracks");
  assert.deepEqual(tracks.map((t) => t.track), [1, 2, "return:1", "master"]);
  assert.equal(tracks[1].name, "Voz ñ");
});

test("mezcla con valores legibles", async () => {
  const track = await live.call("set_track", { track: "voz Ñ", volume: "-6 dB", pan: "30L", sends: { 1: "-inf dB" }, color: "#ff8800" });
  assert.equal(track.volume, "-6.0 dB");
  assert.equal(track.pan, "30L");
  assert.deepEqual(track.sends, ["-inf dB"]);
  assert.equal(track.color, "#FF8800");
  assert.equal((await live.call("set_track", { track: 2, pan: "C" })).pan, "C");
  await assert.rejects(live.call("set_track", { track: 2, volume: "50 dB" }), /Fuera de rango/);
  await assert.rejects(live.call("set_track", { track: 2, volume: "5 Hz" }), /unidad/);
});

test("carga un plugin, prefiere VST3 y mueve sus controles", async () => {
  const loaded = await live.call("load_device", { track: 1, query: "serum" });
  assert.deepEqual(loaded.devices, ["Serum"]);
  assert.deepEqual(loaded.other_matches, ["plugins/VST2/Serum"]);
  const at = { track: 1, device: 1 };
  assert.equal((await live.call("get_parameters", { ...at, query: "cutoff" })).total, 2);
  assert.equal((await live.call("set_parameter", { ...at, parameter: "cutoff", display: "800 Hz" })).display, "800 Hz");
  assert.equal((await live.call("set_parameter", { ...at, parameter: "Cutoff", display: "2.5 kHz" })).display, "2.50 kHz");
  await assert.rejects(live.call("set_parameter", { ...at, parameter: "cut", value: 0 }), /ambiguo/);
  await assert.rejects(live.call("set_parameter", { ...at, parameter: "cutoff", value: 7 }), /rango/);
  assert.equal((await live.call("set_preset", { ...at, preset: "bajo gordo" })).preset, "Bajo gordo");
  assert.equal((await live.call("list_presets", at)).current, 2);
  await live.call("set_device_on", { ...at, on: false });
  assert.equal((await live.call("get_parameters", at)).parameters[0].display, "Off");
});

test("avisa si el plugin necesita Configure", async () => {
  const closed = await live.call("load_device", { track: "return:1", query: "cerrado" });
  assert.match(closed.hint, /Configure/);
  assert.match((await live.call("get_parameters", { track: "return:1", device: 1 })).hint, /disquete/);
  const open = await live.call("load_device", { track: "return:1", query: "serum" });
  assert.equal(open.hint, undefined);
});

test("llega a los plugins dentro de racks", async () => {
  const [rack] = await live.call("list_devices", { track: "master" });
  assert.equal(rack.chains[0].devices[0].device, "1/1/1");
  const p = await live.call("set_parameter", { track: "master", device: "1/1/1", parameter: "Cutoff Env", display: "40%" });
  assert.equal(p.display, "40 %");
});

test("clips y notas", async () => {
  const note = { pitch: 60, start: 0, duration: 1 };
  await live.call("create_clip", { track: 1, slot: 1, notes: [note] });
  assert.deepEqual(await live.call("get_notes", { track: 1, slot: 1 }), [{ ...note, velocity: 100 }]);
  await assert.rejects(live.call("create_clip", { track: 1, slot: 1 }), /ya tiene/);
  await assert.rejects(live.call("create_clip", { track: 1, slot: 2, notes: [{ pitch: 200, start: 0, duration: 1 }] }), /rango/);
  assert.equal((await live.call("list_clips", { track: 1 })).length, 1);
  await assert.rejects(live.call("create_clip", { track: 2, slot: 1 }), /no es MIDI/);
});

test("errores claros", async () => {
  await assert.rejects(live.call("no_existe"), /desconocida/);
  await assert.rejects(live.call("set_track", {}), /Argumentos/);
  await assert.rejects(live.call("set_track", { track: 99 }), /No existe/);
  const help = await live.call("help");
  assert.equal(help.find((c) => c.cmd === "delete_track").destructive, true);
});

test("rechaza peticiones de una página web", async () => {
  const body = '{"id":1,"cmd":"set_song","args":{"tempo":200}}\n';
  const reply = await new Promise((resolve) => {
    let text = "";
    const socket = net.connect(17899, "127.0.0.1", () => socket.write(`POST / HTTP/1.1\r\nHost: x\r\n\r\n${body}`));
    socket.on("data", (d) => (text += d)).on("error", () => {}).on("close", () => resolve(text));
  });
  assert.doesNotMatch(reply, /"ok": true/);
  assert.equal((await live.call("get_song")).tempo, 120);
});
