/**
 * La ventana de chat de Bi-Agents.
 *
 * Habla con el gateway por /v1/chat/completions, el endpoint compatible con
 * OpenAI: el escritorio entra por la misma puerta que cualquier otra app.
 *
 * Cada instalación trabaja con UN agente, atado a su ID del gateway. La
 * conversación vive en memoria; el historial de verdad lo guarda el gateway,
 * atado al usuario (campo `user` de la API).
 */

const $ = (id) => document.getElementById(id);

const panel = $("panel");
const cajaMensajes = $("mensajes");
const form = $("form");
const entrada = $("entrada");
const btnEnviar = $("enviar");
const ajustes = $("ajustes");

/** Lo que manda el proceso principal: { agentes, activo, tamano, opacidad… } */
let config = { agentes: [], activo: null, tamano: 84, opacidad: 1 };
let ocupado = false;
let leerEnVoz = localStorage.getItem("leer-en-voz") === "1";

/** Conversación en curso de cada agente, en formato OpenAI. */
const conversaciones = new Map();

const agenteActivo = () => config.agentes.find((a) => a.id === config.activo) ?? null;
const historial = () => {
  const a = agenteActivo();
  if (!a) return [];
  if (!conversaciones.has(a.id)) conversaciones.set(a.id, []);
  return conversaciones.get(a.id);
};

/* ==========================================================================
   Color del agente
   ========================================================================== */

function hexARgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** Mezcla un color con blanco (t>0) o con negro (t<0). */
function mezclar(hex, t) {
  const [r, g, b] = hexARgb(hex);
  const destino = t > 0 ? 255 : 0;
  const k = Math.abs(t);
  const c = (v) => Math.round(v + (destino - v) * k);
  return `rgb(${c(r)}, ${c(g)}, ${c(b)})`;
}

/**
 * El fondo sale del color del agente, pero aclarado: con colores muy oscuros
 * (el gris por defecto del panel) el vidrio no se lee. Si el color es casi
 * gris se usa el violeta de la marca.
 */
function aplicarColor(hex) {
  if (!/^#[0-9a-f]{6}$/i.test(hex ?? "")) hex = "#6d5efc";
  const [r, g, b] = hexARgb(hex);
  const saturacion = Math.max(r, g, b) - Math.min(r, g, b);
  if (saturacion < 40) hex = "#6d5efc";
  const raiz = document.documentElement.style;
  raiz.setProperty("--a", mezclar(hex, 0.12));
  raiz.setProperty("--a-claro", mezclar(hex, 0.62));
  raiz.setProperty("--a-oscuro", mezclar(hex, -0.55));
}

/* ==========================================================================
   Pintar el agente activo
   ========================================================================== */

const iniciales = (n) =>
  (n || "?")
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() ?? "")
    .join("");

function pintarAgente() {
  const a = agenteActivo();
  panel.classList.toggle("vacio", !a);

  if (!a) {
    $("nombre").textContent = "Bi-Agents";
    $("rol").textContent = "Sin agentes vinculados";
    $("estado").hidden = true;
    aplicarColor("#6d5efc");
    panel.classList.add("sin-foto");
    return;
  }

  $("estado").hidden = false;
  $("nombre").textContent = a.nombre;
  $("rol").textContent = `${a.rol || "Asistente"} · Agente IA`;
  entrada.placeholder = `Escríbele a ${a.nombre}…`;
  aplicarColor(a.color);

  const avatar = $("avatar");
  avatar.style.backgroundImage = a.foto ? `url("${a.foto}")` : "";
  avatar.style.backgroundPosition = a.foto ? "center 12%" : "";
  avatar.style.backgroundSize = a.foto ? "260%" : "";

  const foto = $("foto");
  if (a.foto) {
    if (foto.dataset.src !== a.foto) {
      foto.classList.remove("lista");
      foto.dataset.src = a.foto;
      foto.onload = () => {
        panel.classList.remove("sin-foto");
        foto.classList.add("lista");
      };
      foto.onerror = () => panel.classList.add("sin-foto");
      foto.src = a.foto;
    }
  } else {
    foto.dataset.src = "";
    foto.removeAttribute("src");
    panel.classList.add("sin-foto");
  }

  pintarConversacion();
}

/* ==========================================================================
   Estado (la pastilla verde)
   ========================================================================== */

function ponerEstado(texto, tono = "") {
  $("estado-txt").textContent = texto;
  $("estado").className = `estado ${tono}`;
}

/**
 * Pregunta a /v1/models si la clave sirve y trae nombre, cargo y foto
 * actuales del agente: si en el panel le cambian el rostro o el nombre, aquí
 * se ve al abrir la app sin volver a vincular.
 */
