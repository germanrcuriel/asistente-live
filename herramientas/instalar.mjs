// Copia el puente a la User Library de Ableton y muestra cómo conectar cada IA.
// Si tu User Library no está en su sitio habitual: npm run instalar -- "ruta/User Library"
import { cpSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const documents = process.platform === "darwin" ? "Music" : "Documents";
const library = process.argv[2] ?? join(homedir(), documents, "Ableton", "User Library");
if (!existsSync(library)) {
  console.error(
    `No encuentro la User Library en ${library}\n` +
      'Mira su ruta en Live (Ajustes → Library) y ejecuta: npm run instalar -- "ruta"',
  );
  process.exit(1);
}

const source = fileURLToPath(new URL("../puente/AsistenteLive", import.meta.url));
const target = join(library, "Remote Scripts", "AsistenteLive");
cpSync(source, target, { recursive: true, filter: (path) => !path.includes("__pycache__") });

const server = fileURLToPath(new URL("../conector/server/index.mjs", import.meta.url));
const launch = `"${process.execPath}" "${server}"`;
const json = JSON.stringify({ mcpServers: { ableton: { command: process.execPath, args: [server] } } }, null, 2);

console.log(`Puente instalado en ${target}

1. Reinicia Live.
2. Ajustes → Link, Tempo & MIDI → Superficie de control: AsistenteLive.
3. Conecta tu IA con estos datos:

   Nombre:     ableton
   Tipo:       STDIO
   Comando:    ${process.execPath}
   Argumentos: ${server}

Por terminal:
   opencode mcp add --global ableton -- ${launch}
   claude mcp add --scope user ableton -- ${launch}

Por archivo de configuración (Cursor, Gemini CLI, LM Studio...):
${json}`);
