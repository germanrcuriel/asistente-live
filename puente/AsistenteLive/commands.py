"""Ordenes que el asistente puede ejecutar en Live.

Pistas, escenas, slots y dispositivos se numeran desde 1, como en Live.
Los dispositivos dentro de un rack se indican "dispositivo/cadena/dispositivo",
por ejemplo "1/2/1".
"""
import inspect
import time
from collections import deque

from . import values

VERSION = "0.4.0"
CATEGORIES = (
    "plugins",
    "instruments",
    "audio_effects",
    "midi_effects",
    "max_for_live",
    "drums",
    "sounds",
    "samples",
    "packs",
    "user_library",
)
DEVICE_CATEGORIES = CATEGORIES[:5]
CONFIGURE_HINT = (
    "Live no muestra los controles de este plugin. Explica al usuario estos pasos: "
    "1) pulsar Configure en la barra de titulo del plugin en Live; "
    "2) abrir la ventana del plugin y mover un poco cada control que quiera usar; "
    "3) volver a pulsar Configure; "
    "4) guardar el plugin o el rack con el icono del disquete, para no repetirlo en "
    "otros proyectos."
)
SEARCH_SECONDS = 3.0
LOAD_SECONDS = 10.0


class CommandError(Exception):
    """Error que se explica tal cual al usuario."""


class Pending:
    """Resultado que tarda: `poll` se repite hasta que no devuelva un Pending."""

    def __init__(self, check):
        self._check = check

    def poll(self):
        result = self._check()
        return self if result is None else result


_REGISTRY = {}


def command(edits=True, destructive=False):
    def register(function):
        function.edits = edits
        function.destructive = destructive
        _REGISTRY[function.__name__] = function
        return function

    return register


def _color(value):
    try:
        return int(str(value).lstrip("#"), 16) if isinstance(value, str) else int(value)
    except ValueError:
        raise CommandError("Color no valido: usa el formato #RRGGBB")


def _pick(items, number, what):
    try:
        index = int(number)
    except (TypeError, ValueError):
        raise CommandError("%s no valido: %s" % (what, number))
    if not 1 <= index <= len(items):
        raise CommandError("No existe %s %s (hay %d)" % (what.lower(), number, len(items)))
    return items[index - 1]