async function probarConexion() {
  const a = agenteActivo();
  if (!a) return;
  try {
    const r = await fetch(`${a.url}/v1/models`, {
      headers: { Authorization: `Bearer ${a.clave}` },
    });
    if (!r.ok) {
      ponerEstado(r.status === 401 ? "Clave rechazada" : `Error ${r.status}`, "error");
      return;
    }
    ponerEstado("En línea");
    const d = await r.json();
    const meta = d?.data?.[0]?.bi_agent;
    // La clave tiene que ser del agente al que pertenece esta instalación.
    if (meta?.id && a.agenteId && meta.id !== a.agenteId) {
      ponerEstado("Clave de otro agente", "error");
      return;
    }
    if (meta) {
      const cambios = {};
      if (meta.id && !a.agenteId) cambios.agenteId = meta.id;
      if (meta.name && meta.name !== a.nombre) cambios.nombre = meta.name;
      if ((meta.rol ?? "") !== (a.rol ?? "")) cambios.rol = meta.rol || null;
      if (meta.accentColor && meta.accentColor !== a.color) cambios.color = meta.accentColor;
      if ((meta.photoUrl ?? "") !== (a.foto ?? "")) cambios.foto = meta.photoUrl || null;
      if (Object.keys(cambios).length) window.puente.actualizarAgente(a.id, cambios);
    }
  } catch {
    ponerEstado("Sin conexión", "error");
  }
}

/* ==========================================================================
   Conversación
   ========================================================================== */

/** Fuera del modo conversación solo quedan a la vista los últimos mensajes. */
const VISIBLES = 3;

function marcarViejos() {
  const todos = [...cajaMensajes.querySelectorAll(".msg")];
  todos.forEach((m, i) => m.classList.toggle("viejo", i < todos.length - VISIBLES));
}

function pintar(texto, quien) {
  const div = document.createElement("div");
  div.className = `msg ${quien}`;
  div.textContent = texto;
  cajaMensajes.appendChild(div);
  marcarViejos();
  cajaMensajes.scrollTop = cajaMensajes.scrollHeight;
  return div;
}

function pintarConversacion() {
  cajaMensajes.textContent = "";
  const h = historial();
  if (!h.length) {
    const a = agenteActivo();
    if (a) pintar(`Hola, soy ${a.nombre}. ¿En qué te ayudo hoy?`, "agente");
    return;
  }
  for (const m of h) {
    if (m.role === "tool" || !m.content) continue;
    pintar(m.content, m.role === "user" ? "yo" : "agente");
  }
}

function marcarEstado(modo) {
  window.puente.informarEstado({ modo });
  if (modo === "pensando") ponerEstado("Pensando…", "ocupado");
  else if (modo === "hablando") ponerEstado("Escribiendo…", "ocupado");
  else if (modo === "trabajando") ponerEstado("Trabajando…", "ocupado");
  else ponerEstado("En línea");
}

function hablar(texto) {
  if (!leerEnVoz || !texto || !("speechSynthesis" in window)) return;
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(texto);
  u.lang = "es-ES";
  const voz = speechSynthesis.getVoices().find((v) => v.lang?.toLowerCase().startsWith("es"));
  if (voz) u.voice = voz;
  speechSynthesis.speak(u);
}

/* ==========================================================================
   El agente trabajando: pasos en vivo
   ========================================================================== */

/** Un paso visible en el chat: girando, hecho, fallido o esperando permiso. */
function pintarPaso(texto) {
  const div = document.createElement("div");
  div.className = "msg agente paso curso";
  const ic = document.createElement("span");
  ic.className = "ic";
  const cuerpo = document.createElement("div");
  const t = document.createElement("span");
  t.textContent = texto;
  const det = document.createElement("small");
  cuerpo.append(t, det);
  div.append(ic, cuerpo);
  cajaMensajes.appendChild(div);
  marcarViejos();
  cajaMensajes.scrollTop = cajaMensajes.scrollHeight;
  return {
    hecho(detalle) {
      div.className = "msg agente paso ok";
      ic.textContent = "✓";
      det.textContent = detalle ?? "";
    },
    fallo(detalle) {
      div.className = "msg agente paso mal";
      ic.textContent = "!";
      det.textContent = detalle ?? "";
    },
    /** Pide permiso con dos botones; resuelve true/false. */
    permiso(pregunta) {
      div.className = "msg agente paso espera";
      ic.textContent = "?";
      det.textContent = pregunta;
      const fila = document.createElement("div");
      fila.className = "si-no";
      const si = document.createElement("button");
      si.className = "boton mini";
      si.type = "button";
      si.textContent = "Sí, hazlo";
      const no = document.createElement("button");
      no.className = "boton gris mini";
      no.type = "button";
      no.textContent = "No";
      fila.append(si, no);
      cuerpo.appendChild(fila);
      cajaMensajes.scrollTop = cajaMensajes.scrollHeight;
      return new Promise((resolver) => {
        si.onclick = () => {
          fila.remove();
          div.className = "msg agente paso curso";
          ic.textContent = "";
          resolver(true);
        };
        no.onclick = () => {
          fila.remove();
          resolver(false);
        };
      });
    },
  };
}

