"""Integracion con Live. Es el unico archivo que depende de Live al importarse."""
import Live
from _Framework.ControlSurface import ControlSurface

from .commands import Commands
from .server import PORT, Server


class AsistenteLive(ControlSurface):
    def __init__(self, c_instance):
        super().__init__(c_instance)
        with self.component_guard():
            commands = Commands(
                self.song, self.application, Live.Clip.MidiNoteSpecification
            )
            self._server = Server(commands, self.log_message)
        self.show_message("Asistente Live: puente activo (puerto %d)" % PORT)

    def update_display(self):
        # Live llama aqui unas 10 veces por segundo desde su hilo principal,
        # el unico desde el que es seguro tocar el set.
        super().update_display()
        server = getattr(self, "_server", None)
        if server is not None:
            server.tick()

    def disconnect(self):
        self._server.close()
        super().disconnect()
