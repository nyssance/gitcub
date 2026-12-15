//! Desktop 4.0.0「每个账号一套提交身份」（desktop/desktop#23229）。
//!
//! 来源：Vendor/desktop a48546f1d
//! - `app/src/lib/managed-commit-identity.ts`：设置的形状、校验、身份环境变量；
//! - `app/src/lib/stores/accounts-store.ts`：`updateCommitIdentitySettings` 与随账号资料的刷新；
//! - `app/src/lib/stores/app-store.ts` `getManagedCommitIdentityForPath`：仓库（含链接工作树）到账号身份；
//! - `app/src/lib/git/repository-operation.ts` `gitCommandNeedsIdentity`：哪些命令带身份。
//!
//! 与原版的差异：账号按「主机 + 登录名」记（GitCub 的仓库指派就是这一对，GitHub 与 GitLab 共用），
//! 设置存在 Rust 的命名存储里，身份在 `Git` 启动子进程时注入，前端不经手。

use std::path::{Path, PathBuf};
use std::sync::{Arc, RwLock};

use serde::{Deserialize, Serialize};

/// 提交身份由 Git 配置给出，还是由仓库所指派账号的身份给出。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    #[default]
    Git,
    Desktop,
}

/// 不含凭据的账号身份；账号登出后仍保留。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManagedIdentity {
    pub host: String,
    pub login: String,
    pub name: String,
    pub email: String,
    pub name_overridden: bool,
    pub email_overridden: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    pub mode: Mode,
    pub identities: Vec<ManagedIdentity>,
    /// 把这些身份写成外部应用的 Git 默认值；Git 模式下暂停但记住。
    #[serde(default)]
    pub manage_external_applications: bool,
}

/// 只有明确编辑过的字段才成为覆盖值。
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Edit {
    pub host: String,
    pub login: String,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub email: Option<String>,
}

/// 平台接口给出的账号资料。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Profile {
    pub host: String,
    pub login: String,
    pub name: String,
    pub email: String,
}

/// 原版 `getAccountKey`：端点与登录名不分大小写。
fn key(host: &str, login: &str) -> String {
    format!("{host}/users/{login}").to_lowercase()
}

/// 用接口资料刷新未被覆盖的字段，不动用户的覆盖值和已登出账号的身份。
pub fn refresh(identities: &[ManagedIdentity], profiles: &[Profile]) -> Vec<ManagedIdentity> {
    let mut result = identities.to_vec();
    for profile in profiles {
        let wanted = key(&profile.host, &profile.login);
        let position = result.iter().position(|identity| key(&identity.host, &identity.login) == wanted);
        let previous = position.map(|index| result[index].clone());
        let name_overridden = previous.as_ref().is_some_and(|identity| identity.name_overridden);
        let email_overridden = previous.as_ref().is_some_and(|identity| identity.email_overridden);
        let next = ManagedIdentity {
            host: profile.host.clone(),
            login: profile.login.clone(),
            name: match &previous {
                Some(identity) if name_overridden => identity.name.clone(),
                _ => profile.name.clone(),
            },
            email: match &previous {
                Some(identity) if email_overridden => identity.email.clone(),
                _ => profile.email.clone(),
            },
            name_overridden,
            email_overridden,
        };
        match position {
            Some(index) => result[index] = next,
            None => result.push(next),
        }
    }
    result
}

/// Git `ident.c` 的 crud 字符（Desktop `identifier-rules.ts` 的 `crudCharactersRe`）：
/// 名字只由这些字符组成时 Git 拒绝提交。空串在这条规则下算合法。
fn name_is_only_crud(name: &str) -> bool {
    !name.is_empty()
        && name.chars().all(|c| c <= ' ' || matches!(c, '.' | ',' | ':' | ';' | '<' | '>' | '"' | '\\' | '\''))
}

/// 托管的提交名为什么不合法。
pub fn name_error(name: &str) -> Option<&'static str> {
    if name.trim().is_empty() {
        return Some("Enter a name.");
    }
    if name_is_only_crud(name) {
        return Some("Name can’t consist only of punctuation.");
    }
    if name.contains(['\0', '\r', '\n']) {
        return Some("Name can’t contain line breaks.");
    }
    None
}

/// 托管的提交邮箱为什么不合法。
pub fn email_error(email: &str) -> Option<&'static str> {
    if email.trim().is_empty() {
        return Some("Enter an email.");
    }
    if email.contains(['\0', '\r', '\n', '<', '>']) {
        return Some("Email can’t contain angle brackets or line breaks.");
    }
    None
}

fn is_valid(identity: &ManagedIdentity) -> bool {
    name_error(&identity.name).is_none() && email_error(&identity.email).is_none()
}

