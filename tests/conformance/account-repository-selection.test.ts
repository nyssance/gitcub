// The scenarios of Desktop app/test/unit/account-repositories-test.ts (a48546f1d) on GitCub's own
// model: repositories are paths, an assignment is `{ host, login }`.
import assert from "node:assert/strict"
import { describe, it } from "node:test"

import {
  buildRepositoryAccountMenu,
  getAccountRepositoryChanges,
  getInitialAccountRepositorySelection,
  getPreselectedPublishAccount,
  getRepositoriesAssignedTo,
  getRepositoriesForAccountHost,
  getRepositoryAccountChoices,
  getRepositoryAssignment,
  getSignedOutAssignment,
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

void describe("account repository selection", () => {
  void it("lists the repositories on the account's host sorted by name", () => {
    assert.deepEqual(
      hostRepositories().map((repository) => [
        repository.name,
        repository.fullName,
        repository.assigned?.login ?? null
      ]),
      [
        ["Alpha", "desktop/alpha", null],
        ["beta", "desktop/beta", "hubot"],
        ["zeta", "desktop/zeta", "mona"]
      ]
    )
  })

  void it("initially selects unassigned repositories and those assigned to the account", () => {
    assert.deepEqual(
      [...getInitialAccountRepositorySelection(hostRepositories(), { host: "GitHub.com", login: "MONA" })].toSorted(),
      ["/work/Alpha", "/work/zeta"]
    )
  })

  void it("assigns selected repositories, clears deselected ones of the account, and keeps the rest", () => {
    assert.deepEqual(getAccountRepositoryChanges(hostRepositories(), mona, new Set(["/work/Alpha", "/work/beta"])), [
      { path: "/work/Alpha", account: mona },
      { path: "/work/beta", account: mona },
      { path: "/work/zeta", account: null }
    ])
    // Nothing changes when the selection matches the current assignment.
    assert.deepEqual(getAccountRepositoryChanges(hostRepositories(), mona, new Set(["/work/zeta"])), [])
  })

  void it("describes each repository relative to the managed account", () => {
    const [alpha, beta, zeta] = hostRepositories()
    assert.equal(getRepositoryAssignment(alpha!, mona), "unassigned")
    assert.equal(getRepositoryAssignment(beta!, mona), "other-account")
    assert.equal(getRepositoryAssignment(zeta!, mona), "this-account")
    assert.equal(isAssignedAccountSignedIn(beta!, [mona]), false)
    assert.equal(isAssignedAccountSignedIn(beta!, [mona, hubot]), true)
  })

  void it("filters by folder name, full name, or path", () => {
    const [alpha] = hostRepositories()
    assert.equal(matchesAccountRepositoryFilter(alpha!, "alp"), true)
    assert.equal(matchesAccountRepositoryFilter(alpha!, "desktop/"), true)
    assert.equal(matchesAccountRepositoryFilter(alpha!, "/work"), true)
    assert.equal(matchesAccountRepositoryFilter(alpha!, "zeta"), false)
  })
})

// Desktop repository-list-item-context-menu-test.ts, Account submenu cases.
void describe("repository account menu", () => {
  void it("is omitted when there is nothing to choose between", () => {
    assert.equal(buildRepositoryAccountMenu(null, null, ["mona"]), null)
    assert.equal(buildRepositoryAccountMenu("github.com", null, []), null)
    assert.equal(buildRepositoryAccountMenu("github.com", mona, ["mona"]), null)
  })

  void it("offers the signed-in accounts for an unassigned repository", () => {
    assert.deepEqual(buildRepositoryAccountMenu("github.com", null, ["mona"]), [
      { login: "mona", checked: false, signedOut: false }
    ])
  })

  void it("checks the assigned account among the accounts on its host", () => {
    assert.deepEqual(buildRepositoryAccountMenu("github.com", hubot, ["mona", "Hubot"]), [
      { login: "mona", checked: false, signedOut: false },
      { login: "Hubot", checked: true, signedOut: false }
    ])
  })

  void it("keeps a signed-out assigned account listed, checked and disabled", () => {
    assert.deepEqual(buildRepositoryAccountMenu("github.com", hubot, ["mona"]), [
      { login: "hubot", checked: true, signedOut: true },
      { login: "mona", checked: false, signedOut: false }
    ])
  })
})

// Desktop publish-repository-test.tsx, account selection cases.
void describe("publish account preselection", () => {
  void it("selects the only signed-in account", () => {
    assert.equal(getPreselectedPublishAccount([mona], null), mona)
  })

  void it("preselects the account assigned when the repository was created", () => {
    assert.equal(getPreselectedPublishAccount([mona, hubot], { host: "GitHub.com", login: "HUBOT" }), hubot)
  })

  void it("requires a choice when several accounts are signed in", () => {
    assert.equal(getPreselectedPublishAccount([mona, hubot], null), undefined)
    // 指派的账号已经登出、或在另一台实例上：同样要重新选
    assert.equal(getPreselectedPublishAccount([mona, hubot], { host: "github.com", login: "ghost" }), undefined)
    assert.equal(getPreselectedPublishAccount([mona, hubot], { host: "gitlab.com", login: "mona" }), undefined)
  })

  void it("has nothing to select when no account is signed in", () => {
    assert.equal(getPreselectedPublishAccount([], mona), undefined)
  })
})

// Desktop repository-account-test.tsx / app-store-accounts-test.ts, the choice before Git authenticates.
void describe("repository account choice", () => {
  void it("asks only for an unassigned hosted repository with several accounts, preselecting none", () => {
    assert.deepEqual(getRepositoryAccountChoices("github.com", null, ["mona", "hubot"]), ["mona", "hubot"])
    assert.equal(getRepositoryAccountChoices("github.com", null, ["mona"]), null)
    assert.equal(getRepositoryAccountChoices("github.com", null, []), null)
    assert.equal(getRepositoryAccountChoices(null, null, ["mona", "hubot"]), null)
  })

  void it("does not ask again once an account is assigned, even a signed-out one", () => {
    assert.equal(getRepositoryAccountChoices("github.com", hubot, ["mona", "hubot"]), null)
    assert.equal(
      getRepositoryAccountChoices("github.com", { host: "github.com", login: "ghost" }, ["mona", "hubot"]),
      null
    )
  })

  void it("counts the same login once whatever its casing", () => {
    assert.equal(getRepositoryAccountChoices("github.com", null, ["mona", "Mona"]), null)
  })

  void it("lists the repositories assigned to an account for the sign-out question", () => {
    const all = { "/work/zeta": mona, "/work/beta": hubot, "/work/alpha": { host: "GitHub.com", login: "MONA" } }
    assert.deepEqual(getRepositoriesAssignedTo(all, mona), ["/work/alpha", "/work/zeta"])
    assert.deepEqual(getRepositoriesAssignedTo(all, { host: "gitlab.com", login: "mona" }), [])
  })
})

// Desktop repository-account-test.tsx, targeted sign-in cases.
void describe("signed-out assigned account", () => {
  void it("targets the assigned signed-out identity", () => {
    assert.deepEqual(getSignedOutAssignment("github.com", hubot, []), { login: "hubot", others: [] })
  })

  void it("accepts the assigned identity with different login casing", () => {
    assert.equal(getSignedOutAssignment("github.com", hubot, ["HUBOT"]), null)
  })

  void it("offers another account only when one is signed in on the endpoint", () => {
    assert.deepEqual(getSignedOutAssignment("github.com", hubot, ["mona", "Mona"])?.others, ["mona"])
    assert.deepEqual(getSignedOutAssignment("github.com", hubot, [])?.others, [])
  })

  void it("has nothing to ask for an unassigned repository or one assigned on another instance", () => {
    assert.equal(getSignedOutAssignment("github.com", null, ["mona"]), null)
    assert.equal(getSignedOutAssignment("github.com", { host: "gitlab.com", login: "hubot" }, []), null)
    assert.equal(getSignedOutAssignment(null, hubot, []), null)
  })
})
