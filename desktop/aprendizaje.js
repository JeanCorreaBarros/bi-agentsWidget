/**
 * Modo aprendizaje: la persona le ENSEÑA un proceso al agente haciéndolo.
 *
 * Mientras graba:
 *   - Se graba VÍDEO de la pantalla principal (se guarda en la carpeta de
 *     trabajo del agente, en Aprendizajes/, para verlo después).
 *   - De ese vídeo se sacan fotogramas: en cada clic (con un círculo rojo
 *     donde se hizo clic) y cada pocos segundos. Son los que ve la IA: los
 *     modelos no leen vídeo, pero sí imágenes.
 *   - Se registran los clics, lo que se escribe y la ventana activa.
 *
 * Al terminar, la ventana de chat recibe los eventos, los manda a analizar al
 * gateway y la persona repasa los pasos uno a uno antes de guardarlos. Cada
 * grabación es UN proceso; se pueden enseñar tantos como se quiera.
 *
 * Privacidad: solo graba mientras la barra roja está a la vista; se puede
 * pausar; en ventanas de inicio de sesión o contraseña lo escrito se tapa.
 */

const { BrowserWindow, screen, session, desktopCapturer, ipcMain } = require("electron");
const path = require("path");
const fs = require("fs");
const { spawn } = require("child_process");

let uiohook = null;
let UiohookKey = null;
try {
  ({ uIOhook: uiohook, UiohookKey } = require("uiohook-napi"));
} catch {
  /* sin el módulo nativo se graba igual el vídeo y las ventanas, sin clics ni teclas */
}

const MAX_FOTOGRAMAS = 80;
const MAX_EVENTOS = 600;
const SENSIBLE = /contrase|password|passwd|iniciar sesi|inicio de sesi|sign in|log ?in|login|banco|bank|pin\b|clave/i;

let estado = null; // { inicio, eventos, pausado, ventana, buffer, fotogramas, ... }
let barra = null;
let alTerminar = null; // (resultado) => void
let alCancelar = null;

/* ---------- Ventana activa (Windows), con un PowerShell que se queda abierto ---------- */

let ps = null;
let psCola = [];
let psResto = "";

function arrancarPs() {
  if (process.platform !== "win32" || ps) return;
  const script = `
Add-Type @"
using System; using System.Text; using System.Runtime.InteropServices;
public class W {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
}
"@
[Console]::OutputEncoding = [Text.Encoding]::UTF8
while (($l = [Console]::In.ReadLine()) -ne $null) {
  $h = [W]::GetForegroundWindow(); $sb = New-Object Text.StringBuilder 512
  [void][W]::GetWindowText($h, $sb, 512); $p = 0; [void][W]::GetWindowThreadProcessId($h, [ref]$p)
  $n = ""; try { $n = (Get-Process -Id $p -ErrorAction Stop).ProcessName } catch {}
  [Console]::Out.WriteLine($n + "|" + $sb.ToString()); [Console]::Out.Flush()
}`;
  ps = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { windowsHide: true });
  ps.stdout.setEncoding("utf8");
  ps.stdout.on("data", (d) => {
    psResto += d;
    let i;
    while ((i = psResto.indexOf("\n")) >= 0) {
      const linea = psResto.slice(0, i).trim();
      psResto = psResto.slice(i + 1);
      psCola.shift()?.(linea);
    }
  });
  ps.on("exit", () => {
    ps = null;
    psCola.splice(0).forEach((f) => f(""));
  });
}

/** Ventanas de la propia app (la barra, el chat): no son parte del proceso. */
const PROPIA = new RegExp(`( - (electron|bi-agents))$|^Grabando — Bi-Agents`, "i");
const esPropia = (v) => PROPIA.test(v) || (process.pid && v.endsWith(` - ${require("path").basename(process.execPath, ".exe")}`));

/** "Programa · Título" de la ventana en primer plano ("" si no se sabe). */
function ventanaActiva() {
  if (!ps) return Promise.resolve("");
  return new Promise((resolver) => {
    const t = setTimeout(() => resolver(""), 1500);
    psCola.push((linea) => {
      clearTimeout(t);
      const [prog, ...titulo] = linea.split("|");
      const tt = titulo.join("|").trim();
      resolver(tt ? `${tt}${prog ? ` - ${prog}` : ""}` : prog || "");
    });
    ps.stdin.write("t\n");
  });
}

function pararPs() {
  try {
    ps?.stdin.end();
    ps?.kill();
  } catch {}
  ps = null;
  psCola = [];
}

/* ---------- Teclas → texto ---------- */

