# Bi-Agents · app de escritorio

Tu agente de Bi-Agents en el escritorio de Windows o macOS. Su rostro flota
sobre las ventanas; con un clic se abre el panel de chat con el agente de
cuerpo entero, su cargo y su estado.

## Una instalación = un agente

Cada instalación queda atada a **un** agente por su ID del gateway:

1. En el panel web abre el agente → **Conexiones → Escritorio** →
   **Generar código de vinculación**.
2. Abre la app y pega el código. Trae la dirección del gateway, una clave
   `agk_` propia de ese equipo, el ID del agente, su nombre, cargo y foto.

Después, un código de **otro** agente se rechaza: primero hay que
**desvincular** el actual (Ajustes → Desvincular). Un código nuevo del
**mismo** agente solo renueva su clave. Al abrir, la app consulta
`/v1/models` y actualiza nombre, cargo y foto si cambiaron en el panel; si la
clave resulta ser de otro agente, lo avisa y no chatea.

## Qué hay en la ventana

- Cabecera: avatar, nombre, "cargo · Agente IA" y el estado (En línea,
  Pensando…, o el error de conexión).
- Barra lateral: Ajustes, **carpeta de trabajo** (crea y abre
  `Documentos/Bi-Agents/<agente>`), nueva conversación, historial, copiar la
  última respuesta, abrir el panel web, vinculación y salir.
- Campo de escribir: a la izquierda, el altavoz para leer las respuestas en
  voz alta; a la derecha, enviar. La X de arriba cierra y deja solo el rostro
  flotando.

Todo agente tiene rostro: si nunca se eligió uno, el gateway envía el de
Valeria por defecto.

## Desarrollo

```powershell
npm install
npm start
```

## Publicar una versión

```powershell
npm run build:win
```

Genera `dist/BiAgents-Setup-win.exe` (`npm run build:mac` en un Mac genera
`BiAgents-mac.dmg`). Súbelo a una **Release** de este repositorio en GitHub
con ese mismo nombre de archivo: el panel lo detecta solo y el botón
"Descargar" apunta siempre a la última versión
(`/releases/latest/download/BiAgents-Setup-win.exe`).

Sube `version` en `package.json` antes de cada versión. El `appId` no se
cambia: así el instalador nuevo actualiza la app ya instalada, y la carpeta de
datos ("Agente Orbe") se conserva para no perder la vinculación.
