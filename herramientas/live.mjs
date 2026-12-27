// Ejecuta una orden suelta. Ejemplos:
//   node herramientas/live.mjs help
//   node herramientas/live.mjs load_device track=1 query=Serum
import { connect } from "../conector/server/cliente.mjs";

const [cmd = "help", ...pairs] = process.argv.slice(2);
const args = {};
for (const pair of pairs) {
  const cut = pair.indexOf("=");
  if (cut < 1) {
    console.error(`Escribe los argumentos como nombre=valor: ${pair}`);
    process.exit(1);
  }
  const text = pair.slice(cut + 1);
  try {
    args[pair.slice(0, cut)] = JSON.parse(text);
  } catch {
    args[pair.slice(0, cut)] = text;
  }
}

try {
  const live = await connect();
  try {
    console.log(JSON.stringify(await live.call(cmd, args), null, 2));
  } finally {
    live.close();
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
