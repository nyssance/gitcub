// Native acceptance for Desktop 4.0.0's account features as GitCub ships them: per-account commit
// identities, external authorship, managing an account's repositories, the Account submenu and the
// repository settings note. Every step runs in the real WebView against the real native side; the
// global Git config is the runner's temporary file, never the developer's own.
import type { invoke as nativeInvoke } from "@tauri-apps/api/core"

import type { ICommitIdentitySettings } from "../../src/lib/managed-commit-identity"
import type { AppState, GitIdentity } from "../../src/models/app-state"
declare global {
  interface Window {
    __TAURI_INTERNALS__: { invoke: typeof nativeInvoke }
    __networkCalls: string[]
  }
}
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"

import { expect, type Page, test } from "./e2e/fixtures.ts"

const globalConfig = process.env.GIT_CONFIG_GLOBAL ?? ""
assert.ok(globalConfig.includes("empty-gitconfig"), "This suite must run with the runner's temporary global Git config")
const work = realpathSync(mkdtempSync("/private/tmp/gitcub-identity-"))
const repository = (name: string, remote?: string) => {
  const path = join(work, name)
  mkdirSync(path)
  const git = (...args: string[]) => execFileSync("git", ["-C", path, ...args], { encoding: "utf8" }).trim()
  git("init", "-q", "-b", "main", ".")
  git("config", "user.name", "Native")
  git("config", "user.email", "native@example.invalid")
  git("config", "commit.gpgsign", "false")
  git("commit", "-q", "--allow-empty", "-m", "base")
  if (remote) git("remote", "add", "origin", remote)
  return { path, git }
}
const alpha = repository("alpha", "https://github.com/desktop/alpha.git")
const beta = repository("beta", "https://github.com/desktop/beta.git")
const local = repository("local-only")
const artifacts = new URL("../../test-results/account-identity/", import.meta.url).pathname
mkdirSync(artifacts, { recursive: true })

const dialog = (page: Page) => page.locator('[role="dialog"]')
const openSettings = async (page: Page, tab: string) => {
  await page.evaluate(async () => {
    await window.__TAURI_INTERNALS__.invoke("plugin:event|emit", { event: "menu", payload: "preferences" })
  })
  await dialog(page).first().waitFor({ state: "visible" })
  await dialog(page).first().locator(`[role="tab"]:has-text("${tab}")`).click()
}
/** 重载并等新页面就绪。只等容器出现不够：重载发起后旧页面还在，会被当成「已就绪」，接下来的操作落在
 *  正在卸载的页面上（驱动报 AUTOMATION_NOT_READY）。先在旧页面上留个记号，记号没了才是新页面。 */
const reload = async (page: Page) => {
  await page
    .evaluate(() => {
      ;(window as Window & { __stale?: boolean }).__stale = true
      location.reload()
    })
    .catch(() => {})
  await expect
    .poll(
      () =>
        page
          .evaluate(
            () =>
              (window as Window & { __stale?: boolean }).__stale !== true &&
              !!document.querySelector("#desktop-app-container")
          )
          .catch(() => false),
      { timeout: 30000 }
    )
    .toBe(true)
}
const identitySettings = (page: Page) =>
  page.evaluate(() => window.__TAURI_INTERNALS__.invoke<ICommitIdentitySettings>("commit_identity_settings"))
const state = (page: Page) => page.evaluate(() => window.__TAURI_INTERNALS__.invoke<AppState>("load_state"))
const author = (repo: { git: (...args: string[]) => string }) =>
  repo.git("show", "-s", "--format=%an <%ae>|%cn <%ce>", "HEAD")

void test("the seeded identities load and the test repositories join the list", async ({ mainWindow: page }) => {
  await page.locator("#desktop-app-container").waitFor({ state: "visible", timeout: 30000 })
  const settings = await identitySettings(page)
  assert.equal(settings.mode, "git")
  assert.deepEqual(
    settings.identities.map((identity) => identity.login),
    ["mona", "hubot"]
  )
  await page.evaluate(
    async (paths: string[]) => {
      const invoke = window.__TAURI_INTERNALS__.invoke
      const saved = await invoke<AppState>("load_state")
      await invoke("save_state", {
        state: { ...saved, repositories: [...paths, ...saved.repositories], selectedRepository: paths[0] }
      })
    },
    [alpha.path, beta.path, local.path]
  )
  await reload(page)
  // 左栏按平台分页签：有 github.com 远端的两个在默认的 GitHub 页签里
  for (const repo of [alpha, beta])
    await page.locator(`[title="${repo.path}"]`).waitFor({ state: "visible", timeout: 30000 })
})

