// Revisa si la cadena de máster está lista y explica solo lo que falta.
export const RACK = "Master Canal";

// controls: cuántos controles debe mostrar el plugin, sin contar "Device On".
const CHAIN = [
  {
    name: "Pro-Q 4",
    controls: 7,
    prepare: "Crea 7 bandas: shelf en 40 Hz; campanas en 95, 270, 1000, 3500 y 8500 Hz; shelf en 14 kHz",
    move: "la ganancia de cada una de las 7 bandas",
    finish: "Deja todas las ganancias a 0 dB",
  },
  { name: "soothe2", controls: 2, prepare: "Déjalo muy suave", move: "la cantidad (depth) y la mezcla (mix)" },
  { name: "Pro-MB", controls: 2, prepare: "Crea una banda de 20 a 150 Hz", move: "Threshold y Range de esa banda", finish: "Deja Range a 0 dB" },
  { name: "Pro-C 3", controls: 2, prepare: "Ratio 1,5:1, ataque lento y release automático", move: "Threshold y la ganancia de salida" },
  { name: "Saturn 2", controls: 2, prepare: "Una sola banda con un estilo suave", move: "Drive y Mix", finish: "Deja Mix al 0 %" },
  { name: "Utility", native: true, prepare: "Es de Live: colócalo justo antes de Pro-L 2" },
  { name: "Pro-L 2", controls: 2, prepare: "Activa True Peak y pon la salida (Output Level) en -1 dB", move: "Gain y Output Level" },
];

const CONFIGURE = "Pulsa Configure en la barra de título del plugin en Live, abre su ventana, mueve un poco los controles indicados y vuelve a pulsar Configure";
const SAVE = `Selecciona todos los dispositivos de la cadena, pulsa Ctrl+G (Cmd+G en Mac), pulsa el icono del disquete del rack y llámalo "${RACK}". Así no habrá que repetirlo en otros proyectos`;

const flatten = (devices) =>
  devices.flatMap((d) => [d, ...(d.chains ?? []).flatMap((chain) => flatten(chain.devices))]);

function review(step, devices) {
  const device = devices.find((d) => d.name.toLowerCase().includes(step.name.toLowerCase()));
  if (!device) return { plugin: step.name, status: "falta en la pista", todo: [`Carga ${step.name}`, step.prepare] };
  const visible = device.parameter_count - 1;
  if (step.native || visible >= step.controls) return { plugin: step.name, status: "listo", device: device.device };
  return {
    plugin: step.name,
    status: "faltan controles",
    device: device.device,
    visible_controls: visible,
    todo: [step.prepare, `${CONFIGURE}: ${step.move}`, step.finish].filter(Boolean),
  };
}

export async function checkMastering(live, { track } = {}) {
  const search = await live.call("search_browser", { query: RACK, category: "user_library" });
  const rack = search.items.find((item) => item.name.replace(/\.adg$/i, "").toLowerCase() === RACK.toLowerCase());
  const result = { rack_name: RACK, rack_saved: Boolean(rack) };
  if (rack) result.rack_uri = rack.uri;
  else if (search.partial) result.note = "La biblioteca es muy grande y no se ha podido revisar entera: pregunta al usuario si ya guardó el rack";

  if (track === undefined) {
    result.next_step = rack
      ? "Carga el rack con load_device y su rack_uri, y vuelve a llamar indicando la pista para comprobar que muestra los controles"
      : "Guía al usuario para preparar la cadena, de un plugin en uno, y después para guardar el rack";
    if (!rack) result.plugins = CHAIN.map((step) => review(step, []));
    if (!rack) result.save_rack = SAVE;
    return result;
  }

  const devices = flatten(await live.call("list_devices", { track }));
  result.plugins = CHAIN.map((step) => review(step, devices));
  const pending = result.plugins.filter((p) => p.status !== "listo");
  result.ready = pending.length === 0;
  if (pending.length) {
    result.next_step = `Falta ${pending[0].plugin}. Guía al usuario solo con ese plugin y vuelve a comprobar antes de pasar al siguiente`;
  } else if (!rack) {
    result.next_step = "La cadena está lista, pero sin guardar: recuerda al usuario que guarde el rack ahora";
    result.save_rack = SAVE;
  } else {
    result.next_step = "Todo listo. Si el usuario ha cambiado algo de la cadena, recuérdale que vuelva a guardar el rack";
  }
  return result;
}
