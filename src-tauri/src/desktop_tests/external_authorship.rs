//! app/test/unit/external-authorship-test.ts（a48546f1d）的核心场景，跑在 Rust 的 external_authorship 上。
//! 全局配置用临时目录里的文件，`GIT_CONFIG_GLOBAL` 只传给用来独立检查结果的 git 子进程，不改进程环境。

use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;

use crate::commit_identity::{ManagedIdentity, Mode, Settings};
use crate::external_authorship::{Installation, Repository, Storage, synchronize};

#[derive(Default)]
struct Memory(Mutex<Option<Installation>>);

impl Storage for Memory {
    fn read(&self) -> Result<Option<Installation>, String> {
        Ok(self.0.lock().unwrap().clone())
    }
    fn write(&self, installation: &Installation) -> Result<(), String> {
        *self.0.lock().unwrap() = Some(installation.clone());
        Ok(())
    }
    fn remove(&self) -> Result<(), String> {
        *self.0.lock().unwrap() = None;
        Ok(())
    }
}

struct Fixture {
    _directory: tempfile::TempDir,
    root: PathBuf,
    global: PathBuf,
    storage: Memory,
}

impl Fixture {
    fn new() -> Self {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().canonicalize().unwrap();
        let global = root.join("home").join(".gitconfig");
        std::fs::create_dir_all(global.parent().unwrap()).unwrap();
        std::fs::write(&global, "[user]\n\tname = Original\n\temail = original@example.com\n").unwrap();
        Self { _directory: directory, root, global, storage: Memory::default() }
    }

    /// 像外部应用那样跑 git：只看到这份全局配置。
    fn git(&self, cwd: &Path, args: &[&str]) -> String {
        let output = Command::new("git")
            .arg("-C")
            .arg(cwd)
            .args(args)
            .env("GIT_CONFIG_GLOBAL", &self.global)
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env_remove("GIT_AUTHOR_NAME")
            .env_remove("GIT_AUTHOR_EMAIL")
            .env_remove("GIT_COMMITTER_NAME")
            .env_remove("GIT_COMMITTER_EMAIL")
            .output()
            .unwrap();
        assert!(output.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&output.stderr));
        String::from_utf8(output.stdout).unwrap().trim_end().to_string()
    }

    fn repository(&self, name: &str) -> PathBuf {
        let path = self.root.join(name);
        std::fs::create_dir_all(&path).unwrap();
        self.git(&path, &["init", "-q", "-b", "main", "."]);
        path
    }

    fn sync(&self, settings: &Settings, repositories: &[Repository], apply: bool) -> Result<(), String> {
        let global = self.global.clone();
        synchronize(settings, repositories, &self.storage, &move || Ok(global.clone()), apply)
    }

    fn generated(&self) -> PathBuf {
        self.global.parent().unwrap().join(".gitcub-identities")
    }
}

fn identity(login: &str, name: &str, email: &str) -> ManagedIdentity {
    ManagedIdentity {
        host: "github.com".into(),
        login: login.into(),
        name: name.into(),
        email: email.into(),
        name_overridden: false,
        email_overridden: false,
    }
}

fn settings(identities: Vec<ManagedIdentity>) -> Settings {
    Settings { mode: Mode::Desktop, identities, manage_external_applications: true }
}

fn assigned(path: &Path, login: &str) -> Repository {
    Repository { path: path.to_string_lossy().into_owned(), account: Some(("github.com".into(), login.into())) }
}

// 「does not discover or create configuration until explicitly enabled」
#[test]
fn external_authorship_is_inert_until_enabled() {
    let fixture = Fixture::new();
    let repository = fixture.repository("repo");
    let before = std::fs::read(&fixture.global).unwrap();
    let mut disabled = settings(vec![identity("alice", "Alice", "alice@example.com")]);
    disabled.manage_external_applications = false;
    fixture.sync(&disabled, &[assigned(&repository, "alice")], true).unwrap();
    let mut git_mode = settings(vec![identity("alice", "Alice", "alice@example.com")]);
    git_mode.mode = Mode::Git;
    fixture.sync(&git_mode, &[assigned(&repository, "alice")], true).unwrap();
    assert_eq!(std::fs::read(&fixture.global).unwrap(), before);
    assert!(!fixture.generated().exists());
    assert!(fixture.storage.read().unwrap().is_none());
}