/** Resumen corto del resultado de una herramienta para la persona. */
function resumenResultado(nombre, r) {
  if (!r || typeof r !== "object") return "";
  if (r.ruta) return r.ruta + (r.yaExistia ? " (ya existía)" : "");
  if (r.a) return `→ ${r.a}`;
  if (typeof r.total === "number" && Array.isArray(r.items)) return `${r.total} elementos`;
  if (typeof r.descargados === "number") return `${r.descargados} adjuntos en ${r.carpeta}`;
  if (Array.isArray(r.mostrados)) return `${r.mostrados.length} correos`;
  if (r.enviado) return `Enviado a ${r.para}${r.adjuntos?.length ? ` con ${r.adjuntos.length} adjunto(s)` : ""}`;
  if (r.abierto) return `${r.abierto} abierto`;
  return "";
}

let catalogoHerramientas = null;

/**
 * Pide al agente el siguiente paso. Si quiere usar herramientas del equipo,
 * se ejecutan aquí (mostrando cada una) y se vuelve a preguntar con los
 * resultados, hasta que contesta con texto. Máximo 10 vueltas.
 */
async function trabajar(a, h, puntitos) {
  /** Los puntitos de "escribiendo" siempre al final, debajo de los pasos. */
  const alFinal = () => puntitos && cajaMensajes.appendChild(puntitos);
  if (!catalogoHerramientas) catalogoHerramientas = await window.puente.herramientas();
  for (let vuelta = 0; vuelta < 10; vuelta++) {
    const r = await fetch(`${a.url}/v1/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${a.clave}` },
      body: JSON.stringify({ messages: h, tools: catalogoHerramientas, stream: false, user: "escritorio" }),
    });
    if (!r.ok) {
      const d = await r.json().catch(() => null);
      throw new Error(
        d?.error?.message ??
          (r.status === 401 ? "La clave no es válida. Vuelve a vincular el agente en Ajustes." : `No se pudo conectar (error ${r.status}).`),
      );
    }
    const d = await r.json();
    const msg = d?.choices?.[0]?.message ?? {};
    const llamadas = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];

    if (!llamadas.length) return msg.content || "";

    // Lo que dice antes de actuar ("Voy a crear la carpeta…").
    if (msg.content) pintar(msg.content, "agente");
    alFinal();
    h.push({ role: "assistant", content: msg.content || null, tool_calls: llamadas });
    marcarEstado("trabajando");

    for (const ll of llamadas) {
      let args = {};
      try {
        args = JSON.parse(ll.function?.arguments || "{}");
      } catch {}
      const info = await window.puente.describirHerramienta(ll.function?.name, args);
      const paso = pintarPaso(info.texto + "…");
      alFinal();
      let contenido;
      if (info.confirmar) {
        const detalle =
          ll.function?.name === "enviar_correo"
            ? `Para: ${args.para}\nAsunto: ${args.asunto}${args.adjuntos?.length ? `\nAdjuntos: ${args.adjuntos.join(", ")}` : ""}`
            : `${args.origen} → ${args.destino}`;
        const ok = await paso.permiso(`¿Lo hago? ${detalle}`);
        if (!ok) {
          paso.fallo("Cancelado por ti");
          h.push({ role: "tool", tool_call_id: ll.id, content: JSON.stringify({ ok: false, error: "La persona no lo autorizó. No lo hagas; pregunta qué prefiere." }) });
          continue;
        }
      }
      const res = await window.puente.ejecutarHerramienta(ll.function?.name, args);
      if (res.ok) {
        paso.hecho(resumenResultado(ll.function?.name, res.resultado));
        contenido = JSON.stringify(res.resultado).slice(0, 12000);
      } else {
        paso.fallo(res.error);
        contenido = JSON.stringify({ ok: false, error: res.error });
      }
      h.push({ role: "tool", tool_call_id: ll.id, content: contenido });
    }
    marcarEstado("pensando");
  }
  return "Me detuve: eran demasiados pasos seguidos. Dime si sigo.";
}

