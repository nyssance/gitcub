// Desktop MIT port; platform imports adapted to Tauri.
import * as React from "react"

import { formatCompactNumber } from "../../lib/format-number"

interface IFilesChangedBadgeProps {
  readonly filesChangedCount: number
}

/** Displays number of files that have changed */
// Preserve the original Desktop component contract.
export class FilesChangedBadge extends React.Component<IFilesChangedBadgeProps, Record<string, never>> {
  public override render() {
    return <span className="counter">{formatCompactNumber(this.props.filesChangedCount)}</span>
  }
}
