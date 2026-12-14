import type { SignInResult } from "../lib/stores/sign-in-store"
import type { Account } from "../models/account"
import type { FoldoutType } from "../models/foldout"
import type { CloneRepositoryOptions } from "../upstream/models/clone-options"
export interface Dispatcher {
  closeFoldout(type: FoldoutType): void
  clone(url: string, path: string, options: CloneRepositoryOptions): unknown
  showDotComSignInDialog(resultCallback?: (result: SignInResult) => void): void
  showEnterpriseSignInDialog(endpoint?: string, resultCallback?: (result: SignInResult) => void): void
  /** Keep the clone dialog's account choice in the host store. */
  changeCloneRepositoriesAccount(account: Account): void
}