let mapaTeclas = null;
function teclaATexto(e) {
  if (!UiohookKey) return null;
  if (!mapaTeclas) {
    mapaTeclas = new Map();
    for (const [nombre, code] of Object.entries(UiohookKey)) {
      if (/^[A-Z]$/.test(nombre)) mapaTeclas.set(code, nombre.toLowerCase());
      else if (/^[0-9]$/.test(nombre)) mapaTeclas.set(code, nombre);
      else if (/^Numpad[0-9]$/.test(nombre)) mapaTeclas.set(code, nombre.slice(-1));
    }
    const extra = { Space: " ", Period: ".", Comma: ",", Minus: "-", Slash: "/", Semicolon: ";", Quote: "'" };
    for (const [n, c] of Object.entries(extra)) if (UiohookKey[n] !== undefined) mapaTeclas.set(UiohookKey[n], c);
  }
  if (e.ctrlKey || e.altKey || e.metaKey) return null;
  const c = mapaTeclas.get(e.keycode);
  if (c === undefined) return null;
  return e.shiftKey ? c.toUpperCase() : c;
}

/* ---------- Registro ---------- */

const ahora = () => Date.now() - estado.inicio;

function empujar(ev) {
  if (!estado || estado.pausado || estado.eventos.length >= MAX_EVENTOS) return null;
  const e = { t: ahora(), ...ev };
  estado.eventos.push(e);
  avisarBarra();
  return e;
}

function soltarTeclas() {
  if (!estado?.buffer) return;
  const sensible = SENSIBLE.test(estado.ventana);
  empujar({
    tipo: "teclas",
    ventana: estado.ventana,
    texto: sensible ? "•••• (texto oculto: ventana de contraseña)" : estado.buffer,
  });
  estado.buffer = "";
}

function avisarBarra() {
  if (!barra || barra.isDestroyed() || !estado) return;
  barra.webContents.send("aprendizaje:estado", {
    pausado: estado.pausado,
    pasos: estado.eventos.filter((e) => e.tipo !== "fotograma").length,
    fotogramas: estado.fotogramas,
    inicio: estado.inicio,
  });
}

/** Pide a la barra un fotograma del vídeo; con punto, marca el clic. */
function pedirFotograma(evento, punto) {
  if (!barra || barra.isDestroyed() || !estado || estado.fotogramas >= MAX_FOTOGRAMAS) return;
  estado.fotogramas++;
  const id = `${evento.t}-${Math.random().toString(36).slice(2, 6)}`;
  estado.porFotograma.set(id, evento);
  barra.webContents.send("aprendizaje:fotograma", { id, punto });
}

/* ---------- Ganchos globales ---------- */

function alClic(e) {
  if (!estado || estado.pausado) return;
  const d = screen.getPrimaryDisplay();
  // Clics sobre la propia barra de grabación no cuentan.
  if (barra && !barra.isDestroyed()) {
    const b = barra.getBounds();
    const s = d.scaleFactor || 1;
    const x = e.x / s;
    const y = e.y / s;
    if (x >= b.x && x <= b.x + b.width && y >= b.y && y <= b.y + b.height) return;
  }
  soltarTeclas();
  const ev = empujar({ tipo: "clic", x: e.x, y: e.y, ventana: estado.ventana });
  if (!ev) return;
  // El título puede cambiar con el propio clic: se refresca un instante después.
  setTimeout(async () => {
    if (!estado) return;
    const v = await ventanaActiva();
    if (v && !esPropia(v)) ev.ventana = v;
  }, 250);
  // Coordenadas físicas relativas a la pantalla principal (la que se graba).
  const fis = {
    x: e.x - d.bounds.x * (d.scaleFactor || 1),
    y: e.y - d.bounds.y * (d.scaleFactor || 1),
    ancho: d.size.width * (d.scaleFactor || 1),
    alto: d.size.height * (d.scaleFactor || 1),
  };
  pedirFotograma(ev, fis);
}

function alTecla(e) {
  if (!estado || estado.pausado || !UiohookKey) return;
  if (e.keycode === UiohookKey.Enter || e.keycode === UiohookKey.Tab) {
    soltarTeclas();
    empujar({ tipo: "teclas", ventana: estado.ventana, texto: e.keycode === UiohookKey.Enter ? "[Enter]" : "[Tab]" });
    return;
  }
  if (e.keycode === UiohookKey.Backspace) {
    estado.buffer = estado.buffer.slice(0, -1);
    return;
  }
  const c = teclaATexto(e);
  if (c) estado.buffer += c;
}

/* ---------- Ciclo de vida ---------- */