/// 只保存明确编辑过的字段，保留并发到达的接口资料刷新。
pub fn update(
    settings: &Settings, mode: Mode, edits: &[Edit], manage_external_applications: Option<bool>,
) -> Result<Settings, String> {
    let mut identities = Vec::with_capacity(settings.identities.len());
    for identity in &settings.identities {
        let wanted = key(&identity.host, &identity.login);
        let edit = edits.iter().find(|edit| key(&edit.host, &edit.login) == wanted);
        let name = edit.and_then(|edit| edit.name.clone());
        let email = edit.and_then(|edit| edit.email.clone());
        let updated = ManagedIdentity {
            host: identity.host.clone(),
            login: identity.login.clone(),
            name_overridden: name.is_some() || identity.name_overridden,
            email_overridden: email.is_some() || identity.email_overridden,
            name: name.unwrap_or_else(|| identity.name.clone()),
            email: email.unwrap_or_else(|| identity.email.clone()),
        };
        if (mode == Mode::Desktop || edit.is_some()) && !is_valid(&updated) {
            return Err("Enter a valid commit name and email for each account.".into());
        }
        identities.push(updated);
    }
    if edits.iter().any(|edit| {
        let wanted = key(&edit.host, &edit.login);
        !identities.iter().any(|identity| key(&identity.host, &identity.login) == wanted)
    }) {
        return Err("The account identity is no longer available.".into());
    }
    Ok(Settings {
        mode,
        identities,
        manage_external_applications: manage_external_applications.unwrap_or(settings.manage_external_applications),
    })
}

fn command_index(args: &[String]) -> usize {
    let mut index = 0;
    while args.get(index).is_some_and(|arg| arg.starts_with('-')) {
        let option = &args[index];
        index += 1;
        if matches!(option.as_str(), "-c" | "-C" | "--git-dir" | "--work-tree") {
            index += 1;
        }
    }
    index
}

fn is_read_only_configuration(parameters: &[String]) -> bool {
    let mut flags: Vec<&str> = Vec::new();
    let mut positional = 0;
    let mut options_ended = false;
    let mut index = 0;
    while index < parameters.len() {
        let value = parameters[index].as_str();
        if options_ended {
            positional += 1;
        } else if value == "--" {
            options_ended = true;
        } else if value.starts_with('-') {
            flags.push(value);
            if matches!(value, "--type" | "--file" | "-f" | "--blob" | "--default") {
                index += 1;
            }
        } else {
            positional += 1;
        }
        index += 1;
    }
    let has = |candidates: &[&str]| candidates.iter().any(|flag| flags.contains(flag));
    if has(&[
        "--add",
        "-a",
        "--replace-all",
        "--unset",
        "--unset-all",
        "--remove-section",
        "--rename-section",
        "--edit",
        "-e",
    ]) {
        return false;
    }
    has(&["--get", "--get-all", "--get-regexp", "--get-urlmatch", "--list", "-l"]) || positional == 1
}

/// 保守分类：认不出的命令一律按会写入处理。
fn is_read_only_command(args: &[String]) -> bool {
    let index = command_index(args);
    let Some(command) = args.get(index) else {
        return false;
    };
    let parameters = &args[index + 1..];
    match command.as_str() {
        "replace" => parameters.first().is_some_and(|value| value == "--list"),
        "config" => is_read_only_configuration(parameters),
        "interpret-trailers" => !parameters.iter().any(|value| value == "--in-place"),
        "remote" => {
            parameters.is_empty()
                || (parameters.len() == 1 && parameters[0] == "-v")
                || parameters.first().is_some_and(|value| value == "get-url")
        }
        "ls-remote" => parameters.len() == 3 && parameters[0] == "--get-url" && parameters[1] == "--",
        "symbolic-ref" => {
            parameters.iter().filter(|value| !value.starts_with('-')).count() == 1
                && !parameters.iter().any(|value| value == "--delete")
        }
        "worktree" => parameters.first().is_some_and(|value| value == "list"),
        other => matches!(
            other,
            "status"
                | "diff"
                | "log"
                | "show"
                | "rev-parse"
                | "for-each-ref"
                | "ls-files"
                | "ls-tree"
                | "cat-file"
                | "merge-base"
                | "check-ignore"
                | "check-attr"
                | "check-ref-format"
                | "describe"
                | "name-rev"
                | "rev-list"
                | "var"
                | "count-objects"
        ),
    }
}

/// 会写入的命令和显式的身份查询（`git var`）要解析实际生效的提交身份。
pub fn needs_identity(args: &[String]) -> bool {
    args.get(command_index(args)).is_some_and(|command| command == "var") || !is_read_only_command(args)
}

/// 仓库路径到所指派账号（主机、登录名）。
pub type Assignment = dyn Fn(&str) -> Option<(String, String)> + Send + Sync;

struct Runtime {
    settings: Settings,
    assignment: Arc<Assignment>,
    save: Arc<Save>,
}

static RUNTIME: RwLock<Option<Runtime>> = RwLock::new(None);

pub type Save = dyn Fn(&Settings) -> Result<(), String> + Send + Sync;

/// 接上已载入的设置、仓库指派查询与保存方式（应用里由 `named_store::install_commit_identity` 提供）。
pub fn install(settings: Settings, assignment: Arc<Assignment>, save: Arc<Save>) -> Result<(), String> {
    *RUNTIME.write().map_err(|_| "Commit identity settings unavailable")? =
        Some(Runtime { settings, assignment, save });
    Ok(())
}

