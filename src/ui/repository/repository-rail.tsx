import { desktopUpdateLabels, DesktopUpdateStatus } from "@alwith/module-desktop-shell/react"
import {
  ArrowDownIcon,
  ArrowUpIcon,
  BellIcon,
  DotFillIcon,
  FlameIcon,
  GearIcon,
  MarkGithubIcon,
  PlusIcon,
  SearchIcon
} from "@primer/octicons-react"
import { openUrl } from "@tauri-apps/plugin-opener"
import { FolderIcon, UserIcon } from "lucide-react"
import { type CSSProperties, type ReactNode, useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import { siGithub, siGitlab, type SimpleIcon } from "simple-icons"

import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  ContextMenu,
  ContextMenuCheckboxItem,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger
} from "@/components/ui/context-menu"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuShortcut,
  DropdownMenuTrigger
} from "@/components/ui/dropdown-menu"
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty"
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group"
import { ScrollArea } from "@/components/ui/scroll-area"
import {
  Sidebar,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider
} from "@/components/ui/sidebar"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { useAccountsStore } from "@/features/accounts/store"
import { useAppStateStore } from "@/features/app-state/store"
import { useRepositoryIndicatorsStore } from "@/features/repository-indicators/store"
import { useRepositoryStore } from "@/features/repository/store"
import { accountRemoteFor } from "@/lib/account-host"
import { buildRepositoryAccountMenu } from "@/lib/account-repository-selection"
import { accountEmptyState } from "@/lib/account-state"
import { avatarUrl } from "@/lib/avatar"
import { ipc } from "@/lib/ipc"
import { type Route, routes } from "@/lib/navigate"
import { basename } from "@/lib/platform-path"
import type { Accounts, Ownership, Remote } from "@/models/app-state"
import type { ILocalRepositoryState } from "@/models/repository"
import { InlineError } from "@/ui/shared/inline-error"

/** 左栏导航：仓库列表。
 *
 * 使用标准 shadcn Sidebar、InputGroup 和胶囊 Tabs；内容区按归属展示仓库，
 * 底部用户菜单沿用 ALwith Desktop 的设置入口。
 *
 * 分两页是因为官方那种「所有仓库一个平铺列表」不好使：拉下来看的三方仓库
 * 不需要分组，自己的项目才要按 GitHub / GitLab 归拢。所以：
 *   我的   —— 按 origin 的 host 分成 GitHub / GitLab 两组（可折叠）
 *   第三方 —— 平铺，不分组
 * 归属先按 origin 的 owner 跟账号 login 比，用户可以右键改，手动结果优先。 */

// 平台路径的最后一段：Windows 上路径用反斜杠，按 "/" 切会把整条路径当成名字。
const nameOf = (p: string) => basename(p) || p
type Tab = "github" | "gitlab" | "other"

/** 页签：GitHub、GitLab 各含自建实例（平台取自账号记录），没有托管远端或认不出平台的归「其他」。 */
const platformOf = (remote: Remote | null, accounts: Accounts): Tab => {
  if (!remote) return "other"
  const host = remote.host.toLowerCase()
  const kind = host === "github.com" ? "github" : host === "gitlab.com" ? "gitlab" : accounts[remote.host]?.kind
  return kind ?? "other"
}

/** simple-icons 的品牌图形，跟随文字颜色 */
function BrandIcon({ icon }: { icon: SimpleIcon }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="size-4 fill-current">
      <path d={icon.path} />
    </svg>
  )
}

/** 自动判定：origin 的 owner 命中你在那个 host 上的命名空间（登录名或你所属的
 *  组织/群组）就是自己的。只比登录名不够——自己的项目常常挂在组织下。
 *  判不出来（没 origin、没凭据、离线）一律当第三方。 */
const autoOwnership = (remote: Remote | null, accounts: Accounts): Ownership => {
  if (!remote) return "third"
  const account = accounts[remote.host]
  if (!account || account.ignored) return "third"
  const owner = remote.owner.toLowerCase()
  // GitLab 的子组要按前缀算：owner=group/subgroup 属于 group
  return [account.login, ...account.owners].some((o) => {
    if (!o) return false
    const ns = o.toLowerCase()
    return owner === ns || owner.startsWith(`${ns}/`)
  })
    ? "mine"
    : "third"
}

/** 页签里有领先／落后的仓库时，在页签图标旁用同样的箭头提示：Desktop 是一个平铺列表，箭头一眼可见；
 *  按平台分页签后，别的页签里的箭头不切过去就看不到。 */