function crearBarra() {
  const d = screen.getPrimaryDisplay().workArea;
  barra = new BrowserWindow({
    width: 520,
    height: 64,
    x: Math.round(d.x + d.width / 2 - 260),
    y: d.y + 10,
    frame: false,
    transparent: true,
    resizable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    focusable: true,
    hasShadow: false,
    webPreferences: {
      preload: path.join(__dirname, "preload-grabadora.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false,
    },
  });
  barra.setAlwaysOnTop(true, "screen-saver");
  // La barra pide la pantalla con getDisplayMedia: se le da la principal, sin diálogo.
  barra.webContents.session.setDisplayMediaRequestHandler(async (_req, callback) => {
    // Sin miniaturas: generarlas tarda segundos y retrasa el inicio del vídeo.
    const fuentes = await desktopCapturer.getSources({ types: ["screen"], thumbnailSize: { width: 0, height: 0 } });
    const principal = screen.getPrimaryDisplay().id;
    callback({ video: fuentes.find((f) => f.display_id === String(principal)) ?? fuentes[0] });
  });
  barra.loadFile(path.join(__dirname, "renderer", "grabadora.html"));
  barra.on("closed", () => (barra = null));
}

/**
 * Empieza a grabar. `opciones.carpeta` es la carpeta de trabajo del agente
 * (ahí se guarda el vídeo). `alFin` recibe { eventos, video, duracion }.
 */
function iniciar({ explicacion, carpeta }, alFin, alCancel) {
  if (estado) return { ok: false, error: "Ya hay una grabación en curso." };
  estado = {
    inicio: Date.now(),
    eventos: [],
    pausado: false,
    ventana: "",
    buffer: "",
    fotogramas: 0,
    porFotograma: new Map(),
    explicacion: explicacion || "",
    carpeta,
    sondeo: null,
  };
  alTerminar = alFin;
  alCancelar = alCancel;

  arrancarPs();
  estado.sondeo = setInterval(async () => {
    if (!estado || estado.pausado) return;
    const v = await ventanaActiva();
    if (!estado || !v || v === estado.ventana || esPropia(v)) return;
    soltarTeclas();
    estado.ventana = v;
    const ev = empujar({ tipo: "ventana", ventana: v });
    if (ev) pedirFotograma(ev, null);
  }, 900);

  if (uiohook) {
    uiohook.removeAllListeners();
    uiohook.on("mouseup", alClic);
    uiohook.on("keydown", alTecla);
    try {
      uiohook.start();
    } catch {
      /* sin permisos (macOS): seguimos con vídeo y ventanas */
    }
  }
  crearBarra();
  return { ok: true, capturaGlobal: Boolean(uiohook) };
}

function limpiar() {
  if (estado?.sondeo) clearInterval(estado.sondeo);
  try {
    uiohook?.stop();
  } catch {}
  uiohook?.removeAllListeners();
  pararPs();
  if (barra && !barra.isDestroyed()) barra.close();
  barra = null;
}

/* ---------- Mensajes desde la barra ---------- */

ipcMain.on("aprendizaje:fotograma-listo", (_e, { id, imagen }) => {
  const ev = estado?.porFotograma.get(id);
  if (!ev || typeof imagen !== "string" || !imagen.startsWith("data:image/jpeg")) return;
  estado.porFotograma.delete(id);
  ev.captura = imagen;
});

/** Fotograma periódico (cada pocos segundos), aunque no haya clics. */
ipcMain.on("aprendizaje:fotograma-libre", (_e, { imagen }) => {
  if (!estado || estado.pausado || estado.fotogramas >= MAX_FOTOGRAMAS) return;
  if (typeof imagen !== "string" || !imagen.startsWith("data:image/jpeg")) return;
  estado.fotogramas++;
  empujar({ tipo: "fotograma", ventana: estado.ventana, captura: imagen });
});

ipcMain.on("aprendizaje:pausa", () => {
  if (!estado) return;
  soltarTeclas();
  estado.pausado = !estado.pausado;
  avisarBarra();
});

ipcMain.on("aprendizaje:nota", (_e, texto) => {
  if (!estado) return;
  soltarTeclas();
  const t = String(texto ?? "").trim().slice(0, 500);
  if (t) {
    const ev = empujar({ tipo: "nota", texto: t, ventana: estado.ventana });
    if (ev) pedirFotograma(ev, null);
  }
});

ipcMain.on("aprendizaje:cancelar", () => {
  limpiar();
  estado = null;
  alCancelar?.();
});

/** La barra termina: manda el vídeo (webm) y se cierra todo. */
ipcMain.handle("aprendizaje:terminar", async (_e, video) => {
  if (!estado) return { ok: false };
  soltarTeclas();
  const st = estado;
  // Un momento para que lleguen los últimos fotogramas pedidos.
  await new Promise((r) => setTimeout(r, 400));
  limpiar();
  estado = null;

  let rutaVideo = null;
  if (video && video.byteLength && st.carpeta) {
    try {
      const dir = path.join(st.carpeta, "Aprendizajes");
      fs.mkdirSync(dir, { recursive: true });
      const nombre = `grabacion-${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}.webm`;
      rutaVideo = path.join(dir, nombre);
      fs.writeFileSync(rutaVideo, Buffer.from(video));
    } catch {
      rutaVideo = null;
    }
  }
  alTerminar?.({
    eventos: st.eventos,
    explicacion: st.explicacion,
    video: rutaVideo,
    duracion: Date.now() - st.inicio,
  });
  return { ok: true };
});

module.exports = { iniciar, grabando: () => Boolean(estado) };