class Commands:
    def __init__(self, get_song, get_application, note_spec):
        self._get_song = get_song
        self._get_application = get_application
        self._note_spec = note_spec
        self._found = {}  # uri -> elemento del navegador

    @property
    def song(self):
        return self._get_song()

    def run(self, name, args):
        function = _REGISTRY.get(name)
        if function is None:
            raise CommandError("Orden desconocida: %s" % name)
        try:
            inspect.signature(function).bind(self, **args)
        except TypeError as error:
            raise CommandError("Argumentos incorrectos en %s: %s" % (name, error))
        if not function.edits:
            return function(self, **args)
        song = self.song
        song.begin_undo_step()
        try:
            return function(self, **args)
        finally:
            song.end_undo_step()

    # -- localizar cosas ---------------------------------------------------

    def _track(self, ref):
        """Numero, nombre, "master" o "return:N"."""
        song = self.song
        text = str(ref).strip()
        if text.lower() == "master":
            return song.master_track
        if text.lower().startswith("return:"):
            return _pick(list(song.return_tracks), text[7:], "Retorno")
        if text.isdigit():
            return _pick(list(song.tracks), text, "Pista")
        everything = list(song.tracks) + list(song.return_tracks)
        matches = [t for t in everything if t.name.lower() == text.lower()]
        if len(matches) == 1:
            return matches[0]
        if matches:
            raise CommandError("Hay varias pistas llamadas '%s'; usa el numero" % text)
        raise CommandError("No existe la pista '%s'" % text)

    def _device(self, track_ref, path):
        """Devuelve (contenedor, indice, dispositivo)."""
        container = self._track(track_ref)
        steps = str(path).split("/")
        if len(steps) % 2 == 0:
            raise CommandError("Ruta de dispositivo no valida: %s" % path)
        device = _pick(list(container.devices), steps[0], "Dispositivo")
        for chain_step, device_step in zip(steps[1::2], steps[2::2]):
            if not device.can_have_chains:
                raise CommandError("'%s' no es un rack" % device.name)
            container = _pick(list(device.chains), chain_step, "Cadena")
            device = _pick(list(container.devices), device_step, "Dispositivo")
        return container, int(steps[-1]) - 1, device

    def _parameter(self, device, ref):
        parameters = list(device.parameters)
        text = str(ref).strip()
        for test in (
            lambda name: name == text.lower(),
            lambda name: text.lower() in name,
        ):
            matches = [p for p in parameters if test(p.name.lower())]
            if len(matches) == 1:
                return matches[0]
            if matches:
                raise CommandError(
                    "'%s' es ambiguo: %s"
                    % (text, ", ".join(p.name for p in matches[:10]))
                )
        if text.isdigit():
            return _pick(parameters, text, "Parametro")
        raise CommandError("'%s' no tiene el parametro '%s'" % (device.name, text))

    def _slot(self, track_ref, slot):
        track = self._track(track_ref)
        return _pick(list(getattr(track, "clip_slots", ())), slot, "Slot")

    def _clip(self, track_ref, slot, midi=False):
        clip_slot = self._slot(track_ref, slot)
        if not clip_slot.has_clip:
            raise CommandError("El slot %s esta vacio" % slot)
        if midi and not clip_slot.clip.is_midi_clip:
            raise CommandError("El clip no es MIDI")
        return clip_slot.clip

    # -- describir cosas ---------------------------------------------------

    def _describe_track(self, track, ref):
        song = self.song
        mixer = track.mixer_device
        info = {
            "track": ref,
            "name": track.name,
            "color": "#%06X" % track.color,
            "volume": mixer.volume.str_for_value(mixer.volume.value),
            "pan": mixer.panning.str_for_value(mixer.panning.value),
            "devices": [d.name for d in track.devices],
        }
        if track != song.master_track:
            info["mute"] = track.mute
            info["solo"] = track.solo
            info["sends"] = [s.str_for_value(s.value) for s in mixer.sends]
        if isinstance(ref, int):
            info["type"] = (
                "group"
                if track.is_foldable
                else "midi" if track.has_midi_input else "audio"
            )
            info["arm"] = bool(track.can_be_armed and track.arm)
        return info

    def _describe_device(self, device, path):
        info = {
            "device": path,
            "name": device.name,
            "class": device.class_name,
            "is_plugin": "PluginDevice" in device.class_name,
            "active": device.is_active,
            "parameter_count": len(device.parameters),
        }
        if device.can_have_chains:
            info["chains"] = [
                {
                    "name": chain.name,
                    "devices": [
                        self._describe_device(d, "%s/%d/%d" % (path, c, i))
                        for i, d in enumerate(chain.devices, 1)
                    ],
                }
                for c, chain in enumerate(device.chains, 1)
            ]
        return info

    @staticmethod
    def _describe_parameter(parameter, number=None):
        info = {
            "name": parameter.name,
            "value": parameter.value,
            "display": parameter.str_for_value(parameter.value),
            "min": parameter.min,
            "max": parameter.max,
            "enabled": parameter.is_enabled,
        }
        if number is not None:
            info["number"] = number
        if parameter.is_quantized:
            info["options"] = [str(item) for item in parameter.value_items]
        return info

    @staticmethod
    def _assign(parameter, value=None, display=None):
        if (value is None) == (display is None):
            raise CommandError("Indica 'value' o 'display' (solo uno)")
        if not parameter.is_enabled:
            raise CommandError(
                "'%s' no se puede cambiar (quizas lo controla una macro)" % parameter.name
            )
        if display is not None:
            try:
                value = values.solve(parameter, display)
            except ValueError as error:
                raise CommandError("%s: %s" % (parameter.name, error))
        value = float(value)
        if not parameter.min <= value <= parameter.max:
            raise CommandError(
                "%s: %s esta fuera de rango (%s a %s)"
                % (parameter.name, value, parameter.min, parameter.max)
            )
        parameter.value = value

    # -- general -----------------------------------------------------------

    @command(edits=False)
    def help(self):
        """Lista las ordenes disponibles."""
        listing = []
        for name, function in sorted(_REGISTRY.items()):
            parameters = list(inspect.signature(function).parameters.values())[1:]
            listing.append(
                {
                    "cmd": name,
                    "description": (function.__doc__ or "").strip(),
                    "args": [
                        p.name + ("" if p.default is p.empty else "?") for p in parameters
                    ],
                    "destructive": function.destructive,
                }
            )
        return listing

    @command(edits=False)
    def get_song(self):
        """Estado general del set."""
        song = self.song
        app = self._get_application()
        return {
            "bridge_version": VERSION,
            "live_version": "%d.%d.%d"
            % (
                app.get_major_version(),
                app.get_minor_version(),
                app.get_bugfix_version(),
            ),
            "tempo": song.tempo,
            "signature": "%d/%d" % (song.signature_numerator, song.signature_denominator),
            "playing": song.is_playing,
            "metronome": song.metronome,
            "tracks": len(song.tracks),
            "returns": len(song.return_tracks),
            "scenes": len(song.scenes),
        }

    @command()
    def set_song(self, tempo=None, numerator=None, denominator=None, metronome=None):
        """Cambia tempo, compas o metronomo."""
        song = self.song
        if tempo is not None:
            if not 20 <= float(tempo) <= 999:
                raise CommandError("El tempo va de 20 a 999")
            song.tempo = float(tempo)
        if numerator is not None:
            song.signature_numerator = int(numerator)
        if denominator is not None:
            song.signature_denominator = int(denominator)
        if metronome is not None:
            song.metronome = bool(metronome)
        return self.get_song()

    @command(edits=False)
    def play(self):
        """Inicia la reproduccion."""
        self.song.start_playing()
        return "ok"

    @command(edits=False)
    def stop(self):
        """Detiene la reproduccion."""
        self.song.stop_playing()
        return "ok"

    @command(edits=False)
    def undo(self):
        """Deshace el ultimo cambio."""
        if not self.song.can_undo:
            raise CommandError("No hay nada que deshacer")
        self.song.undo()
        return "ok"

    @command(edits=False)
    def redo(self):
        """Rehace el ultimo cambio deshecho."""
        if not self.song.can_redo:
            raise CommandError("No hay nada que rehacer")
        self.song.redo()
        return "ok"

    # -- pistas y escenas --------------------------------------------------

    @command(edits=False)
    def list_tracks(self):
        """Lista pistas, retornos y master."""
        song = self.song
        result = [self._describe_track(t, i) for i, t in enumerate(song.tracks, 1)]
        result += [
            self._describe_track(t, "return:%d" % i)
            for i, t in enumerate(song.return_tracks, 1)
        ]
        result.append(self._describe_track(song.master_track, "master"))
        return result

    @command()
    def create_track(self, type="midi", name=None, color=None):
        """Crea una pista al final. type: midi, audio o return."""
        song = self.song
        if type == "midi":
            song.create_midi_track(-1)
        elif type == "audio":
            song.create_audio_track(-1)
        elif type == "return":
            song.create_return_track()
        else:
            raise CommandError("type debe ser midi, audio o return")
        tracks = list(song.return_tracks if type == "return" else song.tracks)
        track = tracks[-1]
        if name is not None:
            track.name = str(name)
        if color is not None:
            track.color = _color(color)
        ref = "return:%d" % len(tracks) if type == "return" else len(tracks)
        return self._describe_track(track, ref)

    @command()
    def set_track(
        self,
        track,
        name=None,
        color=None,
        mute=None,
        solo=None,
        arm=None,
        volume=None,
        pan=None,
        sends=None,
    ):
        """Cambia una pista. volume y sends en texto ("-6 dB"), pan "30L", "C" o "30R", sends {"1": "-12 dB"}."""
        target = self._track(track)
        mixer = target.mixer_device
        if target == self.song.master_track and not (mute is None and solo is None):
            raise CommandError("El master no tiene mute ni solo")
        if arm is not None and not getattr(target, "can_be_armed", False):
            raise CommandError("Esta pista no se puede armar")
        if name is not None:
            target.name = str(name)
        if color is not None:
            target.color = _color(color)
        if mute is not None:
            target.mute = bool(mute)
        if solo is not None:
            target.solo = bool(solo)
        if arm is not None:
            target.arm = bool(arm)
        if volume is not None:
            self._assign(mixer.volume, display=volume)
        if pan is not None:
            self._assign(mixer.panning, display=pan)
        for number, amount in (sends or {}).items():
            self._assign(_pick(list(mixer.sends), number, "Envio"), display=amount)
        ref = int(track) if str(track).strip().isdigit() else track
        return self._describe_track(target, ref)

    @command()
    def duplicate_track(self, track):
        """Duplica una pista normal."""
        self.song.duplicate_track(self._normal_track_index(track))
        return "ok"

    @command(destructive=True)
    def delete_track(self, track):
        """Borra una pista normal o un retorno."""
        song = self.song
        target = self._track(track)
        returns = list(song.return_tracks)
        if target in returns:
            song.delete_return_track(returns.index(target))
        else:
            song.delete_track(self._normal_track_index(track))
        return "ok"

    def _normal_track_index(self, ref):
        track = self._track(ref)
        tracks = list(self.song.tracks)
        if track not in tracks:
            raise CommandError("Solo se puede hacer con pistas normales")
        return tracks.index(track)

    @command()
    def create_scene(self, name=None):
        """Crea una escena al final."""
        self.song.create_scene(-1)
        scenes = list(self.song.scenes)
        if name is not None:
            scenes[-1].name = str(name)
        return {"scene": len(scenes)}

    @command(edits=False)
    def fire_scene(self, scene):
        """Lanza una escena."""
        _pick(list(self.song.scenes), scene, "Escena").fire()
        return "ok"

    # -- clips y notas -----------------------------------------------------

    @command(edits=False)
    def list_clips(self, track):
        """Clips de una pista en la vista Session."""
        return [
            {
                "slot": i,
                "name": s.clip.name,
                "type": "midi" if s.clip.is_midi_clip else "audio",
                "length": s.clip.length,
                "playing": s.clip.is_playing,
                "file": None if s.clip.is_midi_clip else s.clip.file_path,
            }
            for i, s in enumerate(getattr(self._track(track), "clip_slots", ()), 1)
            if s.has_clip
        ]

    @command()
    def create_clip(self, track, slot, length=4.0, name=None, notes=None):
        """Crea un clip MIDI. length en pulsos; notes como en add_notes."""
        if not self._track(track).has_midi_input:
            raise CommandError("La pista no es MIDI")
        clip_slot = self._slot(track, slot)
        if clip_slot.has_clip:
            raise CommandError("El slot %s ya tiene un clip" % slot)
        if float(length) <= 0:
            raise CommandError("length debe ser mayor que 0")
        specs = self._note_specs(notes or [])
        clip_slot.create_clip(float(length))
        if name is not None:
            clip_slot.clip.name = str(name)
        if specs:
            clip_slot.clip.add_new_notes(specs)
        return {"slot": int(slot), "notes": len(specs)}

    def _note_specs(self, notes):
        specs = []
        for note in notes:
            try:
                pitch = int(note["pitch"])
                start = float(note["start"])
                duration = float(note["duration"])
                velocity = float(note.get("velocity", 100))
            except (KeyError, TypeError, ValueError, AttributeError):
                raise CommandError("Cada nota necesita pitch, start y duration")
            if not (0 <= pitch <= 127 and duration > 0 and 1 <= velocity <= 127):
                raise CommandError("Nota fuera de rango: %s" % (note,))
            specs.append(
                self._note_spec(
                    pitch=pitch, start_time=start, duration=duration, velocity=velocity
                )
            )
        return tuple(specs)

    @command()
    def add_notes(self, track, slot, notes):
        """Anade notas: [{"pitch": 60, "start": 0, "duration": 1, "velocity": 100}]."""
        specs = self._note_specs(notes)
        self._clip(track, slot, midi=True).add_new_notes(specs)
        return {"added": len(specs)}

    @command(edits=False)
    def get_notes(self, track, slot):
        """Lee las notas de un clip MIDI."""
        clip = self._clip(track, slot, midi=True)
        return [
            {
                "pitch": n.pitch,
                "start": n.start_time,
                "duration": n.duration,
                "velocity": n.velocity,
            }
            for n in clip.get_notes_extended(0, 128, clip.loop_start, clip.length)
        ]

    @command(destructive=True)
    def clear_notes(self, track, slot):
        """Borra todas las notas del tramo activo de un clip MIDI."""
        clip = self._clip(track, slot, midi=True)
        clip.remove_notes_extended(0, 128, clip.loop_start, clip.length)
        return "ok"

    @command(edits=False)
    def fire_clip(self, track, slot):
        """Lanza un clip."""
        self._clip(track, slot).fire()
        return "ok"

    @command(edits=False)
    def stop_clip(self, track, slot):
        """Detiene un clip."""
        self._clip(track, slot).stop()
        return "ok"

    @command(destructive=True)
    def delete_clip(self, track, slot):
        """Borra un clip."""
        self._clip(track, slot)
        self._slot(track, slot).delete_clip()
        return "ok"

    # -- dispositivos y plugins --------------------------------------------

    @command(edits=False)
    def list_devices(self, track):
        """Dispositivos y plugins de una pista, incluidos los de los racks."""
        return [
            self._describe_device(d, str(i))
            for i, d in enumerate(self._track(track).devices, 1)
        ]

    @command(edits=False)
    def get_parameters(self, track, device, query=None, offset=0, limit=100):
        """Parametros de un dispositivo o plugin; query filtra por nombre."""
        target = self._device(track, device)[2]
        numbered = list(enumerate(target.parameters, 1))
        if query:
            numbered = [(i, p) for i, p in numbered if str(query).lower() in p.name.lower()]
        page = numbered[int(offset) : int(offset) + int(limit)]
        result = {
            "name": target.name,
            "total": len(numbered),
            "parameters": [self._describe_parameter(p, i) for i, p in page],
        }
        if self._needs_configure(target):
            result["hint"] = CONFIGURE_HINT
        return result

    @command()
    def set_parameter(self, track, device, parameter, value=None, display=None):
        """Cambia un parametro. display usa el texto visible ("800 Hz"); value, el valor interno."""
        target = self._parameter(self._device(track, device)[2], parameter)
        self._assign(target, value, display)
        return self._describe_parameter(target)

    @command()
    def set_device_on(self, track, device, on):
        """Activa o desactiva un dispositivo."""
        target = self._device(track, device)[2]
        self._assign(target.parameters[0], value=1 if on else 0)
        return "ok"

    @command(destructive=True)
    def delete_device(self, track, device):
        """Quita un dispositivo o plugin."""
        container, index, _ = self._device(track, device)
        container.delete_device(index)
        return "ok"

    @command(edits=False)
    def list_presets(self, track, device, query=None, limit=100):
        """Presets internos que el plugin comunica a Live."""
        target = self._plugin(track, device)
        names = [(i, str(n)) for i, n in enumerate(target.presets, 1)]
        if query:
            names = [(i, n) for i, n in names if str(query).lower() in n.lower()]
        return {
            "current": target.selected_preset_index + 1,
            "total": len(names),
            "presets": [{"number": i, "name": n} for i, n in names[: int(limit)]],
        }

    @command()
    def set_preset(self, track, device, preset):
        """Cambia el preset interno de un plugin (numero o nombre exacto)."""
        target = self._plugin(track, device)
        names = [str(n) for n in target.presets]
        lowered = [n.lower() for n in names]
        text = str(preset).strip()
        if text.lower() in lowered:
            index = lowered.index(text.lower())
        else:
            _pick(names, text, "Preset")
            index = int(text) - 1
        target.selected_preset_index = index
        return {"preset": names[index]}

    @staticmethod
    def _needs_configure(device):
        return "PluginDevice" in device.class_name and len(device.parameters) <= 1

    def _plugin(self, track, device):
        target = self._device(track, device)[2]
        if not hasattr(target, "presets"):
            raise CommandError("'%s' no es un plugin externo" % target.name)
        return target

    # -- navegador ---------------------------------------------------------

    def _search(self, query, categories):
        """Busqueda por niveles, con tope de tiempo para no congelar Live."""
        browser = self._get_application().browser
        deadline = time.monotonic() + SEARCH_SECONDS
        words = str(query or "").lower().split()
        queue = deque((getattr(browser, c), c, c) for c in categories)
        matches = []
        while queue:
            if time.monotonic() > deadline:
                return matches, True
            item, category, path = queue.popleft()
            for child in item.children:
                child_path = path + "/" + child.name
                if child.is_loadable and all(w in child.name.lower() for w in words):
                    self._found[child.uri] = child
                    matches.append(
                        {
                            "name": child.name,
                            "category": category,
                            "path": child_path,
                            "uri": child.uri,
                        }
                    )
                # Los plugins no tienen nada util dentro; el resto, presets.
                if not (category == "plugins" and child.is_loadable):
                    queue.append((child, category, child_path))
        return matches, False

    @staticmethod
    def _categories(category, default):
        if category is None:
            return default
        if category not in CATEGORIES:
            raise CommandError("Categoria no valida. Usa: " + ", ".join(CATEGORIES))
        return (category,)

    @command(edits=False)
    def search_browser(self, query="", category=None, limit=50):
        """Busca plugins, instrumentos, efectos, presets o samples para cargar."""
        matches, partial = self._search(query, self._categories(category, DEVICE_CATEGORIES))
        return {
            "total": len(matches),
            "partial": partial,
            "items": matches[: int(limit)],
        }

    @command()
    def load_device(self, track, query=None, uri=None, category=None):
        """Carga en una pista un plugin, dispositivo o preset, por nombre o por uri de search_browser."""
        target = self._track(track)
        item = self._found.get(uri) if uri else None
        others = []
        if item is None:
            if not query:
                raise CommandError("Indica 'query' o una uri de search_browser")
            matches, _ = self._search(query, self._categories(category, DEVICE_CATEGORIES))
            if not matches:
                raise CommandError("No encuentro '%s' en el navegador" % query)
            wanted = str(query).strip().lower()

            def rank(match):
                name = match["name"].lower()
                exact = name == wanted or name.rsplit(".", 1)[0] == wanted
                return (not exact, not name.startswith(wanted), "/VST3" not in match["path"])

            matches.sort(key=rank)
            item = self._found[matches[0]["uri"]]
            others = [m["path"] for m in matches[1:6]]

        before = list(target.devices)
        self.song.view.selected_track = target
        self._get_application().browser.load_item(item)
        deadline = time.monotonic() + LOAD_SECONDS
        name = item.name

        def check():
            devices = list(target.devices)
            if devices != before:
                result = {
                    "loaded": name,
                    "devices": [d.name for d in devices],
                    "other_matches": others,
                }
                if any(d not in before and self._needs_configure(d) for d in devices):
                    result["hint"] = CONFIGURE_HINT
                return result
            if time.monotonic() > deadline:
                raise CommandError(
                    "Live no ha anadido '%s' a la pista (es compatible con ella?)" % name
                )
            return None

        return Pending(check)