// 「installs after earlier includes, creates actual external commits, and preserves local overrides」
// 「covers future linked worktrees …」「removes its include and every generated identity on disable …」
#[test]
fn external_authorship_routes_repositories_and_uninstalls_cleanly() {
    let fixture = Fixture::new();
    let (first, second) = (fixture.repository("first"), fixture.repository("second"));
    let enabled = settings(vec![
        identity("alice", "Alice \"A\" Example", "alice@example.com"),
        identity("bob", "Bob", "bob@example.com"),
    ]);
    fixture
        .sync(
            &enabled,
            &[assigned(&first, "alice"), Repository { path: second.to_string_lossy().into_owned(), account: None }],
            true,
        )
        .unwrap();

    // 外部 git 在指派了账号的仓库里用托管身份，真的提交也是
    assert_eq!(fixture.git(&first, &["config", "user.name"]), "Alice \"A\" Example");
    fixture.git(&first, &["commit", "-q", "--allow-empty", "-m", "external commit"]);
    assert_eq!(
        fixture.git(&first, &["show", "-s", "--format=%an <%ae>|%cn <%ce>", "HEAD"]),
        "Alice \"A\" Example <alice@example.com>|Alice \"A\" Example <alice@example.com>"
    );
    // 没指派的仓库不受影响；全局配置原有内容还在，include 在最后
    assert_eq!(fixture.git(&second, &["config", "user.name"]), "Original");
    let global = std::fs::read_to_string(&fixture.global).unwrap();
    assert!(global.starts_with("[user]\n\tname = Original\n\temail = original@example.com\n"));
    assert!(global.ends_with("[include]\n\tpath = \".gitcub-identities/identities.gitconfig\"\n"));
    // 仓库自己的本地设置优先
    fixture.git(&first, &["config", "--local", "user.name", "Local override"]);
    assert!(fixture.git(&first, &["var", "GIT_AUTHOR_IDENT"]).starts_with("Local override <alice@example.com>"));
    fixture.git(&first, &["config", "--local", "--unset", "user.name"]);

    // 以后新建的链接工作树也覆盖；改指派后整个仓库网络一起变
    let linked = fixture.root.join("linked");
    fixture.git(&first, &["worktree", "add", "-q", "-b", "linked", &linked.to_string_lossy()]);
    assert_eq!(fixture.git(&linked, &["config", "user.name"]), "Alice \"A\" Example");
    fixture.sync(&enabled, &[assigned(&first, "bob")], false).unwrap();
    assert_eq!(fixture.git(&first, &["config", "user.name"]), "Bob");
    assert_eq!(fixture.git(&linked, &["config", "user.email"]), "bob@example.com");

    // 取消指派：路由没了，回到全局值
    fixture.sync(&enabled, &[Repository { path: first.to_string_lossy().into_owned(), account: None }], false).unwrap();
    assert_eq!(fixture.git(&first, &["config", "user.name"]), "Original");

    // 关掉：include 与所有生成的文件都清掉，其他全局设置原样
    std::fs::write(
        &fixture.global,
        format!("{}[core]\n\teditor = vim\n", std::fs::read_to_string(&fixture.global).unwrap()),
    )
    .unwrap();
    let mut disabled = enabled.clone();
    disabled.manage_external_applications = false;
    fixture.sync(&disabled, &[assigned(&first, "alice")], true).unwrap();
    assert!(!fixture.generated().exists());
    assert_eq!(
        std::fs::read_to_string(&fixture.global).unwrap(),
        "[user]\n\tname = Original\n\temail = original@example.com\n[core]\n\teditor = vim\n"
    );
    assert!(fixture.storage.read().unwrap().is_none());
}

