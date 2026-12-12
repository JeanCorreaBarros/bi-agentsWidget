/**
 * Barra de grabación del modo aprendizaje.
 *
 * Graba vídeo de la pantalla principal (MediaRecorder → webm) y, del mismo
 * vídeo, saca fotogramas JPEG: los que pide el proceso principal en cada clic
 * (con un círculo rojo donde se hizo clic) y uno cada pocos segundos.
 */

const $ = (id) => document.getElementById(id);
const video = $("video");
const lienzo = $("lienzo");
const ctx = lienzo.getContext("2d");
const ANCHO_FOTOGRAMA = 1024;
const CADA_MS = 5000;

let grabador = null;
const trozos = [];
let inicio = Date.now();
let pausado = false;
let ultimoLibre = 0;
let firmaAnterior = "";

function fotograma(punto) {
  if (!video.videoWidth || /^0+$/.test(firma())) return null;
  const k = ANCHO_FOTOGRAMA / video.videoWidth;
  lienzo.width = ANCHO_FOTOGRAMA;
  lienzo.height = Math.round(video.videoHeight * k);
  ctx.drawImage(video, 0, 0, lienzo.width, lienzo.height);
  if (punto) {
    // Las coordenadas llegan en píxeles físicos de la pantalla grabada.
    const x = (punto.x / punto.ancho) * lienzo.width;
    const y = (punto.y / punto.alto) * lienzo.height;
    ctx.lineWidth = 4;
    ctx.strokeStyle = "rgba(239, 68, 68, 0.95)";
    ctx.beginPath();
    ctx.arc(x, y, 18, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = "rgba(239, 68, 68, 0.25)";
    ctx.fill();
  }
  return lienzo.toDataURL("image/jpeg", 0.6);
}

/** Huella barata de la imagen: si la pantalla no cambió, no se manda otro fotograma igual. */
function firma() {
  const c = document.createElement("canvas");
  c.width = 16;
  c.height = 9;
  const x = c.getContext("2d");
  x.drawImage(video, 0, 0, 16, 9);
  const d = x.getImageData(0, 0, 16, 9).data;
  let s = "";
  for (let i = 0; i < d.length; i += 4) s += ((d[i] + d[i + 1] + d[i + 2]) >> 5).toString(32);
  return s;
}

async function empezar() {
  try {
    const flujo = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 10 }, audio: false });
    video.srcObject = flujo;
    await video.play();
    const tipo = MediaRecorder.isTypeSupported("video/webm;codecs=vp9") ? "video/webm;codecs=vp9" : "video/webm";
    grabador = new MediaRecorder(flujo, { mimeType: tipo, videoBitsPerSecond: 1_500_000 });
    grabador.ondataavailable = (e) => e.data.size && trozos.push(e.data);
    grabador.start(1000);
    inicio = Date.now();
    pintar({ pasos: 0, fotogramas: 0 });
  } catch (err) {
    $("detalle").textContent = "No se pudo grabar la pantalla: se guardan solo clics y ventanas.";
  }
}

window.grabadora.alPedirFotograma(({ id, punto }) => {
  const img = fotograma(punto);
  if (img) window.grabadora.fotogramaListo(id, img);
});

setInterval(() => {
  if (pausado || !video.videoWidth || Date.now() - ultimoLibre < CADA_MS) return;
  const f = firma();
  // Igual que el anterior, o negro (el vídeo aún arrancando): no se manda.
  if (f === firmaAnterior || /^0+$/.test(f)) return;
  firmaAnterior = f;
  ultimoLibre = Date.now();
  const img = fotograma(null);
  if (img) window.grabadora.fotogramaLibre(img);
}, 1000);

function mmss(ms) {
  const s = Math.floor(ms / 1000);
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

let ultimoEstado = { pasos: 0, fotogramas: 0 };
function pintar(d) {
  ultimoEstado = { ...ultimoEstado, ...d };
  $("barra").classList.toggle("pausado", pausado);
  $("titulo").textContent = pausado ? "En pausa" : "Grabando lo que me enseñas";
  $("detalle").textContent = `${mmss(Date.now() - inicio)} · ${ultimoEstado.pasos} acciones · ${ultimoEstado.fotogramas} fotogramas`;
}
setInterval(() => pintar({}), 1000);

window.grabadora.alEstado((d) => {
  pausado = d.pausado;
  if (grabador) {
    if (pausado && grabador.state === "recording") grabador.pause();
    if (!pausado && grabador.state === "paused") grabador.resume();
  }
  pintar(d);
});

$("pausa").onclick = () => window.grabadora.pausa();
$("cancelar").onclick = () => {
  if (grabador && grabador.state !== "inactive") grabador.stop();
  window.grabadora.cancelar();
};
$("fin").onclick = async () => {
  $("fin").disabled = true;
  $("detalle").textContent = "Guardando el vídeo…";
  let buffer = null;
  if (grabador && grabador.state !== "inactive") {
    await new Promise((r) => {
      grabador.onstop = r;
      grabador.stop();
    });
    buffer = await new Blob(trozos, { type: "video/webm" }).arrayBuffer();
  }
  video.srcObject?.getTracks().forEach((t) => t.stop());
  await window.grabadora.terminar(buffer);
};

function abrirNota(abrir) {
  $("barra").classList.toggle("escribiendo", abrir);
  if (abrir) setTimeout(() => $("nota-texto").focus(), 30);
}
function guardarNota() {
  const t = $("nota-texto").value.trim();
  if (t) window.grabadora.nota(t);
  $("nota-texto").value = "";
  abrirNota(false);
}
$("nota").onclick = () => abrirNota(true);
$("nota-ok").onclick = guardarNota;
$("nota-texto").addEventListener("keydown", (e) => {
  if (e.key === "Enter") guardarNota();
  if (e.key === "Escape") abrirNota(false);
});

empezar();
