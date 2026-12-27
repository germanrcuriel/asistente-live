// Prueba guiada: solo añade una pista nueva; no toca nada de lo que ya tengas.
import { connect } from "../conector/server/cliente.mjs";

try {
  const live = await connect();
  try {
    const song = await live.call("get_song");
    console.log(`Conectado a Live ${song.live_version} (${song.tempo} BPM, ${song.tracks} pistas)`);

    const { track } = await live.call("create_track", { name: "Prueba asistente", color: "#FF8800" });
    console.log(`Pista ${track} creada`);

    const loaded = await live.call("load_device", { track, query: "Operator", category: "instruments" });
    console.log(`Instrumento cargado: ${loaded.devices.join(", ")}`);

    const chord = (start, ...pitches) =>
      pitches.map((pitch) => ({ pitch, start, duration: 4, velocity: 90 }));
    await live.call("create_clip", {
      track,
      slot: 1,
      length: 16,
      name: "Am F C G",
      notes: [
        ...chord(0, 57, 60, 64),
        ...chord(4, 53, 57, 60),
        ...chord(8, 48, 52, 55),
        ...chord(12, 55, 59, 62),
      ],
    });
    console.log("Clip con 4 acordes creado");

    const mixed = await live.call("set_track", { track, volume: "-6 dB" });
    console.log(`Volumen: ${mixed.volume}`);

    const plugins = await live.call("search_browser", { category: "plugins", limit: 200 });
    console.log(`\nPlugins encontrados: ${plugins.total}`);
    for (const item of plugins.items) console.log(`  ${item.path}`);
  } finally {
    live.close();
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