// 「repairs precedence only when explicitly applying authorship changes」
// 「does not restore an externally removed include on routing updates or restart」
#[test]
fn external_authorship_moves_its_include_only_when_applying() {
    let fixture = Fixture::new();
    let repository = fixture.repository("repo");
    let enabled =
        settings(vec![identity("alice", "Alice", "alice@example.com"), identity("bob", "Bob", "bob@example.com")]);
    fixture.sync(&enabled, &[assigned(&repository, "alice")], true).unwrap();
    // 用户之后在全局配置末尾另选了名字：后台对账不去抢回优先级
    fixture.git(&repository, &["config", "--global", "user.name", "Later choice"]);
    let later = format!("{}[user]\n\tname = Later choice\n", std::fs::read_to_string(&fixture.global).unwrap());
    std::fs::write(&fixture.global, &later).unwrap();
    fixture.sync(&enabled, &[assigned(&repository, "bob")], false).unwrap();
    assert_eq!(fixture.git(&repository, &["config", "user.name"]), "Later choice");
    assert_eq!(fixture.git(&repository, &["config", "user.email"]), "bob@example.com");
    // 用户明确保存身份设置时才把 include 挪到最后
    fixture.sync(&enabled, &[assigned(&repository, "bob")], true).unwrap();
    assert_eq!(fixture.git(&repository, &["config", "user.name"]), "Bob");
    assert_eq!(
        fixture.git(&repository, &["config", "--global", "--get-all", "include.path"]),
        ".gitcub-identities/identities.gitconfig"
    );

    // 用户自己删掉了 include：路由更新不把它加回来
    fixture.git(&repository, &["config", "--global", "--unset-all", "include.path"]);
    fixture.sync(&enabled, &[assigned(&repository, "alice")], false).unwrap();
    assert_eq!(fixture.git(&repository, &["config", "user.name"]), "Later choice");
}

// 「matches literal glob characters in repository paths without affecting a neighbor」
#[test]
fn external_authorship_matches_glob_characters_literally() {
    let fixture = Fixture::new();
    let special = fixture.repository("re[p]o*");
    let neighbor = fixture.repository("repo1");
    let enabled = settings(vec![identity("alice", "Alice", "alice@example.com")]);
    fixture.sync(&enabled, &[assigned(&special, "alice")], true).unwrap();
    assert_eq!(fixture.git(&special, &["config", "user.name"]), "Alice");
    assert_eq!(fixture.git(&neighbor, &["config", "user.name"]), "Original");
}

// 「rejects unowned file collisions and preserves other processes locks」
// 「refuses to use an existing unowned directory」「fails safely on a global lock and can retry …」
#[test]
fn external_authorship_refuses_what_it_does_not_own() {
    let fixture = Fixture::new();
    let repository = fixture.repository("repo");
    let enabled = settings(vec![identity("alice", "Alice", "alice@example.com")]);
    let before = std::fs::read(&fixture.global).unwrap();

    // 已有一个不是自己建的同名目录
    std::fs::create_dir(fixture.generated()).unwrap();
    std::fs::write(fixture.generated().join("notes.txt"), "mine").unwrap();
    assert!(
        fixture.sync(&enabled, &[assigned(&repository, "alice")], true).unwrap_err().contains("unrecognized directory")
    );
    assert_eq!(std::fs::read(&fixture.global).unwrap(), before);
    std::fs::remove_dir_all(fixture.generated()).unwrap();

    // 别的进程正拿着全局配置的锁：不改配置、不动那把锁，之后可以重试
    let lock = fixture.global.with_extension("gitconfig.lock");
    let lock = lock.parent().unwrap().join(".gitconfig.lock");
    std::fs::write(&lock, "other process").unwrap();
    assert!(fixture.sync(&enabled, &[assigned(&repository, "alice")], true).is_err());
    assert_eq!(std::fs::read(&fixture.global).unwrap(), before);
    assert_eq!(std::fs::read_to_string(&lock).unwrap(), "other process");
    std::fs::remove_file(&lock).unwrap();
    fixture.sync(&enabled, &[assigned(&repository, "alice")], true).unwrap();
    assert_eq!(fixture.git(&repository, &["config", "user.name"]), "Alice");

    // 目录里多了不认识的文件：关掉时 include 先移除，文件与目录原样留下
    std::fs::write(fixture.generated().join("notes.txt"), "mine").unwrap();
    let mut disabled = enabled.clone();
    disabled.manage_external_applications = false;
    assert!(fixture.sync(&disabled, &[], true).unwrap_err().contains("unrecognized file"));
    assert_eq!(fixture.git(&repository, &["config", "user.name"]), "Original");
    assert!(fixture.generated().join("notes.txt").exists());
    std::fs::remove_file(fixture.generated().join("notes.txt")).unwrap();
    fixture.sync(&disabled, &[], true).unwrap();
    assert!(!fixture.generated().exists());
}

