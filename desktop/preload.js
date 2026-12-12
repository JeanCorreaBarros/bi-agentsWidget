/**
 * Puente entre el proceso principal y las ventanas.
 *
 * Las ventanas NO tienen acceso a Node (`contextIsolation: true`,
 * `nodeIntegration: false`). Solo pueden llamar a lo que se expone aquí. Es
 * lo que evita que un fallo en el HTML se convierta en acceso al disco del
 * usuario.
 *
 * Fíjate en que no se expone nada genérico tipo "ejecuta esto": cada función
 * hace una cosa concreta y el proceso principal valida lo que recibe.
 */

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("puente", {
  // --- configuración ---
  leerConfig: () => ipcRenderer.invoke("config:leer"),
  guardarConfig: (datos) => ipcRenderer.invoke("config:guardar", datos),

  // --- agentes vinculados (varios) ---
  agregarAgente: (datos) => ipcRenderer.invoke("agentes:agregar", datos),
  actualizarAgente: (id, datos) => ipcRenderer.invoke("agentes:actualizar", id, datos),
  activarAgente: (id) => ipcRenderer.invoke("agentes:activar", id),
  quitarAgente: (id) => ipcRenderer.invoke("agentes:quitar", id),

  // --- acciones en el equipo ---
  /** Crea (si hace falta) y abre la carpeta de trabajo del agente. */
  abrirCarpeta: () => ipcRenderer.invoke("carpeta:abrir"),

  // --- el agente trabajando en el equipo ---
  herramientas: () => ipcRenderer.invoke("herramientas:catalogo"),
  describirHerramienta: (nombre, args) => ipcRenderer.invoke("herramientas:describir", nombre, args),
  ejecutarHerramienta: (nombre, args) => ipcRenderer.invoke("herramientas:ejecutar", nombre, args),
  leerCorreo: () => ipcRenderer.invoke("correo:leer"),
  guardarCorreo: (d) => ipcRenderer.invoke("correo:guardar", d),
  probarCorreo: () => ipcRenderer.invoke("correo:probar"),
  borrarCorreo: () => ipcRenderer.invoke("correo:borrar"),

  // --- modo aprendizaje ---
  empezarAprendizaje: (explicacion) => ipcRenderer.invoke("aprendizaje:iniciar", explicacion),
  alTerminarAprendizaje: (fn) => ipcRenderer.on("aprendizaje:grabado", (_e, d) => fn(d)),
  alCancelarAprendizaje: (fn) => ipcRenderer.on("aprendizaje:cancelado", () => fn()),
  verVideoAprendizaje: (ruta) => ipcRenderer.invoke("aprendizaje:ver-video", ruta),

  // --- ventanas ---
  clicOrbe: () => ipcRenderer.send("orbe:click"),
  moverOrbe: (dx, dy) => ipcRenderer.send("orbe:mover", { dx, dy }),
  orbeSoltado: () => ipcRenderer.send("orbe:soltado"),
  alEnfocarEntrada: (fn) => ipcRenderer.on("enfocar-entrada", () => fn()),
  cerrarChat: () => ipcRenderer.send("chat:cerrar"),
  salir: () => ipcRenderer.send("app:salir"),
  abrirEnNavegador: (url) => ipcRenderer.send("abrir-externo", url),

  // --- estado compartido entre las dos ventanas ---
  /** El chat avisa: "pensando", "hablando", "idle"… */
  informarEstado: (estado) => ipcRenderer.send("estado", estado),
  alCambiarEstado: (fn) =>
    ipcRenderer.on("estado", (_e, estado) => fn(estado)),
  alCambiarConfig: (fn) =>
    ipcRenderer.on("config-cambiada", (_e, cfg) => fn(cfg)),
  alAbrirAjustes: (fn) => ipcRenderer.on("abrir-ajustes", () => fn()),
});
