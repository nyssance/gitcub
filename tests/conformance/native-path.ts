// Native path queries only; filesystem behavior remains in the Rust transport.
import { homedir } from "node:os"
import { join } from "node:path"
export const resourceDir = () => Promise.resolve(join(process.cwd(), "src-tauri/resources"))
export const homeDir = () => Promise.resolve(homedir())
export const documentDir = () => Promise.resolve(join(homedir(), "Documents"))
