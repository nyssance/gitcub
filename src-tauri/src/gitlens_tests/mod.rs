//! GitLens 行为回归。来源与覆盖范围见 tests/gitlens/manifest.json。
//! 测试操作调用生产模块；git CLI 仅用于夹具准备和独立结果检查。

use std::path::Path;
use std::process::Command;

fn git(root: &Path, args: &[&str]) -> String {
    let out = Command::new("git").arg("-C").arg(root).args(args).output().unwrap();
    assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
    String::from_utf8(out.stdout).unwrap()
}

// packages/git-cli/src/providers/__tests__/integration/indexUntouchedByReads.test.ts（eaf82107e）。
// 已跟踪文件只是时间戳变了、内容没变时，工作区比较都想刷新索引并回写。这些读取在后台运行，
// 用户或别的工具可能正在暂存或提交，所以必须不动索引文件，同时仍然回答「干净」。
// GitLens 的入口是 hasWorkingChanges／getWorkingChangesState 等；GitCub 对应的后台读取是状态、
// 工作区 diff（进程内与回退到 git 两条路）、冲突时的二进制路径与冲突标记统计、LFS 状态。
#[test]
fn reads_leave_the_index_untouched_when_only_timestamps_moved() {
    let directory = tempfile::tempdir().unwrap();
    let repo = directory.path();
    git(repo, &["init", "-q", "-b", "main", "."]);
    git(repo, &["config", "user.name", "GitLens test"]);
    git(repo, &["config", "user.email", "gitlens-test@example.invalid"]);
    git(repo, &["config", "commit.gpgsign", "false"]);
    for name in ["a.txt", "b.txt", "c.txt"] {
        std::fs::write(repo.join(name), format!("{name}\n")).unwrap();
        git(repo, &["add", "--", name]);
        git(repo, &["commit", "-q", "-m", &format!("add {name}")]);
    }
    let index = repo.join(".git").join("index");
    let touch = || {
        for name in ["a.txt", "b.txt"] {
            let file = std::fs::File::options().write(true).open(repo.join(name)).unwrap();
            let moved = file.metadata().unwrap().modified().unwrap() + std::time::Duration::from_secs(5);
            file.set_modified(moved).unwrap();
        }
        std::fs::read(&index).unwrap()
    };

    let before = touch();
    let status = crate::status::status(repo).unwrap();
    assert!(status.changes.is_empty(), "{:?}", status.changes.len());
    assert_eq!(std::fs::read(&index).unwrap(), before, "status rewrote the index");

    let before = touch();
    let diff =
        crate::raw_diff::working_directory_diff(repo, "a.txt", crate::raw_diff::FileKind::Normal, false).unwrap();
    assert!(diff.text.is_empty(), "{}", diff.text);
    assert_eq!(std::fs::read(&index).unwrap(), before, "the in-process working diff rewrote the index");

    let before = touch();
    let diff = crate::raw_diff::working_directory_diff_via_git(repo, "a.txt", crate::raw_diff::FileKind::Normal, true)
        .unwrap();
    // 关掉自动刷新后 raw 段会把只动了时间戳的文件列出来（补丁段按内容比较，仍然是空的）
    assert!(!diff.text.contains("@@"), "{}", diff.text);
    assert_eq!(std::fs::read(&index).unwrap(), before, "the git working diff rewrote the index");

    let before = touch();
    assert!(crate::status::binary_paths(repo, "HEAD", &[]).unwrap().is_empty());
    assert_eq!(std::fs::read(&index).unwrap(), before, "the binary path read rewrote the index");

    let before = touch();
    assert!(crate::status::conflict_markers(repo).unwrap().is_empty());
    assert_eq!(std::fs::read(&index).unwrap(), before, "the conflict marker read rewrote the index");

    let before = touch();
    let _ = crate::lfs::state(repo, None);
    assert_eq!(std::fs::read(&index).unwrap(), before, "the LFS state read rewrote the index");

    // 真有改动时照样报出来，索引仍然不动
    let before = touch();
    std::fs::write(repo.join("b.txt"), "b.txt\nedited\n").unwrap();
    assert_eq!(crate::status::status(repo).unwrap().changes.len(), 1);
    let diff = crate::raw_diff::working_directory_diff_via_git(repo, "b.txt", crate::raw_diff::FileKind::Normal, true)
        .unwrap();
    assert!(diff.text.contains("+edited"), "{}", diff.text);
    assert_eq!(std::fs::read(&index).unwrap(), before, "reading a real edit rewrote the index");
}

fn repository() -> tempfile::TempDir {
    let directory = tempfile::tempdir().unwrap();
    let repo = directory.path();
    git(repo, &["init", "-q", "-b", "main", "."]);
    git(repo, &["config", "user.name", "GitLens test"]);
    git(repo, &["config", "user.email", "gitlens-test@example.invalid"]);
    git(repo, &["config", "commit.gpgsign", "false"]);
    git(repo, &["config", "core.quotepath", "true"]);
    directory
}