// 「uses saved routing for an unavailable repository …」与未初始化身份的账号
#[test]
fn external_authorship_keeps_saved_routes_and_requires_identities() {
    let fixture = Fixture::new();
    let repository = fixture.repository("repo");
    let enabled = settings(vec![identity("alice", "Alice", "alice@example.com")]);
    assert_eq!(
        fixture.sync(&enabled, &[assigned(&repository, "ghost")], true).unwrap_err(),
        "Sign in to @ghost once to initialize its managed commit identity."
    );
    let missing = fixture.root.join("missing");
    assert!(fixture.sync(&enabled, &[assigned(&missing, "alice")], true).unwrap_err().starts_with("Locate '"));

    fixture.sync(&enabled, &[assigned(&repository, "alice")], true).unwrap();
    let moved = fixture.root.join("moved");
    std::fs::rename(&repository, &moved).unwrap();
    // 仓库暂时不在原处：沿用已保存的路由，不报错
    fixture.sync(&enabled, &[assigned(&repository, "alice")], false).unwrap();
    std::fs::rename(&moved, &repository).unwrap();
    assert_eq!(fixture.git(&repository, &["config", "user.name"]), "Alice");
}

// 「updates and removes a CRLF managed include …」
#[test]
fn external_authorship_preserves_crlf_line_endings() {
    let fixture = Fixture::new();
    let repository = fixture.repository("repo");
    let original = "[user]\r\n\tname = Original\r\n\temail = original@example.com\r\n";
    std::fs::write(&fixture.global, original).unwrap();
    let enabled = settings(vec![identity("alice", "Alice", "alice@example.com")]);
    fixture.sync(&enabled, &[assigned(&repository, "alice")], true).unwrap();
    assert_eq!(
        std::fs::read_to_string(&fixture.global).unwrap(),
        format!("{original}[include]\r\n\tpath = \".gitcub-identities/identities.gitconfig\"\r\n")
    );
    assert_eq!(fixture.git(&repository, &["config", "user.name"]), "Alice");
    let mut disabled = enabled.clone();
    disabled.manage_external_applications = false;
    fixture.sync(&disabled, &[], true).unwrap();
    assert_eq!(fixture.git(&repository, &["config", "user.name"]), "Original");
    assert!(!std::fs::read_to_string(&fixture.global).unwrap().contains("gitcub-identities"));
}

// 「discovers the logical … global config path and preserves its symlink」
// 「contains every generated file in one directory and resolves includes relative to it」
#[cfg(unix)]
#[test]
fn external_authorship_keeps_a_symlinked_global_config() {
    let fixture = Fixture::new();
    let repository = fixture.repository("repo");
    let dotfiles = fixture.root.join("dotfiles");
    std::fs::create_dir(&dotfiles).unwrap();
    let target = dotfiles.join("gitconfig");
    std::fs::rename(&fixture.global, &target).unwrap();
    std::os::unix::fs::symlink(&target, &fixture.global).unwrap();
    let enabled = settings(vec![identity("alice", "Alice", "alice@example.com")]);
    fixture.sync(&enabled, &[assigned(&repository, "alice")], true).unwrap();
    // 链接还在，内容写进了真实文件；生成的目录在逻辑路径旁边——Git 就是按逻辑路径解析相对 include 的
    assert!(std::fs::symlink_metadata(&fixture.global).unwrap().file_type().is_symlink());
    assert!(std::fs::read_to_string(&target).unwrap().contains("gitcub-identities"));
    assert!(fixture.generated().join("identities.gitconfig").is_file());
    assert!(!dotfiles.join(".gitcub-identities").exists());
    assert_eq!(fixture.git(&repository, &["config", "user.name"]), "Alice");
    let entries: Vec<_> =
        std::fs::read_dir(fixture.generated()).unwrap().map(|entry| entry.unwrap().file_name()).collect();
    assert_eq!(entries.len(), 3, "{entries:?}");
}

