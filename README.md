# Asistente Live

Controla Ableton Live hablando con tu IA: Claude, ChatGPT, OpenCode, Cursor, Gemini CLI, LM Studio o cualquier otra aplicación que admita servidores [MCP](https://modelcontextprotocol.io) locales.

> *"Crea batería, bajo, acordes y lead, cada una con su color, a 124 BPM"*
> *"Pon el filtro del Operator a 800 Hz y baja el bajo 3 dB"*

## Qué puede hacer

- **Pistas y mezcla:** crear, duplicar, nombrar y colorear; volumen, panorama, envíos, mute, solo y armado.
- **Clips y MIDI:** crear clips en la vista Session, escribir y leer notas, lanzar clips y escenas.
- **Dispositivos y plugins:** buscar y cargar VST, dispositivos de Live, Max for Live y presets; mover sus parámetros con valores normales ("800 Hz", "-6 dB"), también dentro de racks.
- **Set:** tempo, compás, reproducción, deshacer y rehacer.
- **Análisis de audio:** medir sonoridad (LUFS), pico real, dinámica, tono y estéreo de un archivo, y compararlo con canciones de referencia. Lee WAV y AIFF; con [ffmpeg](https://ffmpeg.org) instalado, también MP3, FLAC y otros.
- **Guía de máster:** `check_mastering_setup` revisa la cadena (Pro-Q 4, soothe2, Pro-MB, Pro-C 3, Saturn 2, Utility y Pro-L 2) y explica solo lo que falta por preparar.

## Requisitos

- Ableton Live 12. Probado con Live 12.4 Suite en Windows, también con plugins VST3. En macOS está sin probar con un Live real.
- [Node.js](https://nodejs.org) 18 o posterior.

## Instalación

```sh
git clone https://github.com/germanrcuriel/asistente-live.git
cd asistente-live
npm run instalar
```

En PowerShell, si `npm` da un error de permisos, usa `npm.cmd`.

Después, reinicia Live y elige **AsistenteLive** en **Ajustes → Link, Tempo & MIDI → Superficie de control**.

El instalador muestra el comando y las rutas exactas de tu equipo para conectar la IA. No muevas la carpeta después: la IA arranca el conector desde ella.

## Conectar tu IA

En los ejemplos, sustituye `RUTA` por la carpeta del repositorio.

| Aplicación | Cómo |
|---|---|
| **Claude** (escritorio) | Ejecuta `npm run empaquetar` e instala `asistente-live.mcpb` desde Ajustes → Extensiones → Configuración avanzada |
| **Claude Code** | `claude mcp add --scope user ableton -- node "RUTA/conector/server/index.mjs"` |
| **ChatGPT** (escritorio) | Ajustes → Servidores MCP → Añadir servidor → STDIO |
| **OpenCode** | `opencode mcp add --global ableton -- node "RUTA/conector/server/index.mjs"` |
| **VS Code** (Copilot) | Orden "MCP: Add Server" → Command (stdio) |
| **LM Studio** | Program → Install → Edit mcp.json, con el JSON de abajo |
| **Gemini CLI** | `~/.gemini/settings.json`, con el JSON de abajo |
| **Cursor** | `~/.cursor/mcp.json`, con el JSON de abajo |

```json
{
  "mcpServers": {
    "ableton": {
      "command": "node",
      "args": ["RUTA/conector/server/index.mjs"]
    }
  }
}
```

Los menús cambian con las versiones; ante la duda, manda la documentación de cada aplicación. Las webs de IA en el navegador no pueden usarlo, porque no arrancan programas en tu equipo.

Para comprobarlo, pregunta: *"¿Qué pistas tengo en Ableton?"*

## Seguridad

- El puente solo escucha en `127.0.0.1:17812`, pero **no tiene contraseña**: cualquier programa de tu equipo puede usarlo. No lo expongas a internet.
- `delete_track`, `delete_clip`, `delete_device` y `clear_notes` van marcadas como destructivas. Que se pida confirmación depende de cada aplicación: no les des permiso permanente.
- Lo que la IA lee del set (nombres, notas, parámetros) se envía a su proveedor.

## Límites

- Trabaja con la vista Session, no con Arrangement. No escribe automatizaciones, no exporta audio. Mide archivos de audio, pero no lo que suena en Live.
- Live puede no exponer los parámetros de los plugins que tienen muchos: pulsa **Configure** en el dispositivo y mueve los que quieras usar.
- El navegador de presets propio de cada plugin no es accesible. Guarda tus favoritos como presets de Live.

## Problemas frecuentes

Prueba el puente sin ninguna IA, con Live abierto:

```sh
npm run live get_song
```

- **"No encuentro el puente":** Live está cerrado o AsistenteLive no está elegido como superficie de control.
- **AsistenteLive no aparece en la lista:** reinicia Live. Si tu User Library no está en su sitio habitual, usa `npm run instalar -- "ruta/User Library"`.

## Cómo funciona

```
IA  ──MCP (stdio)──►  conector (Node.js)  ──TCP local──►  puente (Remote Script)  ──►  Live
```

- `puente/`: Remote Script de Python que se ejecuta dentro de Live.
- `conector/`: servidor MCP, sin dependencias.
- `herramientas/`: instalador, empaquetador y utilidades de terminal.
- `pruebas/`: se ejecutan con `npm test` contra un Live simulado. Necesitan Python 3.11 o posterior, no Ableton.

## Licencia

[MIT](LICENSE). Proyecto independiente, sin relación con Ableton AG. Ableton y Live son marcas de Ableton AG.
