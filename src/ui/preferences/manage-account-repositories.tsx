import { PersonIcon, SearchIcon } from "@primer/octicons-react"
import { useEffect, useId, useMemo, useRef, useState } from "react"
import { useTranslation } from "react-i18next"

import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { useAccountsStore } from "@/features/accounts/store"
import { useAppStateStore } from "@/features/app-state/store"
import {
  type AccountHostRepository,
  type AccountIdentity,
  getAccountRepositoryChanges,
  getInitialAccountRepositorySelection,
  getRepositoriesForAccountHost,
  getRepositoryAssignment,
  isAssignedAccountSignedIn,
  matchesAccountRepositoryFilter
} from "@/lib/account-repository-selection"
import { ipc } from "@/lib/ipc"
import { cn } from "@/lib/utils"
import type { RepositoryAccount } from "@/models/app-state"

/** Desktop 4.0.0 repository-account/manage-account-repositories-dialog.tsx：在账号设置里选哪些仓库用这个账号。
 *
 * 规则照原版：默认勾上没指派的和已经指派给这个账号的；提交时勾上的指派给它，取消勾选且原本属于它的清空，
 * 其余取消勾选的保持各自的账号。对话框开着时新加入列表的仓库按默认规则勾选，不重置已有选择。 */
export function ManageAccountRepositories({
  account,
  onDismissed
}: {
  account: RepositoryAccount
  onDismissed: () => void
}) {
  const { t } = useTranslation()
  const filterId = useId()
  const repositories = useAppStateStore((store) => store.state?.repositories)
  const knownHosts = useAppStateStore((store) => store.state?.accountHosts)
  const assignments = useAppStateStore((store) => store.state?.repositoryAccounts)
  const additional = useAppStateStore((store) => store.state?.additionalAccounts?.[account.host])
  const primaryLogin = useAccountsStore((store) => store.accounts[account.host]?.login ?? null)
  const remotes = useAccountsStore((store) => store.rawRemotes)

  const hostRepositories = useMemo(
    () => getRepositoriesForAccountHost(repositories ?? [], remotes, knownHosts ?? [], assignments ?? {}, account),
    [repositories, remotes, knownHosts, assignments, account]
  )
  const signedIn = useMemo<AccountIdentity[]>(
    () =>
      [...(primaryLogin ? [primaryLogin] : []), ...(additional ?? [])].map((login) => ({ host: account.host, login })),
    [primaryLogin, additional, account.host]
  )

  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const known = useRef<ReadonlySet<string>>(new Set())
  useEffect(() => {
    const paths = new Set(hostRepositories.map((repository) => repository.path))
    const added = hostRepositories.filter((repository) => !known.current.has(repository.path))
    known.current = paths
    setSelected((previous) => {
      const next = new Set([...previous].filter((path) => paths.has(path)))
      for (const path of getInitialAccountRepositorySelection(added, account)) next.add(path)
      return next
    })
  }, [hostRepositories, account])

  const [filterText, setFilterText] = useState("")
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const filter = filterText.trim().toLowerCase()
  const filtered = filter ? hostRepositories.filter((r) => matchesAccountRepositoryFilter(r, filter)) : hostRepositories
  const changes = getAccountRepositoryChanges(hostRepositories, account, selected)
  const selectedCount = hostRepositories.filter((repository) => selected.has(repository.path)).length
  const isEmpty = hostRepositories.length === 0

  const select = (paths: ReadonlyArray<string>, value: boolean) =>
    setSelected((previous) => {
      const next = new Set(previous)
      for (const path of paths) {
        if (value) next.add(path)
        else next.delete(path)
      }
      return next
    })

  const submit = async () => {
    setSubmitting(true)
    setError(null)
    try {
      // 逐个写入并同步镜像：中途失败时已经写进去的指派仍然如实显示
      for (const change of changes) {
        await ipc.assignRepositoryAccount(change.path, change.account)
        useAppStateStore.getState().update((state) => {
          const repositoryAccounts = { ...state.repositoryAccounts }
          if (change.account) repositoryAccounts[change.path] = change.account
          else delete repositoryAccounts[change.path]
          return { ...state, repositoryAccounts }
        })
      }
    } catch (e) {
      setSubmitting(false)
      setError(e instanceof Error ? e.message : String(e))
      return
    }
    onDismissed()
  }

  const association = (repository: AccountHostRepository) => {
    const login = repository.assigned?.login
    if (!login) return t("prefs.unassigned")
    if (getRepositoryAssignment(repository, account) === "this-account") return t("prefs.thisAccount", { login })
    return isAssignedAccountSignedIn(repository, signedIn) ? `@${login}` : t("prefs.signedOutLogin", { login })
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !submitting && onDismissed()}>
      <DialogContent className="sm:max-w-xl">
        <form
          className="grid min-h-0 gap-3"
          onSubmit={(event) => {
            event.preventDefault()
            if (isEmpty) onDismissed()
            else if (changes.length > 0) void submit()
          }}
        >
          <DialogHeader>
            <DialogTitle>{t("prefs.manageRepositoriesForLogin", { login: account.login })}</DialogTitle>
            <DialogDescription>
              {isEmpty
                ? t("prefs.thereAreNoRepositoriesOnHostToAssign", { host: account.host, login: account.login })
                : t("prefs.chooseTheRepositoriesOnHostThatShouldUseLogin", {
                    host: account.host,
                    login: account.login
                  })}
            </DialogDescription>
          </DialogHeader>
          {error !== null && (
            <p role="alert" className="text-destructive text-sm">
              {error}
            </p>
          )}
          {!isEmpty && (
            <>
              <div className="relative">
                <SearchIcon size={14} className="text-muted-foreground absolute top-1/2 left-2.5 -translate-y-1/2" />
                <Input
                  id={filterId}
                  type="search"
                  value={filterText}
                  placeholder={t("prefs.filterRepositories")}
                  aria-label={t("prefs.filterRepositories")}
                  onChange={(event) => setFilterText(event.currentTarget.value)}
                  className="h-8 pl-8"
                />
              </div>
              <div className="rounded-md border">
                <div className="flex items-center gap-2 border-b px-3 py-1.5">
                  <span className="text-muted-foreground flex-1 text-xs">
                    {t("prefs.countOfTotalSelected", { count: selectedCount, total: hostRepositories.length })}
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      select(
                        filtered.map((repository) => repository.path),
                        true
                      )
                    }
                  >
                    {t("prefs.selectAll")}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      select(
                        filtered.map((repository) => repository.path),
                        false
                      )
                    }
                  >
                    {t("prefs.selectNone")}
                  </Button>
                </div>
                {filtered.length === 0 ? (
                  <p className="text-muted-foreground px-3 py-4 text-sm">{t("prefs.noRepositoriesMatchYourFilter")}</p>
                ) : (
                  <ul
                    aria-label={t("prefs.repositoriesOnHost", { host: account.host })}
                    className="max-h-64 divide-y overflow-y-auto"
                  >
                    {filtered.map((repository) => (
                      <RepositoryRow
                        key={repository.path}
                        repository={repository}
                        association={association(repository)}
                        assignment={getRepositoryAssignment(repository, account)}
                        selected={selected.has(repository.path)}
                        onChange={(value) => select([repository.path], value)}
                      />
                    ))}
                  </ul>
                )}
              </div>
              <p className="text-muted-foreground text-xs">
                {t("prefs.unselectingARepositoryAssignedToLoginLeavesItUnassigned", { login: account.login })}
              </p>
            </>
          )}
          <DialogFooter>
            {isEmpty ? (
              <Button type="submit">{t("common.close")}</Button>
            ) : (
              <>
                <Button type="button" variant="outline" disabled={submitting} onClick={onDismissed}>
                  {t("common.cancel")}
                </Button>
                <Button type="submit" disabled={submitting || changes.length === 0}>
                  {t("prefs.assignSelected")}
                </Button>
              </>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function RepositoryRow({
  repository,
  association,
  assignment,
  selected,
  onChange
}: {
  repository: AccountHostRepository
  association: string
  assignment: ReturnType<typeof getRepositoryAssignment>
  selected: boolean
  onChange: (selected: boolean) => void
}) {
  const id = useId()
  return (
    <li className="flex items-center gap-3 px-3 py-1.5">
      <Checkbox id={id} checked={selected} aria-describedby={`${id}-details`} onCheckedChange={onChange} />
      <div className="min-w-0 flex-1">
        <Label htmlFor={id} className="block truncate font-normal">
          {repository.name}
        </Label>
        <div id={`${id}-details`} className="text-muted-foreground flex items-center gap-2 text-xs">
          <span className="truncate">{repository.fullName}</span>
          <span className={cn("flex shrink-0 items-center gap-1", assignment === "other-account" && "text-foreground")}>
            {assignment !== "unassigned" && <PersonIcon size={12} />}
            {association}
          </span>
        </div>
      </div>
    </li>
  )
}
