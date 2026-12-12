/**
 * Puente de la barra de grabación del modo aprendizaje. Solo puede mandar
 * fotogramas, notas, pausar, terminar y cancelar: nada más.
 */
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("grabadora", {
  alEstado: (fn) => ipcRenderer.on("aprendizaje:estado", (_e, d) => fn(d)),
  alPedirFotograma: (fn) => ipcRenderer.on("aprendizaje:fotograma", (_e, d) => fn(d)),
  fotogramaListo: (id, imagen) => ipcRenderer.send("aprendizaje:fotograma-listo", { id, imagen }),
  fotogramaLibre: (imagen) => ipcRenderer.send("aprendizaje:fotograma-libre", { imagen }),
  pausa: () => ipcRenderer.send("aprendizaje:pausa"),
  nota: (texto) => ipcRenderer.send("aprendizaje:nota", texto),
  terminar: (video) => ipcRenderer.invoke("aprendizaje:terminar", video),
  cancelar: () => ipcRenderer.send("aprendizaje:cancelar"),
});
