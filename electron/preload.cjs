"use strict";
const { contextBridge, ipcRenderer } = require("electron");

const EVENTS = [
  "status", "history", "message", "typing", "join", "leave",
  "online", "theme", "focus", "shown",
];

contextBridge.exposeInMainWorld("dusky", {
  init: () => ipcRenderer.invoke("dc:init"),
  setProfile: (username) => ipcRenderer.invoke("dc:setProfile", username),
  send: (text) => ipcRenderer.invoke("dc:send", text),
  sync: () => ipcRenderer.invoke("dc:sync"),
  typing: () => ipcRenderer.send("dc:typing"),
  hide: () => ipcRenderer.send("dc:hide"),
  on: (event, cb) => {
    if (!EVENTS.includes(event)) throw new Error(`unknown event ${event}`);
    const h = (_e, payload) => cb(payload);
    ipcRenderer.on(`dc:${event}`, h);
    return () => ipcRenderer.removeListener(`dc:${event}`, h);
  },
});
