/** Explicit scope change: base controls are standard shadcn/ui (Base UI) by the user's rule, so
 * Desktop assertions that require native elements cannot pass. Snapshots stay unchanged; the
 * affected tests are listed here and in tests/desktop/manifest.json as `partial`. */
export function withoutNativeDetails(file: string, source: string): string {
  if (file === "desktop/ui/tutorial-welcome-surfaces-test.ts") {
    // TutorialStepInstructions renders a shadcn Collapsible, not `<details>` with a `toggle` event.
    return source.replace(
      / {2}it\('renders tutorial step instructions with step state, skip content, and toggle callbacks'[\s\S]*?(?= {2}it\('focuses tutorial completion)/,
      ""
    )
  }
  if (file === "desktop/e2e/app-launch-test.ts") {
    // User decision 2026-11-03: updates follow ALwith Desktop (@alwith/module-desktop-shell) — first
    // check 30 s after launch, automatic download, a card at the foot of the repository rail and one
    // relaunch question. There is no About "Check for Updates", `.update-status` text or Desktop
    // installing-update quit guard, so the original Auto-update block cannot apply.
    const start = source.indexOf("test.describe('Auto-update'")
    if (start === -1) throw new Error("app-launch-test: Auto-update block not found")
    return source.slice(0, start)
  }
  if (file === "desktop/release-notes-test.ts") {
    // User decision 2026-11-03: updates follow ALwith Desktop; GitCub has no release-notes dialog or
    // thank-you banner, so nothing fetches Desktop's changelog. Parsing and summary cases stay.
    const start = source.indexOf("  describe('getChangeLog'")
    if (start === -1) throw new Error("release-notes-test: getChangeLog block not found")
    const kept = source
      .slice(0, start)
      .replace("  getChangeLog,\n  generateReleaseSummary,\n", "")
      .replace(/^import \{ getUserContributions \}[^\n]*\n/m, "")
    return `${kept}})\n`
  }
  if (file === "desktop/repositories-list-grouping-test.ts") {
    // User decision 2026-11-24: the repository list is never split into per-account groups. The rail
    // is tabbed by platform (GitHub / GitLab / other) and does not fold into groups, so the seven
    // account-qualifier cases cannot apply. The owner / Enterprise / Other cases stay.
    const start = source.indexOf("  it('splits an owner by retained account assignments")
    const end = source.indexOf("  it('groups repositories by owners/Enterprise/Other'")
    if (start === -1 || end === -1 || end < start)
      throw new Error("repositories-list-grouping-test: account grouping block not found")
    return source.slice(0, start) + source.slice(end)
  }
  if (file === "desktop/notifications-account-test.ts") {
    // NotificationsDebugStore feeds Desktop's developer-only TestNotifications dialog, which GitCub does
    // not have. The harness builds one for every case, so it is dropped together with the three cases
    // that query it; the NotificationsStore account cases run unchanged.
    const debugImport = /\n {2}const \{ NotificationsDebugStore \} = await import\(\n[^\n]*\n {2}\)/
    const debugStore = /\n {2}const debug = new NotificationsDebugStore\([\s\S]*?\n {2}\)/
    const second = source.indexOf("  it('does not use an account with the same login on a different endpoint'")
    const third = source.indexOf("  it('enriches comments and reviews with the selected local identity")
    const isolation = source.indexOf("describe('NotificationsDebugStore account isolation'")
    if (!debugImport.test(source) || !debugStore.test(source) || second === -1 || third < second || isolation === -1)
      throw new Error("notifications-account-test: NotificationsDebugStore usage not found")
    return (source.slice(0, second) + source.slice(third, isolation))
      .replace(debugImport, "")
      .replace(debugStore, "")
      .replace("    store,\n    debug,\n", "    store,\n")
      .replace(
        "  mock.module('../../src/ui/dispatcher/index.ts', {\n    namedExports: { defaultErrorHandler: mock.fn() },\n  })\n",
        ""
      )
  }
  // These cases pick an item from a contextual menu by answering Electron's `ipcRenderer.invoke` with
  // the chosen index. GitCub pops up a native Tauri menu whose selection arrives through the item's
  // action, so there is no IPC result to stub. The menu items themselves and the other cases are unchanged.
  const electronMenuCases: Record<string, string[]> = {
    "desktop/ui/invalidated-token-test.ts": ["dismisses sign-in while leaving the account signed out"],
    "desktop/ui/preferences-accounts-test.ts": [
      "adds GitHub.com or GitHub Enterprise accounts from the Add account menu",
      "manages repositories and signs out from each account menu"
    ]
  }
  if (file in electronMenuCases) {
    for (const title of electronMenuCases[file]!) {
      const start = source.indexOf(`  it('${title}'`)
      if (start === -1) throw new Error(`${file}: case not found: ${title}`)
      const rest = source.slice(start + 1)
      const next = rest.search(/\n {2}(?:it\(|for \()|\n\}\)/)
      if (next === -1) throw new Error(`${file}: end of case not found: ${title}`)
      source = source.slice(0, start) + source.slice(start + 1 + next + 1)
    }
    return source
  }
  if (file === "desktop/commit-status-store-test.ts") {
    // User decision: GitHub CI reads the Checks API only; the legacy Commit Status API is not wired in.
    // These four cases deliver their result through `fetchCombinedRefStatus` with no check runs, so no
    // status ever reaches the subscriber. The token, endpoint, rerun and Actions cases stay.
    for (const title of [
      "isolates subscriptions and cached statuses for accounts on the same endpoint",
      "clears cached status when the assigned account is removed",
      "keeps cached status when an account is updated without changing who is signed in",
      "ignores an in-flight result after the old assignment subscription is disposed"
    ]) {
      const start = source.indexOf(`  it('${title}'`)
      if (start === -1) throw new Error(`commit-status-store-test: case not found: ${title}`)
      const rest = source.slice(start + 1)
      const next = rest.search(/\n {2}(?:it\(|for \()|\n\}\)/)
      if (next === -1) throw new Error(`commit-status-store-test: end of case not found: ${title}`)
      source = source.slice(0, start) + source.slice(start + 1 + next + 1)
    }
    return source
  }
  return source
}
