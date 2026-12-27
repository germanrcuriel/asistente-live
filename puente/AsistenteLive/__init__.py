"""Asistente Live: puente local entre Ableton Live y el asistente de chat."""


def create_instance(c_instance):
    from .surface import AsistenteLive

    return AsistenteLive(c_instance)