function TabAheadBehind({ states }: { states: (ILocalRepositoryState | undefined)[] }) {
  const ahead = states.some((state) => (state?.aheadBehind?.ahead ?? 0) > 0)
  const behind = states.some((state) => (state?.aheadBehind?.behind ?? 0) > 0)
  if (!ahead && !behind) return null
  return (
    <span
      className="bg-sidebar-accent text-sidebar-accent-foreground flex h-3 items-center rounded-full px-0.5"
      data-testid="tab-ahead-behind"
    >
      {ahead && <ArrowUpIcon size={12} />}
      {behind && <ArrowDownIcon size={12} />}
    </span>
  )
}

/** Desktop repository-list-item.tsx renderRepoIndicators：领先／落后的箭头，再加未提交改动的圆点。 */
function RepoIndicators({ state }: { state: ILocalRepositoryState | undefined }) {
  const { t } = useTranslation()
  if (!state) return null
  const { ahead, behind } = state.aheadBehind ?? { ahead: 0, behind: 0 }
  const tooltip = [
    behind > 0 && t("rail.behindTrackedBranch", { count: behind }),
    ahead > 0 && t("rail.aheadOfTrackedBranch", { count: ahead })
  ]
    .filter(Boolean)
    .join("\n")
  return (
    <span className="ml-auto flex shrink-0 items-center gap-1">
      {tooltip && (
        <span
          className="bg-sidebar-accent text-sidebar-accent-foreground flex h-3 items-center rounded-full px-0.5"
          title={tooltip}
          data-testid="repository-ahead-behind"
        >
          {ahead > 0 && <ArrowUpIcon size={12} />}
          {behind > 0 && <ArrowDownIcon size={12} />}
        </span>
      )}
      {state.changedFilesCount > 0 && (
        <span className="text-primary flex" title={t("rail.uncommittedChanges")} data-testid="repository-changes">
          <DotFillIcon size={12} />
        </span>
      )}
    </span>
  )
}

interface Props {
  repositories: string[]
  /** 当前路由。选中态由它推导——右侧开着「发现」时仓库行就不该是选中的 */
  route: Route
  trendingActive?: boolean
  onNavigate: (uri: string) => void
  /** 各仓库的 origin，由 App 统一读取（设置页也要用） */
  remotes: Record<string, Remote | null>
  remoteErrors?: Record<string, string>
  /** 各实例的账号，同样由 App 统一持有——设置里登出后这里要跟着变 */
  accounts: Accounts
  current: string | null
  onAdd: () => void
  onNewRepo: () => void
  /** 提交身份（git config user.*），显示在栏底 */
  author?: { name: string; email: string }
  ownership: Record<string, Ownership>
  onOwnershipChange: (repo: string, value: Ownership | null) => void
  /** 从 fork 的源仓库拉取并快进 */
  onSyncUpstream: (repo: string) => void
}