void test("Git settings switch to per-account identities, validate edits and save them", async ({
  mainWindow: page
}) => {
  await openSettings(page, "Git")
  const git = dialog(page).first()
  const radios = git.locator('[role="radio"]')
  await expect.poll(() => radios.first().evaluate((element) => element.getAttribute("aria-checked"))).toBe("true")
  await expect(git).toContainText("Use Git configuration")
  // Git 配置模式：全局姓名与邮箱可编辑，账号身份与外部署名开关都不出现
  assert.equal(await git.locator(`input[aria-label="Name"]`).isVisible(), true)
  assert.equal(await git.locator('label:has-text("Manage authorship for external applications")').isVisible(), false)

  await git.locator('label:has-text("Use a separate identity for each account")').click()
  await expect(git).toContainText("Managed Mona")
  await expect(git).toContainText("hubot@example.invalid")
  assert.equal(await git.locator(`input[aria-label="Name"]`).isVisible(), false)
  // mona 是这台实例上登记的附加账号；hubot 没有登录，标成已登出
  const rows = await git
    .locator("li")
    .evaluate((element) => [...element.parentElement!.querySelectorAll("li")].map((row) => row.textContent ?? ""))
  assert.equal(rows.length, 2)
  assert.ok(!rows[0].includes("Signed out"), rows[0])
  assert.ok(rows[1].includes("Signed out"), rows[1])

  await git.locator('button[aria-label="Edit @mona on github.com"]').click()
  const name = git.locator("li input").first()
  await expect.poll(() => name.inputValue()).toBe("Managed Mona")
  await expect(git.locator("li")).toContainText("From your profile")
  await name.fill("...")
  await expect(git.locator('li [role="alert"]')).toContainText("Name can’t consist only of punctuation.")
  await expect.poll(() => git.locator('button:has-text("Save")').isEnabled()).toBe(false)
  await name.fill("Mona Custom")
  await expect(git.locator("li")).toContainText("Custom")
  await expect.poll(() => git.locator('button:has-text("Save")').isEnabled()).toBe(true)
  await page.screenshot(join(artifacts, "git-settings.png"))
  // 没点保存之前什么都没写
  assert.equal((await identitySettings(page)).mode, "git")
  await git.locator('button:has-text("Save")').click()
  await git.waitFor({ state: "hidden" })
  const saved = await identitySettings(page)
  assert.equal(saved.mode, "desktop")
  assert.deepEqual(
    saved.identities.map((identity) => [identity.login, identity.name, identity.nameOverridden]),
    [
      ["mona", "Mona Custom", true],
      ["hubot", "Hubot", false]
    ]
  )
  assert.equal(saved.manageExternalApplications, false)
})

void test("an account's repositories are chosen from the accounts settings", async ({ mainWindow: page }) => {
  await openSettings(page, "Accounts")
  await dialog(page).first().locator('button:has-text("Manage repositories")').click()
  const manage = page.locator('[role="dialog"]:has-text("Manage repositories for @mona")')
  await manage.waitFor({ state: "visible" })
  // 只列这台实例上的仓库：没有远端的不在其中；都还没指派，默认全选
  await expect(manage).toContainText("desktop/alpha")
  await expect(manage).toContainText("desktop/beta")
  assert.equal(await manage.locator('li:has-text("local-only")').isVisible(), false)
  await expect(manage).toContainText("2 of 2 selected")
  await expect(manage.locator('li:has-text("desktop/alpha")')).toContainText("Unassigned")
  await manage.locator('input[type="search"]').fill("bet")
  assert.equal(await manage.locator('li:has-text("desktop/alpha")').isVisible(), false)
  await manage.locator('li:has-text("desktop/beta")').locator('[role="checkbox"]').click()
  await manage.locator('input[type="search"]').fill("")
  await expect(manage).toContainText("1 of 2 selected")
  await page.screenshot(join(artifacts, "manage-repositories.png"))
  await manage.locator('button:has-text("Assign selected")').click()
  await manage.waitFor({ state: "hidden" })
  const assigned = (await state(page)).repositoryAccounts ?? {}
  assert.deepEqual(assigned[alpha.path], { host: "github.com", login: "mona", primary: false })
  assert.equal(assigned[beta.path], undefined)
  await dialog(page).first().locator('button:has-text("Cancel")').click()
  await dialog(page).first().waitFor({ state: "hidden" })
})

