/**
 * Bi-Agents Escritorio (antes "Agente Orbe") — proceso principal.
 *
 * Monta dos ventanas:
 *
 *   1. EL ORBE  — pequeña, sin marco, transparente y siempre encima. Es lo
 *      que "vive" en el escritorio. Se puede arrastrar a cualquier esquina y
 *      recuerda dónde la dejaste.
 *   2. EL CHAT  — se abre al hacer clic en el orbe, justo al lado.
 *
 * Habla con tu gateway por la API compatible con OpenAI (/v1/chat/completions),
 * así que el escritorio no es un caso especial: usa la misma puerta que
 * cualquier otra app.
 *
 * La clave de API se guarda en el disco del usuario, no en el código. Sin
 * configurar, la app abre la ventana de ajustes en vez de fallar en silencio.
 */

const { app, BrowserWindow, ipcMain, screen, Tray, Menu, shell } = require("electron");
const path = require("path");
const fs = require("fs");
const herramientas = require("./herramientas");
const aprendizaje = require("./aprendizaje");

// La app se llamaba "Agente Orbe": se mantiene su carpeta de datos para que
// quien actualice no pierda sus agentes vinculados.
// BIAGENTS_PERFIL=<nombre> usa otra carpeta de configuración: para probar sin
// tocar la instalación de verdad (ver pruebas/probar-escritorio.js).
app.setPath(
  "userData",
  path.join(app.getPath("appData"), process.env.BIAGENTS_PERFIL ? `Agente Orbe (${process.env.BIAGENTS_PERFIL.replace(/[^\w-]/g, "")})` : "Agente Orbe"),
);

/** Configuración del usuario: agentes vinculados, posición y aspecto. */
const RUTA_CONFIG = () => path.join(app.getPath("userData"), "config.json");

const idNuevo = () => Math.random().toString(36).slice(2, 10);

/**
 * Lee la configuración y la pasa al formato con VARIOS agentes.
 * Las versiones anteriores guardaban un solo agente en url/clave/color: si se
 * encuentra así, se convierte en el primer agente de la lista.
 */
function leerConfig() {
  let c;
  try {
    c = JSON.parse(fs.readFileSync(RUTA_CONFIG(), "utf8"));
  } catch {
    c = { x: null, y: null };
  }
  if (!Array.isArray(c.agentes)) {
    c.agentes = [];
    if (c.url && c.clave) {
      c.agentes.push({ id: idNuevo(), url: c.url, clave: c.clave, nombre: "Agente", color: c.color || "#6d5efc", rol: "", foto: "" });
    }
    delete c.url;
    delete c.clave;
  }
  if (!c.agentes.some((a) => a.id === c.activo)) c.activo = c.agentes[0]?.id ?? null;
  // Una instalación = un agente. Si quedó más de uno, se conserva el activo.
  if (c.agentes.length > 1) c.agentes = c.agentes.filter((a) => a.id === c.activo);
  return c;
}

/** El agente con el que se habla ahora, o null. */
function agenteActivo(c = leerConfig()) {
  return c.agentes.find((a) => a.id === c.activo) ?? null;
}

function guardarConfig(parcial) {
  const nuevo = { ...leerConfig(), ...parcial };
  try {
    fs.writeFileSync(RUTA_CONFIG(), JSON.stringify(nuevo, null, 2));
  } catch {
    /* si no se puede escribir, la app sigue: solo no recuerda */
  }
  return nuevo;
}

let ventanaOrbe = null;
let ventanaChat = null;
let bandeja = null;

const ORBE = { ancho: 130, alto: 130 };
/** Ventana alta: el agente se ve de cuerpo entero, como en una videollamada. */
const CHAT = { ancho: 420, alto: 760 };

/* ==========================================================================
   El orbe
   ========================================================================== */

/**
 * ¿Esa posición cae dentro de alguna pantalla conectada?
 *
 * Se exige que quepa un trozo razonable del orbe, no solo un píxel: una
 * ventana asomando 3 px por el borde es, en la práctica, invisible.
 */
function posicionVisible(x, y) {
  if (typeof x !== "number" || typeof y !== "number") return false;
  const MARGEN_MINIMO = 40;
  return screen.getAllDisplays().some((d) => {
    const a = d.workArea;
    return (
      x + MARGEN_MINIMO > a.x &&
      y + MARGEN_MINIMO > a.y &&
      x < a.x + a.width - MARGEN_MINIMO &&
      y < a.y + a.height - MARGEN_MINIMO
    );
  });
}

