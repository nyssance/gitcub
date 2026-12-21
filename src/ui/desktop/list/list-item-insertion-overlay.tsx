// Desktop MIT port; platform imports adapted to Tauri.
/**
 * This a11y linter is a false-positive as the element is a drop target
 * facilitating our drag and drop functionality for reordering
 */

import classNames from "classnames"
import type { Disposable } from "event-kit"
import * as React from "react"

import { dragAndDropManager } from "../../../lib/drag-and-drop-manager"
import { type DragData, type DragType, DropTargetType } from "../../../models/drag-drop"
import type { RowIndexPath } from "../../../upstream/ui/lib/list/list-row-index-path"

export const InsertionFeedbackType = {
  None: 0,
  Top: 1,
  Bottom: 2
} as const
export type InsertionFeedbackType = (typeof InsertionFeedbackType)[keyof typeof InsertionFeedbackType]

interface IListItemInsertionOverlayProps {
  readonly onDropDataInsertion?: (insertionIndex: RowIndexPath, data: DragData) => void

  readonly itemIndex: RowIndexPath
  readonly dragType: DragType
  readonly forcedFeedbackType: InsertionFeedbackType
  readonly isKeyboardInsertion?: boolean
}

interface IListItemInsertionOverlayState {
  readonly isDragInProgress: boolean
  readonly feedbackType: InsertionFeedbackType
}

/** A component which displays a single commit in a commit list. */
export class ListItemInsertionOverlay extends React.PureComponent<
  React.PropsWithChildren<IListItemInsertionOverlayProps>,
  IListItemInsertionOverlayState
> {
  private onDragStartedDisposable: Disposable | null = null
  private onDragEndedDisposable: Disposable | null = null

  public constructor(props: IListItemInsertionOverlayProps) {
    super(props)

    this.state = {
      isDragInProgress: this.isDragInProgress(),
      feedbackType: InsertionFeedbackType.None
    }
  }

  public override componentDidMount() {
    this.onDragStartedDisposable = dragAndDropManager.onDragStarted(this.updateDragInProgressState)
    this.onDragEndedDisposable = dragAndDropManager.onDragEnded((_dropTarget) => {
      this.updateDragInProgressState()
    })
  }

  public override componentWillUnmount() {
    if (this.onDragStartedDisposable !== null) {
      this.onDragStartedDisposable.dispose()
      this.onDragStartedDisposable = null
    }

    if (this.onDragEndedDisposable !== null) {
      this.onDragEndedDisposable.dispose()
      this.onDragEndedDisposable = null
    }
  }

  public updateDragInProgressState = () => {
    const isDragInProgress = this.isDragInProgress()
    this.setState({
      isDragInProgress,
      feedbackType: isDragInProgress ? this.state.feedbackType : InsertionFeedbackType.None
    })
  }

  public renderInsertionIndicator(feedbackType: InsertionFeedbackType) {
    const isTop = feedbackType === InsertionFeedbackType.Top

    const classes = classNames("list-item-insertion-indicator", {
      top: isTop,
      bottom: !isTop
    })

    return (
      <>
        <div className={`${classes} darwin-circle`} />
        <div className={`${classes} darwin-line`} />
      </>
    )
  }

  public override render() {
    // Only render top and bottom elements while dragging, otherwise those
    // elements will prevent clicks on them (and therefore starting dragging
    // from them).
    return (
      <div className="list-item-insertion-overlay">
        {this.renderTopElements()}
        {this.props.children}
        {this.renderBottomElements()}
      </div>
    )
  }

  private renderTopElements() {
    if (this.props.isKeyboardInsertion === true) {
      return (
        this.props.forcedFeedbackType === InsertionFeedbackType.Top &&
        this.renderInsertionIndicator(InsertionFeedbackType.Top)
      )
    }

    if (!this.state.isDragInProgress) {
      return null
    }

    return (
      <>
        <div
          className="list-insertion-point top"
          onMouseEnter={this.getOnInsertionAreaMouseEnter(InsertionFeedbackType.Top)}
          onMouseLeave={this.onInsertionAreaMouseLeave}
          onMouseUp={this.onInsertionAreaMouseUp}
        />
        {this.state.feedbackType === InsertionFeedbackType.Top &&
          this.renderInsertionIndicator(InsertionFeedbackType.Top)}
      </>
    )
  }

  private renderBottomElements() {
    if (this.props.isKeyboardInsertion === true) {
      return (
        this.props.forcedFeedbackType === InsertionFeedbackType.Bottom &&
        this.renderInsertionIndicator(InsertionFeedbackType.Bottom)
      )
    }

    if (!this.state.isDragInProgress) {
      return null
    }

    return (
      <>
        {this.state.feedbackType === InsertionFeedbackType.Bottom &&
          this.renderInsertionIndicator(InsertionFeedbackType.Bottom)}
        <div
          className="list-insertion-point bottom"
          onMouseEnter={this.getOnInsertionAreaMouseEnter(InsertionFeedbackType.Bottom)}
          onMouseLeave={this.onInsertionAreaMouseLeave}
          onMouseUp={this.onInsertionAreaMouseUp}
        />
      </>
    )
  }

  private isDragInProgress() {
    return dragAndDropManager.isDragOfTypeInProgress(this.props.dragType)
  }

  private getOnInsertionAreaMouseEnter(feedbackType: InsertionFeedbackType) {
    return (_event: React.MouseEvent) => {
      this.switchToInsertionFeedbackType(feedbackType)
    }
  }

  private onInsertionAreaMouseLeave = (_event: React.MouseEvent) => {
    this.switchToInsertionFeedbackType(InsertionFeedbackType.None)
  }

  private switchToInsertionFeedbackType(feedbackType: InsertionFeedbackType) {
    if (feedbackType !== InsertionFeedbackType.None && !this.state.isDragInProgress) {
      return
    }

    this.setState({ feedbackType })

    if (feedbackType === InsertionFeedbackType.None) {
      dragAndDropManager.emitLeaveDropTarget()
    } else if (this.state.isDragInProgress && dragAndDropManager.dragData !== null) {
      dragAndDropManager.emitEnterDropTarget({
        type: DropTargetType.ListInsertionPoint,
        data: dragAndDropManager.dragData,
        index: this.props.itemIndex
      })
    }
  }

  private onInsertionAreaMouseUp = () => {
    if (
      !this.state.isDragInProgress ||
      this.state.feedbackType === InsertionFeedbackType.None ||
      dragAndDropManager.dragData === null
    ) {
      return
    }

    if (this.props.onDropDataInsertion !== undefined) {
      let index = this.props.itemIndex

      if (this.state.feedbackType === InsertionFeedbackType.Bottom) {
        index = {
          ...index,
          row: index.row + 1
        }
      }
      this.props.onDropDataInsertion(index, dragAndDropManager.dragData)
    }

    this.switchToInsertionFeedbackType(InsertionFeedbackType.None)
  }
}
