// The repository account choice that has to happen before anything authenticates for a repository
// (Desktop repository-account-dialog.tsx). Reads the live stores so non-React callers can use it.
import { useAccountsStore } from "@/features/accounts/store"
import { useAppStateStore } from "@/features/app-state/store"
import { accountRemoteFor } from "@/lib/account-host"
import { getRepositoryAccountChoices } from "@/lib/account-repository-selection"

export interface PendingRepositoryAccountChoice {
  readonly host: string
  /** The signed-in logins on the instance; the primary account, when signed in, comes first. */
  readonly choices: ReadonlyArray<string>
  readonly primaryLogin: string | null
  readonly additional: ReadonlyArray<string>
}

/**
 * The choice a repository is still waiting for: it has a hosted remote, no assigned account, and more
 * than one account is signed in on its instance. Null when nothing has to be chosen.
 */
export function getPendingRepositoryAccountChoice(path: string): PendingRepositoryAccountChoice | null {
  const state = useAppStateStore.getState().state
  const { rawRemotes, accounts } = useAccountsStore.getState()
  const remote = rawRemotes[path]
  if (!remote || !state) return null
  const { host } = accountRemoteFor(remote, state.accountHosts)
  const primary = accounts[host]
  const primaryLogin = primary?.login && !primary.ignored && !primary.unauthorized ? primary.login : null
  const additional = state.additionalAccounts?.[host] ?? []
  const choices = getRepositoryAccountChoices(host, state.repositoryAccounts?.[path], [
    ...(primaryLogin ? [primaryLogin] : []),
    ...additional
  ])
  return choices ? { host, choices, primaryLogin, additional } : null
}