void test("commits in an assigned repository use the account identity; others keep Git config", async ({
  mainWindow: page
}) => {
  const identity = (path: string) =>
    page.evaluate((repo: string) => window.__TAURI_INTERNALS__.invoke<GitIdentity>("git_identity", { repo }), path)
  assert.deepEqual(await identity(alpha.path), {
    name: "Mona Custom",
    email: "mona@example.invalid",
    managedAccount: { host: "github.com", login: "mona" }
  })
  assert.equal((await identity(beta.path)).name, "Native")

  // 真的在界面里提交一次
  writeFileSync(join(alpha.path, "identity.txt"), "managed\n")
  await page.locator(`.list-scroller [title="identity.txt"]`).waitFor({ state: "visible", timeout: 20000 })
  await page.locator(".summary-field input").fill("Commit with the account identity")
  await expect.poll(() => page.locator("button.commit-button").isEnabled()).toBe(true)
  await page.locator("button.commit-button").click()
  await expect
    .poll(() => alpha.git("log", "-1", "--format=%s"), { timeout: 20000 })
    .toBe("Commit with the account identity")
  assert.equal(author(alpha), "Mona Custom <mona@example.invalid>|Mona Custom <mona@example.invalid>")
  // 仓库自己的 Git 配置没有被改动
  assert.equal(alpha.git("config", "user.name"), "Native")

  // 提交框的作者弹层说明身份来自哪个账号
  await page.locator(".commit-message-avatar-component .avatar-button").click()
  await expect(page.locator(".popover-component")).toContainText("assigned account @mona on GitHub.com")
  await page.screenshot(join(artifacts, "commit-author-popover.png"))
  await page.locator('.popover-component button:has-text("Cancel")').click()
})

void test("the repository list offers an Account submenu and repository settings explain the identity", async ({
  mainWindow: page
}) => {
  const context = (path: string) =>
    page.evaluate((title: string) => {
      const target = document.querySelector(`[title="${title}"]`)!
      const rect = target.getBoundingClientRect()
      target.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, button: 2, clientX: rect.x + 4, clientY: rect.y + 4 })
      )
    }, path)
  // 没有托管远端的仓库在「其他」页签里，它没有 Account 子菜单
  await page.locator('[role="tab"][title="Other"]').click()
  await page.locator(`[title="${local.path}"]`).waitFor({ state: "visible" })
  await context(local.path)
  await page.locator('[role="menuitem"]').first().waitFor({ state: "visible" })
  assert.equal(await page.locator('[role="menuitem"]:has-text("Account")').isVisible(), false)
  await page.evaluate(() => {
    document
      .querySelector('[role="menu"]')!
      .dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
  })
  await page.locator('[role="menu"]').waitFor({ state: "hidden" })
  await page.locator('[role="tab"][title="GitHub"]').click()
  await page.locator(`[title="${beta.path}"]`).waitFor({ state: "visible" })

  // 未指派的 beta：列出这台实例上的账号，点一下就指派
  await context(beta.path)
  // 子菜单靠悬停或右方向键展开；这里用键盘
  await page.locator('[role="menuitem"]:has-text("Account")').waitFor({ state: "visible" })
  await page.evaluate(() => {
    const trigger = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (item) => item.textContent === "Account"
    )!
    trigger.focus()
    trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }))
  })
  const mona = page.locator('[role="menuitemcheckbox"]:has-text("@mona")')
  await mona.waitFor({ state: "visible" })
  assert.equal(await mona.evaluate((element) => element.getAttribute("aria-checked")), "false")
  await page.screenshot(join(artifacts, "account-submenu.png"))
  await mona.click()
  await expect.poll(async () => (await state(page)).repositoryAccounts?.[beta.path]?.login ?? null).toBe("mona")

  // 仓库设置的 Git Config 页：身份由账号管理时只说明，不给本地配置表单
  await page.evaluate(async () => {
    await window.__TAURI_INTERNALS__.invoke("plugin:event|emit", { event: "menu", payload: "show-repository-settings" })
  })
  const settings = dialog(page).first()
  await settings.waitFor({ state: "visible" })
  await settings.locator('[role="tab"]:has-text("Git Config")').click()
  await expect(settings).toContainText("GitCub manages this repository's commit identity")
  await expect(settings).toContainText("Mona Custom <mona@example.invalid>")
  assert.equal(await settings.locator("#git-config-name").isVisible(), false)
  await page.screenshot(join(artifacts, "repository-settings.png"))
  await settings.locator('button:has-text("Cancel")').click()
  await settings.waitFor({ state: "hidden" })
})