export function RepositoryRail({
  repositories,
  route,
  trendingActive = false,
  onNavigate,
  remotes,
  remoteErrors,
  accounts,
  current,
  onAdd,
  onNewRepo,
  author,
  ownership,
  onOwnershipChange,
  onSyncUpstream
}: Props) {
  const { t, i18n } = useTranslation()
  const [tab, setTab] = useState<Tab>("github")
  const [q, setQ] = useState("")
  const indicators = useRepositoryIndicatorsStore((s) => s.byPath)
  const status = useRepositoryStore((s) => s.status)
  // 当前仓库不归后台刷新管（Desktop getRepositoriesForIndicatorRefresh 排除了它），用工作区状态
  const indicatorOf = (r: string): ILocalRepositoryState | undefined =>
    r === current
      ? {
          aheadBehind: status.hasUpstream ? { ahead: status.ahead, behind: status.behind } : null,
          changedFilesCount: status.changes.length
        }
      : indicators[r]
  const buckets = useMemo(() => {
    const query = q.trim().toLowerCase()
    // 每个页签平铺：自己的在前，别人的在后，各自按仓库名排
    const lists: Record<Tab, { path: string; mine: boolean; owner: string | null }[]> = {
      github: [],
      gitlab: [],
      other: []
    }
    for (const r of repositories) {
      if (remoteErrors?.[r] && !remotes[r] && !ownership[r]) continue
      if (query && !nameOf(r).toLowerCase().includes(query) && !r.toLowerCase().includes(query)) {
        continue
      }
      const remote = remotes[r] ?? null
      const mine = (ownership[r] ?? autoOwnership(remote, accounts)) === "mine"
      lists[platformOf(remote, accounts)].push({ path: r, mine, owner: remote?.owner ?? null })
    }
    for (const list of Object.values(lists))
      list.sort((a, b) => Number(b.mine) - Number(a.mine) || nameOf(a.path).localeCompare(nameOf(b.path)))
    return lists
  }, [repositories, remotes, remoteErrors, accounts, ownership, q])

  const accountState = accountEmptyState(accounts)
  const remoteError = repositories.map((path) => remoteErrors?.[path]).find(Boolean)

  /** 一行一个仓库。别人的仓库名字用浅色，后面带 owner 小标签；完整路径 hover 就有。 */
  const row = ({ path: r, mine, owner }: { path: string; mine: boolean; owner: string | null }) => (
    <SidebarMenuItem key={r}>
      <ContextMenu>
        <ContextMenuTrigger
          render={
            <SidebarMenuButton
              isActive={!trendingActive && route.kind === "repo" && r === current}
              type="button"
              title={r}
              onClick={() => onNavigate(routes.repo(r))}
              aria-current={!trendingActive && route.kind === "repo" && r === current ? "page" : undefined}
              className="w-full justify-start"
            >
              <span className={`min-w-0 flex-1 truncate text-left ${mine ? "" : "text-muted-foreground"}`}>
                {nameOf(r)}
              </span>
              {!mine && owner && (
                <Badge variant="outline" className="text-muted-foreground max-w-24 shrink truncate px-1.5 font-normal">
                  {owner}
                </Badge>
              )}
              <RepoIndicators state={indicatorOf(r)} />
            </SidebarMenuButton>
          }
        />
        <ContextMenuContent>
          <ContextMenuItem onClick={() => void ipc.openInEditor(r)}>{t("rail.openInEditor")}</ContextMenuItem>
          <ContextMenuItem onClick={() => void ipc.openInTerminal(r)}>{t("rail.openInTerminal")}</ContextMenuItem>
          <ContextMenuItem onClick={() => void ipc.revealInFileManager(r)}>{t("rail.reveal")}</ContextMenuItem>
          {remotes[r] && (
            <ContextMenuItem
              onClick={() => {
                const m = remotes[r]
                if (m) void openUrl(`https://${m.host}/${m.owner}/${m.name}`)
              }}
            >
              {t("rail.openInBrowser")}
            </ContextMenuItem>
          )}
          {remotes[r] && <ContextMenuItem onClick={() => onSyncUpstream(r)}>{t("rail.syncUpstream")}</ContextMenuItem>}
          <RepositoryAccountMenu repo={r} remote={remotes[r] ?? null} />
          <ContextMenuSeparator />
          <ContextMenuItem onClick={() => onOwnershipChange(r, "mine")}>{t("rail.moveToMine")}</ContextMenuItem>
          <ContextMenuItem onClick={() => onOwnershipChange(r, "third")}>{t("rail.moveToThird")}</ContextMenuItem>
          <ContextMenuItem onClick={() => onOwnershipChange(r, null)}>{t("rail.autoOwnership")}</ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
    </SidebarMenuItem>
  )

  const tabs: { key: Tab; label: string; icon: ReactNode }[] = [
    { key: "github", label: "GitHub", icon: <BrandIcon icon={siGithub} /> },
    { key: "gitlab", label: "GitLab", icon: <BrandIcon icon={siGitlab} /> },
    { key: "other", label: t("rail.other"), icon: <FolderIcon className="size-4" aria-hidden /> }
  ]

  /** 托管平台的页签空着时别给一张白板：没登录就给登录入口，账号验证失败（断网、令牌被拒）说明原因，入口是设置。 */
  const empty = (key: Tab) =>
    key === "other" || accountState.kind === "signedIn" ? (
      <Empty className="px-2 py-6">
        <EmptyHeader>
          <EmptyTitle className="text-xs">{t("noRepositories")}</EmptyTitle>
        </EmptyHeader>
      </Empty>
    ) : (
      <Empty className="px-2 py-6">
        <EmptyHeader>
          <EmptyTitle className="text-xs">
            {accountState.kind === "failed"
              ? t("rail.accountFailedTitle", { host: accountState.host })
              : t("rail.signedOutTitle")}
          </EmptyTitle>
          <EmptyDescription className="text-[11px] wrap-anywhere">
            {accountState.kind === "failed" ? accountState.error : t("rail.signedOutHint")}
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button size="sm" onClick={() => onNavigate(routes.settings())}>
            {accountState.kind === "failed" ? <GearIcon size={16} /> : <MarkGithubIcon size={16} />}
            {accountState.kind === "failed" ? t("rail.openSettings") : t("rail.signInWithGitHub")}
          </Button>
        </EmptyContent>
      </Empty>
    )

  return (
    <SidebarProvider className="h-full min-h-0 w-60 shrink-0" style={{ "--sidebar-width": "15rem" } as CSSProperties}>
      <Sidebar collapsible="none" className="repository-rail bg-transparent">
        <SidebarHeader>
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton
                isActive={!trendingActive && ["mine", "stars"].includes(route.kind)}
                onClick={() => onNavigate(routes.mine())}
                aria-current={!trendingActive && ["mine", "stars"].includes(route.kind) ? "page" : undefined}
              >
                <span>GitCub</span>
              </SidebarMenuButton>
              {/* 「待办」是通知铃铛，和加号并排放在品牌名右侧，不单独占一行 */}
              <SidebarMenuAction
                type="button"
                className="right-8"
                title={t("inbox.title")}
                aria-label={t("inbox.title")}
                aria-current={!trendingActive && route.kind === "inbox" ? "page" : undefined}
                onClick={() => onNavigate(routes.inbox())}
              >
                <BellIcon size={16} />
              </SidebarMenuAction>
              {/* 加号是个菜单：添加已有的，或者新建一个 */}
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <SidebarMenuAction
                      type="button"
                      title={t("rail.addRepository")}
                      aria-label={t("rail.addRepository")}
                    >
                      <PlusIcon size={16} />
                    </SidebarMenuAction>
                  }
                />
                <DropdownMenuContent align="end">
                  <DropdownMenuGroup>
                    <DropdownMenuItem onClick={onAdd}>{t("rail.addRepository")}</DropdownMenuItem>
                    <DropdownMenuItem onClick={onNewRepo}>{t("rail.newRepository")}</DropdownMenuItem>
                  </DropdownMenuGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarHeader>

        {/* 「发现」是和仓库列表并列的目的地（趋势榜看的是网上的仓库），
          所以排在列表上面，不塞进列表的 tab 里。 */}
        <SidebarGroup className="shrink-0">
          <SidebarGroupContent>
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton
                  isActive={trendingActive}
                  type="button"
                  onClick={() => onNavigate(routes.discover())}
                  className="w-full justify-start"
                  aria-current={trendingActive ? "page" : undefined}
                >
                  <FlameIcon size={16} className="shrink-0" />
                  <span className="min-w-0 flex-1 truncate text-left">{t("rail.discover")}</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>

        <div className="shrink-0 px-2 pb-2">
          <InputGroup>
            <InputGroupAddon>
              <SearchIcon size={14} />
            </InputGroupAddon>
            <InputGroupInput
              value={q}
              onChange={(e) => setQ(e.currentTarget.value)}
              placeholder={t("rail.searchRepositories")}
              onKeyDown={(e) => e.key === "Escape" && setQ("")}
            />
          </InputGroup>
        </div>

        <Tabs
          value={tab}
          className="min-h-0 flex-1 gap-0"
          onValueChange={(value) => {
            setTab(value as Tab)
          }}
        >
          <TabsList className="mx-2 mb-2 w-auto shrink-0" aria-label={t("rail.repositories")}>
            {tabs.map((it) => (
              <TabsTrigger key={it.key} value={it.key} title={it.label}>
                {it.icon}
                <span className="sr-only">{it.label}</span>
                <TabAheadBehind states={buckets[it.key].map((entry) => indicatorOf(entry.path))} />
              </TabsTrigger>
            ))}
          </TabsList>
          {tabs.map((it) => (
            <TabsContent key={it.key} value={it.key} className="min-h-0 overflow-hidden">
              {it.key !== "other" && remoteError && <InlineError error={remoteError} />}
              <ScrollArea className="h-full">
                <nav aria-label={it.label}>
                  {buckets[it.key].length === 0 ? (
                    it.key !== "other" && remoteError ? null : (
                      empty(it.key)
                    )
                  ) : (
                    <SidebarGroup>
                      <SidebarGroupContent>
                        <SidebarMenu>{buckets[it.key].map(row)}</SidebarMenu>
                      </SidebarGroupContent>
                    </SidebarGroup>
                  )}
                </nav>
              </ScrollArea>
            </TabsContent>
          ))}
        </Tabs>

        {/* 栏底：用户。设置在它弹出的菜单里——照 alwith-desktop 的
          NavUserDropdownContent。更新卡浮在用户行上方（照 alwith-desktop 的 UpdateStatusButton），
          不挤压列表；就绪时主窗还会自动问一次是否重启。 */}
        <SidebarFooter className="relative">
          <div className="absolute inset-x-2 bottom-full z-20 mb-1 empty:hidden">
            <DesktopUpdateStatus labels={desktopUpdateLabels(i18n.language)} />
          </div>
          <SidebarMenu>
            <SidebarMenuItem>
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <SidebarMenuButton type="button">
                      <Avatar className="size-4">
                        <AvatarImage src={avatarUrl(author?.email)} alt={author?.name ?? ""} />
                        <AvatarFallback>
                          <UserIcon />
                        </AvatarFallback>
                      </Avatar>
                      <span className="min-w-0 flex-1 truncate text-left">{author?.name ?? t("rail.noIdentity")}</span>
                    </SidebarMenuButton>
                  }
                />
                {/* 菜单跟随账号触发行宽度。 */}
                <DropdownMenuContent side="top" align="start" sideOffset={8} className="w-(--anchor-width)">
                  {/* GroupLabel 必须在 Group 里，Base UI 少了它会抛 MenuGroupContext is missing */}
                  <DropdownMenuGroup>
                    {author?.email && (
                      <DropdownMenuLabel className="text-muted-foreground font-normal">
                        {author.email}
                      </DropdownMenuLabel>
                    )}
                    <DropdownMenuItem onClick={() => onNavigate(routes.settings())}>
                      <GearIcon size={16} />
                      {t("prefs.title")}
                      <DropdownMenuShortcut>⌘,</DropdownMenuShortcut>
                    </DropdownMenuItem>
                  </DropdownMenuGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarFooter>
      </Sidebar>
    </SidebarProvider>
  )
}

