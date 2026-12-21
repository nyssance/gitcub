// The repository account choice that has to happen before anything authenticates for a repository
// (Desktop repository-account-dialog.tsx). Reads the live stores so non-React callers can use it.
import { useAccountsStore } from "@/features/accounts/store"
import { useAppStateStore } from "@/features/app-state/store"
import { useDialogsStore } from "@/features/dialogs/store"
import { accountRemoteFor } from "@/lib/account-host"
import { getRepositoryAccountChoices, getSignedOutAssignment } from "@/lib/account-repository-selection"
import i18n from "@/lib/i18n"
import { ipc } from "@/lib/ipc"
import { basename } from "@/lib/platform-path"

export interface PendingRepositoryAccountChoice {
  readonly host: string
  /** The signed-in logins on the instance; the primary account, when signed in, comes first. */
  readonly choices: ReadonlyArray<string>
  readonly primaryLogin: string | null
  readonly additional: ReadonlyArray<string>
  /** Set when the repository is assigned to this login and it is no longer signed in. */
  readonly signedOut?: string
}

/**
 * What a repository still needs before anything can authenticate for it: either a choice (hosted remote,
 * no assigned account, more than one account signed in on its instance), or its assigned account signing
 * in again (`signedOut`, with the other signed-in accounts as `choices`). Null when nothing is needed.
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
  const signedIn = [...(primaryLogin ? [primaryLogin] : []), ...additional]
  const assigned = state.repositoryAccounts?.[path]
  const signedOut = getSignedOutAssignment(host, assigned, signedIn)
  if (signedOut) return { host, choices: signedOut.others, primaryLogin, additional, signedOut: signedOut.login }
  const choices = getRepositoryAccountChoices(host, assigned, signedIn)
  return choices ? { host, choices, primaryLogin, additional } : null
}

/** The native side's refusal to pick an account for an unassigned repository (named_store.rs). */
const ACCOUNT_CHOICE_REQUIRED = "Choose an account for this repository before continuing."

/** Whether an operation failed because the repository's account has not been chosen yet. */
export const isAccountChoiceRequired = (error: unknown) => String(error).includes(ACCOUNT_CHOICE_REQUIRED)

/** Repositories whose choice is being asked right now: concurrent operations share one prompt. */
const pending = new Map<string, Promise<boolean>>()

/**
 * Ask which account the repository uses when that is still open, and store the answer on it.
 * Resolves to false when the user cancels, in which case the operation that needed it does not run.
 */
export function ensureRepositoryAccount(path: string): Promise<boolean> {
  const asking = pending.get(path)
  if (asking) return asking
  const choice = getPendingRepositoryAccountChoice(path)
  if (!choice) return Promise.resolve(true)
  const { host, choices, primaryLogin, additional, signedOut } = choice
  const choose = (async () => {
    const dialogs = useDialogsStore.getState()
    const name = basename(path)
    let login: string | null
    if (signedOut === undefined) {
      login = await dialogs.askText(i18n.t("prefs.chooseAnAccountForRepositoryOnHost", { name, host }), "", choices)
    } else {
      // 指派的账号已登出：重新登录它（去账户设置），或者改用这台实例上另一个已登录的账号——有的话才给这个选择
      const signIn = i18n.t("prefs.signInToLogin", { login: signedOut })
      const message = i18n.t("prefs.repositoryIsAssignedToLoginOnHostWhichIsSignedOut", {
        name,
        login: signedOut,
        host
      })
      const answer =
        choices.length > 0
          ? await dialogs.askText(message, signIn, [signIn, ...choices])
          : (await dialogs.ask(`${message} ${signIn}?`))
            ? signIn
            : null
      if (answer === signIn) {
        dialogs.openPreferences("accounts")
        return false
      }
      login = answer
    }
    if (!login) return false
    const account = { host, login, primary: login === primaryLogin && !additional.includes(login) }
    await ipc.assignRepositoryAccount(path, account)
    useAppStateStore
      .getState()
      .update((state) => ({ ...state, repositoryAccounts: { ...state.repositoryAccounts, [path]: account } }))
    return true
  })().finally(() => pending.delete(path))
  pending.set(path, choose)
  return choose
}
