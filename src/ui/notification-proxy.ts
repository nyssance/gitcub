import { ipcRenderer } from "../lib/platform-ipc"
export const getNotificationsPermission = () => ipcRenderer.invoke("get-notifications-permission")
export const showNotification = (
  title: string,
  body: string,
  userInfo?: import("../models/desktop-alive-event").DesktopAliveEvent
) => ipcRenderer.invoke("show-notification", title, body, userInfo)
export const focusWindow = () => ipcRenderer.send("focus-window")
