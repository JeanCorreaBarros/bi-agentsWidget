/**
 * Lo que el agente puede hacer en el computador de la persona.
 *
 * El gateway le ofrece estas herramientas al modelo; cuando el modelo pide una,
 * la ventana de chat la enseña como un paso en pantalla y la ejecuta AQUÍ, en
 * el proceso principal, que valida todo:
 *
 *   - Rutas: solo dentro de la carpeta del usuario (Escritorio, Documentos,
 *     Descargas, Imágenes…). Nada de Windows, Archivos de programa ni AppData.
 *   - Programas: solo los de una lista conocida. Nunca un comando libre.
 *   - Correo: con la cuenta que la persona configuró en Ajustes; la
 *     contraseña de aplicación se guarda cifrada por el sistema (safeStorage).
 *   - Enviar correo o mover archivos pide confirmación en el chat antes.
 */

const { shell, safeStorage, app } = require("electron");
const path = require("path");
const fs = require("fs");
const os = require("os");
const { spawn } = require("child_process");

/* ==========================================================================
   Rutas seguras
   ========================================================================== */

const HOME = os.homedir();

/**
 * Alias en español e inglés → carpeta real. Se pregunta al sistema (Electron
 * lee las carpetas conocidas de Windows), porque OneDrive suele moverlas:
 * "Documentos" puede ser C:\Users\ana\OneDrive\Documentos.
 */
function carpetaConocida(nombre) {
  const clave = {
    escritorio: "desktop",
    desktop: "desktop",
    documentos: "documents",
    documents: "documents",
    "mis documentos": "documents",
    descargas: "downloads",
    downloads: "downloads",
    imagenes: "pictures",
    "imágenes": "pictures",
    pictures: "pictures",
    musica: "music",
    "música": "music",
    music: "music",
    videos: "videos",
    "vídeos": "videos",
  }[nombre.toLowerCase()];
  if (!clave) return null;
  try {
    return app.getPath(clave);
  } catch {
    return path.join(HOME, clave[0].toUpperCase() + clave.slice(1));
  }
}

const PROHIBIDAS = [/[\\/]appdata([\\/]|$)/i, /[\\/]\.[^\\/]+/, /ntuser/i];

/**
 * Convierte lo que dice el modelo ("escritorio/Facturas 2026",
 * "C:\\Users\\ana\\Documents\\x", "~/Descargas") en una ruta absoluta DENTRO
 * de la carpeta del usuario. Lanza un error legible si no se puede.
 */
