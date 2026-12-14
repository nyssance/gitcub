// Desktop MIT port; platform imports adapted to Tauri.

import classNames from "classnames"
import * as React from "react"

import { enableAccessibleListToolTips } from "../../lib/desktop-features"
import i18n from "../../lib/i18n"
import { createObservableRef } from "../../lib/ui/observable-ref"
import { getWorktreeDescription, getWorktreeDisplayName, type WorktreeEntry } from "../../models/worktree"
import type { IMatches } from "../../upstream/lib/fuzzy-find"
import { HighlightText } from "../desktop/highlight-text"
import { Tooltip } from "../desktop/tooltip"
import { Octicon } from "../octicons"
import * as octicons from "../octicons/octicons.generated"

interface IWorktreeListItemProps {
  readonly worktree: WorktreeEntry
  readonly isCurrentWorktree: boolean
  readonly matches: IMatches
}

/**
 * Renders the tooltip content for a worktree list item.
 *
 * Shows the full worktree name (including a missing indicator when prunable),
 * the full path on disk, and the branch name or full HEAD commit SHA when
 * detached.
 */
export function renderWorktreeListItemTooltip(worktree: WorktreeEntry): React.JSX.Element {
  return (
    <div className="worktree-list-item-tooltip list-item-tooltip">
      <div>
        <div className="label">{i18n.t("desktopUI.name")}</div>
        <div className="value">
          {getWorktreeDisplayName(worktree)}
          {worktree.isPrunable && " (missing)"}
        </div>
      </div>
      <div>
        <div className="label">{i18n.t("desktopUI.path")}</div>
        <div className="value">{worktree.path}</div>
      </div>
      {(worktree.branch || worktree.head) && (
        <div>
          <div className="label">{worktree.branch ? i18n.t("desktopUI.branch") : i18n.t("desktopUI.commit")}</div>
          <div className="value">{worktree.branch ? getWorktreeDescription(worktree) : worktree.head}</div>
        </div>
      )}
    </div>
  )
}

export class WorktreeListItem extends React.Component<IWorktreeListItemProps> {
  private readonly listItemRef = createObservableRef<HTMLDivElement>()

  public override render() {
    const { worktree, isCurrentWorktree, matches } = this.props
    const name = getWorktreeDisplayName(worktree)
    const description = getWorktreeDescription(worktree)
    const isMissing = worktree.isPrunable
    const icon = isCurrentWorktree ? octicons.check : isMissing ? octicons.alert : octicons.fileDirectory
    const className = classNames("worktrees-list-item", {
      "current-worktree": isCurrentWorktree,
      "missing-worktree": isMissing
    })

    return (
      <div className={className} ref={this.listItemRef}>
        <Tooltip target={this.listItemRef} disabled={enableAccessibleListToolTips()}>
          {renderWorktreeListItemTooltip(worktree)}
        </Tooltip>
        <Octicon className="icon" symbol={icon} />
        <div className="name">
          <HighlightText text={name} highlight={matches.title} />
        </div>
        {isMissing && <div className="missing-indicator">(missing)</div>}
        <div className="description">{description}</div>
      </div>
    )
  }
}
