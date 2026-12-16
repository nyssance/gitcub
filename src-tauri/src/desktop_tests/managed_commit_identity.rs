//! app/test/unit/managed-commit-identity-test.ts 与 app/test/unit/git/managed-commit-identity-test.ts（a48546f1d）。
//! Desktop 把身份放在 JS 的 AccountsStore 与 git() 包装里；GitCub 在 Rust 的 commit_identity，
//! 账号按主机 + 登录名记。这里用同样的场景验证可观察结果，Copilot assisted commit 的用例不移植。

use std::path::Path;

use crate::commit_identity::*;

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

fn profile(login: &str, name: &str, email: &str) -> Profile {
    Profile { host: "github.com".into(), login: login.into(), name: name.into(), email: email.into() }
}

fn arguments(values: &[&str]) -> Vec<String> {
    values.iter().map(|value| value.to_string()).collect()
}

// Desktop managed-commit-identity-test.ts「refreshes each API-derived field independently without overwriting an edit」
#[test]
fn refresh_keeps_overrides_and_signed_out_identities() {
    let mut edited = identity("mona", "Custom", "mona@example.com");
    edited.name_overridden = true;
    let signed_out = identity("hubot", "Hubot", "hubot@example.com");
    let refreshed = refresh(
        &[edited, signed_out.clone()],
        &[profile("MONA", "Mona Lisa", "new@example.com"), profile("octo", "Octo", "o@example.com")],
    );
    assert_eq!(refreshed.len(), 3);
    assert_eq!((refreshed[0].name.as_str(), refreshed[0].email.as_str()), ("Custom", "new@example.com"));
    assert!(refreshed[0].name_overridden && !refreshed[0].email_overridden);
    assert_eq!(refreshed[1], signed_out);
    assert_eq!(refreshed[2].login, "octo");
}

// Desktop managed-commit-identity-test.ts「rejects invalid edits without changing persisted preferences」
#[test]
fn update_rejects_invalid_and_unknown_edits() {
    let settings = Settings {
        mode: Mode::Git,
        identities: vec![identity("mona", "Mona", "mona@example.com")],
        ..Settings::default()
    };
    let edit = |name: Option<&str>, email: Option<&str>, login: &str| Edit {
        host: "github.com".into(),
        login: login.into(),
        name: name.map(str::to_string),
        email: email.map(str::to_string),
    };
    assert!(update(&settings, Mode::Git, &[edit(Some(" "), None, "mona")], None).is_err());
    assert!(update(&settings, Mode::Git, &[edit(None, Some("a<b>"), "mona")], None).is_err());
    assert!(update(&settings, Mode::Git, &[edit(Some("..."), None, "mona")], None).is_err());
    assert_eq!(
        update(&settings, Mode::Git, &[edit(Some("X"), None, "ghost")], None).unwrap_err(),
        "The account identity is no longer available."
    );
    let updated = update(&settings, Mode::Desktop, &[edit(None, Some("new@example.com"), "MONA")], Some(true)).unwrap();
    assert_eq!(updated.mode, Mode::Desktop);
    assert!(updated.manage_external_applications);
    assert_eq!(updated.identities[0].email, "new@example.com");
    assert!(updated.identities[0].email_overridden && !updated.identities[0].name_overridden);
    // 没传外部应用开关时沿用已保存的值
    assert!(update(&updated, Mode::Git, &[], None).unwrap().manage_external_applications);
}

#[test]
fn desktop_mode_requires_every_identity_to_be_valid() {
    let settings = Settings { mode: Mode::Git, identities: vec![identity("mona", "", "")], ..Settings::default() };
    assert!(update(&settings, Mode::Git, &[], None).is_ok());
    assert!(update(&settings, Mode::Desktop, &[], None).is_err());
}

// Desktop repository-operation.ts isReadOnlyGitCommand / gitCommandNeedsIdentity
#[test]
fn only_mutations_and_var_need_identity() {
    for read in [
        &["-C", "/r", "status", "--porcelain"][..],
        &["-C", "/r", "config", "--get", "user.name"],
        &["-C", "/r", "config", "user.name"],
        &["-C", "/r", "remote", "get-url", "origin"],
        &["-C", "/r", "worktree", "list", "--porcelain"],
        &["-C", "/r", "symbolic-ref", "HEAD"],
        &["-C", "/r", "-c", "core.quotepath=false", "log", "-1"],
    ] {
        assert!(!needs_identity(&arguments(read)), "{read:?}");
    }
    for write in [
        &["-C", "/r", "commit", "-m", "x"][..],
        &["-C", "/r", "var", "GIT_AUTHOR_IDENT"],
        &["-C", "/r", "config", "user.name", "Mona"],
        &["-C", "/r", "config", "--unset", "user.name"],
        &["-C", "/r", "merge", "side"],
        &["-C", "/r", "revert", "--no-edit", "HEAD"],
        &["-C", "/r", "symbolic-ref", "--delete", "HEAD"],
        &["-C", "/r", "worktree", "add", "x"],
        &["-C", "/r", "unknown-command"],
    ] {
        assert!(needs_identity(&arguments(write)), "{write:?}");
    }
}