function resolverRuta(entrada, base) {
  let r = String(entrada ?? "").trim().replace(/^["']|["']$/g, "");
  if (!r) throw new Error("Falta la ruta.");
  r = r.replace(/^~[\\/]?/, "");
  let abs;
  if (path.isAbsolute(r)) {
    abs = path.normalize(r);
  } else {
    const [primera, ...resto] = r.split(/[\\/]+/);
    const conocida = carpetaConocida(primera);
    abs = conocida ? path.join(conocida, ...resto) : path.join(base ?? carpetaConocida("documentos"), r);
  }
  abs = path.resolve(abs);
  const dentro = abs.toLowerCase() === HOME.toLowerCase() || abs.toLowerCase().startsWith(HOME.toLowerCase() + path.sep);
  if (!dentro) throw new Error(`Por seguridad solo trabajo dentro de tu carpeta de usuario (${HOME}).`);
  const relativa = abs.slice(HOME.length);
  if (PROHIBIDAS.some((re) => re.test(relativa))) throw new Error("Esa carpeta es del sistema y no la toco.");
  return abs;
}

const bonita = (p) => p.replace(HOME, "~");

/* ==========================================================================
   Programas permitidos
   ========================================================================== */

const PROGRAMAS = {
  "bloc de notas": "notepad.exe",
  notepad: "notepad.exe",
  calculadora: "calc.exe",
  calc: "calc.exe",
  explorador: "explorer.exe",
  "explorador de archivos": "explorer.exe",
  paint: "mspaint.exe",
  excel: "excel",
  word: "winword",
  powerpoint: "powerpnt",
  outlook: "outlook",
  correo: "outlook",
  "símbolo del sistema": null, // nunca: no se dan consolas
  cmd: null,
  powershell: null,
  terminal: null,
};

const WEBS = {
  navegador: "https://www.google.com",
  chrome: "https://www.google.com",
  edge: "https://www.google.com",
  gmail: "https://mail.google.com",
  "google drive": "https://drive.google.com",
  whatsapp: "https://web.whatsapp.com",
};

function abrirPrograma(nombre) {
  const n = String(nombre ?? "").trim().toLowerCase();
  if (WEBS[n]) {
    shell.openExternal(WEBS[n]);
    return { ok: true, abierto: n };
  }
  if (!(n in PROGRAMAS)) {
    throw new Error(`No tengo permiso para abrir «${nombre}». Puedo abrir: ${Object.keys(PROGRAMAS).filter((k) => PROGRAMAS[k]).concat(Object.keys(WEBS)).join(", ")}.`);
  }
  const exe = PROGRAMAS[n];
  if (!exe) throw new Error("Por seguridad no abro consolas de comandos.");
  if (process.platform !== "win32") throw new Error("Abrir programas por nombre solo está disponible en Windows por ahora.");
  // "start" resuelve los programas de Office instalados (App Paths) sin conocer su ruta.
  const p = spawn("cmd.exe", ["/c", "start", "", exe], { detached: true, stdio: "ignore", windowsHide: true });
  p.unref();
  return { ok: true, abierto: n };
}

/* ==========================================================================
   Correo
   ========================================================================== */

const RUTA_CORREO = () => path.join(app.getPath("userData"), "correo.json");

const PRESETS = {
  gmail: { imap: "imap.gmail.com", imapPuerto: 993, smtp: "smtp.gmail.com", smtpPuerto: 465 },
  outlook: { imap: "outlook.office365.com", imapPuerto: 993, smtp: "smtp.office365.com", smtpPuerto: 587 },
  yahoo: { imap: "imap.mail.yahoo.com", imapPuerto: 993, smtp: "smtp.mail.yahoo.com", smtpPuerto: 465 },
};

function leerCorreo() {
  try {
    const c = JSON.parse(fs.readFileSync(RUTA_CORREO(), "utf8"));
    let clave = "";
    if (c.claveCifrada && safeStorage.isEncryptionAvailable()) {
      clave = safeStorage.decryptString(Buffer.from(c.claveCifrada, "base64"));
    }
    return { ...c, clave };
  } catch {
    return null;
  }
}

/** Lo que ve la ventana: nunca la contraseña. */
function correoParaMostrar() {
  const c = leerCorreo();
  if (!c) return null;
  return { email: c.email, proveedor: c.proveedor, imap: c.imap, imapPuerto: c.imapPuerto, smtp: c.smtp, smtpPuerto: c.smtpPuerto, conClave: Boolean(c.clave) };
}

function guardarCorreo(d) {
  const email = String(d?.email ?? "").trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("Escribe un correo válido.");
  const proveedor = PRESETS[d?.proveedor] ? d.proveedor : "otro";
  const base = PRESETS[proveedor] ?? {};
  const previo = leerCorreo();
  const clave = String(d?.clave ?? "") || previo?.clave || "";
  if (!clave) throw new Error("Falta la contraseña de aplicación.");
  if (!safeStorage.isEncryptionAvailable()) throw new Error("Este equipo no permite guardar la contraseña cifrada.");
  const c = {
    email,
    proveedor,
    imap: String(d?.imap || base.imap || "").trim(),
    imapPuerto: Number(d?.imapPuerto || base.imapPuerto || 993),
    smtp: String(d?.smtp || base.smtp || "").trim(),
    smtpPuerto: Number(d?.smtpPuerto || base.smtpPuerto || 465),
    claveCifrada: safeStorage.encryptString(clave).toString("base64"),
  };
  if (!c.imap || !c.smtp) throw new Error("Faltan los servidores IMAP y SMTP.");
  fs.writeFileSync(RUTA_CORREO(), JSON.stringify(c, null, 2));
  return correoParaMostrar();
}

function borrarCorreo() {
  try {
    fs.unlinkSync(RUTA_CORREO());
  } catch {}
}

function exigirCorreo() {
  const c = leerCorreo();
  if (!c?.clave) throw new Error("No hay cuenta de correo configurada. Configúrala en Ajustes → Correo.");
  return c;
}

async function conImap(fn) {
  const { ImapFlow } = require("imapflow");
  const c = exigirCorreo();
  const cliente = new ImapFlow({
    host: c.imap,
    port: c.imapPuerto,
    secure: c.imapPuerto === 993,
    auth: { user: c.email, pass: c.clave },
    logger: false,
  });
  await cliente.connect();
  try {
    return await fn(cliente);
  } finally {
    await cliente.logout().catch(() => {});
  }
}

async function probarCorreo() {
  const nodemailer = require("nodemailer");
  const c = exigirCorreo();
  await conImap(async (cl) => {
    await cl.mailboxOpen("INBOX", { readOnly: true });
  });
  const t = nodemailer.createTransport({
    host: c.smtp,
    port: c.smtpPuerto,
    secure: c.smtpPuerto === 465,
    auth: { user: c.email, pass: c.clave },
  });
  await t.verify();
  return { ok: true };
}

/** Criterio de búsqueda IMAP a partir de lo que pide el agente. */
function criterio({ de, asunto, dias, no_leidos }) {
  const q = {};
  if (de) q.from = String(de);
  if (asunto) q.subject = String(asunto);
  if (no_leidos) q.seen = false;
  const d = Math.min(Math.max(Number(dias) || 14, 1), 365);
  q.since = new Date(Date.now() - d * 86400000);
  return q;
}

async function leerCorreos(args) {
  const max = Math.min(Math.max(Number(args?.max) || 10, 1), 30);
  return conImap(async (cl) => {
    await cl.mailboxOpen("INBOX", { readOnly: true });
    const uids = (await cl.search(criterio(args ?? {}), { uid: true })) || [];
    const ultimos = uids.slice(-max);
    const lista = [];
    if (ultimos.length) {
      for await (const m of cl.fetch(ultimos, { envelope: true, bodyStructure: true }, { uid: true })) {
        const adj = [];
        const recorrer = (n) => {
          if (!n) return;
          if (n.disposition === "attachment" || n.dispositionParameters?.filename) adj.push(n.dispositionParameters?.filename || n.parameters?.name || "adjunto");
          (n.childNodes || []).forEach(recorrer);
        };
        recorrer(m.bodyStructure);
        lista.push({
          de: m.envelope?.from?.[0]?.address ?? "",
          asunto: m.envelope?.subject ?? "",
          fecha: m.envelope?.date?.toISOString?.() ?? "",
          adjuntos: adj,
        });
      }
    }
    return { total: uids.length, mostrados: lista.reverse() };
  });
}

async function descargarAdjuntos(args) {
  const { simpleParser } = require("mailparser");
  const carpeta = resolverRuta(args?.carpeta || "descargas/Adjuntos del correo");
  const max = Math.min(Math.max(Number(args?.max) || 10, 1), 50);
  const solo = String(args?.extension ?? "").replace(/^\./, "").toLowerCase();
  fs.mkdirSync(carpeta, { recursive: true });
  const guardados = [];
  await conImap(async (cl) => {
    await cl.mailboxOpen("INBOX", { readOnly: true });
    const uids = ((await cl.search(criterio(args ?? {}), { uid: true })) || []).slice(-max);
    for (const uid of uids) {
      const { content } = await cl.download(String(uid), undefined, { uid: true });
      const correo = await simpleParser(content);
      for (const a of correo.attachments || []) {
        if (!a.filename || a.contentDisposition === "inline") continue;
        if (solo && !a.filename.toLowerCase().endsWith("." + solo)) continue;
        let destino = path.join(carpeta, path.basename(a.filename).replace(/[<>:"|?*]/g, "_"));
        for (let i = 1; fs.existsSync(destino); i++) {
          const ext = path.extname(a.filename);
          destino = path.join(carpeta, `${path.basename(a.filename, ext)} (${i})${ext}`);
        }
        fs.writeFileSync(destino, a.content);
        guardados.push({ archivo: bonita(destino), de: correo.from?.text ?? "", asunto: correo.subject ?? "" });
      }
    }
  });
  return { carpeta: bonita(carpeta), descargados: guardados.length, archivos: guardados };
}

async function enviarCorreo(args) {
  const nodemailer = require("nodemailer");
  const c = exigirCorreo();
  const para = String(args?.para ?? "").trim();
  if (!para || !para.split(/[,;]/).every((x) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x.trim()))) {
    throw new Error("Falta un destinatario válido.");
  }
  const adjuntos = (Array.isArray(args?.adjuntos) ? args.adjuntos : []).slice(0, 15).map((r) => {
    const abs = resolverRuta(r);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) throw new Error(`No encuentro el adjunto ${r}.`);
    return { filename: path.basename(abs), path: abs };
  });
  const t = nodemailer.createTransport({
    host: c.smtp,
    port: c.smtpPuerto,
    secure: c.smtpPuerto === 465,
    auth: { user: c.email, pass: c.clave },
  });
  const info = await t.sendMail({
    from: c.email,
    to: para,
    subject: String(args?.asunto ?? "").slice(0, 300),
    text: String(args?.cuerpo ?? ""),
    attachments: adjuntos,
  });
  return { enviado: true, para, adjuntos: adjuntos.map((a) => a.filename), id: info.messageId };
}

/* ==========================================================================
   Catálogo (formato OpenAI) y ejecución
   ========================================================================== */

const obj = (props, req = []) => ({ type: "object", properties: props, required: req });
const str = (d) => ({ type: "string", description: d });

const DEFINICIONES = [
  {
    name: "abrir_aplicacion",
    description: "Abre un programa en el computador (bloc de notas, calculadora, explorador, excel, word, powerpoint, outlook, navegador, gmail, whatsapp).",
    parameters: obj({ nombre: str("Nombre del programa") }, ["nombre"]),
    resumen: (a) => `Abriendo ${a.nombre}`,
  },
  {
    name: "crear_carpeta",
    description: "Crea una carpeta. Rutas relativas a carpetas conocidas: 'escritorio/Facturas', 'documentos/Clientes/2026', 'descargas/x'.",
    parameters: obj({ ruta: str("Ruta de la carpeta") }, ["ruta"]),
    resumen: (a) => `Creando la carpeta «${a.ruta}»`,
  },
  {
    name: "listar_archivos",
    description: "Lista archivos y carpetas de una carpeta (nombre, tipo, tamaño, fecha).",
    parameters: obj({ ruta: str("Carpeta, p. ej. 'descargas'"), patron: str("Filtro opcional por texto o extensión, p. ej. '.pdf'") }, ["ruta"]),
    resumen: (a) => `Revisando «${a.ruta}»`,
  },
  {
    name: "mover_archivo",
    description: "Mueve o renombra un archivo o carpeta. Si el destino es una carpeta existente, lo mete dentro.",
    parameters: obj({ origen: str("Ruta actual"), destino: str("Ruta nueva o carpeta destino") }, ["origen", "destino"]),
    resumen: (a) => `Moviendo «${a.origen}» a «${a.destino}»`,
    confirmar: true,
  },
  {
    name: "copiar_archivo",
    description: "Copia un archivo a otra carpeta o con otro nombre.",
    parameters: obj({ origen: str("Ruta del archivo"), destino: str("Ruta o carpeta destino") }, ["origen", "destino"]),
    resumen: (a) => `Copiando «${a.origen}»`,
  },
  {
    name: "escribir_archivo",
    description: "Crea un archivo de texto (.txt, .csv, .md) con el contenido dado. No sobrescribe si ya existe.",
    parameters: obj({ ruta: str("Ruta del archivo"), contenido: str("Texto del archivo") }, ["ruta", "contenido"]),
    resumen: (a) => `Escribiendo «${a.ruta}»`,
  },
  {
    name: "abrir_archivo",
    description: "Abre un archivo o carpeta con su programa (la persona lo verá en pantalla).",
    parameters: obj({ ruta: str("Ruta") }, ["ruta"]),
    resumen: (a) => `Abriendo «${a.ruta}»`,
  },
  {
    name: "leer_correos",
    description: "Lista los correos recientes de la bandeja de entrada (remitente, asunto, fecha, adjuntos).",
    parameters: obj({ de: str("Filtrar por remitente"), asunto: str("Filtrar por asunto"), dias: { type: "number", description: "Días hacia atrás (14 por defecto)" }, no_leidos: { type: "boolean" }, max: { type: "number" } }),
    resumen: () => "Revisando el correo",
  },
  {
    name: "descargar_adjuntos",
    description: "Descarga los adjuntos de los correos que cumplan el filtro a una carpeta.",
    parameters: obj({ carpeta: str("Carpeta destino, p. ej. 'documentos/Facturas'"), de: str("Remitente"), asunto: str("Texto del asunto"), dias: { type: "number" }, extension: str("Solo esta extensión, p. ej. 'pdf'"), max: { type: "number", description: "Máximo de correos" } }, ["carpeta"]),
    resumen: (a) => `Descargando adjuntos a «${a.carpeta}»`,
  },
  {
    name: "enviar_correo",
    description: "Envía un correo desde la cuenta de la persona, con adjuntos opcionales (rutas de archivos).",
    parameters: obj({ para: str("Destinatario(s), separados por coma"), asunto: str("Asunto"), cuerpo: str("Texto del correo"), adjuntos: { type: "array", items: { type: "string" }, description: "Rutas de archivos a adjuntar" } }, ["para", "asunto", "cuerpo"]),
    resumen: (a) => `Enviando correo a ${a.para}`,
    confirmar: true,
  },
];

/** Para el gateway (formato OpenAI). */
function catalogo() {
  return DEFINICIONES.map((d) => ({ type: "function", function: { name: d.name, description: d.description, parameters: d.parameters } }));
}

/** Para pintar el paso: texto corto y si hay que pedir permiso. */
function describir(nombre, args) {
  const d = DEFINICIONES.find((x) => x.name === nombre);
  if (!d) return { texto: nombre, confirmar: false };
  try {
    return { texto: d.resumen(args ?? {}), confirmar: Boolean(d.confirmar) };
  } catch {
    return { texto: nombre, confirmar: Boolean(d.confirmar) };
  }
}

async function ejecutar(nombre, args, carpetaTrabajo) {
  const a = args && typeof args === "object" ? args : {};
  switch (nombre) {
    case "abrir_aplicacion":
      return abrirPrograma(a.nombre);
    case "crear_carpeta": {
      const r = resolverRuta(a.ruta, carpetaTrabajo);
      const existia = fs.existsSync(r);
      fs.mkdirSync(r, { recursive: true });
      return { ok: true, ruta: bonita(r), yaExistia: existia };
    }
    case "listar_archivos": {
      const r = resolverRuta(a.ruta, carpetaTrabajo);
      if (!fs.existsSync(r)) throw new Error(`No existe ${bonita(r)}.`);
      const patron = String(a.patron ?? "").toLowerCase();
      const items = fs
        .readdirSync(r, { withFileTypes: true })
        .filter((d) => !d.name.startsWith(".") && (!patron || d.name.toLowerCase().includes(patron)))
        .slice(0, 200)
        .map((d) => {
          const st = fs.statSync(path.join(r, d.name), { throwIfNoEntry: false });
          return { nombre: d.name, tipo: d.isDirectory() ? "carpeta" : "archivo", kb: st && !d.isDirectory() ? Math.round(st.size / 1024) : undefined, fecha: st?.mtime?.toISOString().slice(0, 10) };
        });
      return { ruta: bonita(r), total: items.length, items };
    }
    case "mover_archivo":
    case "copiar_archivo": {
      const o = resolverRuta(a.origen, carpetaTrabajo);
      let d = resolverRuta(a.destino, carpetaTrabajo);
      if (!fs.existsSync(o)) throw new Error(`No existe ${bonita(o)}.`);
      if (fs.existsSync(d) && fs.statSync(d).isDirectory()) d = path.join(d, path.basename(o));
      if (fs.existsSync(d)) throw new Error(`Ya existe ${bonita(d)}; no lo sobrescribo.`);
      fs.mkdirSync(path.dirname(d), { recursive: true });
      if (nombre === "mover_archivo") {
        try {
          fs.renameSync(o, d);
        } catch {
          fs.cpSync(o, d, { recursive: true });
          fs.rmSync(o, { recursive: true });
        }
      } else fs.cpSync(o, d, { recursive: true });
      return { ok: true, de: bonita(o), a: bonita(d) };
    }
    case "escribir_archivo": {
      const r = resolverRuta(a.ruta, carpetaTrabajo);
      if (!/\.(txt|csv|md|json)$/i.test(r)) throw new Error("Solo escribo archivos .txt, .csv, .md o .json.");
      if (fs.existsSync(r)) throw new Error(`Ya existe ${bonita(r)}; no lo sobrescribo.`);
      fs.mkdirSync(path.dirname(r), { recursive: true });
      fs.writeFileSync(r, String(a.contenido ?? ""), "utf8");
      return { ok: true, ruta: bonita(r) };
    }
    case "abrir_archivo": {
      const r = resolverRuta(a.ruta, carpetaTrabajo);
      if (!fs.existsSync(r)) throw new Error(`No existe ${bonita(r)}.`);
      if (/\.(exe|bat|cmd|ps1|vbs|js|msi|lnk|scr)$/i.test(r)) throw new Error("No abro programas ni scripts.");
      const err = await shell.openPath(r);
      if (err) throw new Error(err);
      return { ok: true, ruta: bonita(r) };
    }
    case "leer_correos":
      return leerCorreos(a);
    case "descargar_adjuntos":
      return descargarAdjuntos(a);
    case "enviar_correo":
      return enviarCorreo(a);
    default:
      throw new Error(`Herramienta desconocida: ${nombre}`);
  }
}

module.exports = {
  catalogo,
  describir,
  ejecutar,
  resolverRuta,
  correoParaMostrar,
  guardarCorreo,
  borrarCorreo,
  probarCorreo,
  PRESETS,
};