pub fn settings() -> Settings {
    RUNTIME.read().ok().and_then(|runtime| runtime.as_ref().map(|runtime| runtime.settings.clone())).unwrap_or_default()
}

fn change(next: impl FnOnce(&Settings) -> Result<Settings, String>) -> Result<Settings, String> {
    let mut guard = RUNTIME.write().map_err(|_| "Commit identity settings unavailable")?;
    let runtime = guard.as_mut().ok_or("Commit identity settings unavailable")?;
    let settings = next(&runtime.settings)?;
    if settings != runtime.settings {
        (runtime.save)(&settings)?;
        runtime.settings = settings.clone();
    }
    Ok(settings)
}

pub fn update_settings(
    mode: Mode, edits: &[Edit], manage_external_applications: Option<bool>,
) -> Result<Settings, String> {
    change(|settings| update(settings, mode, edits, manage_external_applications))
}

/// 账号资料验证成功后调用；保存失败只记日志，不让账号刷新跟着失败。
pub fn refresh_profiles(profiles: &[Profile]) {
    if let Err(error) =
        change(|settings| Ok(Settings { identities: refresh(&settings.identities, profiles), ..settings.clone() }))
    {
        log::warn!("Unable to refresh managed commit identities: {error}");
    }
}

/// 链接工作树的主工作树：`.git` 是文件时，沿 `gitdir` → `commondir` 找到公共目录的上一级。
fn main_worktree(repo: &Path) -> Option<PathBuf> {
    let pointer = std::fs::read_to_string(repo.join(".git")).ok()?;
    let git_dir = PathBuf::from(pointer.strip_prefix("gitdir:")?.trim());
    let git_dir = if git_dir.is_absolute() { git_dir } else { repo.join(git_dir) };
    let common = std::fs::read_to_string(git_dir.join("commondir")).ok()?;
    let common = PathBuf::from(common.trim());
    let common = if common.is_absolute() { common } else { git_dir.join(common) };
    common.canonicalize().ok()?.parent().map(Path::to_path_buf)
}

fn assigned(assignment: &Assignment, repo: &Path) -> Option<(String, String)> {
    let text = repo.to_string_lossy();
    let trimmed = text.trim_end_matches(['/', '\\']);
    assignment(&text).or_else(|| (trimmed != text).then(|| assignment(trimmed)).flatten()).or_else(|| {
        let main = main_worktree(repo)?;
        assignment(&main.to_string_lossy())
    })
}

/// 仓库在 Desktop 模式下生效的身份。未指派账号的仓库继续用 Git 配置（`Ok(None)`）；
/// 指派了账号却没有身份、或身份不合法时报错，写入类命令因此不会带着 Git 配置里的身份提交。
pub fn identity_for(repo: &Path) -> Result<Option<ManagedIdentity>, String> {
    let (settings, assignment) = {
        let guard = RUNTIME.read().map_err(|_| "Commit identity settings unavailable")?;
        let Some(runtime) = guard.as_ref() else {
            return Ok(None);
        };
        if runtime.settings.mode != Mode::Desktop {
            return Ok(None);
        }
        (runtime.settings.clone(), Arc::clone(&runtime.assignment))
    };
    let Some((host, login)) = assigned(assignment.as_ref(), repo) else {
        return Ok(None);
    };
    let wanted = key(&host, &login);
    let identity = settings
        .identities
        .into_iter()
        .find(|identity| key(&identity.host, &identity.login) == wanted)
        .ok_or("Sign in to the repository account once to initialize its managed commit identity.")?;
    if !is_valid(&identity) {
        return Err("The managed commit name or email is invalid. Update Git preferences.".into());
    }
    Ok(Some(identity))
}

pub const IDENTITY_ENV: [&str; 4] =
    ["GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL"];

/// 这条命令要加的身份变量。调用方已经给全四个变量（包括显式清除）时不加。
pub fn environment(repo: &Path, args: &[String], explicit: &[String]) -> Result<Vec<(&'static str, String)>, String> {
    if !needs_identity(args) || IDENTITY_ENV.iter().all(|key| explicit.iter().any(|name| name == key)) {
        return Ok(Vec::new());
    }
    let Some(identity) = identity_for(repo)? else {
        return Ok(Vec::new());
    };
    Ok(IDENTITY_ENV
        .iter()
        .filter(|key| !explicit.iter().any(|name| name == *key))
        .map(|key| (*key, if key.ends_with("NAME") { identity.name.clone() } else { identity.email.clone() }))
        .collect())
}

/// 身份设置是进程级的；改它的测试串行执行。
#[cfg(test)]
pub(crate) fn test_lock() -> std::sync::MutexGuard<'static, ()> {
    static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

#[cfg(test)]
pub(crate) fn install_for_tests(settings: Settings, assignments: Vec<(String, (String, String))>) {
    let assignment: Arc<Assignment> =
        Arc::new(move |path| assignments.iter().find(|(known, _)| known == path).map(|(_, account)| account.clone()));
    *RUNTIME.write().unwrap() = Some(Runtime { settings, assignment, save: Arc::new(|_| Ok(())) });
}

#[cfg(test)]
pub(crate) fn clear_for_tests() {
    *RUNTIME.write().unwrap() = None;
}
