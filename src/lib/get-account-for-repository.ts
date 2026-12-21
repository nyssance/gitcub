// Desktop MIT port; platform imports adapted to Tauri.

import { useAppStateStore } from "../features/app-state/store"
import { type Account, isSameAccount } from "../models/account"
import { getRepositoryAccountIdentity, type Repository } from "../models/repository"

/** Get the authenticated account for the repository. */
export function getAccountForRepository(accounts: ReadonlyArray<Account>, repository: Repository): Account | null {
  const gitHubRepository = repository.gitHubRepository
  if (!gitHubRepository) {
    // A repository without a GitHub remote keeps its account as an explicit endpoint and login.
    const identity = getRepositoryAccountIdentity(repository)
    return accounts.find((account) => isSameAccount(account, identity)) ?? null
  }

  const assigned = useAppStateStore.getState().state?.repositoryAccounts?.[repository.path]
  const endpoint = gitHubRepository.endpoint
  if (assigned) {
    const authority = new URL(endpoint)
    const host =
      authority.hostname === "api.github.com" ? "github.com" : authority.host.replace(/^api\.(.+\.ghe\.com)$/, "$1")
    if (assigned.host !== host) return null
  }
  const login = assigned?.login ?? repository.login
  const candidates = accounts.filter((account) => account.endpoint === endpoint)
  if (login) return candidates.find((account) => account.login.toLowerCase() === login.toLowerCase()) ?? null
  return candidates.length === 1 ? candidates[0]! : null
}

/**
 * Get the account used to classify repository activity in usage stats.
 *
 * Prefers the repository's assigned account, falling back to any signed-in
 * account for the repository's endpoint so that unassigned repositories, or
 * repositories assigned to a signed-out account, are still attributed to
 * GitHub.com or GitHub Enterprise. Never use this for authentication.
 */
export function getAccountForStatsAttribution(
  accounts: ReadonlyArray<Account>,
  repository: Repository
): Account | null {
  const endpoint = repository.gitHubRepository?.endpoint
  if (endpoint === undefined) {
    // Activity in a repository without a GitHub repository isn't GitHub
    // activity, even when the repository has an assigned account.
    return null
  }
  return getAccountForRepository(accounts, repository) ?? accounts.find((a) => a.endpoint === endpoint) ?? null
}
