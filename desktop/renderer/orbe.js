/**
 * El orbe del escritorio: mirada, parpadeo y estado.
 *
 * Un detalle que no es obvio: la ventana del orbe mide 130×130 pero el orbe
 * ocupa 84. Ese margen sobrante es a propósito — es donde caben las manos, la
 * nubecita de pensar y el crecimiento al pasar el ratón, sin que Electron los
 * recorte contra el borde de la ventana.
 */

const orbe = document.getElementById("orbe");
const zona = document.getElementById("zona");
const cara = document.getElementById("cara");
const aviso = document.getElementById("aviso");

/* ---------- color del agente ---------- */

function aplicarColor(hex) {
  const n = parseInt(hex.replace("#", ""), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  const mezcla = (p) =>
    `rgb(${Math.round(r + (255 - r) * p)}, ${Math.round(g + (255 - g) * p)}, ${Math.round(b + (255 - b) * p)})`;
  const oscurecer = (p) =>
    `rgb(${Math.round(r * p)}, ${Math.round(g * p)}, ${Math.round(b * p)})`;

  document.documentElement.style.setProperty("--claro", mezcla(0.55));
  document.documentElement.style.setProperty("--medio", hex);
  document.documentElement.style.setProperty("--oscuro", oscurecer(0.6));
}

/**
 * Transparencia en reposo, elegida por el usuario.
 *
 * Se aplica como estilo en línea desde JavaScript y NO desde el CSS: la
 * opacidad depende de tres cosas a la vez (el ajuste, si el ratón está cerca,
 * y si hay algo sin leer), y resolverlo con reglas encadenadas resultó
 * frágil — la regla de reposo acababa perdiendo contra otra sin que fuera
 * evidente cuál. Con una sola función que decide el valor, no hay cascada que
 * adivinar.
 */
let opacidadReposo = 1;

function refrescarOpacidad() {
  const cerca = zona.matches(":hover");
  const reclamando = orbe.classList.contains("reclama");
  orbe.style.opacity = String(cerca || reclamando ? 1 : opacidadReposo);
}

/**
 * El rostro del agente en la burbuja. Ya no hay orbe: si el agente no tiene
 * foto, o la foto no carga (sin red, gateway caído, URL vieja), se muestra el
 * logo de Bi-Agents en vez de un círculo vacío. La foto se precarga antes de
 * ponerla, para saber si de verdad existe.
 */
const LOGO = "../assets/logo.png";
let fotoPedida = null;

function aplicarFoto(url) {
  const foto = typeof url === "string" && /^https?:\/\//i.test(url) ? url : "";
  fotoPedida = foto;
  orbe.classList.add("con-foto");

  const usarLogo = () => {
    if (fotoPedida !== foto) return; // llegó otra foto mientras tanto
    orbe.classList.add("con-logo");
    orbe.style.setProperty("--foto", `url("${LOGO}")`);
  };
  if (!foto) return usarLogo();

  const img = new Image();
  img.onload = () => {
    if (fotoPedida !== foto) return;
    orbe.classList.remove("con-logo");
    orbe.style.setProperty("--foto", `url("${foto.replace(/"/g, "%22")}")`);
  };
  img.onerror = usarLogo;
  img.src = foto;
}

// Desde el primer instante se ve el logo, nunca un círculo vacío.
aplicarFoto("");

/** Tamaño y transparencia, ajustables desde la configuración. */
function aplicarAspecto(c) {
  if (c?.color) aplicarColor(c.color);
  if (c && "foto" in c) aplicarFoto(c.foto);
  if (c?.tamano) {
    document.documentElement.style.setProperty("--tam", `${c.tamano}px`);
  }
  if (typeof c?.opacidad === "number") {
    opacidadReposo = c.opacidad;
    refrescarOpacidad();
  }
}

aplicarColor("#6d5efc");
window.puente?.leerConfig().then(aplicarAspecto);
window.puente?.alCambiarConfig(aplicarAspecto);

/* ---------- la mirada sigue al puntero ---------- */

/**
 * El puntero solo se puede leer cuando está DENTRO de la ventana, que es
 * diminuta. Así que se usa la posición dentro de ella para deducir hacia
 * dónde está el ratón y se exagera el movimiento: si no, el gesto sería tan
 * pequeño que no se notaría.
 */
document.addEventListener("mousemove", (e) => {
  const cx = window.innerWidth / 2;
  const cy = window.innerHeight / 2;
  const dx = Math.max(-1, Math.min(1, (e.clientX - cx) / cx));
  const dy = Math.max(-1, Math.min(1, (e.clientY - cy) / cy));
  cara.style.transform = `translate(${dx * 4}px, ${dy * 3}px)`;
});

// Al salir el ratón, la mirada vuelve al frente.
document.addEventListener("mouseleave", () => {
  cara.style.transform = "translate(0, 0)";
  refrescarOpacidad();
});

zona.addEventListener("mouseenter", refrescarOpacidad);
zona.addEventListener("mouseleave", refrescarOpacidad);

/* ---------- parpadeo ---------- */

/**
 * A intervalos irregulares, no cada N segundos exactos: un parpadeo con
 * metrónomo se nota mecánico enseguida.
 */
function programarParpadeo() {
  const espera = 2600 + Math.random() * 4200;
  setTimeout(() => {
    orbe.classList.add("parpadea");
    setTimeout(() => orbe.classList.remove("parpadea"), 130);
    // A veces parpadea dos veces seguidas, como la gente.
    if (Math.random() < 0.25) {
      setTimeout(() => {
        orbe.classList.add("parpadea");
        setTimeout(() => orbe.classList.remove("parpadea"), 130);
      }, 260);
    }
    programarParpadeo();
  }, espera);
}
programarParpadeo();

/* ---------- estado que manda el chat ---------- */

window.puente?.alCambiarEstado((estado) => {
  orbe.classList.remove("pensando", "hablando");
  if (estado?.modo === "pensando" || estado?.modo === "trabajando") orbe.classList.add("pensando");
  if (estado?.modo === "hablando") orbe.classList.add("hablando");

  const n = Number(estado?.sinLeer ?? 0);
  aviso.textContent = String(n);
  aviso.classList.toggle("visible", n > 0);
  orbe.classList.toggle("reclama", n > 0);
  refrescarOpacidad();
});

/* ---------- abrir el chat ---------- */

/**
 * Clic para abrir, arrastre para mover — con el mismo botón.
 *
 * El arrastre se hace a mano en vez de con `-webkit-app-region: drag` porque
 * esa propiedad se traga los eventos del ratón: con ella se puede mover la
 * ventana, pero deja de haber clic que detectar.
 *
 * La distinción es por distancia, no por tiempo: mantener pulsado sin mover
 * sigue siendo un clic, y un arrastre rápido sigue siendo un arrastre.
 */
const UMBRAL = 5; // píxeles a partir de los cuales ya es un arrastre

let pulsando = null;

orbe.addEventListener("mousedown", (e) => {
  if (e.button !== 0) return;
  // Coordenadas DENTRO de la ventana, no de la pantalla. `screenX` parecía lo
  // natural, pero no llega en eventos sintéticos y encima se vuelve confuso
  // en cuanto la ventana empieza a moverse bajo el cursor.
  pulsando = { x: e.clientX, y: e.clientY, movido: false };
  e.preventDefault();
});

document.addEventListener("mousemove", (e) => {
  if (!pulsando) return;
  const dx = e.clientX - pulsando.x;
  const dy = e.clientY - pulsando.y;

  if (!pulsando.movido && Math.hypot(dx, dy) < UMBRAL) return;

  pulsando.movido = true;
  window.puente?.moverOrbe(dx, dy);

  // La referencia NO se actualiza, y es lo que hace que esto funcione: al
  // mover la ventana, el cursor vuelve a quedar donde estaba respecto a ella,
  // así que el siguiente evento ya trae la diferencia correcta. Si se
  // reajustara, los desplazamientos se sumarían dos veces y el orbe saldría
  // disparado.
});

document.addEventListener("mouseup", () => {
  if (!pulsando) return;
  const eraArrastre = pulsando.movido;
  pulsando = null;
  if (eraArrastre) window.puente?.orbeSoltado();
  else window.puente?.clicOrbe();
});