form.onsubmit = async (e) => {
  e.preventDefault();
  const texto = entrada.value.trim();
  const a = agenteActivo();
  if (!texto || ocupado) return;
  if (!a) {
    abrirAjustes(true);
    return;
  }

  const h = historial();
  entrada.value = "";
  pintar(texto, "yo");
  h.push({ role: "user", content: texto });

  ocupado = true;
  btnEnviar.disabled = true;
  marcarEstado("pensando");

  const burbuja = pintar("", "agente");
  burbuja.classList.add("escribiendo");
  burbuja.innerHTML = "<span></span><span></span><span></span>";

  try {
    const respuesta = await trabajar(a, h, burbuja);
    burbuja.remove();
    if (respuesta) {
      pintar(respuesta, "agente");
      h.push({ role: "assistant", content: respuesta });
      hablar(respuesta);
    } else pintar("El agente no devolvió nada.", "agente");
  } catch (err) {
    burbuja.remove();
    pintar(err?.message?.startsWith("No se pudo") || err?.message?.startsWith("La clave") ? err.message : `No se pudo conectar con el gateway. ${String(err?.message ?? err)}`, "agente");
  } finally {
    ocupado = false;
    btnEnviar.disabled = false;
    marcarEstado("idle");
    entrada.focus();
  }
};

/* ==========================================================================
   Barra lateral y controles
   ========================================================================== */

function alternarCharla(forzar) {
  const on = panel.classList.toggle("charla", forzar);
  $("r-charla").classList.toggle("activo", on);
  cajaMensajes.scrollTop = cajaMensajes.scrollHeight;
}

function pintarVoz() {
  $("c-voz").classList.toggle("activo", leerEnVoz);
  $("c-voz").setAttribute("aria-pressed", String(leerEnVoz));
}

$("r-ajustes").onclick = () => abrirAjustes();
$("r-clave").onclick = () => abrirAjustes(true);
$("r-carpeta").onclick = async () => {
  const r = await window.puente.abrirCarpeta();
  const b = $("r-carpeta");
  b.dataset.t = r?.ok ? "Carpeta abierta" : "No se pudo abrir";
  setTimeout(() => (b.dataset.t = "Carpeta de trabajo"), 1600);
};
$("r-charla").onclick = () => alternarCharla();
$("r-nueva").onclick = () => {
  if (ocupado) return;
  const a = agenteActivo();
  if (a) conversaciones.set(a.id, []);
  speechSynthesis?.cancel();
  pintarConversacion();
  entrada.focus();
};
$("r-copiar").onclick = async () => {
  const ultima = [...historial()].reverse().find((m) => m.role === "assistant" && m.content);
  if (!ultima) return;
  await navigator.clipboard.writeText(ultima.content);
  const b = $("r-copiar");
  b.dataset.t = "¡Copiada!";
  setTimeout(() => (b.dataset.t = "Copiar última respuesta"), 1400);
};
$("r-panel").onclick = () => {
  const a = agenteActivo();
  if (a) window.puente.abrirEnNavegador(`${a.url}/admin`);
};
$("r-salir").onclick = () => window.puente.salir();

$("c-voz").onclick = () => {
  leerEnVoz = !leerEnVoz;
  localStorage.setItem("leer-en-voz", leerEnVoz ? "1" : "0");
  if (!leerEnVoz) speechSynthesis?.cancel();
  pintarVoz();
};

const cerrar = () => {
  speechSynthesis?.cancel();
  alternarCharla(false);
  window.puente.cerrarChat();
};
$("btn-cerrar-sup").onclick = cerrar;
$("btn-vincular").onclick = () => abrirAjustes(true);

document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if (hojaEnsenar.classList.contains("visible")) {
    if (!repaso) cerrarEnsenar();
  } else if (ajustes.classList.contains("visible")) cerrarAjustes();
  else if (panel.classList.contains("charla")) alternarCharla(false);
  else cerrar();
});

/* ==========================================================================
   Ajustes
   ========================================================================== */

function abrirAjustes(enfocarCodigo = false) {
  $("err").textContent = "";
  $("tamano").value = config.tamano ?? 84;
  $("opacidad").value = Math.round((config.opacidad ?? 1) * 100);
  refrescarAspecto();
  pintarListaAgentes();
  pintarCorreo();
  ajustes.classList.add("visible");
  if (enfocarCodigo) setTimeout(() => $("codigo").focus(), 50);
}

function cerrarAjustes() {
  ajustes.classList.remove("visible");
  entrada.focus();
}

$("cerrar-ajustes").onclick = cerrarAjustes;
window.puente.alAbrirAjustes(() => abrirAjustes());