fn add_commit(repo: &Path, file: &str, content: &str, message: &str) -> String {
    std::fs::write(repo.join(file), content).unwrap();
    git(repo, &["add", "--", file]);
    git(repo, &["commit", "-q", "-m", message]);
    git(repo, &["rev-parse", "HEAD"]).trim().to_string()
}

/// 生产结构的字段是私有的，按前端收到的 JSON 读。
fn field(value: &impl serde::Serialize, name: &str) -> String {
    serde_json::to_value(value).unwrap()[name].as_str().unwrap_or_default().to_string()
}

// packages/git-cli/src/providers/__tests__/integration/embeddedSeparators.test.ts（#5659）。
// 提交信息、作者名、贮藏说明里带 ASCII 记录／字段分隔符（0x1E、0x1D）时，哪条读取路径都不能丢提交或截断字段。
// GitLens 的入口是 getCommit／getLog／getLogForPath／getStash；GitCub 对应历史详情、文件历史、提交图与贮藏列表。
#[test]
fn embedded_ascii_separators_survive_every_read() {
    let directory = repository();
    let repo = directory.path();
    let subject = "Add file \u{1e} with a record sep";
    let message = format!("{subject}\n\nbody \u{1d} with a field sep \u{1e}\u{1d}");
    std::fs::write(repo.join("file.txt"), "one").unwrap();
    git(repo, &["add", "--", "file.txt"]);
    git(repo, &["commit", "-q", "--author=Ev\u{1e}il \u{1d}Name <evil@example.com>", "-m", &message]);
    let evil = git(repo, &["rev-parse", "HEAD"]).trim().to_string();
    assert!(git(repo, &["log", "-1", "--format=%B", &evil]).contains('\u{1e}'), "fixture must keep the separators");
    let after = add_commit(repo, "file.txt", "two", "After");
    std::fs::write(repo.join("stash-file.txt"), "stash content\n").unwrap();
    git(repo, &["add", "--", "stash-file.txt"]);
    git(repo, &["stash", "push", "-q", "-m", "wip \u{1e} with \u{1d} seps"]);

    // getCommit：单个提交
    let single = crate::history::query_details(repo, Some(&evil), Some(1), None, &[]).unwrap();
    assert_eq!(single.len(), 1);
    assert_eq!(field(&single[0], "sha"), evil);
    assert_eq!(field(&single[0], "summary"), subject);
    assert_eq!(field(&single[0], "body").trim_end(), "body \u{1d} with a field sep \u{1e}\u{1d}");
    assert!(field(&single[0], "author").starts_with("Ev\u{1e}il \u{1d}Name <evil@example.com> "));

    // getLog：一个都不能少，字段完整
    let log = crate::history::query_details(repo, Some("HEAD"), None, None, &[]).unwrap();
    assert_eq!(log.iter().map(|commit| field(commit, "sha")).collect::<Vec<_>>(), [after.clone(), evil.clone()]);
    assert_eq!(field(&log[1], "summary"), subject);

    // getLogForPath：文件历史
    let history = crate::file_history::file_history(repo, "file.txt", 0, 100, None).unwrap();
    assert_eq!(
        history.commits.iter().map(|commit| field(commit, "sha")).collect::<Vec<_>>(),
        [after.clone(), evil.clone()]
    );
    assert_eq!(field(&history.commits[1], "summary"), subject);
    // getCommitForFile：跳过最新的一条、只取一条，拿到的就是那个提交
    let lookup = crate::file_history::file_history(repo, "file.txt", 1, 1, None).unwrap();
    assert_eq!(lookup.commits.len(), 1);
    assert_eq!(field(&lookup.commits[0], "sha"), evil);
    assert_eq!(field(&lookup.commits[0], "summary"), subject);

    // 提交图
    let graph = serde_json::to_value(crate::graph::graph(repo, 100, 0, None).unwrap().rows).unwrap();
    let rows = graph.as_array().unwrap();
    let row = rows.iter().find(|row| row["commit"]["sha"] == evil.as_str()).expect("the commit must not be dropped");
    assert_eq!(row["commit"]["summary"], subject);
    assert!(rows.iter().any(|row| row["commit"]["sha"] == after.as_str()));

    // getStash：贮藏说明
    let stashes = crate::ops::stashes(repo).unwrap();
    assert_eq!(stashes.len(), 1);
    assert!(stashes[0].message.ends_with("wip \u{1e} with \u{1d} seps"), "{:?}", stashes[0].message);
}