#[test]
fn caller_supplied_identity_takes_precedence() {
    let _guard = test_lock();
    install_for_tests(
        Settings {
            mode: Mode::Desktop,
            identities: vec![identity("mona", "Mona", "mona@example.com")],
            ..Settings::default()
        },
        vec![("/r".into(), ("github.com".into(), "Mona".into()))],
    );
    let commit = arguments(&["-C", "/r", "commit", "-m", "x"]);
    let all = IDENTITY_ENV.map(str::to_string);
    assert!(environment(Path::new("/r"), &commit, &all).unwrap().is_empty());
    let partial = environment(Path::new("/r"), &commit, &["GIT_AUTHOR_NAME".to_string()]).unwrap();
    assert_eq!(partial.len(), 3);
    assert!(partial.iter().all(|(key, _)| *key != "GIT_AUTHOR_NAME"));
    let full = environment(Path::new("/r/"), &commit, &[]).unwrap();
    assert_eq!(full[0], ("GIT_AUTHOR_NAME", "Mona".to_string()));
    assert_eq!(full[1], ("GIT_AUTHOR_EMAIL", "mona@example.com".to_string()));
    assert!(environment(Path::new("/r"), &arguments(&["-C", "/r", "status"]), &[]).unwrap().is_empty());
    assert!(environment(Path::new("/unassigned"), &commit, &[]).unwrap().is_empty());
    clear_for_tests();
}

// Desktop git/managed-commit-identity-test.ts「allows repository reads without a managed identity but blocks authorship」
#[test]
fn assigned_repository_without_identity_blocks_mutations_only() {
    let _guard = test_lock();
    install_for_tests(
        Settings { mode: Mode::Desktop, ..Settings::default() },
        vec![("/r".into(), ("github.com".into(), "mona".into()))],
    );
    assert!(environment(Path::new("/r"), &arguments(&["-C", "/r", "status"]), &[]).is_ok());
    assert_eq!(
        environment(Path::new("/r"), &arguments(&["-C", "/r", "commit", "-m", "x"]), &[]).unwrap_err(),
        "Sign in to the repository account once to initialize its managed commit identity."
    );
    clear_for_tests();
}

