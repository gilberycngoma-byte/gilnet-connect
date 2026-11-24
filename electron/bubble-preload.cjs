const { contextBridge, ipcRenderer } = require("electron");
let lastActivityAt = 0;
const notifyActivity = () => {
  const now = Date.now();
  if (now - lastActivityAt < 1000) return;
  lastActivityAt = now;
  ipcRenderer.send("gilnet-bubble-activity");
};

for (const event of ["pointerdown", "keydown", "touchstart", "wheel"]) {
  window.addEventListener(event, notifyActivity, { capture: true, passive: true });
}

contextBridge.exposeInMainWorld("gilnetBubbles", {
  navigate: (route) => ipcRenderer.send("gilnet-bubble-navigate", route),
  onState: (callback) => {
    const listener = (_event, state) => callback(state);
    ipcRenderer.on("gilnet-bubble-state", listener);
    return () => ipcRenderer.removeListener("gilnet-bubble-state", listener);
  },
  onDim: (callback) => {
    const listener = (_event, dimmed) => callback(dimmed);
    ipcRenderer.on("gilnet-bubble-dim", listener);
    return () => ipcRenderer.removeListener("gilnet-bubble-dim", listener);
  },
});
