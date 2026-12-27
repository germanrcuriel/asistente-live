"""Servidor TCP sin hilos: una linea JSON por peticion y una por respuesta.

Peticion:  {"id": 1, "cmd": "list_tracks", "args": {}}
Respuesta: {"id": 1, "ok": true, "result": ...} o {"id": 1, "ok": false, "error": "..."}

Solo escucha en 127.0.0.1. Una linea que no sea una peticion valida cierra la
conexion, de modo que una pagina web no puede colar ordenes en un POST.
"""
import json
import socket
import time
import traceback

from .commands import CommandError, Pending

HOST = "127.0.0.1"
PORT = 17812
MAX_LINE = 4 * 1024 * 1024
BIND_RETRY_SECONDS = 2.0


class _Client:
    def __init__(self, sock):
        self.sock = sock
        self.inbox = b""
        self.outbox = b""
        self.closing = False


class Server:
    def __init__(self, commands, log, port=PORT):
        self._commands = commands
        self._log = log
        self._port = port
        self._listener = None
        self._next_bind = 0.0
        self._clients = []
        self._pending = []  # (cliente, id, Pending)

    # -- ciclo principal ---------------------------------------------------

    def tick(self):
        try:
            if self._listener is None:
                self._bind()
            if self._listener is not None:
                self._accept()
            for client in list(self._clients):
                self._read(client)
            self._poll_pending()
            for client in list(self._clients):
                self._write(client)
        except Exception:
            self._log("Asistente Live: " + traceback.format_exc())

    def close(self):
        for client in list(self._clients):
            self._drop(client)
        if self._listener is not None:
            self._listener.close()
            self._listener = None

    # -- red ---------------------------------------------------------------

    def _bind(self):
        now = time.monotonic()
        if now < self._next_bind:
            return
        self._next_bind = now + BIND_RETRY_SECONDS
        sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        try:
            if hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
                sock.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
            else:
                sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            sock.bind((HOST, self._port))
            sock.listen(64)
            sock.setblocking(False)
        except OSError as error:
            sock.close()
            self._log("Asistente Live: puerto %d no disponible (%s)" % (self._port, error))
            return
        self._listener = sock
        self._log("Asistente Live: escuchando en %s:%d" % (HOST, self._port))

    def _accept(self):
        while True:
            try:
                sock, _ = self._listener.accept()
            except (BlockingIOError, ConnectionError):
                return
            sock.setblocking(False)
            self._clients.append(_Client(sock))

    def _read(self, client):
        while not client.closing:
            try:
                data = client.sock.recv(65536)
            except BlockingIOError:
                break
            except OSError:
                self._drop(client)
                return
            if not data:
                self._drop(client)
                return
            client.inbox += data
            if len(client.inbox) > MAX_LINE:
                self._drop(client)
                return
        while b"\n" in client.inbox and not client.closing:
            line, client.inbox = client.inbox.split(b"\n", 1)
            if line.strip():
                self._handle(client, line)

    def _write(self, client):
        while client.outbox:
            try:
                sent = client.sock.send(client.outbox)
            except BlockingIOError:
                return
            except OSError:
                self._drop(client)
                return
            client.outbox = client.outbox[sent:]
        if client.closing:
            self._drop(client)

    def _drop(self, client):
        if client in self._clients:
            self._clients.remove(client)
        self._pending = [p for p in self._pending if p[0] is not client]
        client.sock.close()

    # -- peticiones --------------------------------------------------------

    def _handle(self, client, line):
        try:
            request = json.loads(line.decode("utf-8"))
            command = request["cmd"]
            args = request.get("args") or {}
            if not isinstance(command, str) or not isinstance(args, dict):
                raise ValueError
        except (ValueError, KeyError, TypeError, AttributeError):
            self._reply(client, None, error="Peticion no valida")
            client.closing = True
            return
        request_id = request.get("id")
        self._run(client, request_id, lambda: self._commands.run(command, args))

    def _run(self, client, request_id, action):
        try:
            result = action()
        except CommandError as error:
            self._reply(client, request_id, error=str(error))
        except Exception as error:
            self._log("Asistente Live: " + traceback.format_exc())
            self._reply(
                client, request_id, error="%s: %s" % (type(error).__name__, error)
            )
        else:
            if isinstance(result, Pending):
                self._pending.append((client, request_id, result))
            else:
                self._reply(client, request_id, result=result)

    def _poll_pending(self):
        waiting, self._pending = self._pending, []
        for client, request_id, pending in waiting:
            self._run(client, request_id, pending.poll)

    def _reply(self, client, request_id, result=None, error=None):
        if error is None:
            message = {"id": request_id, "ok": True, "result": result}
        else:
            message = {"id": request_id, "ok": False, "error": error}
        client.outbox += json.dumps(message).encode("utf-8") + b"\n"
