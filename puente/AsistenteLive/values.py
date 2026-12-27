"""Convierte valores legibles ("800 Hz", "-6 dB", "30L") en valores internos.

Los parametros de Live y de los plugins usan escalas internas (a menudo 0..1).
Para llegar al valor pedido se busca por biseccion usando el texto que el
propio parametro muestra para cada posicion.
"""
import re

_NUMBER = re.compile(r"([-+]?(?:inf|\d+(?:[.,]\d+)?))\s*([^\s\d]*)", re.IGNORECASE)
_UNITS = {
    "hz": ("hz", 1.0),
    "khz": ("hz", 1000.0),
    "ms": ("ms", 1.0),
    "s": ("ms", 1000.0),
    "db": ("db", 1.0),
    "%": ("%", 1.0),
    "l": ("pan", -1.0),
    "r": ("pan", 1.0),
}


def parse(text):
    """Devuelve (numero, tipo_de_unidad) o None si no hay ningun numero."""
    text = str(text).strip().replace("\u2212", "-")
    if text.lower() == "c":
        return 0.0, "pan"
    match = _NUMBER.search(text)
    if match is None:
        return None
    number = float(match.group(1).replace(",", "."))
    kind, factor = _UNITS.get(match.group(2).lower(), (match.group(2).lower(), 1.0))
    return number * factor, kind


def solve(parameter, wanted):
    """Valor interno cuyo texto coincide con `wanted`. ValueError si no existe."""
    if parameter.is_quantized:
        items = [str(item) for item in parameter.value_items]
        for index, item in enumerate(items):
            if item.lower() == str(wanted).strip().lower():
                return parameter.min + index
        raise ValueError("Opciones validas: " + ", ".join(items))

    target = parse(wanted)
    if target is None:
        raise ValueError("No entiendo el valor '%s'" % wanted)
    number, kind = target

    def shown(value):
        parsed = parse(parameter.str_for_value(value))
        if parsed is None:
            raise ValueError("Este parametro no muestra numeros; usa 'value'")
        if kind and parsed[1] and kind != parsed[1]:
            raise ValueError(
                "La unidad no coincide: el parametro muestra '%s'"
                % parameter.str_for_value(value)
            )
        return parsed[0]

    low, high = parameter.min, parameter.max
    at_low, at_high = shown(low), shown(high)
    if number == at_low:
        return low
    if number == at_high:
        return high
    rising = at_low < at_high
    if not min(at_low, at_high) < number < max(at_low, at_high):
        raise ValueError(
            "Fuera de rango: va de '%s' a '%s'"
            % (parameter.str_for_value(low), parameter.str_for_value(high))
        )

    best, best_error = low, float("inf")
    for _ in range(40):
        middle = (low + high) / 2.0
        current = shown(middle)
        error = abs(current - number)
        if error < best_error:
            best, best_error = middle, error
        if error == 0:
            break
        if (current < number) == rising:
            low = middle
        else:
            high = middle
    if best_error > max(abs(number) * 0.01, 0.1):
        raise ValueError(
            "No encuentro '%s'; lo mas cercano es '%s'"
            % (wanted, parameter.str_for_value(best))
        )
    return best