void test("moving a repository's remote to another instance clears its account", async ({ mainWindow: page }) => {
  assert.equal((await state(page)).repositoryAccounts?.[beta.path]?.login, "mona")
  await page.locator(`[title="${beta.path}"]`).click()
  await expect.poll(async () => (await state(page)).selectedRepository).toBe(beta.path)
  await page.evaluate(async () => {
    await window.__TAURI_INTERNALS__.invoke("plugin:event|emit", { event: "menu", payload: "show-repository-settings" })
  })
  const settings = dialog(page).first()
  await settings.waitFor({ state: "visible" })
  const url = settings.locator("#primary-remote-url")
  await expect.poll(() => url.inputValue()).toBe("https://github.com/desktop/beta.git")
  await url.fill("https://gitlab.com/group/beta.git")
  await settings.locator('button:has-text("Save")').click()
  await settings.waitFor({ state: "hidden" })
  assert.equal(beta.git("remote", "get-url", "origin"), "https://gitlab.com/group/beta.git")
  // mona 是 github.com 上的账号，远端换到 gitlab.com 之后不再适用
  await expect.poll(async () => (await state(page)).repositoryAccounts?.[beta.path] ?? null).toBe(null)
  await page.locator(`[title="${alpha.path}"]`).click()
})

void test("a repository without a hosted remote picks any account, and publishing starts from it", async ({
  mainWindow: page
}) => {
  const selectLocal = async () => {
    await page.locator('[role="tab"][title="Other"]').click()
    await page.locator(`[title="${local.path}"]`).click()
    await expect.poll(async () => (await state(page)).selectedRepository).toBe(local.path)
  }
  const openPublish = async () => {
    // 没有远端的仓库点「推送」就是发布
    await page.evaluate(() =>
      window.__TAURI_INTERNALS__.invoke("plugin:event|emit", { event: "menu", payload: "push" })
    )
    await page.locator("#publish-host").waitFor({ state: "visible" })
  }
  await selectLocal()
  await page.evaluate(async () => {
    await window.__TAURI_INTERNALS__.invoke("plugin:event|emit", { event: "menu", payload: "show-repository-settings" })
  })
  const settings = dialog(page).first()
  await settings.waitFor({ state: "visible" })
  const account = settings.locator("select").first()
  await expect(account).toContainText("@mona · github.com")
  await expect.poll(() => account.inputValue()).toBe("")
  await account.evaluate((element) => {
    const select = element as unknown as HTMLSelectElement
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(select, "github.com\nmona")
    select.dispatchEvent(new Event("change", { bubbles: true }))
  })
  await page.screenshot(join(artifacts, "repository-settings-local.png"))
  await settings.locator('button:has-text("Save")').click()
  await settings.waitFor({ state: "hidden" })
  assert.deepEqual((await state(page)).repositoryAccounts?.[local.path], {
    host: "github.com",
    login: "mona",
    primary: false
  })
  const identity = await page.evaluate(
    (repo: string) => window.__TAURI_INTERNALS__.invoke<GitIdentity>("git_identity", { repo }),
    local.path
  )
  assert.equal(identity.managedAccount?.login, "mona")

  // 发布从仓库已经指派的账号开始
  await openPublish()
  await expect
    .poll(
      async () =>
        (JSON.parse((await page.locator("#publish-host").inputValue()) || "{}") as { login?: string }).login ?? null
    )
    .toBe("mona")
  await dialog(page).first().locator('button:has-text("Cancel")').click()
  await dialog(page).first().waitFor({ state: "hidden" })

  // 有两个账号、仓库又没有指派时，必须由用户选，不能替他挑第一个
  await page.evaluate(async (path: string) => {
    const invoke = window.__TAURI_INTERNALS__.invoke
    await invoke("assign_repository_account", { path, account: null })
    const saved = await invoke<AppState>("load_state")
    await invoke("save_state", { state: { ...saved, additionalAccounts: { "github.com": ["mona", "hubot"] } } })
  }, local.path)
  await reload(page)
  await selectLocal()
  await openPublish()
  await expect.poll(() => page.locator("#publish-host").inputValue()).toBe("")
  await expect(page.locator("#publish-host")).toContainText("Choose an account")
  await expect.poll(() => dialog(page).first().locator('button:has-text("Create and push")').isEnabled()).toBe(false)
  await page.screenshot(join(artifacts, "publish-choose-account.png"))
  await dialog(page).first().locator('button:has-text("Cancel")').click()
  await dialog(page).first().waitFor({ state: "hidden" })
  await page.locator('[role="tab"][title="GitHub"]').click()
  await page.locator(`[title="${alpha.path}"]`).click()
})

