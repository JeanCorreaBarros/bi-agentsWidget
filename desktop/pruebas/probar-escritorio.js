/**
 * Prueba de punta a punta de la app de escritorio (perfil aparte).
 *
 *   BIAGENTS_PERFIL=prueba BIAGENTS_AGENTE=<json> npx electron pruebas/probar-escritorio.js
 *
 * BIAGENTS_AGENTE es el archivo que escribe el script del gateway
 * `agente-prueba-escritorio.ts crear` (agente con el proveedor simulador).
 *
 * Arranca la app de verdad (main.js), y desde fuera:
 *   1. prueba las herramientas del equipo y sus límites de seguridad,
 *   2. comprueba que carga la captura global de clics y teclas,
 *   3. pide en el chat crear una carpeta y comprueba que existe,
 *   4. pide enviar un correo y comprueba que PIDE PERMISO (y responde "No"),
 *   5. graba la pantalla unos segundos con la barra real (vídeo + fotogramas),
 *   6. repasa los pasos en la hoja y guarda el proceso en el gateway.
 * Guarda capturas de la ventana del chat en BIAGENTS_CAPTURAS (si se da).
 */

const { app, BrowserWindow } = require("electron");
const path = require("path");
const fs = require("fs");
const os = require("os");

const raiz = path.join(__dirname, "..");
const datos = JSON.parse(fs.readFileSync(process.env.BIAGENTS_AGENTE, "utf8"));
const capturas = process.env.BIAGENTS_CAPTURAS || null;

let fallos = 0;
const ok = (c, m) => {
  console.log(`${c ? "OK   " : "FALLA"} ${m}`);
  if (!c) fallos++;
};
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

// Perfil de pruebas con el agente ya vinculado, ANTES de arrancar la app.
app.setName("Bi-Agents prueba");
const userData = path.join(app.getPath("appData"), `Agente Orbe (${process.env.BIAGENTS_PERFIL || "prueba"})`);
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(
  path.join(userData, "config.json"),
  JSON.stringify({
    agentes: [{ id: "p1", agenteId: datos.id, url: datos.url, clave: datos.clave, nombre: datos.nombre, color: "#7c5cff", rol: "Asistente administrativa", foto: "" }],
    activo: "p1",
  }),
);

require(path.join(raiz, "main.js"));

async function chat() {
  for (let i = 0; i < 40; i++) {
    const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().endsWith("chat.html"));
    if (w && !w.webContents.isLoading()) return w;
    await esperar(250);
  }
  throw new Error("No apareció la ventana de chat");
}

const js = (w, codigo) => w.webContents.executeJavaScript(codigo, true);

async function foto(w, nombre) {
  if (!capturas) return;
  fs.mkdirSync(capturas, { recursive: true });
  const img = await w.webContents.capturePage();
  fs.writeFileSync(path.join(capturas, nombre), img.toPNG());
}

/** Escribe en el chat, envía y espera a que termine. */
async function decir(w, texto, alEsperarPermiso) {
  await js(w, `document.getElementById("entrada").value = ${JSON.stringify(texto)}; document.getElementById("form").requestSubmit(); true`);
  for (let i = 0; i < 80; i++) {
    await esperar(250);
    if (alEsperarPermiso) {
      const hay = await js(w, `!!document.querySelector(".msg.paso.espera .si-no")`);
      if (hay) {
        await alEsperarPermiso();
        alEsperarPermiso = null;
      }
    }
    const libre = await js(w, `!document.getElementById("enviar").disabled`);
    if (libre && i > 2) break;
  }
  return js(w, `[...document.querySelectorAll("#mensajes .msg")].map(m => (m.className.includes("paso") ? "[paso " + m.className.split(" ").pop() + "] " : "") + m.innerText.replace(/\\s+/g, " ").trim())`);
}

