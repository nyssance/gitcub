import { AlertIcon, FilterIcon } from "@primer/octicons-react"
import { AnimatePresence, motion } from "motion/react"
import { useEffect, useMemo, useState } from "react"
import { useTranslation } from "react-i18next"

import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from "@/components/ui/dropdown-menu"
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Separator } from "@/components/ui/separator"
import { useChangesStore } from "@/features/changes/store"
import { useEmojiStore } from "@/features/emoji/store"
import type { IMentionableUser } from "@/lib/databases/github-user-database"
import { applyFilters, hasActiveFilters, isCommittingFileHiddenByFilter } from "@/lib/desktop-filter-changes"
import { appStatus } from "@/lib/desktop-status"
import type { CommitOptions, Issue, Remote } from "@/models/app-state"
import { emptyChangesFilter, type IChangesListItem } from "@/models/changes-filter"
import type { Commit } from "@/models/commit"
import type { FileChange } from "@/models/repo-status"
import { UndoCommit } from "@/ui/changes/undo-commit"
import { LinkButton } from "@/ui/desktop/link-button"
import { hasUnresolvedConflicts, isConflictedFile } from "@/upstream/lib/status"
import { DiffSelectionType } from "@/upstream/models/diff/diff-selection"

import { DesktopCommitForm } from "./desktop-commit-form"
import { ChangesFileList } from "./file-list"

interface Props {
  filterVisible?: boolean
  repo: string
  selectionOf: (path: string) => import("@/upstream/models/diff").DiffSelection | null
  changes: FileChange[]
  branch: string | null
  selected: string | null
  selectedPaths?: readonly string[]
  onSelectionChange?: (paths: string[]) => void
  onDiscardMany?: (paths: string[]) => void
  includeOf: (path: string) => DiffSelectionType
  onSelect: (path: string) => void
  onIncludeChange: (path: string, include: boolean) => void
  onToggleAll: (include: boolean) => void
  onDiscard: (path: string) => void
  /** 右键菜单的「加进 .gitignore」：files 是按字面量的路径（含 `/目录`），rule 是 `*.ext` 规则 */
  onIgnore?: (kind: "files" | "rule", patterns: string[]) => void
  /** 变基冲突中：右键菜单只剩复制、显示、打开（Desktop rebaseConflictState） */
  rebaseConflict?: boolean
  /** 设置里选的编辑器名，给右键菜单的「用 … 打开」 */
  externalEditorLabel?: string | null
  /** 逐行追溯这个文件 */
  onBlame: (path: string) => void
  /** 切到 History，只列改过这个文件的提交 */
  onShowHistory?: (path: string) => void
  /** 提交人邮箱，用来生成头像首字母 */
  author?: { name: string; email: string }
  /** 写提交信息时 `#` 能补全的 issue 号 */
  issues: Issue[]
  /** `@` 补全与共同作者候选 */
  mentionables?: IMentionableUser[]
  /** 当前仓库的托管远端：决定候选头像用哪个账号 */
  remote?: Remote | null
  onCommit: (summary: string, description: string, options: CommitOptions) => Promise<boolean>
  /** 撤销上一次提交：提交没了，改动退回暂存区 */
  onUndoCommit: () => void
  /** Desktop mostRecentLocalCommit：还没推送的最新提交，底部撤销栏显示它 */
  mostRecentLocalCommit?: Commit | null
  /** Desktop isPushPullFetchInProgress：推拉获取进行中撤销按钮禁用 */
  isPushPullFetchInProgress?: boolean
  /** 修订上一次提交：把当前填的标题/描述覆盖上去 */
  onAmend: (summary: string, description: string) => Promise<boolean>
}

/** Changes 标签页。
 *
 * 列表和提交框沿用 Desktop 的 changes-list-container；工具栏按项目偏好合并为单行：
 *   .changes-list-container
 *     > 单行工具栏：全选、搜索、计数、筛选
 *     > .list        flex-grow:1; height:100%; overflow:hidden
 *     > 提交框
 * 高度靠这套规则成立，不再自己拼 min-h-0 链。 */