function pintarListaAgentes() {
  // Con un agente ya vinculado, pegar un código solo sirve para renovar SU
  // clave: el de otro agente lo rechaza el proceso principal.
  const hay = config.agentes.length > 0;
  $("titulo-vincular").textContent = hay ? "Renovar la clave" : "Vincular un agente";
  $("texto-vincular").innerHTML = hay
    ? "Si regeneraste el código de <b>este mismo agente</b> en el panel, pégalo aquí. Para usar otro agente, desvincula primero el actual."
    : "En el panel web abre el agente → <b>Escritorio</b> → <b>Generar código de vinculación</b>, y pégalo aquí.";
  const caja = $("lista-agentes");
  caja.textContent = "";
  if (!config.agentes.length) {
    const p = document.createElement("p");
    p.textContent = "Ninguno todavía. Pega abajo el código de vinculación del agente.";
    caja.appendChild(p);
    return;
  }
  for (const a of config.agentes) {
    const fila = document.createElement("div");
    fila.className = "fila-agente";
    const i = document.createElement("i");
    i.style.setProperty("--c", a.color);
    if (a.foto) {
      i.style.backgroundImage = `url("${a.foto}")`;
      i.style.backgroundSize = "260%";
      i.style.backgroundPosition = "center 12%";
    }
    const s = document.createElement("span");
    s.textContent = a.nombre;
    const sm = document.createElement("small");
    sm.textContent = `ID ${a.agenteId || "pendiente"} · ${a.url.replace(/^https?:\/\//, "")}`;
    s.appendChild(sm);
    const quitar = document.createElement("button");
    quitar.className = "boton gris mini";
    quitar.type = "button";
    quitar.textContent = "Desvincular";
    quitar.onclick = async () => {
      if (!confirm(`¿Desvincular a ${a.nombre} de esta instalación? Después podrás vincular otro agente.`)) return;
      conversaciones.delete(a.id);
      await window.puente.quitarAgente(a.id);
    };
    fila.append(i, s, quitar);
    caja.appendChild(fila);
  }
}

function refrescarAspecto() {
  $("v-tam").textContent = $("tamano").value;
  $("v-op").textContent = $("opacidad").value;
}

/** El orbe cambia AL MOMENTO al mover un deslizador. */
for (const id of ["tamano", "opacidad"]) {
  $(id).addEventListener("input", () => {
    refrescarAspecto();
    window.puente.guardarConfig({
      tamano: Number($("tamano").value),
      opacidad: Number($("opacidad").value) / 100,
    });
  });
}

/**
 * El código de vinculación (base64url de JSON) trae dirección, clave, color,
 * nombre, el ID del agente y, si tiene rostro, cargo y foto: { i, u, k, c, n, r, f }.
 */
function leerCodigo(txt) {
  const json = decodeURIComponent(escape(atob(txt.replace(/-/g, "+").replace(/_/g, "/"))));
  const d = JSON.parse(json);
  if (!d.u || !d.k) throw new Error("incompleto");
  return { agenteId: d.i, url: d.u, clave: d.k, color: d.c, nombre: d.n, rol: d.r, foto: d.f };
}

async function vincular(datos) {
  const r = await window.puente.agregarAgente(datos);
  if (!r?.ok) {
    $("err").textContent = r?.error ?? "No se pudo vincular.";
    return false;
  }
  $("err").textContent = "";
  return true;
}

$("codigo").addEventListener("input", async (e) => {
  const txt = e.target.value.trim();
  if (!txt) return;
  let datos;
  try {
    datos = leerCodigo(txt);
  } catch {
    $("err").textContent = "Ese código no es válido. Cópialo entero.";
    return;
  }
  if (await vincular(datos)) {
    e.target.value = "";
    e.target.placeholder = `✓ ${datos.nombre ?? "Agente"} vinculado`;
    cerrarAjustes();
  }
});

$("guardar-manual").onclick = async () => {
  const url = $("url").value.trim().replace(/\/+$/, "");
  const clave = $("clave").value.trim();
  if (!/^https?:\/\//i.test(url)) {
    $("err").textContent = "La dirección debe empezar por http:// o https://";
    return;
  }
  if (!clave.startsWith("agk_")) {
    $("err").textContent = "La clave debe empezar por agk_";
    return;
  }
  if (await vincular({ url, clave })) {
    $("url").value = "";
    $("clave").value = "";
    cerrarAjustes();
  }
};

/* ==========================================================================
   Modo aprendizaje: enseñarle un proceso
   ========================================================================== */

const hojaEnsenar = $("ensenar");
const cuerpoEnsenar = $("ens-cuerpo");

/** Lo que se está repasando ahora. */
let repaso = null; // { titulo, resumen, pasos, i, fotogramas, video, conIA }

/** Crea un elemento con texto (sin innerHTML para lo que viene de fuera). */
function el(tag, props = {}, ...hijos) {
  const e = document.createElement(tag);
  Object.assign(e, props);
  for (const h of hijos) if (h != null) e.append(h);
  return e;
}

function boton(texto, clase, fn) {
  const b = el("button", { type: "button", className: `boton ${clase ?? ""}`, textContent: texto });
  b.onclick = fn;
  return b;
}

function cerrarEnsenar() {
  hojaEnsenar.classList.remove("visible");
  repaso = null;
}

function mostrarHoja(...nodos) {
  cuerpoEnsenar.textContent = "";
  cuerpoEnsenar.append(...nodos);
  hojaEnsenar.classList.add("visible");
  hojaEnsenar.scrollTop = 0;
}

