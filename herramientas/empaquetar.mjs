// Genera asistente-live.mcpb (un zip) para instalarlo en la app de Claude.
import { execFileSync } from "node:child_process";
import { renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const target = join(root, "asistente-live.mcpb");
const zip = join(root, "asistente-live.zip");
const options = { cwd: join(root, "conector"), stdio: "inherit" };

rmSync(zip, { force: true });
rmSync(target, { force: true });
if (process.platform === "win32") {
  // El tar de Windows crea zips con rutas correctas; Compress-Archive no siempre.
  const tar = join(process.env.SystemRoot, "System32", "tar.exe");
  execFileSync(tar, ["-a", "-c", "-f", zip, "manifest.json", "server"], options);
} else {
  execFileSync("zip", ["-q", "-r", zip, "manifest.json", "server"], options);
}
renameSync(zip, target);
console.log(`Creado ${target}`);
