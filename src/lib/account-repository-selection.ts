// Desktop MIT port: app/src/lib/account-repositories.ts (a48546f1d), on GitCub's own model:
// repositories are paths, their hosted remote comes from the accounts store, and an assignment is
// `{ host, login }` in `repositoryAccounts`. The selection rules are Desktop's.
import { accountRemoteFor } from "@/lib/account-host"
import type { Remote, RepositoryAccount } from "@/models/app-state"

export interface AccountIdentity {
  readonly host: string
  readonly login: string
}

/** A tracked repository on the account's instance. */
export interface AccountHostRepository {
  readonly path: string
  /** The folder name, as the repository list shows it. */
  readonly name: string
  /** `owner/name` on the instance. */
  readonly fullName: string
  readonly assigned: RepositoryAccount | null
}

/** A change to a repository's account assignment; `account` is null to clear it. */
export interface RepositoryAccountChange {
  readonly path: string
  readonly account: RepositoryAccount | null
}

const sameAccount = (x: AccountIdentity, y: AccountIdentity | null | undefined) =>
  x.host.toLowerCase() === y?.host.toLowerCase() && x.login.toLowerCase() === y.login.toLowerCase()

const folderName = (path: string) =>
  path
    .replace(/[/\\]+$/, "")
    .split(/[/\\]/)
    .pop() ?? path

/**
 * Get the tracked repositories whose remote is on the account's instance, sorted by name.
 * Repositories aren't filtered by whether the account can access them.
 */
export function getRepositoriesForAccountHost(
  repositories: ReadonlyArray<string>,
  remotes: Readonly<Record<string, Remote | null>>,
  knownHosts: ReadonlyArray<string>,
  assignments: Readonly<Record<string, RepositoryAccount>>,
  account: AccountIdentity
): ReadonlyArray<AccountHostRepository> {
  const host = account.host.toLowerCase()
  return repositories
    .flatMap((path) => {
      const raw = remotes[path]
      if (!raw) return []
      const remote = accountRemoteFor(raw, knownHosts)
      if (remote.host.toLowerCase() !== host) return []
      return [
        {
          path,
          name: folderName(path),
          fullName: `${remote.owner}/${remote.name}`,
          assigned: assignments[path] ?? null
        }
      ]
    })
    .toSorted(
      (x, y) => x.name.localeCompare(y.name, undefined, { sensitivity: "base" }) || x.path.localeCompare(y.path)
    )
}

/**
 * Get the repositories selected when managing an account's repositories:
 * those without an assignment and those already assigned to the account.
 */
export function getInitialAccountRepositorySelection(
  repositories: ReadonlyArray<AccountHostRepository>,
  account: AccountIdentity
): ReadonlySet<string> {
  return new Set(repositories.filter((r) => r.assigned === null || sameAccount(account, r.assigned)).map((r) => r.path))
}

/**
 * Get the assignment changes needed to assign the selected repositories to the account.
 *
 * Selected repositories not already assigned to the account are assigned to it. Unselected
 * repositories assigned to the account have their assignment cleared, and other unselected
 * repositories keep their assignment.
 */
export function getAccountRepositoryChanges(
  repositories: ReadonlyArray<AccountHostRepository>,
  account: RepositoryAccount,
  selected: ReadonlySet<string>
): ReadonlyArray<RepositoryAccountChange> {
  const changes = new Array<RepositoryAccountChange>()
  for (const repository of repositories) {
    const assigned = sameAccount(account, repository.assigned)
    if (selected.has(repository.path) && !assigned) {
      changes.push({ path: repository.path, account })
    } else if (!selected.has(repository.path) && assigned) {
      changes.push({ path: repository.path, account: null })
    }
  }
  return changes
}

export type RepositoryAssignment = "unassigned" | "this-account" | "other-account"

/** How a repository is currently assigned relative to the managed account. */
export function getRepositoryAssignment(
  repository: AccountHostRepository,
  account: AccountIdentity
): RepositoryAssignment {
  if (repository.assigned === null) return "unassigned"
  return sameAccount(account, repository.assigned) ? "this-account" : "other-account"
}

/** Whether the assigned account is one of the accounts signed in on the instance. */
export function isAssignedAccountSignedIn(
  repository: AccountHostRepository,
  signedIn: ReadonlyArray<AccountIdentity>
): boolean {
  return signedIn.some((account) => sameAccount(account, repository.assigned))
}

