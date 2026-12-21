import { StopIcon } from "@primer/octicons-react"
import { useEffect, useId, useState } from "react"
import { useTranslation } from "react-i18next"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { useAccountsStore } from "@/features/accounts/store"
import { useAppStateStore } from "@/features/app-state/store"
import { ipc } from "@/lib/ipc"
import {
  type CommitIdentityMode,
  getCommitIdentityKey,
  getManagedCommitEmailError,
  getManagedCommitNameError,
  type ICommitIdentityEdit,
  type ICommitIdentitySettings,
  type IManagedCommitIdentity,
  isValidManagedCommitIdentity,
  withCommitIdentityEdits
} from "@/lib/managed-commit-identity"
import { cn } from "@/lib/utils"

import { usePreferencesDraft } from "./draft"

const modes: ReadonlyArray<CommitIdentityMode> = ["git", "desktop"]

/** Desktop 4.0.0 preferences/git.tsx 的 Author 页：提交身份取 Git 配置，还是每个账号一套身份。
 *
 * 草稿与保存照原版 preferences.tsx：只把编辑过的字段记成 edits，点「保存」时一次写回；
 * Desktop 模式下有不合法的身份就禁用「保存」。`git` 是 Git 配置模式下显示的全局姓名与邮箱。 */
export function CommitIdentity({
  git,
  onModeChange
}: {
  git: React.ReactNode
  onModeChange: (mode: CommitIdentityMode) => void
}) {
  const { t } = useTranslation()
  const { stage, setInvalid } = usePreferencesDraft()
  const heading = useId()
  const [saved, setSaved] = useState<ICommitIdentitySettings | null>(null)
  const [mode, setMode] = useState<CommitIdentityMode>("git")
  const [edits, setEdits] = useState<ReadonlyArray<ICommitIdentityEdit>>([])
  const [manageExternal, setManageExternal] = useState(false)
  const [expanded, setExpanded] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    ipc
      .commitIdentitySettings()
      .then((settings) => {
        if (!active) return
        setSaved(settings)
        setMode(settings.mode)
        setManageExternal(settings.manageExternalApplications)
        onModeChange(settings.mode)
      })
      .catch((e: unknown) => active && setError(String(e)))
    return () => {
      active = false
    }
    // 只在打开设置时读一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const identities = saved ? withCommitIdentityEdits(saved.identities, edits) : []
  const invalid = mode === "desktop" && identities.some((identity) => !isValidManagedCommitIdentity(identity))
  useEffect(() => setInvalid("commitIdentity", invalid), [invalid, setInvalid])

  const commit = (
    nextMode: CommitIdentityMode,
    nextEdits: ReadonlyArray<ICommitIdentityEdit>,
    nextManageExternal: boolean
  ) => {
    if (!saved) return
    // 原版 onSave：Git 模式不提交身份编辑；外部署名的开关在 Git 模式下暂停但照样记住
    const applied = nextMode === "desktop" ? nextEdits : []
    stage("commitIdentity", () =>
      nextMode !== saved.mode || applied.length > 0 || nextManageExternal !== saved.manageExternalApplications
        ? ipc.updateCommitIdentitySettings(nextMode, applied, nextManageExternal).then(() => {})
        : undefined
    )
  }
  const changeMode = (next: CommitIdentityMode) => {
    setMode(next)
    onModeChange(next)
    commit(next, edits, manageExternal)
  }
  const changeManageExternal = (next: boolean) => {
    setManageExternal(next)
    commit(mode, edits, next)
  }
  const changeIdentity = (edit: ICommitIdentityEdit) => {
    const key = getCommitIdentityKey(edit)
    const next = [
      ...edits.filter((e) => getCommitIdentityKey(e) !== key),
      { ...edits.find((e) => getCommitIdentityKey(e) === key), ...edit }
    ]
    setEdits(next)
    commit(mode, next, manageExternal)
  }

  return (
    <div className="py-2.5">
      <h2 id={heading} className="pb-2 text-sm font-medium">
        {t("prefs.commitNameAndEmail")}
      </h2>
      <RadioGroup
        aria-labelledby={heading}
        value={mode}
        disabled={!saved}
        onValueChange={(value) => changeMode(value as CommitIdentityMode)}
      >
        {modes.map((key) => (
          <Label key={key} className="flex items-start gap-2 font-normal">
            <RadioGroupItem value={key} className="mt-0.5" />
            <span className="min-w-0">
              <span className="block text-sm">
                {t(key === "git" ? "prefs.useGitConfiguration" : "prefs.useASeparateIdentityForEachAccount")}
              </span>
              <span className="text-muted-foreground block text-xs">
                {t(
                  key === "git"
                    ? "prefs.commitsUseYourGitNameAndEmail"
                    : "prefs.commitsUseTheIdentityConfiguredForTheRepositorysAssignedAccount"
                )}
              </span>
            </span>
          </Label>
        ))}
      </RadioGroup>
      {error && <p className="text-destructive pt-2 text-xs">{error}</p>}
      {mode === "desktop" && (
        <Label className="flex items-start gap-2 pt-3 font-normal">
          <Checkbox
            checked={manageExternal}
            aria-describedby={`${heading}-external`}
            onCheckedChange={changeManageExternal}
            className="mt-0.5"
          />
          <span className="min-w-0">
            <span className="block text-sm">{t("prefs.manageAuthorshipForExternalApplications")}</span>
            <span id={`${heading}-external`} className="text-muted-foreground block text-xs">
              {t("prefs.useTheseIdentitiesAsGitDefaultsForRepositoriesTrackedByGitCub")}
            </span>
          </span>
        </Label>
      )}
      {mode === "git" ? (
        git
      ) : identities.length === 0 ? (
        <p className="text-muted-foreground pt-3 text-sm">{t("prefs.signInToAnAccountToConfigureItsCommitIdentity")}</p>
      ) : (
        <ul aria-labelledby={heading} className="divide-y pt-1">
          {identities.map((identity) => {
            const key = getCommitIdentityKey(identity)
            return (
              <ManagedIdentityRow
                key={key}
                identity={identity}
                expanded={expanded === key}
                onToggleExpanded={() => setExpanded(expanded === key ? null : key)}
                onChanged={changeIdentity}
              />
            )
          })}
        </ul>
      )}
    </div>
  )
}

