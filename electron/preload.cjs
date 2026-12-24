const { contextBridge, ipcRenderer } = require("electron");
let lastActivityAt = 0;
const notifyUserActivity = () => {
  const now = Date.now();
  if (now - lastActivityAt < 1000) return;
  lastActivityAt = now;
  ipcRenderer.send("gilnet-user-activity");
};
for (const event of ["pointerdown", "pointermove", "keydown", "touchstart", "wheel"]) {
  window.addEventListener(event, notifyUserActivity, { capture: true, passive: true });
}

contextBridge.exposeInMainWorld("gilnetElectron", {
  checkForUpdates: () => ipcRenderer.invoke("gilnet-check-for-updates"),
  update: () => ipcRenderer.invoke("gilnet-update"),
  setFloatingBubbles: (options) => ipcRenderer.invoke("gilnet-set-floating-bubbles", options),
  onFloatingBubbleNavigate: (callback) => {
    const listener = (_event, route) => callback(route);
    ipcRenderer.on("gilnet-bubble-navigate", listener);
    return () => ipcRenderer.removeListener("gilnet-bubble-navigate", listener);
  },
  ensurePropertyFolder: (propertyId, propertyName) =>
    ipcRenderer.invoke("gilnet-property-folder", propertyId, propertyName),
  savePropertyBackup: (propertyId, propertyName, backup) =>
    ipcRenderer.invoke("gilnet-property-backup", propertyId, propertyName, backup),
  openPropertyFolder: (propertyId) => ipcRenderer.invoke("gilnet-open-property-folder", propertyId),
  onBeforeClose: (callback) => {
    const listener = (_event, requestId, syncBeforeExit) => callback(requestId, syncBeforeExit);
    ipcRenderer.on("gilnet-before-close", listener);
    ipcRenderer.send("gilnet-register-before-close");
    return () => {
      ipcRenderer.removeListener("gilnet-before-close", listener);
      ipcRenderer.send("gilnet-unregister-before-close");
    };
  },
  onCloseApproved: (callback) => {
    const listener = () => {
      callback();
      ipcRenderer.send("gilnet-close-approved-ack");
    };
    ipcRenderer.on("gilnet-close-approved", listener);
    return () => ipcRenderer.removeListener("gilnet-close-approved", listener);
  },
  completeCloseBackup: (requestId, result) =>
    ipcRenderer.send("gilnet-backup-complete", requestId, result),
  driveStatus: () => ipcRenderer.invoke("gilnet-drive-status"),
  connectDrive: (clientId) => ipcRenderer.invoke("gilnet-drive-connect", clientId),
  disconnectDrive: () => ipcRenderer.invoke("gilnet-drive-disconnect"),
  backupDrive: (clientId, backup) => ipcRenderer.invoke("gilnet-drive-backup", clientId, backup),
  restoreDrive: (clientId, propertyCode) =>
    ipcRenderer.invoke("gilnet-drive-restore", clientId, propertyCode),
  saveSupabaseServiceRoleKey: (key) =>
    ipcRenderer.invoke("gilnet-save-supabase-service-role-key", key),
  openOAuthUrl: (url) => ipcRenderer.invoke("gilnet-auth-open-url", url),
  onAuthCallback: async (callback) => {
    const listener = (_event, url) => callback(url);
    ipcRenderer.on("gilnet-auth-callback", listener);
    try {
      const pendingUrl = await ipcRenderer.invoke("gilnet-auth-register-listener");
      if (pendingUrl) callback(pendingUrl);
    } catch (error) {
      ipcRenderer.removeListener("gilnet-auth-callback", listener);
      throw error;
    }
    return () => {
      ipcRenderer.removeListener("gilnet-auth-callback", listener);
      ipcRenderer.send("gilnet-auth-unregister-listener");
    };
  },
});
