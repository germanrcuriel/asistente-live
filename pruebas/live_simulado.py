"""Live de mentira para probar el puente sin abrir Ableton.

Uso: python live_simulado.py [segundos]. Sirve en el puerto 17899.
"""
import math
import os
import sys
import time
from types import SimpleNamespace as NS

sys.dont_write_bytecode = True
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "puente"))

from AsistenteLive.commands import Commands  # noqa: E402
from AsistenteLive.server import Server  # noqa: E402


class Param:
    is_enabled = True

    def __init__(self, name, value, low, high, show, items=None):
        self.name, self.value, self.min, self.max = name, value, low, high
        self.str_for_value = show
        self.is_quantized = items is not None
        self._items = items

    @property
    def value_items(self):
        if not self.is_quantized:
            raise RuntimeError("value_items solo existe en parametros por pasos")
        return self._items


def on_off():
    return Param("Device On", 1, 0, 1, lambda v: "On" if v else "Off", ["Off", "On"])


def volume():
    return Param(
        "Volume", 0.85, 0, 1,
        lambda v: "-inf dB" if v <= 0 else "%.1f dB" % (40 * math.log10(v / 0.85) if v < 0.4 else 40 * v - 34),
    )


def pan():
    def show(v):
        n = round(abs(v) * 50)
        return "C" if n == 0 else "%d%s" % (n, "L" if v < 0 else "R")
    return Param("Pan", 0, -1, 1, show)


def freq(v):
    hz = 20 * 1000 ** v
    return "%.0f Hz" % hz if hz < 1000 else "%.2f kHz" % (hz / 1000)


class Device:
    can_have_chains = False
    is_active = True

    def __init__(self, name, class_name="Native", params=()):
        self.name, self.class_name = name, class_name
        self.parameters = [on_off()] + list(params)


def plugin(name):
    if name == "Cerrado":  # como los que piden Configure
        return Device(name, "PluginDevice")
    d = Device(name, "PluginDevice", [Param("Cutoff", 0.5, 0, 1, freq), Param("Cutoff Env", 0, 0, 1, lambda v: "%d %%" % round(v * 100))])
    d.presets, d.selected_preset_index = ["Init", "Bajo gordo"], 0
    return d


class Clip:
    is_midi_clip, is_playing, name, loop_start = True, False, "", 0.0

    def __init__(self, length):
        self.length, self.notes = length, []

    def add_new_notes(self, notes):
        self.notes += notes

    def get_notes_extended(self, pitch, span, start, length):
        return self.notes

    def remove_notes_extended(self, pitch, span, start, length):
        self.notes = []


class Slot:
    clip = None
    has_clip = property(lambda self: self.clip is not None)

    def create_clip(self, length):
        self.clip = Clip(length)

    def delete_clip(self):
        self.clip = None


class Track:
    is_foldable, can_be_armed, arm, mute, solo, color = False, True, False, False, False, 0

    def __init__(self, name, midi=True):
        self.name, self.has_midi_input = name, midi
        self.devices, self.clip_slots = [], [Slot(), Slot()]
        self.mixer_device = NS(volume=volume(), panning=pan(), sends=[volume()])

    def delete_device(self, index):
        del self.devices[index]


class Song:
    tempo, signature_numerator, signature_denominator = 120.0, 4, 4
    is_playing, metronome, can_undo, can_redo = False, False, False, False
    depth = 0

    def __init__(self):
        self.tracks = [Track("1-MIDI"), Track("Voz ñ", midi=False)]
        self.return_tracks, self.master_track = [Track("A-Reverb")], Track("Main")
        del self.master_track.clip_slots
        self.scenes, self.view = [NS(name="")], NS(selected_track=None)

    def begin_undo_step(self):
        self.depth += 1

    def end_undo_step(self):
        self.depth -= 1

    def create_midi_track(self, index):
        self.tracks.append(Track("MIDI"))

    def create_audio_track(self, index):
        self.tracks.append(Track("Audio", midi=False))

    def delete_track(self, index):
        del self.tracks[index]


def item(name, *children, loadable=None):
    loadable = not children if loadable is None else loadable
    return NS(name=name, uri="uri:" + name, is_loadable=loadable, children=children)


song = Song()
rack = Device("Rack")
rack.can_have_chains = True
rack.chains = [NS(name="Cadena", devices=[plugin("Dentro")])]
song.master_track.devices.append(rack)
queued = []  # dispositivos que "aparecen" un instante despues, como en Live
EMPTY = item("vacio", loadable=False)
browser = NS(
    plugins=item("Plugins", item("VST2", item("Serum"), item("Cerrado")), item("VST3", item("Xfer", NS(name="Serum", uri="uri:Serum3", is_loadable=True, children=())))),
    instruments=item("Instruments", item("Operator", item("Operator Bass.adv"), loadable=True)),
    audio_effects=EMPTY, midi_effects=EMPTY, max_for_live=EMPTY,
    user_library=item("User Library", item("Master Canal.adg")),
    load_item=lambda i: queued.append((time.monotonic() + 0.3, i)),
)
app = NS(browser=browser, get_major_version=lambda: 12, get_minor_version=lambda: 4, get_bugfix_version=lambda: 17)

server = Server(Commands(lambda: song, lambda: app, lambda **k: NS(**k)), print, port=17899)
end = time.monotonic() + float(sys.argv[1] if len(sys.argv) > 1 else 60)
while time.monotonic() < end:
    while queued and queued[0][0] < time.monotonic():
        song.view.selected_track.devices.append(plugin(queued.pop(0)[1].name))
    server.tick()
    assert song.depth == 0
    time.sleep(0.02)
server.close()
