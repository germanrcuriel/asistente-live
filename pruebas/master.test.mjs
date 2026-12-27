import assert from "node:assert/strict";
import { test } from "node:test";
import { checkMastering } from "../conector/server/master.mjs";

const fake = ({ rack = false, partial = false, devices = [] }) => ({
  call: async (cmd) =>
    cmd === "search_browser"
      ? { partial, items: rack ? [{ name: "Master Canal viejo.adg", uri: "no" }, { name: "Master Canal.adg", uri: "si" }] : [] }
      : devices,
});
const device = (name, parameter_count, extra) => ({ name, device: "1", parameter_count, ...extra });
const full = [["FabFilter Pro-Q 4", 8], ["soothe2", 52], ["Pro-MB", 3], ["Pro-C 3", 3], ["Saturn 2", 3], ["Utility", 10], ["Pro-L 2", 17]].map(([n, c]) => device(n, c));

test("sin nada preparado, da la guía completa", async () => {
  const r = await checkMastering(fake({}));
  assert.equal(r.rack_saved, false);
  assert.equal(r.plugins.length, 7);
  assert.match(r.save_rack, /disquete/);
});

test("con el rack guardado, indica cómo cargarlo", async () => {
  const r = await checkMastering(fake({ rack: true }));
  assert.equal(r.rack_uri, "si");
  assert.equal(r.plugins, undefined);
});

test("señala solo los plugins sin controles, y el primero que toca", async () => {
  const devices = full.map((d) => (d.name === "Pro-MB" || d.name === "Saturn 2" ? { ...d, parameter_count: 1 } : d));
  const r = await checkMastering(fake({ devices }), { track: 5 });
  assert.equal(r.ready, false);
  assert.deepEqual(r.plugins.filter((p) => p.status !== "listo").map((p) => p.plugin), ["Pro-MB", "Saturn 2"]);
  assert.match(r.next_step, /Pro-MB/);
  assert.match(r.plugins[2].todo.join(" "), /Configure.*Threshold y Range/);
});

test("cadena lista sin guardar: recuerda guardar el rack", async () => {
  const r = await checkMastering(fake({ devices: full }), { track: 5 });
  assert.equal(r.ready, true);
  assert.match(r.next_step, /guarde el rack/);
});

test("encuentra los plugins dentro del rack", async () => {
  const rack = device("Master Canal", 17, { chains: [{ name: "Cadena", devices: full }] });
  const r = await checkMastering(fake({ rack: true, devices: [rack] }), { track: 1 });
  assert.equal(r.ready, true);
  assert.equal(r.save_rack, undefined);
});

test("no afirma que falte el rack si la búsqueda quedó a medias", async () => {
  assert.match((await checkMastering(fake({ partial: true }))).note, /pregunta/);
});