/** 身份对应的账号现在是否登录着：主账号看验证结果，附加账号看设置里登记的登录名。 */
function useSignedOut(identity: IManagedCommitIdentity): boolean {
  const login = identity.login.toLowerCase()
  const primary = useAccountsStore((store) => store.accounts[identity.host]?.login ?? null)
  const additional = useAppStateStore((store) => store.state?.additionalAccounts?.[identity.host])
  return primary?.toLowerCase() !== login && !additional?.some((profile) => profile.toLowerCase() === login)
}

function ManagedIdentityRow({
  identity,
  expanded,
  onToggleExpanded,
  onChanged
}: {
  identity: IManagedCommitIdentity
  expanded: boolean
  onToggleExpanded: () => void
  onChanged: (edit: ICommitIdentityEdit) => void
}) {
  const { t } = useTranslation()
  const id = useId()
  const { host, login, name, email } = identity
  const signedOut = useSignedOut(identity)
  const nameError = getManagedCommitNameError(name)
  const emailError = getManagedCommitEmailError(email)
  const invalid = nameError !== undefined || emailError !== undefined

  return (
    <li className="py-2.5">
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <div className="flex min-w-0 gap-2 text-sm">
            <span className={cn("truncate", name.trim().length === 0 && "text-muted-foreground")} title={name}>
              {name.trim().length > 0 ? name : t("prefs.noName")}
            </span>
            <span className={cn("text-muted-foreground truncate")} title={email}>
              {email.trim().length > 0 ? email : t("prefs.noEmail")}
            </span>
          </div>
          <div id={`${id}-account`} className="text-muted-foreground flex items-center gap-2 text-xs">
            <span>@{login}</span>
            <span>{host}</span>
            {signedOut && <Badge variant="outline">{t("prefs.signedOutAccount")}</Badge>}
          </div>
          {invalid && !expanded && (
            <div className="text-destructive flex items-center gap-1 text-xs">
              <StopIcon size={12} />
              {t("prefs.needsAValidNameAndEmail")}
            </div>
          )}
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={onToggleExpanded}
          aria-expanded={expanded}
          aria-controls={expanded ? `${id}-editor` : undefined}
          aria-label={t(expanded ? "prefs.doneEditingAccount" : "prefs.editAccount", { login, host })}
        >
          {t(expanded ? "prefs.done" : "prefs.edit")}
        </Button>
      </div>
      {expanded && (
        <div id={`${id}-editor`} role="group" aria-labelledby={`${id}-account`} className="grid gap-2 pt-2">
          <ManagedIdentityField
            id={`${id}-name`}
            label={t("prefs.name")}
            value={name}
            overridden={identity.nameOverridden}
            error={nameError && t(`prefs.${nameError}`)}
            autoFocus
            onValueChanged={(value) => onChanged({ host, login, name: value })}
          />
          <ManagedIdentityField
            id={`${id}-email`}
            label={t("prefs.email")}
            value={email}
            overridden={identity.emailOverridden}
            error={emailError && t(`prefs.${emailError}`)}
            onValueChanged={(value) => onChanged({ host, login, email: value })}
          />
        </div>
      )}
    </li>
  )
}

function ManagedIdentityField({
  id,
  label,
  value,
  overridden,
  error,
  autoFocus,
  onValueChanged
}: {
  id: string
  label: string
  value: string
  overridden: boolean
  error: string | undefined
  autoFocus?: boolean
  onValueChanged: (value: string) => void
}) {
  const { t } = useTranslation()
  return (
    <div className="grid grid-cols-[5rem_1fr] items-center gap-x-3">
      <Label htmlFor={id} className="font-normal">
        {label}
      </Label>
      <Input
        id={id}
        value={value}
        required
        autoFocus={autoFocus}
        aria-invalid={error !== undefined || undefined}
        aria-describedby={`${id}-description`}
        onChange={(event) => onValueChanged(event.currentTarget.value)}
        className="h-8"
      />
      <span
        id={`${id}-description`}
        role={error === undefined ? undefined : "alert"}
        className={cn("col-start-2 text-xs", error === undefined ? "text-muted-foreground" : "text-destructive")}
      >
        {error ?? t(overridden ? "prefs.custom" : "prefs.fromYourProfile")}
      </span>
    </div>
  )
}