void test("external authorship installs beside the global Git config and uninstalls cleanly", async ({
  mainWindow: page
}) => {
  const before = readFileSync(globalConfig, "utf8")
  const generated = join(dirname(globalConfig), ".gitcub-identities")
  const external = (repo: typeof alpha, ...args: string[]) =>
    execFileSync("git", ["-C", repo.path, ...args], { encoding: "utf8" }).trim()
  const toggle = async () => {
    await openSettings(page, "Git")
    const git = dialog(page).first()
    await git
      .locator('label:has-text("Manage authorship for external applications")')
      .locator('[role="checkbox"]')
      .click()
    await git.locator('button:has-text("Save")').click()
    await git.waitFor({ state: "hidden" })
  }

  await toggle()
  assert.equal((await identitySettings(page)).manageExternalApplications, true)
  assert.ok(existsSync(join(generated, "identities.gitconfig")))
  assert.ok(readFileSync(globalConfig, "utf8").startsWith(before))
  assert.ok(
    readFileSync(globalConfig, "utf8").endsWith('[include]\n\tpath = ".gitcub-identities/identities.gitconfig"\n')
  )
  // 外部 git 在已指派的仓库里读到账号身份；仓库的本地配置仍然优先，所以先拿掉本地值再看
  alpha.git("config", "--unset", "user.name")
  alpha.git("config", "--unset", "user.email")
  assert.equal(external(alpha, "config", "user.name"), "Mona Custom")
  assert.equal(external(alpha, "config", "user.email"), "mona@example.invalid")
  assert.equal(external(local, "config", "user.name"), "Native")

  await toggle()
  assert.equal((await identitySettings(page)).manageExternalApplications, false)
  assert.equal(existsSync(generated), false)
  assert.equal(readFileSync(globalConfig, "utf8"), before)
})

