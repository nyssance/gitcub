import assert from "node:assert/strict"
import { it } from "node:test"

import { pollDeviceAuthorization } from "../../src/lib/device-authorization"
import type { PollStatus } from "../../src/models/app-state"

void it("honors slow_down and the expiry deadline", async () => {
  let time = 0
  const waits: number[] = []
  let calls = 0
  const outcome = await pollDeviceAuthorization(
    { interval: 2, expiresIn: 10 },
    () => {
      calls++
      return Promise.resolve("slowDown")
    },
    new AbortController().signal,
    () => time,
    (delay) => {
      waits.push(delay)
      time += delay
      return Promise.resolve()
    }
  )
  assert.equal(outcome, "expired")
  assert.deepEqual(waits, [2000, 7000, 1000])
  assert.equal(calls, 2)
})
void it("closing sign-in prevents another poll", async () => {
  const attempt = new AbortController()
  let calls = 0
  await assert.rejects(
    pollDeviceAuthorization(
      { interval: 1, expiresIn: 60 },
      () => {
        calls++
        return Promise.resolve("done")
      },
      attempt.signal,
      () => 0,
      () => {
        attempt.abort()
        return Promise.resolve()
      }
    ),
    { name: "AbortError" }
  )
  assert.equal(calls, 0)
})
void it("a cancelled in-flight response cannot report successful sign-in", async () => {
  const attempt = new AbortController()
  await assert.rejects(
    pollDeviceAuthorization(
      { interval: 1, expiresIn: 60 },
      () => {
        attempt.abort()
        return Promise.resolve("done")
      },
      attempt.signal,
      () => 0,
      async () => {}
    ),
    { name: "AbortError" }
  )
})

void it("cancellation settles even if an in-flight native poll never responds", async () => {
  const attempt = new AbortController()
  const entered = Promise.withResolvers<void>()
  const native = Promise.withResolvers<PollStatus>()
  const result = pollDeviceAuthorization(
    { interval: 1, expiresIn: 60 },
    () => {
      entered.resolve()
      return native.promise
    },
    attempt.signal,
    () => 0,
    async () => {}
  )
  const rejected = assert.rejects(result, { name: "AbortError" })
  await entered.promise
  attempt.abort()
  await rejected
  native.resolve("done")
})

void it("already cancelled sign-in performs no work", async () => {
  const attempt = new AbortController()
  attempt.abort()
  await assert.rejects(
    pollDeviceAuthorization(
      { interval: 1, expiresIn: 60 },
      () => Promise.try(() => assert.fail("must not poll")),
      attempt.signal
    ),
    { name: "AbortError" }
  )
})