/** Devuelve el orbe a su esquina, visible. */
function recolocarOrbe() {
  if (!ventanaOrbe) return crearOrbe();
  const a = screen.getPrimaryDisplay().workArea;
  const b = ventanaOrbe.getBounds();
  const x = a.x + a.width - b.width - 30;
  const y = a.y + a.height - b.height - 30;
  ventanaOrbe.setPosition(x, y);
  ventanaOrbe.show();
  guardarConfig({ x, y });
  if (ventanaChat?.isVisible()) colocarChat();
}

function crearOrbe() {
  const cfg = leerConfig();
  const pantalla = screen.getPrimaryDisplay().workAreaSize;

  // El lado depende del tamaño elegido para el orbe.
  const lado = (cfg.tamano ?? 84) + 46;
  ORBE.ancho = lado;
  ORBE.alto = lado;

  // Por defecto, abajo a la derecha: donde la gente espera un asistente.
  const porDefecto = {
    x: pantalla.width - ORBE.ancho - 30,
    y: pantalla.height - ORBE.alto - 30,
  };

  // Si la posición guardada ya no cae en ninguna pantalla, se vuelve a la de
  // por defecto. Pasa al desconectar un monitor, al cambiar la resolución, o
  // si un arrastre la mandó fuera: sin esto la app arranca "bien" pero el
  // orbe queda invisible y parece que no funciona.
  const pos = posicionVisible(cfg.x, cfg.y) ? { x: cfg.x, y: cfg.y } : porDefecto;
  const { x, y } = pos;

  ventanaOrbe = new BrowserWindow({
    width: ORBE.ancho,
    height: ORBE.alto,
    x,
    y,
    frame: false,
    transparent: true,
    resizable: false,
    // No sale en la barra de tareas ni en Alt+Tab: es un adorno vivo del
    // escritorio, no una ventana con la que uno "cambia de tarea".
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  // Por encima incluso de las ventanas a pantalla completa.
  ventanaOrbe.setAlwaysOnTop(true, "screen-saver");
  ventanaOrbe.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  ventanaOrbe.loadFile(path.join(__dirname, "renderer", "orbe.html"));

  // Al soltarlo en otro sitio, se recuerda para el próximo arranque.
  ventanaOrbe.on("moved", () => {
    const [nx, ny] = ventanaOrbe.getPosition();
    guardarConfig({ x: nx, y: ny });
    if (ventanaChat?.isVisible()) colocarChat();
  });

  ventanaOrbe.on("closed", () => {
    ventanaOrbe = null;
  });
}

/* ==========================================================================
   El chat
   ========================================================================== */

/**
 * Pega el chat al orbe, y lo voltea si no cabe por ese lado.
 *
 * Se miden los tamaños REALES de las ventanas en vez de usar las constantes:
 * con la pantalla escalada (125 %, 150 %…) Windows redondea a píxeles físicos
 * y una ventana pedida de 130 acaba midiendo 132. Usando los números de
 * diseño, el chat aparecía desplazado del orbe justo en esa diferencia.
 */
function colocarChat() {
  if (!ventanaChat || !ventanaOrbe) return;

  const orbe = ventanaOrbe.getBounds();
  const chat = ventanaChat.getBounds();
  // La pantalla donde está el orbe, no siempre la principal: con dos
  // monitores, el chat se abría en el otro.
  const pantalla = screen.getDisplayMatching(orbe).workArea;
  const HUECO = 10;

  // Alineado por el borde derecho del orbe, y encima de él.
  let x = orbe.x + orbe.width - chat.width;
  let y = orbe.y - chat.height - HUECO;

  // Si no cabe arriba, se abre hacia abajo.
  if (y < pantalla.y) y = orbe.y + orbe.height + HUECO;
  // Y si tampoco cabe abajo, se centra verticalmente contra el borde.
  if (y + chat.height > pantalla.y + pantalla.height) {
    y = pantalla.y + pantalla.height - chat.height - HUECO;
  }
  // Lo mismo en horizontal.
  x = Math.max(
    pantalla.x + HUECO,
    Math.min(x, pantalla.x + pantalla.width - chat.width - HUECO),
  );

  ventanaChat.setPosition(Math.round(x), Math.round(y));
}

function crearChat() {
  // En pantallas bajas (portátiles de 768 px) la ventana se ajusta al alto útil.
  const util = screen.getPrimaryDisplay().workAreaSize;
  ventanaChat = new BrowserWindow({
    width: CHAT.ancho,
    height: Math.min(CHAT.alto, util.height - 40),
    frame: false,
    transparent: true,
    resizable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    show: false,
    hasShadow: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  ventanaChat.setAlwaysOnTop(true, "screen-saver");
  ventanaChat.loadFile(path.join(__dirname, "renderer", "chat.html"));

  // Al perder el foco se esconde: un panel flotante que se queda abierto
  // estorbando es justo lo que no queremos en un escritorio.
  //
  // El margen de gracia NO es un parche cosmético: al hacer clic en el orbe,
  // el foco pasa a SU ventana, así que el chat nacía y se cerraba en el mismo
  // gesto. Desde la bandeja funcionaba, y desde el orbe parecía que el clic
  // no hacía nada.
  ventanaChat.on("blur", () => {
    if (Date.now() < ignorarBlurHasta) return;
    if (!ventanaChat.webContents.isDevToolsFocused()) ventanaChat.hide();
  });

  ventanaChat.on("closed", () => {
    ventanaChat = null;
  });
}

/** Hasta cuándo se ignora el `blur` del chat (ver el comentario de arriba). */
let ignorarBlurHasta = 0;

function alternarChat() {
  if (!ventanaChat) crearChat();
  if (ventanaChat.isVisible()) {
    ventanaChat.hide();
    return;
  }
  ignorarBlurHasta = Date.now() + 500;
  colocarChat();
  ventanaChat.show();
  ventanaChat.focus();
  // Al abrirlo, el cursor ya está en el campo de escribir.
  ventanaChat.webContents.send("enfocar-entrada");
}

/* ==========================================================================
   Bandeja del sistema
   ========================================================================== */

function crearBandeja() {
  const icono = path.join(__dirname, "assets", "icon.png");
  if (!fs.existsSync(icono)) return; // sin icono, se salta la bandeja

  bandeja = new Tray(icono);
  bandeja.setToolTip("Bi-Agents");
  bandeja.setContextMenu(
    Menu.buildFromTemplate([
      { label: "Abrir chat", click: alternarChat },
      { label: "Traer el orbe a la vista", click: recolocarOrbe },
      {
        label: "Mostrar / ocultar orbe",
        click: () => {
          if (!ventanaOrbe) return crearOrbe();
          ventanaOrbe.isVisible() ? ventanaOrbe.hide() : ventanaOrbe.show();
        },
      },
      { type: "separator" },
      {
        label: "Configuración",
        click: () => {
          alternarChat();
          ventanaChat?.webContents.send("abrir-ajustes");
        },
      },
      { type: "separator" },
      { label: "Salir", click: () => app.quit() },
    ]),
  );
  bandeja.on("click", alternarChat);
}

/* ==========================================================================
   Puente con las ventanas
   ========================================================================== */

/** Límites del tamaño del orbe, en píxeles. */
const TAM = { min: 48, max: 140, def: 84 };
const entre = (v, min, max) => Math.max(min, Math.min(max, v));

/**
 * La ventana se ajusta al orbe con un margen fijo alrededor.
 *
 * Ese margen no es decorativo: ahí caben las manos, la nubecita de pensar y
 * el crecimiento al pasar el ratón. Sin él, Electron los recortaría contra el
 * borde de la ventana.
 */
const MARGEN = 46;

/** Lo que necesitan las ventanas: agentes (con su clave), el activo y el aspecto. */
function configParaVentanas() {
  const c = leerConfig();
  const activo = agenteActivo(c);
  return {
    agentes: c.agentes,
    activo: c.activo,
    color: activo?.color ?? "#6d5efc",
    foto: activo?.foto ?? "",
    tamano: c.tamano ?? TAM.def,
    opacidad: c.opacidad ?? 1,
    configurado: Boolean(activo),
  };
}

/** Avisa a las dos ventanas de que algo cambió (agente activo, foto, aspecto). */
function difundirConfig() {
  const cfg = configParaVentanas();
  ventanaOrbe?.webContents.send("config-cambiada", cfg);
  ventanaChat?.webContents.send("config-cambiada", cfg);
}

ipcMain.handle("config:leer", () => configParaVentanas());

/** Aspecto del orbe flotante: tamaño y transparencia en reposo. */
ipcMain.handle("config:guardar", (_e, datos) => {
  const tamano = entre(Math.round(Number(datos?.tamano) || TAM.def), TAM.min, TAM.max);
  const opacidad = entre(Number(datos?.opacidad ?? 1), 0.25, 1);
  guardarConfig({ tamano, opacidad });

  // La ventana crece o encoge con el orbe, manteniendo su esquina superior
  // izquierda: si se redimensionara desde el centro, el orbe "saltaría".
  if (ventanaOrbe) {
    const lado = tamano + MARGEN;
    const b = ventanaOrbe.getBounds();
    ventanaOrbe.setBounds({ x: b.x, y: b.y, width: lado, height: lado });
  }
  difundirConfig();
  return { ok: true };
});

const texto = (v, max) => String(v ?? "").trim().slice(0, max);
const urlValida = (u) => /^https?:\/\//i.test(u);

/**
 * Vincula ESTA instalación a un agente (con el código del panel).
 *
 * Cada instalación es de un solo agente, identificado por su ID del gateway.
 * Un código de otro agente se rechaza: primero hay que desvincular el actual.
 * Uno del mismo agente (o de una instalación vieja sin ID) renueva la clave.
 */
ipcMain.handle("agentes:agregar", (_e, d) => {
  const url = texto(d?.url, 300).replace(/\/+$/, "");
  const clave = texto(d?.clave, 300);
  const agenteId = texto(d?.agenteId, 60);
  if (!urlValida(url) || !clave.startsWith("agk_")) return { ok: false, error: "Datos de vinculación no válidos" };
  const c = leerConfig();
  const existente = c.agentes[0] ?? null;
  if (existente?.agenteId && agenteId && existente.agenteId !== agenteId) {
    return {
      ok: false,
      error: `Esta instalación es de ${existente.nombre}. Para usar otro agente, primero desvincúlalo.`,
    };
  }
  const agente = {
    id: existente?.id ?? idNuevo(),
    agenteId: agenteId || existente?.agenteId || "",
    url,
    clave,
    nombre: texto(d?.nombre, 60) || "Agente",
    color: /^#[0-9a-f]{6}$/i.test(d?.color ?? "") ? d.color : "#6d5efc",
    rol: texto(d?.rol, 60),
    foto: urlValida(texto(d?.foto, 400)) ? texto(d?.foto, 400) : "",
  };
  const agentes = [agente];
  guardarConfig({ agentes, activo: agente.id });
  difundirConfig();
  return { ok: true, id: agente.id };
});

/** Datos frescos del agente (nombre, cargo, foto) que el chat lee del gateway. */
ipcMain.handle("agentes:actualizar", (_e, id, d) => {
  const c = leerConfig();
  const agentes = c.agentes.map((a) =>
    a.id !== id
      ? a
      : {
          ...a,
          nombre: texto(d?.nombre, 60) || a.nombre,
          rol: d?.rol === null ? "" : texto(d?.rol, 60) || a.rol,
          color: /^#[0-9a-f]{6}$/i.test(d?.color ?? "") ? d.color : a.color,
          foto: d?.foto === null ? "" : urlValida(texto(d?.foto, 400)) ? texto(d?.foto, 400) : a.foto,
          // Las instalaciones de antes no traían el ID: se completa la
          // primera vez que el gateway lo dice, pero nunca se cambia por otro.
          agenteId: a.agenteId || texto(d?.agenteId, 60),
        },
  );
  guardarConfig({ agentes });
  difundirConfig();
  return { ok: true };
});

ipcMain.handle("agentes:activar", (_e, id) => {
  const c = leerConfig();
  if (!c.agentes.some((a) => a.id === id)) return { ok: false };
  guardarConfig({ activo: id });
  difundirConfig();
  return { ok: true };
});

ipcMain.handle("agentes:quitar", (_e, id) => {
  const c = leerConfig();
  const agentes = c.agentes.filter((a) => a.id !== id);
  guardarConfig({ agentes, activo: c.activo === id ? agentes[0]?.id ?? null : c.activo });
  difundirConfig();
  return { ok: true };
});

ipcMain.on("orbe:click", alternarChat);

/**
 * Arrastre del orbe, movido desde su propio JavaScript.
 *
 * Electron tiene `-webkit-app-region: drag`, que mueve la ventana solo con
 * CSS, pero esa zona se traga los eventos del ratón: o arrastras, o detectas
 * el clic, no las dos. Como el orbe necesita ambas cosas, se mueve a mano.
 */
ipcMain.on("orbe:mover", (_e, d) => {
  if (!ventanaOrbe) return;
  const [x, y] = ventanaOrbe.getPosition();
  ventanaOrbe.setPosition(Math.round(x + (d?.dx ?? 0)), Math.round(y + (d?.dy ?? 0)));
});

ipcMain.on("orbe:soltado", () => {
  if (!ventanaOrbe) return;
  const [x, y] = ventanaOrbe.getPosition();
  // Si el arrastre lo dejó fuera de toda pantalla, vuelve a su esquina en
  // vez de guardarse en un sitio del que no se puede recuperar.
  if (!posicionVisible(x, y)) return recolocarOrbe();
  guardarConfig({ x, y });
  if (ventanaChat?.isVisible()) colocarChat();
});
ipcMain.on("chat:cerrar", () => ventanaChat?.hide());

/**
 * Carpeta de trabajo del agente, en Documentos/Bi-Agents/<nombre>. Se crea si
 * no existe y se abre en el explorador de archivos.
 */
function carpetaDeTrabajo() {
  const a = agenteActivo();
  if (!a) return null;
  const nombre = (a.nombre || "Agente").replace(/[<>:"/\\|?*\x00-\x1f]/g, "").trim() || "Agente";
  const dir = path.join(app.getPath("documents"), "Bi-Agents", nombre);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

ipcMain.handle("carpeta:abrir", async () => {
  const dir = carpetaDeTrabajo();
  if (!dir) return { ok: false };
  const error = await shell.openPath(dir);
  return { ok: !error, dir, error };
});
ipcMain.on("app:salir", () => app.quit());
ipcMain.on("abrir-externo", (_e, url) => {
  if (/^https?:\/\//i.test(url)) shell.openExternal(url);
});

/* ==========================================================================
   El agente trabajando en el equipo (herramientas)
   ========================================================================== */

ipcMain.handle("herramientas:catalogo", () => herramientas.catalogo());
ipcMain.handle("herramientas:describir", (_e, nombre, args) => herramientas.describir(nombre, args));
ipcMain.handle("herramientas:ejecutar", async (_e, nombre, args) => {
  try {
    const resultado = await herramientas.ejecutar(String(nombre), args, carpetaDeTrabajo());
    return { ok: true, resultado };
  } catch (err) {
    return { ok: false, error: String(err?.message ?? err) };
  }
});

ipcMain.handle("correo:leer", () => herramientas.correoParaMostrar());
ipcMain.handle("correo:guardar", (_e, d) => {
  try {
    return { ok: true, correo: herramientas.guardarCorreo(d) };
  } catch (err) {
    return { ok: false, error: String(err?.message ?? err) };
  }
});
ipcMain.handle("correo:probar", async () => {
  try {
    await herramientas.probarCorreo();
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err?.message ?? err) };
  }
});
ipcMain.handle("correo:borrar", () => {
  herramientas.borrarCorreo();
  return { ok: true };
});

/* ==========================================================================
   Modo aprendizaje (grabar un proceso)
   ========================================================================== */

ipcMain.handle("aprendizaje:iniciar", (_e, explicacion) => {
  if (!agenteActivo()) return { ok: false, error: "Vincula un agente primero." };
  const r = aprendizaje.iniciar(
    { explicacion: String(explicacion ?? "").slice(0, 1000), carpeta: carpetaDeTrabajo() },
    (resultado) => {
      // Terminó: vuelve el chat con lo grabado para repasarlo.
      ventanaOrbe?.show();
      if (!ventanaChat?.isVisible()) alternarChat();
      ventanaChat?.webContents.send("aprendizaje:grabado", resultado);
    },
    () => {
      ventanaOrbe?.show();
      if (!ventanaChat?.isVisible()) alternarChat();
      ventanaChat?.webContents.send("aprendizaje:cancelado");
    },
  );
  if (r.ok) {
    // Se apartan el chat y el orbe para que no salgan en el vídeo.
    ventanaChat?.hide();
    ventanaOrbe?.hide();
  }
  return r;
});

ipcMain.handle("aprendizaje:ver-video", async (_e, ruta) => {
  const dir = carpetaDeTrabajo();
  if (!dir || typeof ruta !== "string" || !path.resolve(ruta).startsWith(path.join(dir, "Aprendizajes"))) return { ok: false };
  shell.showItemInFolder(ruta);
  return { ok: true };
});

/** El orbe avisa de su estado para que el chat y el orbe vayan a la vez. */
ipcMain.on("estado", (_e, estado) => {
  ventanaOrbe?.webContents.send("estado", estado);
});

/* ==========================================================================
   Arranque
   ========================================================================== */

// Una sola instancia: dos orbes en el escritorio no tienen sentido.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    ventanaOrbe?.show();
    alternarChat();
  });

  app.whenReady().then(() => {
    crearOrbe();
    crearChat();
    crearBandeja();

    // Sin ningún agente vinculado, se abre directamente en los ajustes.
    if (!agenteActivo()) {
      setTimeout(() => {
        alternarChat();
        ventanaChat?.webContents.send("abrir-ajustes");
      }, 800);
    }
  });

  // En macOS la app sigue viva aunque se cierren las ventanas: es lo normal
  // para algo que vive en la barra de menús.
  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });

  app.on("activate", () => {
    if (!ventanaOrbe) crearOrbe();
  });
}