// Desktop git/managed-commit-identity-test.ts：
// 「isolates repositories and leaves native config and external Git untouched」
// 「preserves the original author on amend」「uses managed identity for merge and revert commits」
// 外加原版 getManagedCommitIdentityForPath 的链接工作树分支。
#[test]
fn managed_identity_reaches_real_commits_without_touching_git_config() {
    use crate::git::Git;
    use crate::test_repo::git;
    let _guard = test_lock();
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    let (first, second, linked) = (root.join("first"), root.join("second"), root.join("linked"));
    for repo in [&first, &second] {
        std::fs::create_dir_all(repo).unwrap();
        git(repo, &["init", "-q", "-b", "main", "."]);
        git(repo, &["config", "user.name", "Native"]);
        git(repo, &["config", "user.email", "native@example.com"]);
        git(repo, &["commit", "-q", "--allow-empty", "-m", "base"]);
    }
    install_for_tests(
        Settings {
            mode: Mode::Desktop,
            identities: vec![identity("mona", "Managed Mona", "mona@example.com")],
            ..Settings::default()
        },
        vec![(first.to_string_lossy().into_owned(), ("github.com".into(), "mona".into()))],
    );
    let author =
        |repo: &Path, rev: &str| git(repo, &["show", "-s", "--format=%an|%ae|%cn|%ce", rev]).trim().to_string();
    let managed = "Managed Mona|mona@example.com|Managed Mona|mona@example.com";
    let native = "Native|native@example.com|Native|native@example.com";

    Git::new(Some(&first)).args(["commit", "--allow-empty", "-m", "managed"]).run().unwrap();
    assert_eq!(author(&first, "HEAD"), managed);
    // 没指派账号的仓库继续用 Git 配置；外部 git 与仓库配置都不受影响
    Git::new(Some(&second)).args(["commit", "--allow-empty", "-m", "native"]).run().unwrap();
    assert_eq!(author(&second, "HEAD"), native);
    git(&first, &["commit", "-q", "--allow-empty", "-m", "external"]);
    assert_eq!(author(&first, "HEAD"), native);
    assert_eq!(git(&first, &["config", "user.name"]).trim(), "Native");
    assert_eq!(
        Git::new(Some(&first)).args(["var", "GIT_AUTHOR_IDENT"]).stdout().unwrap().split(" <").next(),
        Some("Managed Mona")
    );

    // amend 保留原作者，提交者换成托管身份
    Git::new(Some(&first)).args(["commit", "--amend", "--allow-empty", "-m", "amended"]).run().unwrap();
    assert_eq!(author(&first, "HEAD"), "Native|native@example.com|Managed Mona|mona@example.com");

    // cherry-pick 与 rebase 同样保留原作者，只换提交者
    git(&first, &["branch", "base"]);
    git(&first, &["checkout", "-q", "-b", "source", "base"]);
    std::fs::write(first.join("picked"), "picked\n").unwrap();
    git(&first, &["add", "--", "picked"]);
    git(&first, &["commit", "-q", "-m", "Picked"]);
    let picked = git(&first, &["rev-parse", "HEAD"]).trim().to_string();
    git(&first, &["checkout", "-q", "-b", "target", "base"]);
    Git::new(Some(&first)).args(["cherry-pick", &picked]).run().unwrap();
    assert_eq!(author(&first, "HEAD"), "Native|native@example.com|Managed Mona|mona@example.com");
    git(&first, &["checkout", "-q", "-b", "upstream", "base"]);
    std::fs::write(first.join("upstream"), "upstream\n").unwrap();
    git(&first, &["add", "--", "upstream"]);
    git(&first, &["commit", "-q", "-m", "Upstream"]);
    git(&first, &["checkout", "-q", "target"]);
    Git::new(Some(&first)).args(["rebase", "upstream"]).run().unwrap();
    assert_eq!(author(&first, "HEAD"), "Native|native@example.com|Managed Mona|mona@example.com");
    git(&first, &["checkout", "-q", "main"]);

    // 合并与回滚产生的新提交用托管身份
    git(&first, &["checkout", "-q", "-b", "side"]);
    std::fs::write(first.join("side"), "side\n").unwrap();
    git(&first, &["add", "--", "side"]);
    git(&first, &["commit", "-q", "-m", "Side"]);
    let side = git(&first, &["rev-parse", "HEAD"]).trim().to_string();
    git(&first, &["checkout", "-q", "main"]);
    Git::new(Some(&first)).args(["merge", "--no-ff", "-m", "Merge", "side"]).run().unwrap();
    assert_eq!(author(&first, "HEAD"), managed);
    Git::new(Some(&first)).args(["revert", "--no-edit", &side]).run().unwrap();
    assert_eq!(author(&first, "HEAD"), managed);

    // 链接工作树跟随主工作树的指派
    git(&first, &["worktree", "add", "-q", "-b", "linked", &linked.to_string_lossy()]);
    Git::new(Some(&linked)).args(["commit", "--allow-empty", "-m", "linked"]).run().unwrap();
    assert_eq!(author(&linked, "HEAD"), managed);
    clear_for_tests();
}

// app/test/unit/ui/repository-account-test.tsx「does not preselect even one account and filters by endpoint」
// 在 Rust 一侧的兜底：没有指派账号的仓库，候选不止一个时不替用户选。
#[test]
fn an_unassigned_repository_never_gets_an_account_picked_for_it() {
    use crate::named_store::{ACCOUNT_CHOICE_REQUIRED, default_account};
    let logins = |names: &[&str]| names.iter().map(|name| name.to_string()).collect::<Vec<_>>();
    // 只有主账号，或一个账号都没有：照旧走实例的主凭据
    assert!(default_account("github.com", Some("mona"), &[]).unwrap().is_none());
    assert!(default_account("github.com", None, &[]).unwrap().is_none());
    // 附加账号里那个就是主账号自己（大小写不同也算）：仍然只有一个候选
    assert!(default_account("github.com", Some("mona"), &logins(&["Mona"])).unwrap().is_none());
    // 主账号没登录，附加账号恰好一个：用它
    let only = default_account("github.com", None, &logins(&["hubot", "HUBOT"])).unwrap().unwrap();
    assert_eq!((only.host.as_str(), only.login.as_str(), only.primary), ("github.com", "hubot", false));
    // 不止一个候选：等用户选
    assert_eq!(default_account("github.com", Some("mona"), &logins(&["hubot"])).unwrap_err(), ACCOUNT_CHOICE_REQUIRED);
    assert_eq!(default_account("github.com", None, &logins(&["mona", "hubot"])).unwrap_err(), ACCOUNT_CHOICE_REQUIRED);
}
