const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("admin", {
    request: (connection, request) => ipcRenderer.invoke("request", connection, request),
});
