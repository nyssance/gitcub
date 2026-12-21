// Desktop MIT port; platform imports adapted to Tauri.
import type { Account } from "../../models/account"
import type { IGitAccount } from "../../models/git-account"
import { PopupType } from "../../models/popup"
import type { Repository } from "../../models/repository"
import type { SignInDispatcher } from "../../ui/sign-in-contract"
import type { SignInResult } from "../stores/sign-in-store"

/** The sign-in surface plus the repository account prompts the credential helper relies on. */
type Dispatcher = SignInDispatcher & {
  /** Resolve the signed-in account for a repository, asking the user when none is assigned. */
  ensureRepositoryAccount(repository: Repository): Promise<Account | undefined>
  /** Record that a repository without a recognized GitHub remote lives on the given endpoint. */
  associateRepositoryWithEndpoint(repository: Repository, endpoint: string): Promise<Repository>
}

type PromptSSHSecretResponse = {
  readonly secret: string | undefined
  readonly storeSecret: boolean
}

class TrampolineUIHelper {
  // The dispatcher must be set before this helper can do anything
  private dispatcher!: Dispatcher

  public setDispatcher(dispatcher: Dispatcher) {
    this.dispatcher = dispatcher
  }

  public promptForRepositoryAccount(repository: Repository): Promise<Account | undefined> {
    return this.dispatcher.ensureRepositoryAccount(repository)
  }

  public associateRepositoryWithEndpoint(repository: Repository, endpoint: string): Promise<Repository> {
    return this.dispatcher.associateRepositoryWithEndpoint(repository, endpoint)
  }

  public promptAddingSSHHost(host: string, ip: string, keyType: string, fingerprint: string): Promise<boolean> {
    return new Promise((resolve) => {
      this.dispatcher.showPopup({
        type: PopupType.AddSSHHost,
        host,
        ip,
        keyType,
        fingerprint,
        onSubmit: (addHost) => resolve(addHost)
      })
    })
  }

  public promptSSHKeyPassphrase(keyPath: string): Promise<PromptSSHSecretResponse> {
    return new Promise((resolve) => {
      this.dispatcher.showPopup({
        type: PopupType.SSHKeyPassphrase,
        keyPath,
        onSubmit: (passphrase, storePassphrase) => resolve({ secret: passphrase, storeSecret: storePassphrase })
      })
    })
  }

  public promptSSHUserPassword(username: string): Promise<PromptSSHSecretResponse> {
    return new Promise((resolve) => {
      this.dispatcher.showPopup({
        type: PopupType.SSHUserPassword,
        username,
        onSubmit: (password, storePassword) => resolve({ secret: password, storeSecret: storePassword })
      })
    })
  }

  public promptForGenericGitAuthentication(endpoint: string, username?: string): Promise<IGitAccount | undefined> {
    return new Promise((resolve) => {
      this.dispatcher.showPopup({
        type: PopupType.GenericGitAuthentication,
        remoteUrl: endpoint,
        username,
        onSubmit: (login: string, token: string) => resolve({ login, token, endpoint }),
        onDismiss: () => resolve(undefined)
      })
    })
  }

  public async promptForGitHubSignIn(endpoint: string): Promise<Account | undefined> {
    try {
      const { promise, resolve } = Promise.withResolvers<Account | undefined>()
      const cb = (result: SignInResult) => {
        resolve(result.kind === "success" ? result.account : undefined)
        this.dispatcher.closePopup(PopupType.SignIn)
      }

      const { hostname, origin } = new URL(endpoint)
      if (hostname === "github.com") {
        this.dispatcher.beginDotComSignIn(cb)
      } else {
        this.dispatcher.beginEnterpriseSignIn(cb)
        await this.dispatcher.setSignInEndpoint(origin, true)
      }

      this.dispatcher.showPopup({
        type: PopupType.SignIn,
        isCredentialHelperSignIn: true,
        credentialHelperUrl: endpoint
      })
      return promise
    } catch (e) {
      log.error(`Could not prompt for GitHub sign in`, e)
      return undefined
    }
  }
}

export const trampolineUIHelper = new TrampolineUIHelper()
