// Desktop MIT port: app/src/lib/managed-commit-identity.ts (a48546f1d).
// 设置的保存、随账号资料的刷新和 Git 子进程的身份变量都在 Rust（src-tauri/src/commit_identity.rs）；
// 这里只留界面要用的形状与校验。账号按「主机 + 登录名」记，GitHub 与 GitLab 共用。
import { getDotComAPIEndpoint, getEnterpriseAPIURL } from "@/lib/api"
import type { IAccountIdentity } from "@/models/account"
import type { GitIdentity } from "@/models/app-state"
import { gitAuthorNameIsValid } from "@/upstream/ui/lib/identifier-rules"

/** Whether Git configuration or the assigned account's identity supplies authorship. */
export type CommitIdentityMode = "git" | "desktop"

/** Credential-free authorship retained independently of an account's sign-in. */
export interface IManagedCommitIdentity {
  readonly host: string
  readonly login: string
  readonly name: string
  readonly email: string
  readonly nameOverridden: boolean
  readonly emailOverridden: boolean
}

/** Persisted authorship preferences, independent of account credentials. */
export interface ICommitIdentitySettings {
  readonly mode: CommitIdentityMode
  readonly identities: ReadonlyArray<IManagedCommitIdentity>
  readonly manageExternalApplications: boolean
}

/** Only explicitly edited fields become overrides. */
export interface ICommitIdentityEdit {
  readonly host: string
  readonly login: string
  readonly name?: string
  readonly email?: string
}

export const getCommitIdentityKey = (identity: Pick<ICommitIdentityEdit, "host" | "login">) =>
  `${identity.host}/users/${identity.login}`.toLowerCase()

export type ManagedCommitNameError = "enterAName" | "nameCantConsistOnlyOfPunctuation" | "nameCantContainLineBreaks"
export type ManagedCommitEmailError = "enterAnEmail" | "emailCantContainAngleBracketsOrLineBreaks"

/** Describe why a managed commit name is invalid, if it is (the result is an i18n key under `prefs`). */
export function getManagedCommitNameError(name: string): ManagedCommitNameError | undefined {
  if (name.trim().length === 0) {
    return "enterAName"
  }
  if (!gitAuthorNameIsValid(name)) {
    return "nameCantConsistOnlyOfPunctuation"
  }
  if (/[\0\r\n]/.test(name)) {
    return "nameCantContainLineBreaks"
  }
  return undefined
}

/** Describe why a managed commit email is invalid, if it is (the result is an i18n key under `prefs`). */
export function getManagedCommitEmailError(email: string): ManagedCommitEmailError | undefined {
  if (email.trim().length === 0) {
    return "enterAnEmail"
  }
  if (/[\0\r\n<>]/.test(email)) {
    return "emailCantContainAngleBracketsOrLineBreaks"
  }
  return undefined
}

/** Validate both identity fields before persisting or passing them to Git. */
export function isValidManagedCommitIdentity(identity: Pick<IManagedCommitIdentity, "name" | "email">): boolean {
  return (
    getManagedCommitNameError(identity.name) === undefined && getManagedCommitEmailError(identity.email) === undefined
  )
}

/** The identities as the dialog shows them: saved values with the pending edits on top. */
export function withCommitIdentityEdits(
  identities: ReadonlyArray<IManagedCommitIdentity>,
  edits: ReadonlyArray<ICommitIdentityEdit>
): ReadonlyArray<IManagedCommitIdentity> {
  return identities.map((identity) => {
    const edit = edits.find((e) => getCommitIdentityKey(e) === getCommitIdentityKey(identity))
    return {
      ...identity,
      name: edit?.name ?? identity.name,
      email: edit?.email ?? identity.email,
      nameOverridden: edit?.name !== undefined || identity.nameOverridden,
      emailOverridden: edit?.email !== undefined || identity.emailOverridden
    }
  })
}

/** The account behind a natively resolved managed identity, in the shape Desktop's components take. */
export function getManagedAccountIdentity(author: GitIdentity | null | undefined): IAccountIdentity | undefined {
  const account = author?.managedAccount
  if (!account) {
    return undefined
  }
  return {
    endpoint: account.host === "github.com" ? getDotComAPIEndpoint() : getEnterpriseAPIURL(`https://${account.host}`),
    login: account.login
  }
}