// 「installs a plain include and preserves ordinary Git edits when removing exact duplicate paths」
// 「repairs ordering after conditional and nested includes without altering their settings」
#[test]
fn external_authorship_coexists_with_user_includes() {
    let fixture = Fixture::new();
    let repository = fixture.repository("repo");
    let home = fixture.global.parent().unwrap();
    std::fs::write(home.join("user.inc"), "[user]\n\tname = User include\n").unwrap();
    std::fs::write(home.join("nested.inc"), "[user]\n\tname = Nested user\n").unwrap();
    let pattern = format!("{}/", repository.to_string_lossy());
    let original = format!(
        "[user]\n\tname = Original\n\temail = original@example.com\n[include]\n\tpath = user.inc\n[includeIf \"gitdir:{pattern}\"]\n\tpath = nested.inc\n"
    );
    std::fs::write(&fixture.global, &original).unwrap();
    assert_eq!(fixture.git(&repository, &["config", "user.name"]), "Nested user");
    let enabled = settings(vec![identity("alice", "Alice", "alice@example.com")]);
    fixture.sync(&enabled, &[assigned(&repository, "alice")], true).unwrap();
    // 排在用户的普通 include 与条件 include 之后才生效，它们本身一字未动
    assert_eq!(fixture.git(&repository, &["config", "user.name"]), "Alice");
    assert!(std::fs::read_to_string(&fixture.global).unwrap().starts_with(&original));

    // 用户又手动加了一条一模一样的 include：重排时收成最后一条，关掉时两条都去掉，别的 include 保留
    fixture
        .git(&repository, &["config", "--global", "--add", "include.path", ".gitcub-identities/identities.gitconfig"]);
    fixture.sync(&enabled, &[assigned(&repository, "alice")], true).unwrap();
    assert_eq!(
        fixture.git(&repository, &["config", "--global", "--get-all", "include.path"]),
        "user.inc\n.gitcub-identities/identities.gitconfig"
    );
    let mut disabled = enabled.clone();
    disabled.manage_external_applications = false;
    fixture.sync(&disabled, &[], true).unwrap();
    assert_eq!(fixture.git(&repository, &["config", "--global", "--get-all", "include.path"]), "user.inc");
    assert_eq!(fixture.git(&repository, &["config", "user.name"]), "Nested user");
}

// 「refuses an EOF append that changes the meaning of a continued user value」
#[test]
fn external_authorship_refuses_an_append_that_would_change_user_configuration() {
    let fixture = Fixture::new();
    let repository = fixture.repository("repo");
    // 末尾是一个用反斜杠续行、没有换行的值：直接在后面追加会被 Git 当成这个值的一部分
    let original = "[user]\n\tname = Original\n\temail = original@example.com\n[alias]\n\tlong = log \\";
    std::fs::write(&fixture.global, original).unwrap();
    let enabled = settings(vec![identity("alice", "Alice", "alice@example.com")]);
    let error = fixture.sync(&enabled, &[assigned(&repository, "alice")], true).unwrap_err();
    assert_eq!(error, "Unable to update external authorship without changing unrelated Git configuration.");
    assert_eq!(std::fs::read_to_string(&fixture.global).unwrap(), original);
    assert!(!fixture.global.with_file_name(".gitconfig.lock").exists());
    assert_eq!(fixture.git(&repository, &["config", "user.name"]), "Original");
}

// 「rejects generated-file symlinks and unowned identity directories」
#[cfg(unix)]
#[test]
fn external_authorship_rejects_symlinked_generated_files() {
    let fixture = Fixture::new();
    let repository = fixture.repository("repo");
    let enabled = settings(vec![identity("alice", "Alice", "alice@example.com")]);
    fixture.sync(&enabled, &[assigned(&repository, "alice")], true).unwrap();
    let router = fixture.generated().join("identities.gitconfig");
    let elsewhere = fixture.root.join("elsewhere.gitconfig");
    std::fs::rename(&router, &elsewhere).unwrap();
    std::os::unix::fs::symlink(&elsewhere, &router).unwrap();
    let before = std::fs::read(&elsewhere).unwrap();
    let renamed = settings(vec![identity("alice", "Renamed", "alice@example.com")]);
    assert!(
        fixture
            .sync(&renamed, &[assigned(&repository, "alice")], true)
            .unwrap_err()
            .contains("regular configuration file")
    );
    // 链接指向的文件没有被写
    assert_eq!(std::fs::read(&elsewhere).unwrap(), before);
}
