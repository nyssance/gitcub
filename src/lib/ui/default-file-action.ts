import { platform } from "@tauri-apps/plugin-os"

// Desktop MIT port: app/src/ui/lib/default-file-action.ts
const RestrictedWindowsFileExtensions = [".cmd", ".exe", ".bat", ".sh", ".lnk"]

/** Node `path.extname`: a dotfile such as `.gitignore` has no extension. */
function extname(path: string): string {
  const name = path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1)
  const dot = name.lastIndexOf(".")
  return dot <= 0 ? "" : name.slice(dot)
}

/**
 * Chooses the default action for a repository file.
 *
 * Reveal known executable file types on Windows and Terminal profiles on
 * macOS instead of asking the shell to open them. Other file associations are
 * still controlled by the OS.
 */
export function getDefaultFileAction(path: string, os: string = platform()): "open" | "reveal" {
  return (os === "windows" && RestrictedWindowsFileExtensions.includes(extname(path).toLowerCase())) ||
    (os === "macos" && path.toLowerCase().endsWith(".terminal"))
    ? "reveal"
    : "open"
}
