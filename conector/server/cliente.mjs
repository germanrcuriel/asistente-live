// Cliente del puente: envía una orden a Live y devuelve su resultado.
import net from "node:net";

const PORT = Number(process.env.ASISTENTE_LIVE_PORT ?? 17812);

export function connect({ timeout = 30_000 } = {}) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(PORT, "127.0.0.1");
    const waiting = new Map();
    let nextId = 1;
    let buffer = "";
    let closed = false;

    const failAll = (error) => {
      for (const { reject, timer } of waiting.values()) {
        clearTimeout(timer);
        reject(error);
      }
      waiting.clear();
    };

    socket.setEncoding("utf8");
    socket.on("data", (chunk) => {
      buffer += chunk;
      const lines = buffer.split("\n");
      buffer = lines.pop();
      for (const line of lines) {
        const message = JSON.parse(line);
        const entry = waiting.get(message.id);
        if (!entry) continue;
        waiting.delete(message.id);
        clearTimeout(entry.timer);
        if (message.ok) entry.resolve(message.result);
        else entry.reject(new Error(message.error));
      }
    });
    socket.on("close", () => {
      closed = true;
      failAll(new Error("Live ha cerrado la conexión"));
    });
    socket.on("error", (error) => {
      const friendly =
        error.code === "ECONNREFUSED"
          ? new Error(
              "No encuentro el puente. ¿Está Live abierto y AsistenteLive elegido como Control Surface?",
            )
          : error;
      failAll(friendly);
      reject(friendly);
    });
    socket.on("connect", () =>
      resolve({
        get closed() {
          return closed;
        },
        call(cmd, args = {}) {
          return new Promise((resolve, reject) => {
            const id = nextId++;
            const timer = setTimeout(() => {
              waiting.delete(id);
              reject(new Error(`Live no responde a ${cmd} (¿hay algún diálogo abierto?)`));
            }, timeout);
            waiting.set(id, { resolve, reject, timer });
            socket.write(JSON.stringify({ id, cmd, args }) + "\n");
          });
        },
        close: () => socket.end(),
      }),
    );
  });
}
