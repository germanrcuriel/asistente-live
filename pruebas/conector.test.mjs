// Usa el puente del puerto ASISTENTE_LIVE_PORT (simulado o real); no modifica el set.
// Para probar un conector empaquetado: CONECTOR=ruta/a/server/index.mjs.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const CONNECTOR = process.env.CONECTOR ?? fileURLToPath(new URL("../conector/server/index.mjs", import.meta.url));

function start(env = {}) {
  const child = spawn(process.execPath, [CONNECTOR], { env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "inherit"] });
  const waiting = new Map();
  let id = 0;
  createInterface({ input: child.stdout }).on("line", (line) => {
    const message = JSON.parse(line);
    waiting.get(message.id)?.(message);
  });
  return {
    request: (method, params) =>
      new Promise((resolve) => {
        waiting.set(++id, resolve);
        child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
      }),
    notify: (method) => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method }) + "\n"),
    kill: () => child.kill(),
  };
}

const mcp = start();
after(() => mcp.kill());
const call = async (name, args) => (await mcp.request("tools/call", { name, arguments: args })).result;

test("saludo MCP", async () => {
  const { result } = await mcp.request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "prueba", version: "1" } });
  assert.equal(result.protocolVersion, "2025-06-18");
  assert.ok(result.instructions);
  mcp.notify("notifications/initialized");
  assert.deepEqual((await mcp.request("ping")).result, {});
  assert.equal((await mcp.request("resources/list")).error.code, -32601);
  assert.equal((await mcp.request("tools/call", { name: "nada" })).error.code, -32602);
});

test("las herramientas coinciden con las órdenes del puente", async () => {
  const { audioTools } = await import("../conector/server/herramientas.mjs");
  const local = audioTools.map((t) => t.name);
  const all = (await mcp.request("tools/list")).result.tools;
  assert.ok(local.every((name) => all.some((t) => t.name === name)));
  const tools = all.filter((t) => !local.includes(t.name));
  const { connect } = await import("../conector/server/cliente.mjs");
  const live = await connect();
  const commands = (await live.call("help")).filter((c) => c.cmd !== "help");
  live.close();
  assert.deepEqual(tools.map((t) => t.name).sort(), commands.map((c) => c.cmd).sort());
  for (const command of commands) {
    const tool = tools.find((t) => t.name === command.cmd);
    assert.deepEqual(Object.keys(tool.inputSchema.properties).sort(), command.args.map((a) => a.replace("?", "")).sort(), command.cmd);
    assert.deepEqual([...tool.inputSchema.required].sort(), command.args.filter((a) => !a.endsWith("?")).sort(), command.cmd);
    assert.equal(tool.annotations.destructiveHint === true, command.destructive, command.cmd);
  }
});

test("llama a Live, también en paralelo", async () => {
  const [song, tracks, bad] = await Promise.all([call("get_song", {}), call("list_tracks"), call("list_clips", { track: "99" })]);
  assert.match(JSON.parse(song.content[0].text).live_version, /^12\./);
  assert.ok(JSON.parse(tracks.content[0].text).length > 0);
  assert.equal(bad.isError, true);
  const setup = await call("check_mastering_setup", {});
  assert.equal(typeof JSON.parse(setup.content[0].text).rack_saved, "boolean");
  const audio = await call("analyze_audio", { path: "sin-ruta.wav" });
  assert.match(audio.content[0].text, /ruta completa/);
});

test("aguanta 40 órdenes a la vez", async () => {
  const results = await Promise.all(Array.from({ length: 40 }, () => call("get_song", {})));
  assert.deepEqual(results.filter((r) => r.isError), []);
});

test("explica que Live no está disponible", async () => {
  const offline = start({ ASISTENTE_LIVE_PORT: "17898" });
  const { result } = await offline.request("tools/call", { name: "get_song", arguments: {} });
  offline.kill();
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /puente/);
});

test("negocia la versión con clientes clásicos", async () => {
  const version = async (protocolVersion) => (await mcp.request("initialize", { protocolVersion, capabilities: {} })).result.protocolVersion;
  assert.equal(await version("2024-11-05"), "2024-11-05");
  assert.equal(await version("2099-01-01"), "2025-11-25");
});

test("atiende a clientes 2026-07-28, sin saludo", async () => {
  const fresh = start();
  const meta = (version) => ({ "io.modelcontextprotocol/protocolVersion": version, "io.modelcontextprotocol/clientCapabilities": {} });
  const _meta = meta("2026-07-28");
  try {
    const found = (await fresh.request("server/discover", { _meta })).result;
    assert.deepEqual(found.supportedVersions, ["2026-07-28"]);
    const list = (await fresh.request("tools/list", { _meta })).result;
    for (const result of [found, list]) {
      assert.equal(result.resultType, "complete");
      assert.equal(typeof result.ttlMs, "number");
      assert.equal(result.cacheScope, "private");
    }
    const song = (await fresh.request("tools/call", { _meta, name: "get_song", arguments: {} })).result;
    assert.equal(song.resultType, "complete");
    assert.equal(song.isError, false);
    const old = await fresh.request("tools/list", { _meta: meta("2027-01-01") });
    assert.equal(old.error.code, -32022);
    assert.deepEqual(old.error.data.supported, ["2026-07-28"]);
    const partial = await fresh.request("tools/list", { _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28" } });
    assert.equal(partial.error.code, -32602);
  } finally {
    fresh.kill();
  }
});