export function matchesAccountRepositoryFilter(repository: AccountHostRepository, filter: string): boolean {
  return [repository.name, repository.fullName, repository.path].some((value) => value.toLowerCase().includes(filter))
}

export interface RepositoryAccountMenuItem {
  readonly login: string
  readonly checked: boolean
  /** The assigned account is no longer signed in: listed so the association is visible, but not selectable. */
  readonly signedOut: boolean
}

/**
 * Desktop repository-list-item-context-menu.ts `buildAccountMenuItems`: the Account submenu used to
 * reassign a repository to another signed-in account on its instance.
 *
 * Returns null when there is nothing to choose between: the repository has no hosted remote, it is
 * assigned and its instance has only one retained account identity, or it is unassigned and no account
 * is signed in there. An assigned account that has been signed out is still listed, checked and disabled.
 */
export function buildRepositoryAccountMenu(
  host: string | null,
  assigned: AccountIdentity | null,
  signedIn: ReadonlyArray<string>
): ReadonlyArray<RepositoryAccountMenuItem> | null {
  if (host === null) return null
  const eligible = signedIn.map((login) => ({ host, login }))
  const signedOut = assigned !== null && !eligible.some((account) => sameAccount(account, assigned))
  const retainedCount = eligible.length + (signedOut ? 1 : 0)
  if (assigned === null ? eligible.length === 0 : retainedCount <= 1) return null
  return [
    ...(signedOut ? [{ login: assigned.login, checked: true, signedOut: true }] : []),
    ...eligible.map((account) => ({ login: account.login, checked: sameAccount(account, assigned), signedOut: false }))
  ]
}

/**
 * Desktop publish.tsx: the account a publish starts from. The repository's assigned account when it is
 * still signed in, otherwise the only signed-in account; with several accounts and no usable assignment
 * the user has to choose.
 */
export function getPreselectedPublishAccount<T extends AccountIdentity>(
  choices: ReadonlyArray<T>,
  assigned: AccountIdentity | null | undefined
): T | undefined {
  return choices.find((account) => sameAccount(account, assigned)) ?? (choices.length === 1 ? choices[0] : undefined)
}

/**
 * Desktop repository-account-dialog.tsx: the accounts a repository has to choose between before Git can
 * authenticate for it. A choice is needed only when the repository has a hosted remote, has no assigned
 * account, and more than one account is signed in on that instance; nothing is preselected.
 */
export function getRepositoryAccountChoices(
  host: string | null,
  assigned: AccountIdentity | null | undefined,
  signedIn: ReadonlyArray<string>
): ReadonlyArray<string> | null {
  if (host === null || assigned) return null
  const choices = signedIn.filter(
    (login, index) => signedIn.findIndex((other) => other.toLowerCase() === login.toLowerCase()) === index
  )
  return choices.length > 1 ? choices : null
}

/** The repositories assigned to an account, for the keep-or-clear question when it signs out. */
export function getRepositoriesAssignedTo(
  assignments: Readonly<Record<string, RepositoryAccount>>,
  account: AccountIdentity
): ReadonlyArray<string> {
  return Object.entries(assignments)
    .filter(([, assigned]) => sameAccount(account, assigned))
    .map(([path]) => path)
    .toSorted()
}

/**
 * Desktop repository-account-dialog.tsx, targeted sign-in: the repository is assigned to an account that
 * is no longer signed in. Git cannot authenticate for it until that account signs in again or the user
 * moves the repository to another account signed in on the same instance (offered only when there is one).
 */
export function getSignedOutAssignment(
  host: string | null,
  assigned: AccountIdentity | null | undefined,
  signedIn: ReadonlyArray<string>
): { readonly login: string; readonly others: ReadonlyArray<string> } | null {
  if (host === null || !assigned) return null
  if (assigned.host.toLowerCase() !== host.toLowerCase()) return null
  const login = assigned.login.toLowerCase()
  if (signedIn.some((name) => name.toLowerCase() === login)) return null
  const others = signedIn.filter(
    (name, index) => signedIn.findIndex((other) => other.toLowerCase() === name.toLowerCase()) === index
  )
  return { login: assigned.login, others }
}
