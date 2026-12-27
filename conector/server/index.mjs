// Servidor MCP por stdio: traduce las herramientas de la IA a órdenes del puente.
// Atiende a clientes clásicos (saludo `initialize`) y a los de la versión 2026-07-28
// (sin saludo: cada petición declara su versión en _meta).
// stdout es solo para el protocolo; no escribas nada más en él.
import { createInterface } from "node:readline";
import { analyzeAudio, compareAudio } from "./audio.mjs";
import { connect } from "./cliente.mjs";
import { audioTools, instructions, tools as liveTools } from "./herramientas.mjs";
import { checkMastering } from "./master.mjs";

const LEGACY_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const MODERN_VERSIONS = ["2026-07-28"];
const META = "io.modelcontextprotocol/";
const serverInfo = { name: "asistente-live", version: "0.4.0" };
const capabilities = { tools: {} };
const cacheable = { ttlMs: 3_600_000, cacheScope: "private" };
const tools = [...liveTools, ...audioTools];
const local = {
  analyze_audio: analyzeAudio,
  compare_audio: compareAudio,
  check_mastering_setup: async (args) => checkMastering(await getLive(), args),
};
const names = new Set(tools.map((tool) => tool.name));

const rpcError = (code, message, data) => Object.assign(new Error(message), { code, data });

// Una sola conexión, compartida por todas las llamadas; se rehace si Live se reinicia.
let connection = null;
async function getLive() {
  const current = connection;
  const live = await current?.catch(() => null);
  if (live && !live.closed) return live;
  // Si otra llamada ya ha reconectado mientras esperábamos, se usa su conexión.
  if (connection === current) connection = connect();
  return connection;
}

async function callTool({ name, arguments: args }) {
  if (!names.has(name)) throw rpcError(-32602, `Unknown tool: ${name}`);
  try {
    const result = Object.hasOwn(local, name)
      ? await local[name](args ?? {})
      : await (await getLive()).call(name, args ?? {});
    const text = typeof result === "string" ? result : JSON.stringify(result);
    return { content: [{ type: "text", text }], isError: false };
  } catch (error) {
    // Los fallos de Live van como resultado para que la IA pueda corregirlos o explicarlos.
    return { content: [{ type: "text", text: error.message }], isError: true };
  }
}

const legacy = {
  initialize: ({ protocolVersion }) => ({
    protocolVersion: LEGACY_VERSIONS.includes(protocolVersion) ? protocolVersion : LEGACY_VERSIONS[0],
    capabilities,
    serverInfo,
    instructions,
  }),
  ping: () => ({}),
  "tools/list": () => ({ tools }),
  "tools/call": callTool,
};

const modern = {
  "server/discover": () => ({ supportedVersions: MODERN_VERSIONS, capabilities, instructions, ...cacheable }),
  "tools/list": () => ({ tools, ...cacheable }),
  "tools/call": callTool,
};

async function handle({ method, params = {} }) {
  const version = params._meta?.[META + "protocolVersion"];
  const isModern = method !== "initialize" && version !== undefined;
  if (isModern && !MODERN_VERSIONS.includes(version)) {
    throw rpcError(-32022, "Unsupported protocol version", { supported: MODERN_VERSIONS, requested: version });
  }
  if (isModern && !params._meta[META + "clientCapabilities"]) {
    throw rpcError(-32602, `Missing _meta field: ${META}clientCapabilities`);
  }
  const methods = isModern ? modern : legacy;
  if (!Object.hasOwn(methods, method)) throw rpcError(-32601, `Method not found: ${method}`);
  const result = await methods[method](params);
  return isModern ? { resultType: "complete", ...result, _meta: { [META + "serverInfo"]: serverInfo } } : result;
}

const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");

async function onLine(line) {
  if (!line.trim()) return;
  let request;
  try {
    request = JSON.parse(line);
  } catch {
    send({ id: null, error: { code: -32700, message: "Parse error" } });
    return;
  }
  if (request?.id === undefined || !request.method) return; // notificaciones y respuestas
  try {
    send({ id: request.id, result: await handle(request) });
  } catch (error) {
    send({ id: request.id, error: { code: error.code ?? -32603, message: error.message, data: error.data } });
  }
}

const running = new Set();
createInterface({ input: process.stdin })
  .on("line", (line) => {
    const job = onLine(line).finally(() => running.delete(job));
    running.add(job);
  })
  .on("close", async () => {
    // La aplicación se ha cerrado: termina lo pendiente y suelta la conexión.
    await Promise.all(running);
    (await connection?.catch(() => null))?.close();
  });
