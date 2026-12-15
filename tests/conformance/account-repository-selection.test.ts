// The scenarios of Desktop app/test/unit/account-repositories-test.ts (a48546f1d) on GitCub's own
// model: repositories are paths, an assignment is `{ host, login }`.
import assert from "node:assert/strict"
import { describe, it } from "node:test"

import {
  buildRepositoryAccountMenu,
  getAccountRepositoryChanges,
  getInitialAccountRepositorySelection,
  getRepositoriesForAccountHost,
  getRepositoryAssignment,
  isAssignedAccountSignedIn,
  matchesAccountRepositoryFilter
} from "../../src/lib/account-repository-selection"

const mona = { host: "github.com", login: "mona", primary: true }
const hubot = { host: "github.com", login: "hubot", primary: false }
const remotes = {
  "/work/zeta": { host: "github.com", owner: "desktop", name: "zeta" },
  "/work/Alpha": { host: "github.com", owner: "desktop", name: "alpha" },
  "/work/other-host": { host: "gitlab.com", owner: "group", name: "project" },
  "/work/local-only": null,
  "/work/beta": { host: "github.com", owner: "desktop", name: "beta" }
}
const repositories = Object.keys(remotes)
const assignments = { "/work/zeta": mona, "/work/beta": hubot }
const hostRepositories = () =>
  getRepositoriesForAccountHost(repositories, remotes, ["github.com", "gitlab.com"], assignments, mona)

describe("account repository selection", () => {
  it("lists the repositories on the account's host sorted by name", () => {
    assert.deepEqual(
      hostRepositories().map(repository => [repository.name, repository.fullName, repository.assigned?.login ?? null]),
      [
        ["Alpha", "desktop/alpha", null],
        ["beta", "desktop/beta", "hubot"],
        ["zeta", "desktop/zeta", "mona"]
      ]
    )
  })

  it("initially selects unassigned repositories and those assigned to the account", () => {
    assert.deepEqual(
      [...getInitialAccountRepositorySelection(hostRepositories(), { host: "GitHub.com", login: "MONA" })].toSorted(),
      ["/work/Alpha", "/work/zeta"]
    )
  })

  it("assigns selected repositories, clears deselected ones of the account, and keeps the rest", () => {
    assert.deepEqual(getAccountRepositoryChanges(hostRepositories(), mona, new Set(["/work/Alpha", "/work/beta"])), [
      { path: "/work/Alpha", account: mona },
      { path: "/work/beta", account: mona },
      { path: "/work/zeta", account: null }
    ])
    // Nothing changes when the selection matches the current assignment.
    assert.deepEqual(getAccountRepositoryChanges(hostRepositories(), mona, new Set(["/work/zeta"])), [])
  })

  it("describes each repository relative to the managed account", () => {
    const [alpha, beta, zeta] = hostRepositories()
    assert.equal(getRepositoryAssignment(alpha!, mona), "unassigned")
    assert.equal(getRepositoryAssignment(beta!, mona), "other-account")
    assert.equal(getRepositoryAssignment(zeta!, mona), "this-account")
    assert.equal(isAssignedAccountSignedIn(beta!, [mona]), false)
    assert.equal(isAssignedAccountSignedIn(beta!, [mona, hubot]), true)
  })

  it("filters by folder name, full name, or path", () => {
    const [alpha] = hostRepositories()
    assert.equal(matchesAccountRepositoryFilter(alpha!, "alp"), true)
    assert.equal(matchesAccountRepositoryFilter(alpha!, "desktop/"), true)
    assert.equal(matchesAccountRepositoryFilter(alpha!, "/work"), true)
    assert.equal(matchesAccountRepositoryFilter(alpha!, "zeta"), false)
  })
})

// Desktop repository-list-item-context-menu-test.ts, Account submenu cases.
describe("repository account menu", () => {
  it("is omitted when there is nothing to choose between", () => {
    assert.equal(buildRepositoryAccountMenu(null, null, ["mona"]), null)
    assert.equal(buildRepositoryAccountMenu("github.com", null, []), null)
    assert.equal(buildRepositoryAccountMenu("github.com", mona, ["mona"]), null)
  })

  it("offers the signed-in accounts for an unassigned repository", () => {
    assert.deepEqual(buildRepositoryAccountMenu("github.com", null, ["mona"]), [
      { login: "mona", checked: false, signedOut: false }
    ])
  })

  it("checks the assigned account among the accounts on its host", () => {
    assert.deepEqual(buildRepositoryAccountMenu("github.com", hubot, ["mona", "Hubot"]), [
      { login: "mona", checked: false, signedOut: false },
      { login: "Hubot", checked: true, signedOut: false }
    ])
  })

  it("keeps a signed-out assigned account listed, checked and disabled", () => {
    assert.deepEqual(buildRepositoryAccountMenu("github.com", hubot, ["mona"]), [
      { login: "hubot", checked: true, signedOut: true },
      { login: "mona", checked: false, signedOut: false }
    ])
  })
})
