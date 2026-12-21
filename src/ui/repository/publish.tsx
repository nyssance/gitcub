import { useState } from "react"
import { useTranslation } from "react-i18next"

import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Field, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { NativeSelect } from "@/components/ui/native-select"
import { useAccountsStore } from "@/features/accounts/store"
import { useAppStateStore } from "@/features/app-state/store"
import { hookFailureHandling } from "@/features/dialogs/store"
import { getPreselectedPublishAccount } from "@/lib/account-repository-selection"
import { ipc } from "@/lib/ipc"

/** 发布仓库：在远端建一个空仓库，配上 origin，把当前分支推上去。
 *
 * 默认私有——把本来在本地的东西一键变成公开的，不该是默认行为。 */
export function PublishRepository({
  open,
  onOpenChange,
  repo,
  branch,
  hosts,
  onPublished
}: {
  open: boolean
  onOpenChange: (v: boolean) => void
  repo: string
  branch: string | null
  /** 已登录的实例；发布到哪个由用户选 */
  hosts: string[]
  onPublished: () => void
}) {
  const { t } = useTranslation()
  const [name, setName] = useState(repo.split("/").findLast(Boolean) ?? "")
  const accounts = useAccountsStore((s) => s.accounts)
  const extra = useAppStateStore((s) => s.state?.additionalAccounts)
  const choices = [...new Set([...hosts, ...Object.keys(extra ?? {})])].flatMap((host) => {
    const primary = accounts[host]
    const logins = extra?.[host] ?? []
    return [
      ...(primary?.login && !primary.ignored && !primary.unauthorized && !logins.includes(primary.login)
        ? [{ host, login: primary.login, primary: true }]
        : []),
      ...logins.map((login) => ({ host, login, primary: false }))
    ]
  })
  const [choice, setChoice] = useState<string | null>(null)
  // Desktop 4.0.0 publish.tsx：只有一个账号就用它；仓库已经指派过账号（新建时或仓库设置里）就预选它；
  // 有多个账号又没有指派时必须由用户选，不替他挑第一个。
  const assigned = useAppStateStore((s) => s.state?.repositoryAccounts?.[repo])
  const preselected = getPreselectedPublishAccount(choices, assigned)
  const selected = choice === null ? preselected : choices.find((account) => JSON.stringify(account) === choice)
  const [isPrivate, setPrivate] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const submit = async () => {
    if (!selected || busy) return
    setBusy(true)
    setError(null)
    try {
      const url = await ipc.createRemoteRepo(selected.host, name.trim(), isPrivate, selected)
      await ipc.assignRepositoryAccount(repo, selected)
      useAppStateStore
        .getState()
        .update((state) => ({ ...state, repositoryAccounts: { ...state.repositoryAccounts, [repo]: selected } }))
      await ipc.addRemote(repo, "origin", url)
      // Desktop _publishRepository 走 _push：pre-push 失败时问，中止就不报错（仓库已经建好）
      const { onHookFailure, ignoreAborted } = hookFailureHandling()
      await ignoreAborted(
        ipc.push(repo, "origin", `HEAD:refs/heads/${branch ?? "main"}`, true, false, { onHookFailure }),
        undefined
      )
      onPublished()
      onOpenChange(false)
    } catch (e) {
      setError(String(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("publish.title")}</DialogTitle>
        </DialogHeader>

        <div className="flex flex-col gap-3">
          <Field>
            <FieldLabel htmlFor="publish-name">{t("publish.name")}</FieldLabel>
            <Input id="publish-name" value={name} onChange={(e) => setName(e.currentTarget.value)} className="h-8" />
          </Field>

          <Field>
            <FieldLabel htmlFor="publish-host">{t("publish.host")}</FieldLabel>
            <NativeSelect
              id="publish-host"
              value={selected ? JSON.stringify(selected) : ""}
              disabled={busy}
              onChange={(e) => setChoice(e.currentTarget.value)}
              className="border-input h-8 rounded-md border bg-transparent px-2 text-xs"
            >
              {!selected && (
                <option value="" disabled>
                  {t("publish.chooseAnAccount")}
                </option>
              )}
              {choices.map((account) => (
                <option key={JSON.stringify(account)} value={JSON.stringify(account)}>
                  {account.login} · {account.host}
                </option>
              ))}
            </NativeSelect>
          </Field>

          <label className="flex items-center gap-2 text-xs">
            <Checkbox checked={isPrivate} onCheckedChange={(v) => setPrivate(v)} />
            {t("publish.private")}
          </label>

          {error && <p className="text-destructive text-xs">{error}</p>}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t("common.cancel")}
          </Button>
          <Button disabled={busy || !selected || !name.trim()} onClick={() => void submit()}>
            {t("publish.submit")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