/** Desktop 3.7.0 仓库列表右键的 Account 子菜单：把仓库改指派给同一实例上另一个已登录的账号。
 *  没得选时（没有托管远端、实例上只有一个账号）不显示；已登出的指派账号照样列出，勾着但不能点。 */
function RepositoryAccountMenu({ repo, remote }: { repo: string; remote: Remote | null }) {
  const { t } = useTranslation()
  const knownHosts = useAppStateStore((store) => store.state?.accountHosts)
  const host = remote ? accountRemoteFor(remote, knownHosts ?? []).host : null
  const assigned = useAppStateStore((store) => store.state?.repositoryAccounts?.[repo] ?? null)
  const additional = useAppStateStore((store) => (host ? store.state?.additionalAccounts?.[host] : undefined))
  const primary = useAccountsStore((store) => {
    const account = host ? store.accounts[host] : undefined
    return account?.login && !account.ignored && !account.unauthorized ? account.login : null
  })
  const items = buildRepositoryAccountMenu(host, assigned, [
    ...new Set([...(primary ? [primary] : []), ...(additional ?? [])])
  ])
  if (!items || !host) return null
  const assign = async (login: string) => {
    const account = { host, login, primary: login === primary && !additional?.includes(login) }
    try {
      await ipc.assignRepositoryAccount(repo, account)
      useAppStateStore
        .getState()
        .update((state) => ({ ...state, repositoryAccounts: { ...state.repositoryAccounts, [repo]: account } }))
    } catch (error) {
      log.error(`Unable to assign @${login} to ${repo}`, error)
    }
  }
  return (
    <>
      <ContextMenuSeparator />
      <ContextMenuSub>
        <ContextMenuSubTrigger>{t("rail.account")}</ContextMenuSubTrigger>
        <ContextMenuSubContent>
          {items.map((item) => (
            <ContextMenuCheckboxItem
              key={item.login}
              checked={item.checked}
              disabled={item.signedOut}
              onClick={() => !item.checked && void assign(item.login)}
            >
              {item.signedOut ? t("rail.loginSignedOut", { login: item.login }) : `@${item.login}`}
            </ContextMenuCheckboxItem>
          ))}
        </ContextMenuSubContent>
      </ContextMenuSub>
    </>
  )
}
