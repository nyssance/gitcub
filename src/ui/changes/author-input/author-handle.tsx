// Preserve Desktop generic event and virtualized-row contracts.

// Desktop MIT port; platform imports adapted to Tauri.
import classNames from "classnames"
import React from "react"

import { Badge } from "@/components/ui/badge"
import { Button as StandardButton } from "@/components/ui/button"

import { createObservableRef } from "../../../lib/ui/observable-ref"
import { type Author, isKnownAuthor } from "../../../upstream/models/author"
import { Tooltip } from "../../desktop/tooltip"
import { Octicon, syncClockwise } from "../../octicons"
import * as octicons from "../../octicons/octicons.generated"
import { getDisplayTextForAuthor, getFullTextForAuthor } from "./author-text"

interface IAuthorHandleProps {
  /** Author to render */
  readonly author: Author

  /** Index of the author in the list of added authors */
  readonly index: number

  /** Whether the author is focused */
  readonly isFocused: boolean

  /** Whether the author is the last author in the list of added authors */
  readonly isLastAuthor: boolean

  /** Whether the author is the first author in the list of added authors */
  readonly isFirstAuthor: boolean

  /** Whether the container element has the focus within it */
  readonly isFocusWithinContainer: boolean

  /** Whether the input element has the focus */
  readonly isInputFocused: boolean

  /** Callback to invoke when the user presses a key */
  readonly onKeyDown: (index: number, event: React.KeyboardEvent<HTMLElement>) => void

  /** Callback to invoke when the user clicks on the author */
  readonly onHandleClick: (index: number, event: React.MouseEvent<HTMLElement>) => void

  /** Callback to invoke when the user clicks on the remove button */
  readonly onRemoveClick: (index: number, event: React.MouseEvent<HTMLElement>) => void

  /** Callback to invoke when the user focuses on the author */
  readonly onFocus: (index: number, event: React.FocusEvent<HTMLElement>) => void
}

export class AuthorHandle extends React.Component<IAuthorHandleProps> {
  private readonly containerRef = createObservableRef<HTMLDivElement>()

  private getAriaLabel() {
    const { author } = this.props
    if (isKnownAuthor(author)) {
      return `${getFullTextForAuthor(author)} press backspace or delete to remove`
    }

    const isError = author.state === "error"
    const stateAriaLabel = isError ? "user not found" : "searching"
    return `${author.username}, ${stateAriaLabel}, press backspace or delete to remove`
  }

  private getClassName() {
    const { author, isFocused } = this.props
    const classNamesArr: Array<string | Record<string, boolean>> = ["handle", { focused: isFocused }]
    if (!isKnownAuthor(author)) {
      const isError = author.state === "error"
      classNamesArr.push({ progress: !isError, error: isError })
    }
    return classNames(classNamesArr)
  }

  private getTitle() {
    const { author } = this.props

    if (isKnownAuthor(author)) {
      return undefined
    }

    return author.state === "error"
      ? `Could not find user with username ${author.username}`
      : `Searching for @${author.username}`
  }

  private getTabIndex() {
    const { isFocusWithinContainer, isFocused, isLastAuthor, isFirstAuthor, isInputFocused } = this.props
    // If the component is not focused, then only the first author should be
    // focusable
    if (!isFocusWithinContainer) {
      return isFirstAuthor ? 0 : -1
    }

    // If the author is focused already, then it should be focusable
    if (isFocused) {
      return 0
    }

    // Otherwise, if the input is focused, then only the last author should be
    // focusable in order to leave the input with shift+tab
    return isLastAuthor && isInputFocused ? 0 : -1
  }

  public override render() {
    const { author, isFocused } = this.props
    const title = this.getTitle()

    return (
      <Badge
        render={<div />}
        variant={!isKnownAuthor(author) && author.state === "error" ? "destructive" : "secondary"}
        className={this.getClassName()}
        role="option"
        aria-label={this.getAriaLabel()}
        aria-selected={isFocused}
        onKeyDown={this.onKeyDown}
        onClick={this.onHandleClick}
        tabIndex={this.getTabIndex()}
        ref={this.containerRef}
        onFocus={this.onFocus}
      >
        {title && <Tooltip target={this.containerRef}>{this.getTitle()}</Tooltip>}
        <span aria-hidden="true">{getDisplayTextForAuthor(author)}</span>
        {!isKnownAuthor(author) && (
          <Octicon
            className={classNames("icon", { spin: author.state !== "error" })}
            symbol={author.state === "error" ? octicons.stop : syncClockwise}
          />
        )}
        <StandardButton
          variant="ghost"
          size="icon-xs"
          aria-label={`Remove ${getDisplayTextForAuthor(author)}`}
          type="button"
          onClick={this.onRemoveClick}
          tabIndex={-1}
        >
          <Octicon className="delete" symbol={octicons.x} />
        </StandardButton>
      </Badge>
    )
  }

  private onKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    this.props.onKeyDown(this.props.index, event)
  }

  private onRemoveClick = (event: React.MouseEvent<HTMLElement>) => {
    event.preventDefault()
    this.props.onRemoveClick(this.props.index, event)
  }

  private onHandleClick = (event: React.MouseEvent<HTMLElement>) => {
    if (event.isDefaultPrevented()) {
      return
    }

    this.props.onHandleClick(this.props.index, event)
  }

  private onFocus = (event: React.FocusEvent<HTMLElement>) => {
    this.props.onFocus(this.props.index, event)
  }
}