// packages/git-cli/src/providers/__tests__/integration/commits.singleCommitMerge.test.ts。
// 合并提交的文件列表是相对第一父的改动，不是每个父各一份；贮藏提交给出它的工作区改动。
// 「只问 git 一次 diff」那条断言的是 GitLens 的参数，GitCub 走进程内路径，不适用。
#[test]
fn a_merge_commit_lists_its_first_parent_changes_and_a_stash_its_working_tree() {
    let directory = repository();
    let repo = directory.path();
    add_commit(repo, "base.txt", "base", "Base");
    git(repo, &["checkout", "-q", "-b", "feature"]);
    add_commit(repo, "f.txt", "feature", "Add f");
    git(repo, &["checkout", "-q", "main"]);
    add_commit(repo, "m1.txt", "one", "Add m1");
    add_commit(repo, "m2.txt", "two", "Add m2");
    git(repo, &["checkout", "-q", "feature"]);
    git(repo, &["merge", "-q", "--no-ff", "-m", "Merge main into feature", "main"]);
    let merge = git(repo, &["rev-parse", "HEAD"]).trim().to_string();
    assert_eq!(git(repo, &["rev-list", "--parents", "-1", &merge]).split_whitespace().count(), 3);
    std::fs::write(repo.join("stash-file.txt"), "stash content\n").unwrap();
    git(repo, &["add", "--", "stash-file.txt"]);
    git(repo, &["stash", "push", "-q", "-m", "a stash"]);
    let stash = git(repo, &["rev-parse", "stash@{0}"]).trim().to_string();

    let paths = |sha: &str| {
        let mut paths: Vec<String> =
            crate::history::commit_files(repo, sha).unwrap().into_iter().map(|file| file.path).collect();
        paths.sort();
        paths
    };
    assert_eq!(paths(&merge), ["m1.txt", "m2.txt"]);
    // 进程内路径与 git 命令给出同一份列表
    let via_git: Vec<String> =
        crate::history::commit_files_via_git(repo, &merge).unwrap().into_iter().map(|file| file.path).collect();
    assert_eq!(paths(&merge), via_git);
    assert_eq!(paths(&stash), ["stash-file.txt"]);
}

// packages/git-cli/src/providers/__tests__/integration/quotedPaths.test.ts 与 literalPaths.test.ts。
// git 会给含空格、引号、反斜杠、制表符、非 ASCII 的路径加引号转义，通配字符在 pathspec 里另有含义。
// 读取必须原样给出每个文件名，并且只取被点名的那个文件，不把名字相近的邻居带进来。
#[test]
fn quoted_and_glob_like_paths_are_named_and_selected_exactly() {
    let directory = repository();
    let repo = directory.path();
    let names = [
        "sp ace.txt",
        "quo\"te.txt",
        "uni-é.txt",
        "back\\slash.txt",
        "tab\tname.txt",
        "[glob]*.txt",
        "g.txt",
        ":colon.txt",
    ];
    for name in names {
        std::fs::write(repo.join(name), format!("{name}\n")).unwrap();
    }
    git(repo, &["add", "-A"]);
    git(repo, &["commit", "-q", "-m", "Add awkward names"]);
    let head = git(repo, &["rev-parse", "HEAD"]).trim().to_string();
    let mut expected: Vec<String> = names.iter().map(|name| name.to_string()).collect();
    expected.sort();

    // 提交的文件列表：进程内与 git 两条路都原样给名字
    for files in
        [crate::history::commit_files(repo, &head).unwrap(), crate::history::commit_files_via_git(repo, &head).unwrap()]
    {
        let mut paths: Vec<String> = files.into_iter().map(|file| file.path).collect();
        paths.sort();
        assert_eq!(paths, expected);
    }

    // 纯重命名一个带引号的路径
    git(repo, &["mv", "quo\"te.txt", "re\"named.txt"]);
    git(repo, &["commit", "-q", "-m", "Rename quoted"]);
    let renamed = git(repo, &["rev-parse", "HEAD"]).trim().to_string();
    let files = crate::history::commit_files(repo, &renamed).unwrap();
    assert_eq!(files.len(), 1);
    assert_eq!((files[0].old_path.as_deref(), files[0].path.as_str()), (Some("quo\"te.txt"), "re\"named.txt"));

    // 工作区：改通配字符名的文件和它会匹配到的邻居，状态与 diff 都只认字面路径
    for name in ["[glob]*.txt", "g.txt", "back\\slash.txt", "tab\tname.txt"] {
        std::fs::write(repo.join(name), format!("{name}\nedited\n")).unwrap();
    }
    let mut changed: Vec<String> =
        crate::status::status(repo).unwrap().changes.into_iter().map(|change| change.path).collect();
    changed.sort();
    assert_eq!(changed, ["[glob]*.txt", "back\\slash.txt", "g.txt", "tab\tname.txt"]);
    for (name, neighbor) in
        [("[glob]*.txt", "g.txt"), ("g.txt", "[glob]"), ("back\\slash.txt", "g.txt"), ("tab\tname.txt", "g.txt")]
    {
        for diff in [
            crate::raw_diff::working_directory_diff(repo, name, crate::raw_diff::FileKind::Normal, false).unwrap(),
            crate::raw_diff::working_directory_diff_via_git(repo, name, crate::raw_diff::FileKind::Normal, true)
                .unwrap(),
        ] {
            assert_eq!(diff.text.matches("\n@@ ").count(), 1, "{name}: {}", diff.text);
            assert!(diff.text.contains("+edited"), "{name}: {}", diff.text);
            assert!(!diff.text.contains(&format!("+++ b/{neighbor}")), "{name} pulled in {neighbor}: {}", diff.text);
        }
    }
}

