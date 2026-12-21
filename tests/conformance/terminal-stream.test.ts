// From Desktop app/test/unit/git/create-terminal-stream-test.ts (MIT), removed upstream in a48546f1d
// with its unused JS stream. Kept because it drives the Rust terminal filter the Git runner uses.
import assert from "node:assert"
import { createReadStream } from "node:fs"
import { Readable } from "node:stream"
import { describe, it } from "node:test"

import { getFixturePath } from "./fixtures"
import { createTerminalStream } from "./terminal"

void describe("terminal-stream", () => {
  void it("can handle git clone progress", async () => {
    const ts = createTerminalStream()
    createReadStream(getFixturePath("clone-with-progress-output")).pipe(ts)
    const actual = await Readable.from(ts)
      .toArray()
      .then((chunks) => chunks.join(""))
    const expected =
      `Cloning into 'linux'...\n` +
      `remote: Enumerating objects: 10460179, done.        \n` +
      `remote: Counting objects: 100% (165/165), done.        \n` +
      `remote: Compressing objects: 100% (106/106), done.        \n` +
      `remote: Total 10460179 (delta 94), reused 70 (delta 59), pack-reused 10460014 (from 1)        \n` +
      `Receiving objects: 100% (10460179/10460179), 5.05 GiB | 8.72 MiB/s, done.\n` +
      `Resolving deltas: 100% (8517403/8517403), done.\n` +
      `Updating files: 100% (86676/86676), done.\n`

    assert.equal(actual, expected)
  })

  void it("can handle all kinds of chunk sizes", async () => {
    const ts = createTerminalStream()
    const buf = Buffer.alloc(2048)
    buf.fill("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789")
    const buffers = new Array<Buffer>()

    const outputPromise = Readable.from(ts)
      .toArray()
      .then((chunks) => chunks.join(""))

    for (let i = 1; i < 2048; i++) {
      ts.write(buf.subarray(0, i))
      buffers.push(buf.subarray(0, i))
    }

    for (let i = 2048; i > 0; i--) {
      ts.write(buf.subarray(0, i))
      buffers.push(buf.subarray(0, i))
    }

    ts.end()

    const actual = await outputPromise
    const expected = Buffer.concat(buffers).toString()

    assert.equal(actual, expected)
  })

  void it("can handle empty buffers", async () => {
    const ts = createTerminalStream()

    const outputPromise = Readable.from(ts)
      .toArray()
      .then((chunks) => chunks.join(""))

    ts.write(Buffer.alloc(0))
    ts.end()

    const actual = await outputPromise
    const expected = ""

    assert.equal(actual, expected)
  })
})