export function ChangesSidebar({
  filterVisible = true,
  repo,
  selectionOf,
  changes,
  branch,
  selected,
  selectedPaths,
  onSelectionChange,
  onDiscardMany,
  includeOf,
  onSelect,
  onIncludeChange,
  onToggleAll,
  onDiscard,
  onIgnore,
  rebaseConflict,
  externalEditorLabel,
  onBlame,
  onShowHistory,
  onCommit,
  onUndoCommit,
  mostRecentLocalCommit = null,
  isPushPullFetchInProgress = false,
  onAmend,
  author,
  issues,
  mentionables = [],
  remote = null
}: Props) {
  const { t } = useTranslation()
  const emoji = useEmojiStore((s) => s.emoji)
  const amendRequested = useChangesStore((s) => s.amendRequest === repo)
  const undoRequested = useChangesStore((s) => s.undoRequest === repo)
  const consumeAmendRequest = useChangesStore((s) => s.consumeAmendRequest)
  const consumeUndoRequest = useChangesStore((s) => s.consumeUndoRequest)
  const [amending, setAmending] = useState(false)
  const [isCommitting, setIsCommitting] = useState(false)
  const [filters, setFilters] = useState(emptyChangesFilter)
  useEffect(() => {
    if (!filterVisible) setFilters(emptyChangesFilter)
  }, [filterVisible])
  const items = useMemo(
    () =>
      new Map<string, IChangesListItem>(
        changes.map((file) => [
          file.path,
          {
            id: file.path,
            text: [file.path],
            change: {
              isIncludedInCommit: () => includeOf(file.path) === DiffSelectionType.All,
              isExcludedFromCommit: () => includeOf(file.path) === DiffSelectionType.None,
              isNew: () => file.change === "added",
              isUntracked: () => file.kind === "untracked",
              isModified: () => file.change === "modified",
              isDeleted: () => file.change === "deleted"
            }
          }
        ])
      ),
    [changes, includeOf]
  )
  const query = filters.filterText.toLowerCase()
  const shownItems = useMemo(
    () =>
      new Map(
        [...items].filter(([path, item]) => path.toLowerCase().includes(query) && applyFilters(item, true, filters))
      ),
    [items, query, filters]
  )
  const shown = changes.filter((file) => shownItems.has(file.path))
  useEffect(() => {
    if (!selectedPaths || !onSelectionChange) return
    const visible = selectedPaths.filter((path) => shownItems.has(path))
    if (visible.length !== selectedPaths.length) onSelectionChange(visible)
  }, [selectedPaths, onSelectionChange, shownItems])
  const committing = changes.filter((file) => includeOf(file.path) !== DiffSelectionType.None)
  const hiddenSelected = isCommittingFileHiddenByFilter(
    committing.map((file) => file.path),
    shownItems,
    changes.length,
    filters
  )
  // Desktop changes-list-filter-options getFilterCounts：数的是当前筛选后列表里的文件
  const shownChanges = [...shownItems.values()].map((item) => item.change)
  const filterOptions = [
    ["isIncludedInCommit", "changes.includedInCommit", shownChanges.filter((c) => c.isIncludedInCommit()).length],
    ["isExcludedFromCommit", "changes.excludedFromCommit", shownChanges.filter((c) => c.isExcludedFromCommit()).length],
    ["isNewFile", "changes.newFiles", shownChanges.filter((c) => c.isNew() || c.isUntracked()).length],
    ["isModifiedFile", "changes.modifiedFiles", shownChanges.filter((c) => c.isModified()).length],
    ["isDeletedFile", "changes.deletedFiles", shownChanges.filter((c) => c.isDeleted()).length]
  ] as const
  const activeFiltersCount = filterOptions.filter(([key]) => filters[key]).length
  const states = changes.map((c) => includeOf(c.path))
  const on = states.filter((s) => s !== DiffSelectionType.None).length
  // Desktop getIncludeAllState：没有文件时算全选（勾上、但禁用）
  const allChecked = states.every((s) => s === DiffSelectionType.All)
  const partial = on > 0 && !allChecked
  // 还带着冲突标记的文件不能提交——否则 `<<<<<<<` 就进历史了。原版同理。
  const unresolved = changes.filter((file) => {
    const status = appStatus(file)
    return isConflictedFile(status) && hasUnresolvedConflicts(status)
  })
  // 筛选选项：原版放在筛选框左侧；筛选框隐藏时挪到全选行右侧。Desktop 的筛选菜单只有筛选项与清除
  const filterMenu = (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            size="icon-xs"
            variant={hasActiveFilters(filters) ? "secondary" : "ghost"}
            aria-label={
              activeFiltersCount > 0
                ? t("changes.filterOptionsApplied", { count: activeFiltersCount })
                : t("changes.filterOptions")
            }
            title={
              activeFiltersCount > 0
                ? t("changes.filterOptionsApplied", { count: activeFiltersCount })
                : t("changes.filterOptions")
            }
          />
        }
      >
        <FilterIcon />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-52">
        <DropdownMenuGroup>
          <DropdownMenuLabel>{t("changes.filterOptions")}</DropdownMenuLabel>
          {filterOptions.map(([key, label, count]) => (
            <DropdownMenuCheckboxItem
              key={key}
              checked={filters[key]}
              onCheckedChange={(checked) => setFilters({ ...filters, [key]: checked })}
            >
              {t(label, { count })}
            </DropdownMenuCheckboxItem>
          ))}
        </DropdownMenuGroup>
        {/* 原版只有筛选生效时才显示「Clear filters」 */}
        {activeFiltersCount > 0 && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuItem onClick={() => setFilters(emptyChangesFilter)}>
                {t("changes.clearFilters")}
              </DropdownMenuItem>
            </DropdownMenuGroup>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
  return (
    <div className="changes-list-container">
      {/* 原版 filter-changes-list renderFilterRow：.header 底色 box-alt、底边线；
          上一行筛选选项与筛选框，下一行全选框与「N changed files」 */}
      <div className="flex shrink-0 flex-col gap-1 border-b bg-(--box-alt) px-2.5 py-1">
        {filterVisible && (
          <div className="flex min-w-0 items-center gap-1.5">
            {filterMenu}
            <Input
              value={filters.filterText}
              onChange={(event) => setFilters({ ...filters, filterText: event.currentTarget.value })}
              placeholder={t("changes.filter")}
              aria-label={t("changes.filter")}
              className="h-7 min-w-16 flex-1"
            />
          </div>
        )}
        <div className="flex h-[21px] min-w-0 items-center gap-2">
          <Label className="min-w-0 flex-1 text-xs font-normal">
            <Checkbox
              checked={allChecked}
              indeterminate={partial}
              disabled={changes.length === 0 || rebaseConflict}
              onCheckedChange={onToggleAll}
              aria-label={t("changes.toggleAll")}
            />
            <span className="truncate">
              {shown.length === changes.length
                ? t("changes.fileCount", { count: changes.length })
                : t("changes.fileCountFiltered", { shown: shown.length, total: changes.length })}
            </span>
          </Label>
          {!filterVisible && filterMenu}
        </div>
      </div>

      <div className="list-scroller">
        {/* Desktop renderNoChanges：没有筛选条件时列表留空（右侧 NoChanges 已说明），有筛选才提示并给清除按钮 */}
        {shown.length === 0 && hasActiveFilters(filters) && (
          <Empty>
            <EmptyHeader>
              <EmptyTitle>{t("changes.noFilterResults")}</EmptyTitle>
            </EmptyHeader>
            <Button size="sm" variant="outline" onClick={() => setFilters(emptyChangesFilter)}>
              {t("changes.clearFilters")}
            </Button>
          </Empty>
        )}
        {shown.length > 0 && (
          <ChangesFileList
            repo={repo}
            files={shown}
            selectedPaths={selectedPaths}
            onSelectionChange={onSelectionChange}
            onDiscardMany={onDiscardMany}
            selected={selected}
            includeOf={includeOf}
            onSelect={onSelect}
            onIncludeChange={onIncludeChange}
            onDiscard={onDiscard}
            onIgnore={onIgnore}
            rebaseConflict={rebaseConflict}
            externalEditorLabel={externalEditorLabel}
            onBlame={onBlame}
            onShowHistory={onShowHistory}
          />
        )}
      </div>

      {/* 原版 `.hidden-changes-warning`：筛选藏起了将要提交的文件时，在提交框上方提醒并给出调整入口；
          提交时的确认框（showPromptForCommittingFileHiddenByFilter）照旧 */}
      {hiddenSelected && (
        <div
          id="hidden-changes-warning"
          className="hidden-changes-warning relative z-10 -mb-px shrink-0 border-y px-2.5 py-[5px] leading-normal"
        >
          <AlertIcon size={16} className="mr-[5px] inline-block align-text-bottom" />
          <span className="sr-only">{t("changes.warningPrefix")}</span>
          <span>{t("changes.hiddenChangesWarning")} </span>
          <LinkButton onClick={() => setFilters(emptyChangesFilter)}>
            {t("changes.adjustFilters", { count: committing.length })}
          </LinkButton>
        </div>
      )}
      <Separator />
      <DesktopCommitForm
        amendRequested={amendRequested}
        onAmendRequestHandled={consumeAmendRequest}
        undoRequested={undoRequested}
        onUndoRequestHandled={consumeUndoRequest}
        repo={repo}
        branch={branch}
        changes={changes}
        includeOf={includeOf}
        selectionOf={selectionOf}
        author={author}
        issues={issues}
        mentionables={mentionables}
        remote={remote}
        hiddenSelected={hiddenSelected}
        unresolved={unresolved.length > 0}
        onCommit={onCommit}
        onAmend={onAmend}
        onAmendingChange={setAmending}
        onCommittingChange={setIsCommitting}
      />
      {/* Desktop renderUndoCommit：变基冲突中不显示；带标签的提交、修订中也不显示（撤销后标签仍指着它） */}
      <AnimatePresence initial={false}>
        {!rebaseConflict && mostRecentLocalCommit?.tags.length === 0 && !amending && (
          <motion.div
            key="undo"
            className="overflow-hidden"
            initial={{ maxHeight: 0 }}
            animate={{ maxHeight: 200, transition: { duration: 0.5, ease: "easeIn" } }}
            exit={{ maxHeight: 0, transition: { duration: 0.5, ease: "easeOut" } }}
          >
            <UndoCommit
              isPushPullFetchInProgress={isPushPullFetchInProgress}
              commit={mostRecentLocalCommit}
              onUndo={onUndoCommit}
              emoji={emoji}
              isCommitting={isCommitting}
            />
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}
