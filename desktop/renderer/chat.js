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
  for (const m of h) pintar(m.content, m.role === "user" ? "yo" : "agente");
}

function marcarEstado(modo) {
  window.puente.informarEstado({ modo });
  if (modo === "pensando") ponerEstado("Pensando…", "ocupado");
  else if (modo === "hablando") ponerEstado("Escribiendo…", "ocupado");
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

  // Burbuja con puntitos hasta que llegue la primera palabra.
  const burbuja = pintar("", "agente");
  burbuja.classList.add("escribiendo");
  burbuja.innerHTML = "<span></span><span></span><span></span>";

  let acumulado = "";
  const escribir = (t) => {
    burbuja.classList.remove("escribiendo");
    burbuja.textContent = t;
  };

  try {
    const r = await fetch(`${a.url}/v1/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${a.clave}`,
      },
      body: JSON.stringify({
        messages: h,
        stream: true,
        // Identifica a este equipo ante el gateway, para que guarde el
        // historial de ESTE usuario y no lo mezcle con el de otros.
        user: "escritorio",
      }),
    });

    if (!r.ok) {
      const d = await r.json().catch(() => null);
      escribir(
        d?.error?.message ??
          (r.status === 401
            ? "La clave no es válida. Vuelve a vincular el agente en Ajustes."
            : `No se pudo conectar (error ${r.status}).`),
      );
      return;
    }

    // Lectura del stream con el formato de eventos de OpenAI.
    const lector = r.body.getReader();
    const dec = new TextDecoder();
    let resto = "";

    for (;;) {
      const { done, value } = await lector.read();
      if (done) break;
      resto += dec.decode(value, { stream: true });

      // Los eventos van separados por línea en blanco.
      const partes = resto.split("\n\n");
      resto = partes.pop() ?? "";

      for (const parte of partes) {
        const linea = parte.split("\n").find((l) => l.startsWith("data: "));
        if (!linea) continue;
        const datos = linea.slice(6).trim();
        if (datos === "[DONE]") continue;
        try {
          const delta = JSON.parse(datos)?.choices?.[0]?.delta?.content;
          if (delta) {
            acumulado += delta;
            escribir(acumulado);
            cajaMensajes.scrollTop = cajaMensajes.scrollHeight;
            marcarEstado("hablando");
          }
        } catch {
          /* trozo incompleto: llegará entero en la siguiente vuelta */
        }
      }
    }

    if (acumulado) {
      h.push({ role: "assistant", content: acumulado });
      hablar(acumulado);
    } else escribir("El agente no devolvió nada.");
  } catch (err) {
    escribir(`No se pudo conectar con el gateway. ${String(err.message ?? err)}`);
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
  $("c-charla").classList.toggle("activo", on);
  $("c-charla").setAttribute("aria-pressed", String(on));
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
$("c-charla").onclick = () => alternarCharla();
$("r-nueva").onclick = () => {
  if (ocupado) return;
  const a = agenteActivo();
  if (a) conversaciones.set(a.id, []);
  speechSynthesis?.cancel();
  pintarConversacion();
  entrada.focus();
};
$("r-copiar").onclick = async () => {
  const ultima = [...historial()].reverse().find((m) => m.role === "assistant");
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
$("c-colgar").onclick = cerrar;
$("btn-cerrar-sup").onclick = cerrar;
$("btn-vincular").onclick = () => abrirAjustes(true);

document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if (ajustes.classList.contains("visible")) cerrarAjustes();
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