/** 1. Qué le vas a enseñar. */
function abrirEnsenar() {
  const a = agenteActivo();
  if (!a) return abrirAjustes(true);
  const campo = el("input", { type: "text", placeholder: "Ej.: archivar las facturas que llegan al correo", maxLength: 200 });
  const err = el("p", { className: "error" });
  const empezar = boton("Empezar a grabar", "", async () => {
    const r = await window.puente.empezarAprendizaje(campo.value.trim());
    if (!r?.ok) {
      err.textContent = r?.error ?? "No se pudo empezar la grabación.";
      return;
    }
    cerrarEnsenar();
  });
  campo.addEventListener("keydown", (e) => e.key === "Enter" && empezar.click());
  mostrarHoja(
    el("h2", { textContent: `Enséñale algo nuevo a ${a.nombre}` }),
    el("p", { textContent: "Haz la tarea en tu computador como siempre. Grabaré la pantalla en vídeo, tus clics, lo que escribes y las ventanas que usas. Al terminar repasamos juntos cada paso y lo guardo como un proceso que repetiré igual." }),
    el("label", { textContent: "¿Qué me vas a enseñar?" }, campo),
    el(
      "ol",
      { className: "ens-lista" },
      el("li", { textContent: "Arriba aparece una barra roja: mientras se vea, estoy grabando." }),
      el("li", { textContent: "Usa «Nota» para explicarme un paso con tus palabras (por qué lo haces, qué regla sigues)." }),
      el("li", { textContent: "«Pausa» si vas a hacer algo que no quieres que aprenda." }),
      el("li", { textContent: "Pulsa «Terminar» cuando acabes." }),
    ),
    el("p", { className: "ens-aviso", textContent: "No escribas contraseñas mientras grabas. En ventanas de inicio de sesión tapo lo que escribes, pero el vídeo sí ve la pantalla." }),
    err,
    el("div", { className: "ens-acciones" }, empezar, boton("Ahora no", "gris", cerrarEnsenar)),
  );
  setTimeout(() => campo.focus(), 50);
}

/** Elige los fotogramas que viajan a la IA: los de los clics primero, como mucho 16. */
function eventosParaAnalizar(eventos) {
  const MAX = 16;
  const conImg = eventos.filter((e) => e.captura);
  const clics = conImg.filter((e) => e.tipo === "clic");
  const otros = conImg.filter((e) => e.tipo !== "clic");
  const repartir = (l, n) => (l.length <= n ? l : Array.from({ length: n }, (_, i) => l[Math.floor((i * l.length) / n)]));
  const quedan = new Set([...repartir(clics, Math.min(clics.length, 11)), ...repartir(otros, MAX - Math.min(clics.length, 11))]);
  return eventos.map((e) => (e.captura && !quedan.has(e) ? { ...e, captura: undefined } : e));
}

