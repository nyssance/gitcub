// Captures the OS browser-launch boundary; never reports an actual browser opened.
export const openedUrls: string[] = []
export function openUrl(url: string): Promise<void> {
  openedUrls.push(url)
  return Promise.resolve()
}
export function openPath(_path: string): Promise<void> {
  return Promise.reject(new Error("Opening OS files is not available in the headless test runner"))
}
export function revealItemsInDir(_paths: string | string[]): Promise<void> {
  return Promise.reject(new Error("Revealing OS files is not available in the headless test runner"))
}
