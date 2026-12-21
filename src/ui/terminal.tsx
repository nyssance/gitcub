// Desktop MIT port; platform imports adapted to Tauri.
import { type ITerminalInitOnlyOptions, type ITerminalOptions, Terminal as XTermTerminal } from "@xterm/xterm"
// Desktop _vendor.scss imports the same stylesheet globally; it ships with this lazily loaded chunk here
import "@xterm/xterm/css/xterm.css"
import React from "react"

import type { TerminalOutput } from "../lib/git-execution"
import { getMonospaceFontFamily } from "./get-monospace-font-family"

export const defaultTerminalOptions: Readonly<ITerminalOptions> = {
  convertEol: true,
  fontFamily: getMonospaceFontFamily(),
  fontSize: 12,
  screenReaderMode: true
}

export type TerminalProps = ITerminalOptions &
  ITerminalInitOnlyOptions & {
    readonly terminalOutput?: TerminalOutput
    readonly hideCursor?: boolean
  }

export class Terminal extends React.Component<TerminalProps> {
  private terminalRef = React.createRef<HTMLDivElement>()
  private terminal: XTermTerminal | null = null

  public get Terminal() {
    return this.terminal
  }

  public write(data: TerminalOutput) {
    if (Array.isArray(data)) {
      // Preserve the original Desktop implementation and contract.
      data.forEach((chunk) => this.terminal?.write(chunk))
    } else {
      this.terminal?.write(data)
    }
  }

  public override componentWillUnmount(): void {
    this.terminal?.dispose()
  }

  public override componentDidMount() {
    const { terminalOutput, hideCursor, ...initOpts } = this.props
    this.terminal = new XTermTerminal({
      ...defaultTerminalOptions,
      ...initOpts,

      rows: this.props.rows ?? 20,
      cols: this.props.cols ?? 80
    })

    this.terminal.attachCustomKeyEventHandler((key: KeyboardEvent) => {
      if (key.key === "Tab") {
        // We don't want to handle tab key events in the terminal as it
        // breaks tab navigation in the app. The terminal is read only and
        // doesn't support tab input, so we can safely ignore it.
        return false
      }
      return true
    })

    if (this.terminalRef.current) {
      this.terminal.open(this.terminalRef.current)

      if (hideCursor !== false) {
        this.terminal.write("\x1b[?25l") // hide cursor
        if (terminalOutput) {
          this.write(terminalOutput)
        }
      }
    }
  }

  public override render() {
    return <div ref={this.terminalRef}></div>
  }
}