/** 2. Terminó la grabación: se analiza. */
window.puente.alTerminarAprendizaje(async (grabado) => {
  const a = agenteActivo();
  if (!a) return;
  const fotogramas = grabado.eventos.filter((e) => e.captura).map((e) => e.captura);
  const acciones = grabado.eventos.filter((e) => e.tipo !== "fotograma").length;
  mostrarHoja(
    el("h2", { textContent: "Repasemos lo que me enseñaste" }),
    el("p", { textContent: `Grabé ${Math.round(grabado.duracion / 1000)} s de vídeo, ${acciones} acciones y ${fotogramas.length} fotogramas.` }),
    el("div", { className: "ens-cargando", textContent: "Convirtiendo la grabación en pasos…" }),
  );
  if (!acciones && !fotogramas.length) {
    mostrarHoja(
      el("h2", { textContent: "No grabé nada" }),
      el("p", { textContent: "No hubo clics ni cambios de pantalla. Prueba otra vez haciendo la tarea mientras se ve la barra roja." }),
      el("div", { className: "ens-acciones" }, boton("Volver a intentarlo", "", abrirEnsenar), boton("Cerrar", "gris", cerrarEnsenar)),
    );
    return;
  }
  try {
    const r = await fetch(`${a.url}/v1/aprendizajes/analizar`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${a.clave}` },
      body: JSON.stringify({ explicacion: grabado.explicacion, eventos: eventosParaAnalizar(grabado.eventos) }),
    });
    const d = await r.json().catch(() => null);
    if (!r.ok) throw new Error(d?.error ?? `Error ${r.status}`);
    repaso = {
      titulo: d.titulo,
      resumen: d.resumen,
      pasos: d.pasos.map((p) => ({ ...p })),
      i: 0,
      fotogramas,
      video: grabado.video,
      conIA: d.conIA,
    };
    if (!repaso.pasos.length) repaso.pasos.push({ n: 1, accion: grabado.explicacion || "Paso 1", detalle: "", funcion: "", app: "" });
    pintarRepaso();
  } catch (err) {
    mostrarHoja(
      el("h2", { textContent: "No pude analizar la grabación" }),
      el("p", { className: "error", textContent: String(err.message ?? err) }),
      el("div", { className: "ens-acciones" }, boton("Cerrar", "gris", cerrarEnsenar)),
    );
  }
});

window.puente.alCancelarAprendizaje(() => {
  pintar("Grabación descartada. Cuando quieras, enséñame otra vez.", "agente");
});

function tiraFotogramas() {
  const grande = el("img", { className: "ens-grande", alt: "Fotograma ampliado" });
  const tira = el("div", { className: "ens-tira" });
  repaso.fotogramas.slice(0, 40).forEach((src, i) => {
    const img = el("img", { src, alt: `Fotograma ${i + 1}`, title: "Ver en grande" });
    img.onclick = () => {
      const mismo = grande.src === src && grande.classList.contains("visible");
      grande.src = src;
      grande.classList.toggle("visible", !mismo);
    };
    tira.append(img);
  });
  return repaso.fotogramas.length ? [tira, grande] : [];
}

/** 3. Un paso cada vez: correcto, editar o quitar. */
function pintarRepaso() {
  const { pasos, i } = repaso;
  if (i >= pasos.length) return pintarFinal();
  const p = pasos[i];
  const accion = el("textarea", { rows: 2, value: p.accion });
  const detalle = el("textarea", { rows: 2, value: p.detalle, placeholder: "Datos para repetirlo igual (valores, reglas, nombres)" });
  const leer = () => {
    p.accion = accion.value.trim();
    p.detalle = detalle.value.trim();
  };
  const progreso = el("div", { className: "ens-progreso" });
  pasos.forEach((_, k) => progreso.append(el("i", { className: k < i ? "hecho" : k === i ? "actual" : "" })));

  mostrarHoja(
    el("h2", { textContent: "Repasemos lo que me enseñaste" }),
    el("p", { textContent: repaso.conIA ? "Convertí la grabación en estos pasos. Corrígeme lo que no esté bien." : "Saqué estos pasos de tus clics y notas. Corrígelos para que queden claros." }),
    ...tiraFotogramas(),
    progreso,
    el(
      "div",
      { className: "ens-tarjeta" },
      el("div", {}, el("span", { className: "ens-num", textContent: String(i + 1) }), el("b", { textContent: `Paso ${i + 1} de ${pasos.length}` })),
      el("label", { textContent: "Qué se hace" }, accion),
      el("label", { textContent: "Detalle" }, detalle),
      p.app || p.funcion ? el("div", { className: "ens-meta", textContent: [p.app, p.funcion].filter(Boolean).join(" · ") }) : null,
    ),
    el(
      "div",
      { className: "ens-acciones" },
      boton("Correcto ✓", "", () => {
        leer();
        if (!p.accion) return accion.focus();
        repaso.i++;
        pintarRepaso();
      }),
      boton("Quitar este paso", "gris", () => {
        pasos.splice(i, 1);
        pintarRepaso();
      }),
    ),
    el(
      "div",
      { className: "ens-acciones" },
      i > 0
        ? boton("← Anterior", "gris mini", () => {
            leer();
            repaso.i--;
            pintarRepaso();
          })
        : null,
      boton("+ Añadir un paso después", "gris mini", () => {
        leer();
        pasos.splice(i + 1, 0, { n: 0, accion: "", detalle: "", funcion: "", app: "" });
        repaso.i++;
        pintarRepaso();
      }),
      boton("Descartar todo", "gris mini", descartarRepaso),
    ),
  );
  accion.focus();
}

async function descartarRepaso() {
  if (!confirm("¿Descartar este proceso? No aprenderé nada de esta grabación.")) return;
  cerrarEnsenar();
}

/** 4. Nombre y guardar. */
function pintarFinal() {
  const a = agenteActivo();
  const titulo = el("input", { type: "text", value: repaso.titulo || "", maxLength: 140, placeholder: "Nombre del proceso" });
  const resumen = el("textarea", { rows: 2, value: repaso.resumen || "", placeholder: "¿Para qué sirve? ¿Cuándo se hace?" });
  const err = el("p", { className: "error" });
  const lista = el("ol", { className: "ens-lista" });
  repaso.pasos.forEach((p) => lista.append(el("li", { textContent: p.accion + (p.detalle ? ` — ${p.detalle}` : "") })));

  const guardar = boton("Guardar y aprender", "", async () => {
    if (!titulo.value.trim()) return titulo.focus();
    guardar.disabled = true;
    guardar.textContent = "Aprendiendo…";
    try {
      const r = await fetch(`${a.url}/v1/aprendizajes`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${a.clave}` },
        body: JSON.stringify({ titulo: titulo.value.trim(), resumen: resumen.value.trim(), pasos: repaso.pasos }),
      });
      const d = await r.json().catch(() => null);
      if (!r.ok) throw new Error(d?.error ?? `Error ${r.status}`);
      const video = repaso.video;
      mostrarHoja(
        el(
          "div",
          { className: "ens-hecho" },
          el("div", { className: "ens-chispa", textContent: "🧠" }),
          el("b", { textContent: `¡Aprendí «${d.titulo}»!` }),
          el("p", { textContent: `${d.pasos} pasos. Ya aparece como una neurona nueva en tu panel, en Aprendizaje. Cuando me pidas algo parecido, lo haré igual.` }),
        ),
        el(
          "div",
          { className: "ens-acciones" },
          boton("Enseñarle otro proceso", "", abrirEnsenar),
          video ? boton("Ver el vídeo", "gris", () => window.puente.verVideoAprendizaje(video)) : null,
          boton("Listo", "gris", cerrarEnsenar),
        ),
      );
      pintar(`Aprendí un proceso nuevo: «${d.titulo}» (${d.pasos} pasos).`, "agente");
      repaso = null;
    } catch (e) {
      err.textContent = String(e.message ?? e);
      guardar.disabled = false;
      guardar.textContent = "Guardar y aprender";
    }
  });

  mostrarHoja(
    el("h2", { textContent: "Ponle nombre al proceso" }),
    el("label", { textContent: "Nombre" }, titulo),
    el("label", { textContent: "Para qué sirve" }, resumen),
    el("p", { textContent: `${repaso.pasos.length} pasos:` }),
    lista,
    err,
    el(
      "div",
      { className: "ens-acciones" },
      guardar,
      boton("← Volver a los pasos", "gris", () => {
        repaso.i = Math.max(0, repaso.pasos.length - 1);
        pintarRepaso();
      }),
    ),
  );
  titulo.focus();
}