void test("an unassigned repository with several accounts asks which one before Git authenticates", async ({
  mainWindow: page
}) => {
  // github.com 上有 mona 和 hubot 两个账号；alpha 不再指派给谁
  await page.evaluate(async (path: string) => {
    await window.__TAURI_INTERNALS__.invoke("assign_repository_account", { path, account: null })
  }, alpha.path)
  await reload(page)
  await page.locator('[role="tab"][title="GitHub"]').click()
  await page.locator(`[title="${alpha.path}"]`).click()
  await expect.poll(async () => (await state(page)).selectedRepository).toBe(alpha.path)
  assert.deepEqual((await state(page)).additionalAccounts?.["github.com"], ["mona", "hubot"])
  // 不真的连 github.com：拦下拉取与获取的原生调用，只记下有没有发起
  await page.evaluate(() => {
    const original = window.fetch.bind(window)
    window.__networkCalls = []
    ;(window as Window).fetch = (input: RequestInfo | URL, options?: RequestInit) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url)
      const command =
        url.protocol === "ipc:" || url.hostname === "ipc.localhost" ? decodeURIComponent(url.pathname.slice(1)) : ""
      if (!["pull_output", "fetch_output"].includes(command)) return original(input, options)
      window.__networkCalls.push(command)
      return Promise.resolve(
        Response.json("stubbed network call", {
          headers: { "Content-Type": "application/json", "Tauri-Response": "error" }
        })
      )
    }
  })
  const pull = () =>
    page.evaluate(() => window.__TAURI_INTERNALS__.invoke("plugin:event|emit", { event: "menu", payload: "pull" }))
  const prompt = page.locator('[role="alertdialog"]:has-text("Choose an account for alpha on github.com")')

  await pull()
  await prompt.waitFor({ state: "visible" })
  // 不预选任何账号，没选之前不能确认
  await expect.poll(() => prompt.locator("select").inputValue()).toBe("")
  await expect.poll(() => prompt.locator('button:has-text("OK")').isEnabled()).toBe(false)
  await page.screenshot(join(artifacts, "choose-account.png"))
  await prompt.locator('button:has-text("Cancel")').click()
  await prompt.waitFor({ state: "hidden" })
  // 取消：这次操作不做，仓库仍未指派
  assert.deepEqual(await page.evaluate(() => window.__networkCalls), [])
  assert.equal((await state(page)).repositoryAccounts?.[alpha.path], undefined)

  await pull()
  await prompt.waitFor({ state: "visible" })
  await prompt.locator("select").evaluate((element) => {
    const select = element as unknown as HTMLSelectElement
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(select, "hubot")
    select.dispatchEvent(new Event("change", { bubbles: true }))
  })
  await prompt.locator('button:has-text("OK")').click()
  await prompt.waitFor({ state: "hidden" })
  // 选了就记在仓库上，操作接着进行
  await expect.poll(async () => (await state(page)).repositoryAccounts?.[alpha.path]?.login ?? null).toBe("hubot")
  assert.deepEqual((await state(page)).repositoryAccounts?.[alpha.path], {
    host: "github.com",
    login: "hubot",
    primary: false
  })
  await expect.poll(() => page.evaluate(() => window.__networkCalls.length > 0)).toBe(true)
  await reload(page)
})

void test("an operation the native side refuses for lack of an account asks, then runs again", async ({
  mainWindow: page
}) => {
  // 「从上游同步」不在推送／拉取／获取那条事先询问的路径上：原生侧拒绝后才问
  await page.evaluate(async (path: string) => {
    await window.__TAURI_INTERNALS__.invoke("assign_repository_account", { path, account: null })
  }, alpha.path)
  await reload(page)
  await page.locator('[role="tab"][title="GitHub"]').click()
  await page.locator(`[title="${alpha.path}"]`).click()
  await expect.poll(async () => (await state(page)).selectedRepository).toBe(alpha.path)
  await page.evaluate(() => {
    const original = window.fetch.bind(window)
    window.__networkCalls = []
    ;(window as Window).fetch = (input: RequestInfo | URL, options?: RequestInit) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url)
      const command =
        url.protocol === "ipc:" || url.hostname === "ipc.localhost" ? decodeURIComponent(url.pathname.slice(1)) : ""
      if (command === "upstream_of")
        return Promise.resolve(Response.json("desktop/upstream", { headers: { "Tauri-Response": "ok" } }))
      if (command !== "sync_upstream") return original(input, options)
      window.__networkCalls.push(command)
      // 第一次照原生侧的原话拒绝，选了账号之后的那一次放行
      return Promise.resolve(
        window.__networkCalls.length === 1
          ? Response.json("Choose an account for this repository before continuing.", {
              headers: { "Tauri-Response": "error" }
            })
          : Response.json(null, { headers: { "Tauri-Response": "ok" } })
      )
    }
  })
  await page.evaluate((title: string) => {
    const target = document.querySelector(`[title="${title}"]`)!
    const rect = target.getBoundingClientRect()
    target.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, button: 2, clientX: rect.x + 4, clientY: rect.y + 4 })
    )
  }, alpha.path)
  await page.locator('[role="menuitem"]:has-text("Sync from upstream")').click()
  const prompt = page.locator('[role="alertdialog"]:has-text("Choose an account for alpha on github.com")')
  await prompt.waitFor({ state: "visible" })
  await prompt.locator("select").evaluate((element) => {
    const select = element as unknown as HTMLSelectElement
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(select, "hubot")
    select.dispatchEvent(new Event("change", { bubbles: true }))
  })
  await prompt.locator('button:has-text("OK")').click()
  await prompt.waitFor({ state: "hidden" })
  await expect.poll(() => page.evaluate(() => window.__networkCalls.length)).toBe(2)
  assert.equal((await state(page)).repositoryAccounts?.[alpha.path]?.login, "hubot")
  // 没有把原生侧那句拒绝当成错误弹出来
  assert.equal(await page.locator("#app-error").isVisible(), false)
  await reload(page)
})

