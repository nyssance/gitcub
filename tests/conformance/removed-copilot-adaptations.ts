/** Explicit scope change: Copilot was removed at the user's request on 2026-10-21.
 * Snapshots stay unchanged. Shared suites retain all non-Copilot assertions. */
export function withoutRemovedCopilot(file: string, source: string): string {
  if (file === "desktop/repository-state-cache-test.ts") {
    const firstCommonImport = source.indexOf("import { describe, it } from 'node:test'")
    const assistedSuite = source.indexOf("describe('repository state transfer during assisted runs'")
    if (firstCommonImport === -1 || assistedSuite === -1)
      throw new Error("Review upstream repository-state-cache test boundaries")
    return source.slice(firstCommonImport, assistedSuite)
  }
  if (file === "desktop/oauth-authentication-test.ts") {
    // Token exchange + profile + emails + flags; the Copilot GraphQL call was removed.
    return source
      .replaceAll("harness.fetchMock.mock.callCount(), 5", "harness.fetchMock.mock.callCount(), 4")
      .replace(/ {2}it\('requests Copilot license information[\s\S]*?(?= {2}for \(const shortLived of)/, "")
  }
  if (file === "desktop/refresh-token-consumers-test.ts") {
    return source
      .replace(/^import \{ createCopilotTokenProvider \}[^\n]*\n/m, "")
      .replace(/describe\('Refreshing Copilot session credentials',[\s\S]*$/, "")
  }
  if (file === "desktop/main-process/menu-test.ts") {
    return source
      .replace(/^import \{ enableCopilotAppHandoff \}[^\n]*\n/m, "")
      .replace(/ {4}it\('(?:gates|offers) Copilot handoff[\s\S]*?(?= {4}\/\/ The boolean parameters)/, "")
      .replace(
        / {6}const copilot = repository\.submenu\.find\([\s\S]*?(?= {6}assert\.ok\(\n {8}repository\.submenu\.some)/,
        ""
      )
  }
  if (file === "desktop/account-token-lifecycle-test.ts") {
    // Profile refresh no longer requests Copilot capabilities; preserve every session assertion.
    return source.replace(/^.*t\.mock\.method\(API\.prototype, 'fetchUserCopilotInfo'[^\n]*\n/m, "")
  }
  if (file === "desktop/api-test.ts") {
    return source.replace(
      / {2}describe\('getDiffChangesCommitMessage',[\s\S]*?(?= {2}describe\('fetchProtectedBranches')/,
      ""
    )
  }
  if (file === "desktop/repo-rules-test.ts") {
    return source
      .replace(/^import \{ getEnforcedRuleDescriptions \}[^\n]*\n/m, "")
      .replace(/describe\('getEnforcedRuleDescriptions',[\s\S]*$/, "")
  }
  if (file.startsWith("desktop/stores/app-store-")) {
    source = source
      .replace(/ {4}const \{ CopilotStore \} = await import\([\s\S]*?\n {4}\)\n/, "")
      .replace(/,\s*new CopilotStore\([^\n]*\)/, "")
      .replaceAll(/^.*appStore\['updateCopilot[^\n]*\n/gm, "")
    if (file === "desktop/stores/app-store-indicators-test.ts") {
      source = source.replace(
        / {2}it\('keeps the changes view and repository indicator in sync when switching to Changes'[\s\S]*?(?= {2}it\()/,
        ""
      )
    }
    return source
  }
  if (file === "desktop/stats-store-test.ts") {
    return source.replace(
      / {2}it\('tracks GitHub Copilot app handoffs'[\s\S]*?(?= {2}it\('persists token refresh counters)/,
      ""
    )
  }
  if (file === "desktop/clone-test.ts") {
    // Assisted commit (Copilot) owns the repository-operation leases; the local source mapping, source
    // coordination and destination admission cases only exist to serve it. Transport policy and plain clones stay.
    return source
      .replace(/^import \{ createAssistedCommitRunHarness \}[^\n]*\n/m, "")
      .replace("import { clone, getLocalCloneSourcePath }", "import { clone }")
      .replaceAll(/^import \{\n(?: {2}[^\n]*\n)+\} from '[^']*(?:repository-operation|assisted-commit)'\n/gm, "")
      .replace(/ {2}describe\('local source path mapping',[\s\S]*?(?= {2}describe\('transport policy')/, "")
      .replace(/^import \* as GitPerf[^\n]*\n/m, "")
      .replace(
        / {2}it\('skips assisted-commit source probes during local clones[\s\S]*?(?= {2}it\('allows an independent clone)/,
        ""
      )
      .replace(
        / {2}it\('allows an independent clone while the application execution directory is protected',[\s\S]*?(?= {2}it\('clones with a specific branch')/,
        ""
      )
      .replace(/describe\('clone destination admission during assisted runs',[\s\S]*$/, "")
  }
  if (file === "desktop/ui/clone-repository-test.ts") {
    // The protected destination flow belongs to the removed assisted-commit feature.
    return source
      .replace(/^import \{ protectAssistedCommitResources \}[^\n]*\n/m, "")
      .replace(/\n {2}it\('blocks protected clone destinations[\s\S]*?\n {2}\}\)\n/, "\n")
  }
  if (file === "desktop/repository-account-test.ts") {
    // Copilot account selection (getAccountForCopilot / getAccountForCopilotAssistedCommits) was removed.
    const start = source.indexOf("describe('Copilot account resolution'")
    const end = source.indexOf("describe('Repository account persistence'")
    if (start === -1 || end === -1 || end < start)
      throw new Error("repository-account-test: Copilot account resolution block not found")
    return (source.slice(0, start) + source.slice(end)).replace(
      "  getAccountForCopilot,\n  getAccountForCopilotAssistedCommits,\n",
      ""
    )
  }
  if (file === "desktop/trampoline-credential-helper-test.ts") {
    // The schema-switch case drives the whole app store through the assisted-commit run harness.
    const start = source.indexOf(
      "  it('persists only the chosen account after repairing a development-branch schema switch'"
    )
    const end = source.indexOf("  it('uses the repository login, not the first account or URL username'")
    if (start === -1 || end === -1 || end < start)
      throw new Error("trampoline-credential-helper-test: assisted-commit harness case not found")
    return source.slice(0, start) + source.slice(end)
  }
  if (file === "desktop/usage-data-test.ts") {
    // The checked-in example still lists Desktop's Copilot measures and dimension, including the Manual/Copilot
    // commit-mode counters; compare the rest byte for byte.
    return source.replace(
      "const checkedInExample = await readFile(examplePath, 'utf8')",
      String.raw`const checkedInExample = (await readFile(examplePath, 'utf8')).replace(/^ *"(?:copilot\w*|openInCopilotAppCount|initiateResolveConflictsWithCopilotCount|generateCommitMessage\w*|commitMode\w*|manualCommitWorkflowCount)": [^\n]*\n/gm, '')`
    )
  }
  return source
}