$("r-ensenar").onclick = abrirEnsenar;

/* ==========================================================================
   Ajustes: correo
   ========================================================================== */

async function pintarCorreo() {
  const c = await window.puente.leerCorreo();
  $("co-err").textContent = "";
  $("co-ok").textContent = c ? `Cuenta configurada: ${c.email}` : "";
  $("co-borrar").hidden = !c;
  $("co-prov").value = c?.proveedor ?? "gmail";
  $("co-email").value = c?.email ?? "";
  $("co-clave").value = "";
  $("co-clave").placeholder = c?.conClave ? "Guardada (escribe otra para cambiarla)" : "Pégala aquí";
  $("co-imap").value = c?.imap ?? "";
  $("co-imap-p").value = c?.imapPuerto ?? "";
  $("co-smtp").value = c?.smtp ?? "";
  $("co-smtp-p").value = c?.smtpPuerto ?? "";
  $("co-servidores").hidden = $("co-prov").value !== "otro";
}

$("co-prov").onchange = () => ($("co-servidores").hidden = $("co-prov").value !== "otro");

$("co-guardar").onclick = async () => {
  $("co-err").textContent = "";
  $("co-ok").textContent = "Probando la conexión…";
  const g = await window.puente.guardarCorreo({
    proveedor: $("co-prov").value,
    email: $("co-email").value,
    clave: $("co-clave").value,
    imap: $("co-imap").value,
    imapPuerto: $("co-imap-p").value,
    smtp: $("co-smtp").value,
    smtpPuerto: $("co-smtp-p").value,
  });
  if (!g.ok) {
    $("co-ok").textContent = "";
    $("co-err").textContent = g.error;
    return;
  }
  const p = await window.puente.probarCorreo();
  $("co-clave").value = "";
  $("co-borrar").hidden = false;
  if (p.ok) $("co-ok").textContent = `✓ Conectado: ${g.correo.email} puede leer y enviar correo.`;
  else {
    $("co-ok").textContent = "";
    $("co-err").textContent = `Guardé la cuenta, pero no conecta: ${p.error}`;
  }
};

$("co-borrar").onclick = async () => {
  if (!confirm("¿Quitar la cuenta de correo de este equipo?")) return;
  await window.puente.borrarCorreo();
  pintarCorreo();
};

/* ==========================================================================
   Arranque
   ========================================================================== */

function aplicarConfig(cfg) {
  const antes = config.activo;
  config = { ...config, ...cfg, agentes: cfg?.agentes ?? [] };
  pintarAgente();
  if (ajustes.classList.contains("visible")) pintarListaAgentes();
  if (config.activo && config.activo !== antes) probarConexion();
}

window.puente.alCambiarConfig(aplicarConfig);
window.puente.alEnfocarEntrada(() => entrada.focus());

(async () => {
  pintarVoz();
  aplicarConfig(await window.puente.leerConfig());
  if (!agenteActivo()) abrirAjustes(true);
})();