async function probar() {
  await app.whenReady();
  await esperar(1500);
  const herr = require(path.join(raiz, "herramientas.js"));
  const marca = `Prueba Bi-Agents ${Date.now().toString(36)}`;
  const base = path.join(app.getPath("documents"), marca);

  // ---------- 1. herramientas ----------
  try {
    const c = await herr.ejecutar("crear_carpeta", { ruta: `documentos/${marca}/Facturas` });
    ok(fs.existsSync(path.join(base, "Facturas")), `crear_carpeta → ${c.ruta}`);
    await herr.ejecutar("escribir_archivo", { ruta: `documentos/${marca}/nota.txt`, contenido: "hola" });
    ok(fs.readFileSync(path.join(base, "nota.txt"), "utf8") === "hola", "escribir_archivo crea el archivo");
    await herr.ejecutar("copiar_archivo", { origen: `documentos/${marca}/nota.txt`, destino: `documentos/${marca}/Facturas` });
    ok(fs.existsSync(path.join(base, "Facturas", "nota.txt")), "copiar_archivo a una carpeta");
    await herr.ejecutar("mover_archivo", { origen: `documentos/${marca}/nota.txt`, destino: `documentos/${marca}/nota-movida.txt` });
    ok(fs.existsSync(path.join(base, "nota-movida.txt")) && !fs.existsSync(path.join(base, "nota.txt")), "mover_archivo (renombrar)");
    const l = await herr.ejecutar("listar_archivos", { ruta: `documentos/${marca}` });
    ok(l.total === 2, `listar_archivos → ${l.items.map((x) => x.nombre).join(", ")}`);
    let e1 = "";
    await herr.ejecutar("escribir_archivo", { ruta: `documentos/${marca}/nota-movida.txt`, contenido: "x" }).catch((e) => (e1 = e.message));
    ok(/no lo sobrescribo/.test(e1), "no sobrescribe archivos existentes");
  } catch (e) {
    ok(false, `herramientas: ${e.message}`);
  }
  const rechaza = async (nombre, args, re, m) => {
    let err = "";
    await herr.ejecutar(nombre, args).catch((e) => (err = e.message));
    ok(re.test(err), `${m} → «${err}»`);
  };
  await rechaza("crear_carpeta", { ruta: "C:\\Windows\\Bi-Agents" }, /carpeta de usuario/, "rechaza rutas fuera de tu usuario");
  await rechaza("crear_carpeta", { ruta: "documentos/../../../Windows" }, /carpeta de usuario/, "rechaza escaparse con ..");
  await rechaza("listar_archivos", { ruta: path.join(os.homedir(), "AppData", "Roaming") }, /sistema/, "rechaza AppData");
  await rechaza("abrir_aplicacion", { nombre: "cmd" }, /consolas/, "no abre consolas");
  await rechaza("abrir_aplicacion", { nombre: "regedit" }, /No tengo permiso/, "no abre programas fuera de la lista");
  await rechaza("abrir_archivo", { ruta: `documentos/${marca}/x.exe` }, /No existe|No abro/, "no abre ejecutables");
  await rechaza("enviar_correo", { para: "a@b.co", asunto: "x", cuerpo: "y" }, /No hay cuenta de correo/, "sin cuenta de correo avisa cómo configurarla");
  ok(herr.catalogo().length === 10, `catálogo con ${herr.catalogo().length} herramientas para el agente`);

  // ---------- 2. captura global ----------
  try {
    const { uIOhook } = require("uiohook-napi");
    uIOhook.start();
    uIOhook.stop();
    ok(true, "uiohook-napi carga y arranca en Electron (clics y teclas globales)");
  } catch (e) {
    ok(false, `uiohook-napi: ${e.message}`);
  }

  const w = await chat();
  w.show();
  await esperar(1200);

  // ---------- 3. trabajar: crear carpeta ----------
  const carpetaChat = `Desde el chat ${Date.now().toString(36)}`;
  const m1 = await decir(w, `crea una carpeta llamada ${carpetaChat} en documentos`);
  console.log("      chat:", m1.slice(-3).join(" | "));
  ok(fs.existsSync(path.join(app.getPath("documents"), carpetaChat)), "el agente creó la carpeta pedida en el chat");
  ok(m1.some((t) => t.startsWith("[paso ok]")), "el paso se vio en el chat con ✓");
  await foto(w, "1-carpeta.png");

  // ---------- 4. permiso antes de enviar correo ----------
  let vioPermiso = false;
  const m2 = await decir(w, "envía un correo a contador@ejemplo.com", async () => {
    vioPermiso = true;
    await foto(w, "2-permiso.png");
    await js(w, `[...document.querySelectorAll(".msg.paso.espera .si-no button")].find(b => b.textContent === "No").click(); true`);
  });
  ok(vioPermiso, "antes de enviar un correo pide permiso en el chat");
  ok(m2.some((t) => /Cancelado por ti/.test(t)), "al decir No, no se envía");

  // ---------- 4b. la hoja de "Enseñar" ----------
  await js(w, `document.getElementById("r-ensenar").click(); true`);
  await esperar(500);
  await js(w, `document.querySelector("#ens-cuerpo input").value = "Archivar las facturas del correo"; true`);
  await foto(w, "0-ensenar.png");
  ok(await js(w, `document.getElementById("ensenar").classList.contains("visible")`), "el botón Enseñar abre la hoja de explicación");
  await js(w, `[...document.querySelectorAll("#ens-cuerpo button")].find(b => b.textContent === "Ahora no").click(); true`);

  // ---------- 5. grabar de verdad ----------
  const empieza = await js(w, `window.puente.empezarAprendizaje("Prueba automática de grabación")`);
  ok(empieza?.ok, `empieza la grabación (captura global: ${empieza?.capturaGlobal})`);
  let barra = null;
  for (let i = 0; i < 20 && !barra; i++) {
    await esperar(250);
    barra = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().endsWith("grabadora.html"));
  }
  ok(Boolean(barra), "aparece la barra roja de grabación");
  ok(!w.isVisible(), "el chat se aparta para no salir en el vídeo");
  await esperar(7000);
  if (barra) {
    if (capturas) fs.writeFileSync(path.join(capturas, "3-barra.png"), (await barra.webContents.capturePage()).toPNG());
    await js(barra, `document.getElementById("nota").click(); document.getElementById("nota-texto").value = "Este paso es de prueba"; document.getElementById("nota-ok").click(); true`);
    await esperar(1500);
    await js(barra, `document.getElementById("fin").click(); true`);
  }

  // ---------- 6. repaso y guardado ----------
  let hoja = "";
  for (let i = 0; i < 60; i++) {
    await esperar(500);
    hoja = await js(w, `document.getElementById("ensenar").classList.contains("visible") ? document.getElementById("ens-cuerpo").innerText : ""`);
    if (/Paso 1 de|No grabé|No pude/.test(hoja)) break;
  }
  const grabe = hoja.match(/Grabé[^\n]*/)?.[0] ?? "";
  console.log("      hoja:", hoja.split("\n").slice(0, 3).join(" | "));
  ok(/Paso 1 de/.test(hoja), "la grabación se convirtió en pasos para repasar");
  const nFotos = await js(w, `document.querySelectorAll(".ens-tira img").length`);
  ok(nFotos > 0, `la hoja enseña ${nFotos} fotogramas del vídeo`);
  await esperar(600);
  await foto(w, "4-repaso.png");
  for (let i = 0; i < 20; i++) {
    const fin = await js(w, `!!document.querySelector("#ens-cuerpo input[placeholder='Nombre del proceso']")`);
    if (fin) break;
    await js(w, `[...document.querySelectorAll("#ens-cuerpo button")].find(b => b.textContent.startsWith("Correcto")).click(); true`);
    await esperar(150);
  }
  const titulo = `Proceso de prueba ${Date.now().toString(36)}`;
  await js(w, `const t = document.querySelector("#ens-cuerpo input[placeholder='Nombre del proceso']"); t.value = ${JSON.stringify(titulo)}; [...document.querySelectorAll("#ens-cuerpo button")].find(b => b.textContent === "Guardar y aprender").click(); true`);
  await esperar(2500);
  const final = await js(w, `document.getElementById("ens-cuerpo").innerText`);
  ok(/¡Aprendí/.test(final), "guarda el proceso: «¡Aprendí…!»");
  await foto(w, "5-aprendido.png");
  const lista = await (await fetch(`${datos.url}/v1/aprendizajes`, { headers: { Authorization: `Bearer ${datos.clave}` } })).json();
  ok(lista.aprendizajes?.some((a) => a.titulo === titulo), "el gateway tiene el proceso nuevo");

  const videos = path.join(app.getPath("documents"), "Bi-Agents", datos.nombre, "Aprendizajes");
  const webm = fs.existsSync(videos) ? fs.readdirSync(videos).filter((f) => f.endsWith(".webm")) : [];
  const tam = webm.length ? fs.statSync(path.join(videos, webm[webm.length - 1])).size : 0;
  ok(tam > 10000, `se guardó el vídeo de la grabación (${Math.round(tam / 1024)} KB)`);

  // ---------- limpieza ----------
  fs.rmSync(base, { recursive: true, force: true });
  fs.rmSync(path.join(app.getPath("documents"), carpetaChat), { recursive: true, force: true });
  fs.rmSync(path.join(app.getPath("documents"), "Bi-Agents", datos.nombre), { recursive: true, force: true });

  console.log(fallos ? `\n${fallos} FALLO(S)` : "\nTodo OK");
  app.exit(fallos ? 1 : 0);
}

probar().catch((e) => {
  console.error(e);
  app.exit(1);
});