void test("signing out of an account asks whether to keep or clear its repositories", async ({ mainWindow: page }) => {
  await openSettings(page, "Accounts")
  const accounts = dialog(page).first()
  const hubot = accounts.locator('[data-slot="item"]:has-text("hubot")')
  const question = page.locator('[role="dialog"]:has-text("Sign out of @hubot")')
  await hubot.locator('button:has-text("Sign out")').click()
  await question.waitFor({ state: "visible" })
  await expect(question).toContainText("1 repository is assigned to @hubot")
  await page.screenshot(join(artifacts, "sign-out-assignments.png"))
  // 取消：账号还在，指派也还在
  await question.locator('button:has-text("Cancel")').click()
  await question.waitFor({ state: "hidden" })
  assert.equal((await state(page)).repositoryAccounts?.[alpha.path]?.login, "hubot")
  assert.equal(await hubot.isVisible(), true)

  await hubot.locator('button:has-text("Sign out")').click()
  await question.waitFor({ state: "visible" })
  await question.locator('button:has-text("Clear assignments")').click()
  await question.waitFor({ state: "hidden" })
  await expect.poll(async () => (await state(page)).repositoryAccounts?.[alpha.path] ?? null).toBe(null)
  await expect.poll(() => hubot.isVisible()).toBe(false)
  await accounts.locator('button:has-text("Cancel")').click()
  await accounts.waitFor({ state: "hidden" })
})

void test("a repository assigned to a signed-out account offers signing in or another account", async ({
  mainWindow: page
}) => {
  // alpha 指派给一个没有登录的账号；github.com 上还登录着 mona
  await page.evaluate(async (path: string) => {
    await window.__TAURI_INTERNALS__.invoke("assign_repository_account", {
      path,
      account: { host: "github.com", login: "ghost", primary: false }
    })
  }, alpha.path)
  await reload(page)
  await page.locator('[role="tab"][title="GitHub"]').click()
  await page.locator(`[title="${alpha.path}"]`).click()
  await expect.poll(async () => (await state(page)).selectedRepository).toBe(alpha.path)
  await page.evaluate(() => {
    const original = window.fetch.bind(window)
    window.__networkCalls = []
    ;(window as Window).fetch = (input: RequestInfo | URL, options?: RequestInit) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url)
      const command =
        url.protocol === "ipc:" || url.hostname === "ipc.localhost" ? decodeURIComponent(url.pathname.slice(1)) : ""
      if (!["pull_output", "fetch_output"].includes(command)) return original(input, options)
      window.__networkCalls.push(command)
      return Promise.resolve(
        Response.json("stubbed network call", {
          headers: { "Content-Type": "application/json", "Tauri-Response": "error" }
        })
      )
    }
  })
  await page.evaluate(() => window.__TAURI_INTERNALS__.invoke("plugin:event|emit", { event: "menu", payload: "pull" }))
  const prompt = page.locator(
    '[role="alertdialog"]:has-text("alpha is assigned to @ghost on github.com, which is signed out.")'
  )
  await prompt.waitFor({ state: "visible" })
  // 默认停在「登录 @ghost」；另一个已登录的账号也在选项里
  await expect.poll(() => prompt.locator("select").inputValue()).toBe("Sign in to @ghost")
  await expect(prompt.locator("select")).toContainText("mona")
  await page.screenshot(join(artifacts, "signed-out-assignment.png"))
  await prompt.locator("select").evaluate((element) => {
    const select = element as unknown as HTMLSelectElement
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(select, "mona")
    select.dispatchEvent(new Event("change", { bubbles: true }))
  })
  await prompt.locator('button:has-text("OK")').click()
  await prompt.waitFor({ state: "hidden" })
  await expect.poll(async () => (await state(page)).repositoryAccounts?.[alpha.path]?.login ?? null).toBe("mona")
  await expect.poll(() => page.evaluate(() => window.__networkCalls.length > 0)).toBe(true)
  await reload(page)
})