// quotedPaths.test.ts 的未跟踪文件名与暂存的重命名，literalPaths.test.ts 的提交内单文件 diff、根提交、
// 以及按字面路径读提交里与索引里的内容。
#[test]
fn literal_paths_in_commit_diffs_blobs_and_status() {
    let directory = repository();
    let repo = directory.path();
    std::fs::create_dir(repo.join("fol\\der")).unwrap();
    let names = ["[glob]*.txt", "g.txt", "back\\slash.txt", "fol\\der/in side.txt"];
    for name in names {
        std::fs::write(repo.join(name), format!("{name}\n")).unwrap();
    }
    git(repo, &["add", "-A"]);
    git(repo, &["commit", "-q", "-m", "Root"]);
    let root = git(repo, &["rev-parse", "HEAD"]).trim().to_string();
    for name in names {
        std::fs::write(repo.join(name), format!("{name}\nsecond\n")).unwrap();
    }
    git(repo, &["commit", "-q", "-am", "Edit all"]);
    let edit = git(repo, &["rev-parse", "HEAD"]).trim().to_string();

    // 提交内的单文件 diff：只有被点名的那个文件，根提交也一样（对空树比较）
    for name in names {
        for (sha, expected) in [(&edit, "+second"), (&root, &*format!("+{name}"))] {
            for diff in [
                crate::raw_diff::commit_file_diff(repo, sha, name, None, false).unwrap(),
                crate::raw_diff::commit_file_diff_via_git(repo, sha, name, None, true).unwrap(),
            ] {
                assert_eq!(
                    diff.matches("\n@@ ").count() + usize::from(diff.starts_with("@@ ")),
                    1,
                    "{name} at {sha}: {diff}"
                );
                assert!(diff.contains(expected), "{name} at {sha}: {diff}");
            }
        }
    }

    // 按字面路径读提交里的内容与索引里的内容
    assert_eq!(crate::raw_diff::blob_contents(repo, &root, "[glob]*.txt").unwrap(), b"[glob]*.txt\n");
    assert_eq!(crate::raw_diff::blob_contents(repo, &edit, "back\\slash.txt").unwrap(), b"back\\slash.txt\nsecond\n");
    assert_eq!(
        crate::raw_diff::blob_contents(repo, &edit, "fol\\der/in side.txt").unwrap(),
        b"fol\\der/in side.txt\nsecond\n"
    );
    std::fs::write(repo.join("[glob]*.txt"), "staged\n").unwrap();
    git(repo, &["add", "--", ":(literal)[glob]*.txt"]);
    assert_eq!(crate::raw_diff::blob_contents(repo, "", "[glob]*.txt").unwrap(), b"staged\n");
    // 没有这个字面名字的文件就是读不到，不会落到通配能匹配到的邻居上
    assert!(crate::raw_diff::blob_contents(repo, &edit, "[g]*.txt").is_err());

    // 状态：未跟踪文件照磁盘上的名字，暂存的重命名两头都原样
    std::fs::write(repo.join("un tracked \"q\".txt"), "new\n").unwrap();
    std::fs::write(repo.join("tab\tnew.txt"), "new\n").unwrap();
    git(repo, &["mv", "back\\slash.txt", "moved \\ here.txt"]);
    let status = crate::status::status(repo).unwrap();
    let mut untracked: Vec<&str> = status
        .changes
        .iter()
        .filter(|change| matches!(change.kind, crate::status::ChangeKind::Untracked))
        .map(|change| change.path.as_str())
        .collect();
    untracked.sort_unstable();
    assert_eq!(untracked, ["tab\tnew.txt", "un tracked \"q\".txt"]);
    let renamed = status.changes.iter().find(|change| change.path == "moved \\ here.txt").expect("staged rename");
    assert_eq!(renamed.old_path.as_deref(), Some("back\\slash.txt"));
    assert!(matches!(renamed.change, crate::status::ChangeType::Renamed));
}
