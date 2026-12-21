import { useMemo } from "react"

import { useAccountsStore } from "../../features/accounts/store"
import { useAppStateStore } from "../../features/app-state/store"
import { useEmojiStore } from "../../features/emoji/store"
import { getHTMLURL } from "../../lib/api"
import type { IMentionableUser } from "../../lib/databases/github-user-database"
import { getDesktopRuntime } from "../../lib/desktop-runtime"
import { ipc } from "../../lib/ipc"
import { completionRepository, mentionableUsersSource } from "../../lib/mentionable-users"
import type { Account } from "../../models/account"
import type { Issue, Remote } from "../../models/app-state"
import { EmojiAutocompletionProvider } from "../autocompletion/emoji-autocompletion-provider"
import type { IAutocompletionProvider } from "../autocompletion/provider-contract"
import {
  CoAuthorAutocompletionProvider,
  UserAutocompletionProvider
} from "../autocompletion/user-autocompletion-provider"

/** Desktop buildAutocompletionProviders：提交表单与 CommitMessageDialog（压缩提交）共用的 `#` issue、emoji、`@` 用户与共同作者补全 */
export function useAutocompletionProviders(
  issues: readonly Issue[],
  mentionables: readonly IMentionableUser[],
  remote: Remote | null,
  accounts: ReadonlyArray<Account>,
  repo?: string
) {
  const assigned = useAppStateStore((s) => (repo ? s.state?.repositoryAccounts?.[repo] : undefined))
  const platformAccounts = useAccountsStore((s) => s.accounts)
  const emoji = useEmojiStore((s) => s.emoji)
  const runtime = getDesktopRuntime()
  return useMemo(() => {
    const issueProvider: IAutocompletionProvider<Issue> = {
      kind: "issue",
      getRegExp: () => /(?:^|\n| )(?:#)([a-z\d\\+-][a-z\d_]*)?/g,
      getAutocompletionItems: (text) =>
        Promise.try(() =>
          issues
            .filter((issue) => `${issue.number} ${issue.title}`.toLowerCase().includes(text.toLowerCase()))
            .slice(0, 20)
        ),
      getCompletionText: (issue) => `#${issue.number}`,
      getItemAriaLabel: (issue) => `#${issue.number} ${issue.title}`,
      renderItem: (issue) => (
        <div className="issue">
          <span className="number">#{issue.number}</span> {issue.title}
        </div>
      )
    }
    const providers: IAutocompletionProvider<object>[] = [issueProvider, new EmojiAutocompletionProvider(emoji)]
    // Desktop buildAutocompletionProviders：托管仓库再加 `@` 用户与共同作者补全，账号按仓库所在实例找
    if (remote) {
      const gitlab = platformAccounts[remote.host]?.kind === "gitlab"
      const repository = completionRepository(remote, gitlab)
      const account = gitlab
        ? undefined
        : accounts.find(
            (account) =>
              new URL(getHTMLURL(account.endpoint)).host === remote.host &&
              (!assigned ||
                (assigned.host === remote.host && account.login.toLowerCase() === assigned.login.toLowerCase()))
          )
      const source = mentionableUsersSource(
        mentionables,
        runtime.gitHubUserStore,
        gitlab ? (login) => ipc.mentionableUser(remote.host, login, repo).catch(() => null) : undefined
      )
      providers.push(
        new UserAutocompletionProvider(source, repository, account),
        new CoAuthorAutocompletionProvider(source, repository, account)
      )
    }
    return providers
  }, [issues, mentionables, remote, accounts, assigned, repo, platformAccounts, runtime, emoji])
}
