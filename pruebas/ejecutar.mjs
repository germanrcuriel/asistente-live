// Lanza un Live simulado y todas las pruebas contra él. No necesita Ableton.
// Si Python no se llama "python": PYTHON=/ruta/a/python npm test
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = (name) => fileURLToPath(new URL(name, import.meta.url));
const python = process.env.PYTHON ?? (process.platform === "win32" ? "python" : "python3");

const simulator = spawn(python, ["-u", here("live_simulado.py"), "60"]);
simulator.stderr.pipe(process.stderr);
await new Promise((resolve, reject) => {
  simulator.stdout.once("data", resolve);
  simulator.once("error", () => reject(new Error(`No encuentro Python (${python}); usa la variable PYTHON`)));
  simulator.once("exit", () => reject(new Error("El simulador no ha arrancado; usa la variable PYTHON")));
});

const { status } = spawnSync(process.execPath, ["--test", here("puente.test.mjs"), here("conector.test.mjs"), here("audio.test.mjs"), here("master.test.mjs")], {
  stdio: "inherit",
  env: { ...process.env, ASISTENTE_LIVE_PORT: "17899" },
});
simulator.removeAllListeners("exit");
simulator.kill();
process.exitCode = status ?? 1;
