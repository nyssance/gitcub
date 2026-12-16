# 热路径基准

`bun run bench` 对比 GitCub 的 Rust/gix 热路径与 Desktop 在同一仓库上执行的等价 git 命令。
结论只对测过的仓库和机器成立；数据来自 `test-results/benchmark/report.json`（不入库）。

## 方法

- `src-tauri/examples/benchmark/`（release 构建）在同一进程里交替执行两侧，每项 10 次，取中位数与最小值。
- GitCub 一侧直接调用生产函数：`status::status`、`history::query_details`（Desktop 移植的 git-store、
  分支比较、PR 分支和提交表单读历史的入口；不带 revision、单个修订号、`A..B` 与 `<rev> --not --remotes` 走 gix 快速路径，
  其中有排除端时照搬 git 的 `limit_list` 受限遍历）、
  `history::commit_files`、`graph::graph`（History 标签页的列表本身：git `--date-order` 的一比一移植把起点能到的
  整条序列排好并按起点集合缓存，之后每页取切片、泳道分配、缓存的装饰索引；2026-10-27 起按页加载并携带泳道游标，
  同日改为从全部分支、远端跟踪分支、标签、HEAD 与贮藏遍历，2026-10-29 改为精确的 `--date-order`，结果表的 graph 行
  来自改完后的那次运行，git 一侧是 GitLens 提交图的 `log --date-order --all`）。
- Desktop 一侧直接起系统 git（不经过本项目封装），参数照搬 `Vendor/desktop`：
  - status：`git --no-optional-locks status --untracked-files=all --branch --porcelain=2 -z`（`app/src/lib/git/status.ts` `getStatus`）
  - history：`git log --date=raw --max-count=100 [--skip=2000] -z --format=<createLogParser 字段> --no-show-signature --no-color --`（`app/src/lib/git/log.ts` `getCommits`）
  - 带修订号的 history：同一条命令加附加参数与 `--end-of-options <rev>`，三种形状对应 Desktop 的
    `getCommit`（单个 SHA、1 条）、`git-store` 的 `upstream..branch` 和无上游时的 `HEAD --not --remotes`；
    范围下界有 `origin/main` 时用它，否则用 `HEAD~5` 的 SHA（Desktop 检出没有 `origin/main`）
  - ahead-behind：Desktop `getAheadBehind` 的 `git rev-list --left-right --count <range 的 ... 形式> --`，
    GitCub 一侧是 `history::left_right_counts`（分支比较列表对每个分支各调一次）
  - lfs-state：GitCub `lfs::state`（选中仓库和每次 Git 操作后都会调用）对 Desktop `isUsingLFS` 的
    `git lfs track --json`（Desktop 只在添加仓库时调用；git-lfs 内部还会再起十来个 git 进程）
  - branch-details：GitCub `branch::list`（分支详情、上游与 PR 目标；原生菜单、分支策略、推送前都会调用）
    对 Desktop `getBranches` 的 `for-each-ref`（`for-each-ref.ts`）；计时前先断言进程内记录与 GitCub 原来的
    `for-each-ref --format=%(refname)%00%(objectname)%00%(upstream)…` 去掉 symref 行后逐字节相同
  - local-config：Desktop `getConfigValue(repository, key, true)` 的 `git config -z --local user.name`
    （打开仓库时读本地身份），GitCub 一侧是 `git_config::get`
  - stashes：Desktop `getStashes`（`app/src/lib/git/stash.ts`，每次刷新都调用）的
    `git log -g --format=%gD%x00%H%x00%gs%x00%T%x00%P refs/stash --`，GitCub 一侧是 `ops::stashes`；
    合成仓库用 `stash create` 与 `stash store` 放 3 条（不动工作区），两个真实仓库没有贮藏，测的是空列表
  - remotes：Desktop `getRemotes`（`app/src/lib/git/remote.ts`，`_refreshRepository` 每次刷新都调用）的
    `rev-parse --git-dir`、`config --null --get-regexp ^remote\..+\.url$` 与每个远端一次 `ls-remote --get-url`，
    GitCub 一侧是 `remote_ops::list`；origin-url 是 GitCub 每次刷新读 origin 的 `remote_ops::get_url`
    对 `git remote get-url -- origin`。两侧结果在计时前先断言相同
  - commit-files：Desktop `getChangedFiles`（`app/src/lib/git/log.ts`）的 `git log -C -M -m -1 --first-parent --raw
    --numstat -z <sha> --`，只数 raw 记录。commit-files 是 HEAD 那个提交；commit-files-recent 是最近 20 个提交逐个
    选中（History 里点一串提交的样子），比单个提交更能代表快速路径作答与让位的混合。计时前先断言进程内结果与
    `commit_files_via_git` 解析出的列表相同，并对最近 200 个提交逐个比对；能在进程内作答的提交还把 raw 段与
    numstat 段的完整输出与 git 逐字节对照（git 一侧设 `GIT_NO_LAZY_FETCH=1`，缺 blob 时跳过而不是去网络上取）
  - commit-file-diff / commit-file-diff-recent：Desktop `getCommitDiff`（`app/src/lib/git/diff.ts`）的
    `git log <sha> -m -1 --no-show-signature --first-parent --patch-with-raw --format= -z --no-color -- <file> [<oldPath>]`，
    文件取该提交文件列表里的第一个（选中提交时默认选中的那个）；commit-file-diff 是 HEAD，recent 是最近 20 个提交。
    计时前对最近 200 个提交逐个断言进程内字节与 git 输出相同
  - blob-read：Desktop `getBlobContents`（`app/src/lib/git/show.ts`，图片预览、语法高亮取两侧内容）的
    `git show <rev>:<file>`，文件取 HEAD 文件列表里第一个仍存在的文件；计时前断言 `<sha>` 与 `<sha>^` 两侧的
    进程内字节与 git 输出相同
  - history 第一页（刚移动过一个分支）：提交、fetch 之后的第一页历史。被测仓库不能写，所以在临时目录里照搬它的 `HEAD`、
    `packed-refs` 与 `refs/` 树（松散文件保持松散），对象经 alternates 借用；每次计时前（不计时）把一个分支在 HEAD 与
    HEAD~1 之间来回移动，两侧都在移动之后计时，命令同 history 第一页
  - 报告里另有 `refs_breakdown`（脚本输出的 refs phase 表）：打开仓库、`references().all()` 与只遍历 `refs/heads/`、
    `refs/remotes/` 的对比、逐个读松散文件（串行与 4 线程）、只 stat、`branch::records_in_process` / `branch::list`、
    引用索引命中与整表重建；`benchmark --refs-only` 只跑这一组
  - tag-index：GitCub `history::tag_index`（翻页时给提交挂标签的那张表）对 Desktop `tag.ts` `getAllTags` 的 `git show-ref --tags -d`
  - working-diff / working-diff-new：Desktop `getWorkingDirectoryDiff`（`app/src/lib/git/diff.ts`，选中工作区文件时调用）的
    `git diff --no-ext-diff --patch-with-raw -z --no-color HEAD -- <file>` 与新文件的 `--no-index -- /dev/null <file>`，
    GitCub 一侧是 `raw_diff::working_directory_diff`（进程内快速路径，见解读）。计时前先断言进程内字节与 git 输出相同、
    `working_directory_diff` 的文本与 git 输出相同。合成仓库用第一个有改动的跟踪文件和第一个未跟踪文件；两个真实仓库
    工作区干净、没有未跟踪文件，测的是「内容与 HEAD 相同」的空 diff，只有 working-diff 一行
  - blame / blame-sample：Desktop `getBlame` 的 `git blame --porcelain -- <file>`（工作区版本，带 `Not Committed Yet`
    假提交），GitCub 一侧是 `blame::blame`（进程内 `blame_engine`，不能保证一致时让位给同一条 git 命令，见解读）。
    blame 是 `tracked` 那一个文件，blame-sample 是下面 8 个抽样文件合计。计时前对这 9 个文件分别按 HEAD
    （`blame --porcelain HEAD --`）与工作区两种形状断言进程内输出与 git 逐字节相同（工作区形状比较前把两侧
    `author-time`/`committer-time` 的「现在」抹平），结果与让位原因记在报告的 `blame_engine` 里
  - blame-old：同一条命令对 4 个「老文件」合计。老文件的选法（`benchmark.rs` `old_files`）：一次
    `git -c core.quotePath=false log --format=%x01 --name-only --no-renames HEAD` 按遍历顺序记下每个路径第一次出现
    （即最后一次改动）的位置，跟踪文件按这个位置从最旧到最新排序（同位置按路径），每个目录只取一个（同一次导入的
    文件历史形状相同），跳过进程内 blame 在 HEAD 形状下会让位的，取前 4 个。这些文件很早加入、之后几乎没改过：
    blame 要沿几万个提交逐个确认路径没变、几乎不做 diff，是路径查找最重的形状。它们也并入上面的逐字节断言
    （每个仓库 13 个文件 × 两种形状共 26 份输出）。
  - 报告里另有 `blame_breakdown`（脚本输出的 old-file blame 表）：同样 4 个老文件逐个计时，进程内一侧用
    `blame_engine::porcelain_profiled` 分段——setup（打开仓库、读设置与 commit-graph 过滤器）、lookup（批量与单个的
    路径查找，即读树）、diff（先算与现算的 diff 加读两版 blob）、rename（`find_rename`）、output（`emit_porcelain`）
    和 other（总时间减去各段：优先队列、`get_origin`、属性检查、提交节点与过滤器查询）——并记 origin 数与
    (提交, 路径) 查找数，与 Desktop 的 `git blame --porcelain -- <file>` 交替跑。`benchmark --blame-only
    [--blame-file <f>]… [--blame-revision <rev>]` 只跑这一组
  - blame-gix-candidate（未上线，只为评估，对照用）：gix 自带的 gix-blame（`Repository::blame_file`，Myers、默认整文件重命名跟踪）
    对 `git blame --porcelain HEAD --`。按 `ls-files` 等距取 8 个两侧都能离线完成的文件（git 一侧设
    `GIT_NO_LAZY_FETCH=1`，blobless 克隆缺历史 blob 时失败而不是走网络），计时前逐行比对（提交、原始行号、原始路径），
    不一致的文件数与行数记在报告的 `blame_gix_candidate` 里
  - open-repository：热缓存下打开仓库要做的四件事串起来（分支列表、状态、第一页历史、远端列表），
    Desktop 一侧是 `for-each-ref`（`for-each-ref.ts` 字段）、status、log、`git remote -v` 四个进程
  - file-history / file-history-second-page / file-history-second-page-rewalk / file-history-third-page /
    file-history-full：History 的「查看文件历史」，GitCub 一侧是 `file_history::file_history`（一页 100 条，
    多取一条判断 hasMore）与 `file_history::follow`。second-page / third-page 和前端一样带着上一页返回的续走游标
    （翻到那一页之前的几页不计时），second-page-rewalk 不带游标、按前 skip+limit+1 条从 HEAD 重走（游标之前的做法，
    也是游标失效时的回退），两行在同一次运行里比。Desktop 没有文件历史，
    git 一侧照搬 GitLens `getLogForPath` → `getLogCore`（`packages/git-cli/src/providers/commits.ts`）的原样命令：
    `git -c log.showSignature=false -c diff.renameLimit=0 log --format=<GitLens 字段> --numstat --raw -M --use-mailmap
    --no-merges -n101 --follow -- <file>`；第二、三页是 GitLens「加载更多」的 `<上一页最后一个提交>^ -- <它的原路径>`
    （历史不够两页、三页的不测）；full 对照 GitCub 回退用的同参数 git 命令（Desktop 提交格式）。文件取最近 200 个
    非合并提交里改得最多的跟踪文件（2026-10-28 文件历史游标那次运行：Desktop 检出 `app/package.json`，1 228 个提交；
    Homebrew `Library/Homebrew/test/formula_installer_spec.rb`，145 个提交）。计时前断言进程内全量与 git 逐字节相同，
    带游标逐页翻到底（最多 50 页）每一页和 hasMore 都与 git 全量的对应切片相同，前三页再与不带游标的从头走相同
- git 一侧只计进程启动、执行和读完输出，不含 dugite 的 JavaScript 解析，因此是 Desktop 耗时的**下界**；
  表中的倍数是保守值。
- 两侧结果数量（文件数、提交数）一并记录在报告里，保证比的是同样的工作量。
- `scripts/synthetic-repository.ts`（`bun run bench` 与 `bun run bench:app` 共用）用一条 `git fast-import` 流生成确定性的合成仓库：50 000 个跟踪文件、201 次提交，
  工作区含 100 个已暂存、200 个未暂存改动、300 个未跟踪文件和 20 个删除，
  `refs/remotes/origin/main` 指向 `main~5`。真实仓库通过命令行参数传入。
- 同一脚本再生成一个停在合并冲突里的仓库：5 000 个跟踪文件、10 次提交，30 个带冲突标记的文本冲突、
  2 个二进制冲突和 1 个 `merge=binary` 冲突（`deps.lock`），对面分支另改了 200 个不冲突的文件。冲突两行只在
  有冲突的仓库里测：
  - conflict-details：Desktop `getBinaryPaths`（`app/src/lib/git/diff.ts`）的 `git diff --numstat -z <MERGE_HEAD>` 加
    `git check-attr --stdin -z merge`，以及 `getFilesWithConflictMarkers`（`diff-check.ts`）的 `git diff --check`，
    三个进程；GitCub 一侧是 `status::conflict_details`。计时前断言冲突路径上的二进制集合与标记数和这三条命令一致
  - conflict-stage-read：`getResolutionDiff` 预览「用我们的」时的 `git show :2:<file> --`，取第一个冲突文件

## 结果（2026-10-29）

机器：Apple M4 Pro（Mac16,11）、24 GB、macOS 27.2、git 2.54.0（Apple Git-157）、rustc 1.99.1。
下面四张表和两个真实仓库的老文件 blame 分段全部来自 2026-10-29 18:20 的同一次
`bun run bench -- test-results/bench-repos/desktop /opt/homebrew`（main 提交 3812f18，脚本先在本机 release 构建
`benchmark` 示例再运行；每项 10 次，中位数，单位 ms；倍数 = git CLI ÷ GitCub）。启动时 load 3.3（1 分钟），
运行期间机器上另有 Spotlight 索引与别的任务，load 升到 9 到 10，所以绝对值只和同一行的另一侧比。
两侧在同一次运行里交替执行同样的工作量。只有四张表里的三行 graph 行来自同日 20:10 的另一次运行（提交图顺序改为
`--date-order` 之后，引擎提交 abc392e，同一条命令，启动时 load 3.2）：graph 的 git 一侧从那次起改为 GitLens 提交图的
命令形状 `log --date-order --exclude=refs/pull/* --all`（Desktop 的输出格式），两侧遍历同一组引用、排同一种序；
「第一页冷」每次先丢掉缓存的整条序列再取第一页，就是打开仓库后第一次看 History 标签页的开销。其余各行仍是 18:20 那次。

### 合成仓库 — 201 次提交，50 000 个跟踪文件，603 处改动，无标签，3 条贮藏，origin/main 落后 5 个提交

| 负载 | GitCub | git CLI | 倍数 |
|---|---:|---:|---:|
| status（未跟踪缓存冷） | 40.8 | 89.6 | 2.20× |
| status（未跟踪缓存热） | 34.4 | 88.4 | 2.57× |
| history 第一页（100 条） | 2.4 | 15.0 | 6.2× |
| history 第一页（刚移动过一个分支） | 3.1 | 14.5 | 4.7× |
| History 标签页第一页冷（graph，整条序列重排） | 1.3 | 13.8 | 10× |
| History 标签页一页（graph，100 条） | 0.9 | 14.1 | 16× |
| history 深翻页（skip 2000） | 0.8 | 12.2 | 15× |
| History 标签页翻到第 2000 行（graph） | 0.8 | 12.7 | 16× |
| history 单个提交（getCommit，1 条） | 0.5 | 12.8 | 27× |
| history 本地提交范围（upstream..branch） | 1.3 | 14.9 | 12× |
| history 未推送提交（HEAD --not --remotes） | 1.2 | 14.8 | 13× |
| ahead-behind（getAheadBehind，A...B） | 1.0 | 13.4 | 13× |
| lfs-state（打开仓库与每次 Git 操作后） | 38.2 | 109.1 | 2.86× |
| branch-details（分支与上游，对 getBranches） | 0.4 | 11.8 | 28× |
| local-config（config --local user.name，打开仓库） | 0.2 | 10.4 | 58× |
| stashes（getStashes，每次刷新） | 0.4 | 12.5 | 34× |
| remotes（getRemotes，每次刷新） | 0.2 | 32.1 | 199× |
| origin-url（remote get-url origin，每次刷新） | 0.2 | 12.0 | 73× |
| commit-files（HEAD 那个提交） | 0.7 | 14.3 | 20× |
| commit-files-recent（最近 20 个提交逐个选中） | 16.2 | 281.3 | 17× |
| commit-file-diff（HEAD 的第一个文件） | 3.9 | 12.5 | 3.2× |
| commit-file-diff-recent（最近 20 个提交各自的第一个文件） | 82.7 | 232.9 | 2.82× |
| blob-read（git show rev:path，HEAD 的第一个文件） | 0.4 | 11.8 | 31× |
| tag-index | 0.2 | 11.6 | 48× |
| blame-gix-candidate（gix-blame，未上线，8 个抽样文件合计） | 121.7 | 130.9 | 1.08× |
| working-diff（工作区选中文件的 diff） | 4.2 | 14.6 | 3.5× |
| working-diff-new（未跟踪文件的 diff） | 3.8 | 11.9 | 3.2× |
| blame（`tracked` 那个文件，工作区版本） | 8.9 | 17.3 | 1.94× |
| blame-sample（8 个抽样文件合计，工作区版本） | 71.2 | 161.2 | 2.26× |
| blame-old（4 个老文件合计，工作区版本） | 34.4 | 69.8 | 2.03× |
| file-history（文件历史第一页，100 条） | 3.1 | 28.9 | 9.4× |
| file-history-full（文件全部历史） | 3.0 | 29.0 | 9.7× |
| open-repository | 41.1 | 126.8 | 3.1× |

### 合并冲突中的仓库（脚本生成）— 10 次提交，5 070 个文件，33 个冲突路径，MERGE_HEAD 存在

| 负载 | GitCub | git CLI | 倍数 |
|---|---:|---:|---:|
| status（未跟踪缓存冷） | 9.0 | 19.5 | 2.17× |
| status（未跟踪缓存热） | 8.6 | 19.8 | 2.31× |
| history 第一页（100 条） | 1.1 | 12.0 | 11× |
| history 第一页（刚移动过一个分支） | 1.7 | 13.8 | 8.1× |
| History 标签页第一页冷（graph，整条序列重排） | 1.0 | 13.1 | 13× |
| History 标签页一页（graph，100 条） | 0.9 | 11.7 | 12× |
| history 深翻页（skip 2000） | 1.1 | 12.0 | 11× |
| History 标签页翻到第 2000 行（graph） | 1.0 | 10.6 | 10× |
| history 单个提交（getCommit，1 条） | 1.1 | 11.9 | 11× |
| history 本地提交范围（upstream..branch） | 1.1 | 11.6 | 10× |
| history 未推送提交（HEAD --not --remotes） | 1.1 | 11.9 | 11× |
| ahead-behind（getAheadBehind，A...B） | 0.8 | 11.5 | 15× |
| lfs-state（打开仓库与每次 Git 操作后） | 3.8 | 68.0 | 18× |
| branch-details（分支与上游，对 getBranches） | 0.8 | 10.9 | 14× |
| local-config（config --local user.name，打开仓库） | 0.4 | 10.2 | 27× |
| stashes（getStashes，每次刷新） | 0.4 | 10.1 | 26× |
| remotes（getRemotes，每次刷新） | 0.4 | 20.4 | 57× |
| origin-url（remote get-url origin，每次刷新） | 0.4 | 10.4 | 28× |
| commit-files（HEAD 那个提交） | 0.9 | 12.9 | 15× |
| commit-files-recent（最近 20 个提交逐个选中） | 9.6 | 157.4 | 16× |
| commit-file-diff（HEAD 的第一个文件） | 1.5 | 13.2 | 8.6× |
| commit-file-diff-recent（最近 20 个提交各自的第一个文件） | 16.5 | 132.6 | 8.1× |
| blob-read（git show rev:path，HEAD 的第一个文件） | 0.7 | 12.3 | 17× |
| tag-index | 0.4 | 12.4 | 30× |
| blame-gix-candidate（gix-blame，未上线，8 个抽样文件合计） | 11.7 | 107.5 | 9.2× |
| working-diff（工作区选中文件的 diff，冲突文件） | 1.7 | 14.3 | 8.6× |
| conflict-details（冲突文件的二进制判定与标记数） | 4.6 | 53.3 | 12× |
| conflict-stage-read（git show :2:<file>） | 1.0 | 12.2 | 12× |
| blame（`tracked` 那个文件，工作区版本） | 2.9 | 13.7 | 4.7× |
| blame-sample（8 个抽样文件合计，工作区版本） | 21.7 | 115.8 | 5.3× |
| blame-old（4 个老文件合计，工作区版本） | 11.6 | 60.5 | 5.2× |
| file-history（文件历史第一页，100 条） | 1.3 | 14.3 | 11× |
| file-history-full（文件全部历史） | 1.3 | 15.0 | 12× |
| open-repository | 13.2 | 57.6 | 4.4× |

### GitHub Desktop 源码检出（c3a5c51ea）— 40 388 次提交，2 615 个文件，689 个标签，1 个 pack，完整单分支克隆（691 个松散引用，未打包），3 个子模块（未初始化），工作区干净

| 负载 | GitCub | git CLI | 倍数 |
|---|---:|---:|---:|
| status（未跟踪缓存冷） | 16.5 | 33.9 | 2.06× |
| status（未跟踪缓存热） | 3.5 | 34.1 | 9.7× |
| history 第一页（100 条） | 3.3 | 32.6 | 9.9× |
| history 第一页（刚移动过一个分支） | 7.3 | 35.0 | 4.8× |
| History 标签页第一页冷（graph，整条序列重排） | 10.2 | 33.1 | 3.2× |
| History 标签页一页（graph，100 条） | 2.7 | 33.4 | 13× |
| history 深翻页（skip 2000） | 3.8 | 27.7 | 7.3× |
| History 标签页翻到第 2000 行（graph） | 2.7 | 33.1 | 12× |
| history 单个提交（getCommit，1 条） | 2.3 | 24.2 | 11× |
| history 本地提交范围（upstream..branch） | 2.2 | 25.0 | 11× |
| history 未推送提交（HEAD --not --remotes） | 3.0 | 25.3 | 8.4× |
| ahead-behind（getAheadBehind，A...B） | 2.3 | 13.8 | 6.0× |
| lfs-state（打开仓库与每次 Git 操作后） | 17.7 | 90.5 | 5.1× |
| branch-details（分支与上游，对 getBranches） | 0.4 | 12.7 | 34× |
| local-config（config --local user.name，打开仓库） | 0.2 | 11.5 | 61× |
| stashes（getStashes，每次刷新） | 0.2 | 12.2 | 64× |
| remotes（getRemotes，每次刷新） | 0.2 | 37.4 | 231× |
| origin-url（remote get-url origin，每次刷新） | 0.2 | 12.4 | 79× |
| commit-files（HEAD 那个提交） | 0.6 | 14.1 | 22× |
| commit-files-recent（最近 20 个提交逐个选中） | 12.9 | 267.7 | 21× |
| commit-file-diff（HEAD 的第一个文件） | 1.0 | 13.3 | 13× |
| commit-file-diff-recent（最近 20 个提交各自的第一个文件） | 21.4 | 256.6 | 12× |
| blob-read（git show rev:path，HEAD 的第一个文件） | 0.6 | 13.1 | 22× |
| tag-index | 1.7 | 24.4 | 14× |
| blame-gix-candidate（gix-blame，未上线，8 个抽样文件合计） | 1919.2 | 943.2 | 0.49× |
| working-diff（工作区选中文件的 diff） | 1.0 | 14.7 | 15× |
| blame（`tracked` 那个文件，工作区版本） | 2.6 | 14.5 | 5.6× |
| blame-sample（8 个抽样文件合计，工作区版本） | 193.5 | 924.5 | 4.8× |
| blame-old（4 个老文件合计，工作区版本） | 58.3 | 179.9 | 3.1× |
| file-history（文件历史第一页，100 条） | 9.6 | 34.4 | 3.6× |
| file-history-second-page（文件历史第二页，接着游标） | 4.2 | 34.3 | 8.2× |
| file-history-second-page-rewalk（第二页，不带游标从头走） | 9.7 | 33.9 | 3.5× |
| file-history-third-page（文件历史第三页，接着游标） | 8.2 | 35.6 | 4.3× |
| file-history-full（文件全部历史） | 53.7 | 176.4 | 3.3× |
| open-repository | 34.6 | 112.9 | 3.3× |

老文件 blame 分段（同一次运行，`blame_breakdown`，中位数 ms；分段含义见「方法」）：

| 老文件 | GitCub | git CLI | 倍数 | setup | lookup | diff | rename | output | other | origin 数 | 路径查找数 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `app/styles/mixins/_ellipsis.scss` | 12.0 | 45.9 | 3.8× | 2.8 | 4.1 | 0.1 | 0.7 | 0.02 | 4.2 | 5654 | 5663 |
| `app/test/fixtures/test-repo/_git/HEAD` | 10.9 | 45.6 | 4.2× | 2.8 | 3.9 | 0.0 | 0.1 | 0.01 | 4.1 | 5625 | 5629 |
| `app/test/fixtures/test-repo/_git/info/exclude` | 11.2 | 44.5 | 4.0× | 2.9 | 4.0 | 0.0 | 0.1 | 0.01 | 4.1 | 5625 | 5628 |
| `app/test/fixtures/test-repo/_git/objects/7c/d6640e5b6ca8dbfd0b33d0281ebe702127079c` | 11.0 | 45.8 | 4.2× | 2.9 | 3.9 | 0.0 | 0.1 | 0.01 | 4.1 | 5625 | 5629 |

### Homebrew 安装目录仓库（2833c25c11）— 53 371 次提交，3 449 个文件，543 个标签，3 个 pack 加 multi-pack-index，工作区干净

| 负载 | GitCub | git CLI | 倍数 |
|---|---:|---:|---:|
| status（未跟踪缓存冷） | 8.0 | 29.4 | 3.7× |
| status（未跟踪缓存热） | 3.4 | 28.9 | 8.6× |
| history 第一页（100 条） | 2.8 | 18.0 | 6.4× |
| history 第一页（刚移动过一个分支） | 4.1 | 18.2 | 4.4× |
| History 标签页第一页冷（graph，整条序列重排） | 13.0 | 31.7 | 2.4× |
| History 标签页一页（graph，100 条） | 1.8 | 31.8 | 17× |
| history 深翻页（skip 2000） | 3.3 | 18.3 | 5.5× |
| History 标签页翻到第 2000 行（graph） | 1.7 | 31.0 | 18× |
| history 单个提交（getCommit，1 条） | 0.6 | 14.8 | 26× |
| history 本地提交范围（upstream..branch） | 0.6 | 15.3 | 24× |
| history 未推送提交（HEAD --not --remotes） | 0.9 | 15.0 | 17× |
| ahead-behind（getAheadBehind，A...B） | 0.9 | 12.8 | 14× |
| lfs-state（打开仓库与每次 Git 操作后） | 8.7 | 86.1 | 9.9× |
| branch-details（分支与上游，对 getBranches） | 0.5 | 12.1 | 24× |
| local-config（config --local user.name，打开仓库） | 0.2 | 11.6 | 63× |
| stashes（getStashes，每次刷新） | 0.2 | 10.7 | 55× |
| remotes（getRemotes，每次刷新） | 0.2 | 34.3 | 212× |
| origin-url（remote get-url origin，每次刷新） | 0.2 | 11.0 | 64× |
| commit-files（HEAD 那个提交） | 0.5 | 12.5 | 23× |
| commit-files-recent（最近 20 个提交逐个选中） | 11.7 | 260.2 | 22× |
| commit-file-diff（HEAD 的第一个文件） | 0.9 | 12.7 | 14× |
| commit-file-diff-recent（最近 20 个提交各自的第一个文件） | 20.9 | 269.2 | 13× |
| blob-read（git show rev:path，HEAD 的第一个文件） | 0.4 | 12.2 | 33× |
| tag-index | 0.3 | 13.6 | 43× |
| blame-gix-candidate（gix-blame，未上线，8 个抽样文件合计） | 1640.2 | 969.0 | 0.59× |
| working-diff（工作区选中文件的 diff） | 1.1 | 16.6 | 16× |
| blame（`tracked` 那个文件，工作区版本） | 7.8 | 21.3 | 2.73× |
| blame-sample（8 个抽样文件合计，工作区版本） | 208.9 | 1007.5 | 4.8× |
| blame-old（4 个老文件合计，工作区版本） | 195.1 | 1098.9 | 5.6× |
| file-history（文件历史第一页，100 条） | 46.7 | 175.6 | 3.8× |
| file-history-second-page（文件历史第二页，接着游标） | 88.0 | 319.8 | 3.6× |
| file-history-second-page-rewalk（第二页，不带游标从头走） | 131.8 | 321.8 | 2.44× |
| file-history-full（文件全部历史） | 131.6 | 474.7 | 3.6× |
| open-repository | 12.2 | 70.2 | 5.8× |

老文件 blame 分段（同一次运行）：

| 老文件 | GitCub | git CLI | 倍数 | setup | lookup | diff | rename | output | other | origin 数 | 路径查找数 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `Library/Homebrew/shims/super/c++` | 43.9 | 236.4 | 5.4× | 4.7 | 21.2 | 0.0 | 1.0 | 0.02 | 17.1 | 23081 | 23089 |
| `Library/Homebrew/test/support/fixtures/bottles/testball_bottle-0.1.el_capitan.bottle.tar.gz` | 44.8 | 266.3 | 5.9× | 5.3 | 23.4 | 0.0 | 1.0 | 0.01 | 14.9 | 17574 | 17588 |
| `Library/Homebrew/test/support/fixtures/cask/AppWithBinary.zip` | 42.7 | 250.6 | 5.9× | 5.2 | 22.1 | 0.0 | 1.4 | 0.01 | 13.7 | 15710 | 15745 |
| `Library/Homebrew/test/support/fixtures/mach/a.out` | 53.7 | 318.1 | 5.9× | 5.2 | 30.0 | 0.0 | 1.0 | 0.02 | 17.9 | 23413 | 23429 |

这次运行的 blame 引擎断言：四个仓库各 13 个文件 × 两种形状共 52 份输出全部与 git 逐字节相同，0 次让位。
gix-blame 候选行的归属比对：合成与冲突仓库全部相同，Desktop 检出 1 个文件 1 183 行、Homebrew 1 个文件 152 行与 git 不同。

### 一个私有仓库（更早的一次运行，未含带修订号的三行、ahead-behind、lfs-state、branch-details、local-config、贮藏与远端两行） — 14 917 次提交，4 121 个文件，75 个标签，9 个 pack 加 multi-pack-index，131 个松散对象，工作区干净

| 负载 | GitCub | git CLI | 倍数 |
|---|---:|---:|---:|
| status | 16.2 | 27.4 | 1.69× |
| history 第一页 | 1.8 | 12.5 | 7.0× |
| History 标签页一页（graph） | 2.6 | 13.3 | 5.0× |
| history 深翻页（skip 2000） | 2.0 | 12.8 | 6.5× |
| commit-files | 9.9 | 10.1 | 1.02× |
| tag-index | 0.4 | 9.5 | 26× |
| working-diff | 10.1 | 10.0 | 0.99× |
| blame | 18.2 | 19.5 | 1.07× |
| open-repository | 46.9 | 66.0 | 1.41× |

## 解读

- 提交历史翻页是最大差距：gix 直接遍历对象库，没有进程启动和文本格式化。三个真实仓库都带 commit-graph，
  排序日期和父提交从图里读，翻 2000 条和翻第一页一样快。History 标签页实际走的 `graph::graph`（含泳道分配和装饰）
  一页 0.9 到 2.7 ms，和 `query_details` 的快速路径同一量级；graph 行的 git 一侧是 GitLens 提交图的
  `log --date-order --exclude=refs/pull/* --all`（Desktop 的输出格式），Desktop 没有提交图。
  `--date-order` 要先把起点能到的整条序列排完（父提交等所有子提交出完才能出），引擎排一次整条按起点集合缓存：
  第一页冷（含整条排序）Desktop 检出 10.2 ms、Homebrew 13.0 ms（40 388 / 53 371 个提交，日期和父提交全从 commit-graph 读），
  仍比 git 的 `log --date-order -n 100`（33.1 / 31.7 ms，git 有世代号时只把入度算到需要的世代，但进程启动与格式化占大头）快；
  之后每页只取切片，1.8 到 2.7 ms。起点（引用、贮藏）一变就重排一次，所以每次提交、fetch 后第一页多付这 10 到 13 ms。
- `history::query_details` 改成 gix 快速路径后第一次测量反而比 git 慢（Desktop 检出 28.1 对 13.8 ms，
  深翻页 39.6 对 13.6；Homebrew 深翻页 19.5 对 15.3；私有仓库 15.0 对 13.3）。分段计时找到两处：
  - `%h` 缩写占 Desktop 检出 27 ms、私有仓库 9 ms：gix 对象库句柄默认在每次前缀查找走完全部索引后重新扫描
    `objects/pack` 目录（Desktop 检出 39 个 pack、156 个文件），一页 100 个提交就是 100 次扫描；私有仓库还要
    逐个遍历松散对象目录。现在每次调用只在首次访问时扫描一次（`refresh_never`），和 git 一个进程只准备一次
    pack 列表相同；缩写降到 0.1 到 0.6 ms。
  - 排序遍历给跳过的 2000 个提交也解码对象，占 Desktop 检出 9 ms、Homebrew 12 ms、私有仓库 6 ms。现在和
    git 的 `parse_commit_in_graph` 一样，在 commit-graph 里的提交只取图里的 34 位时间戳和父提交，只有返回的
    100 条才解码；图之后新增的提交仍读对象，`core.commitGraph=false` 时整条路径读对象。
- 现在每页剩下的开销（Desktop 检出）：打开仓库 0.4 ms，首次访问对象库并加载 39 个 pack 索引约 1 ms
  （`%h` 要在全部索引里确认唯一，git 同样要打开全部 `.idx`），解码 100 个提交 0.5 ms，引用指纹 0.1 ms，
  格式化 0.15 ms。索引加载只能靠跨调用缓存对象库省掉，但那会让 `%h` 在 `git gc` 之后和 git 不一致、
  配置改动也看不到，所以没做。引用指纹在私有仓库（30 个松散引用、11 个目录）是 0.17 ms，只 stat 目录
  能省不到 0.1 ms，但会漏掉原地改写引用文件的情况，保留逐文件指纹。
- 多标签仓库的翻页原本慢 4 倍（Desktop 检出 4.6 ms，Homebrew 4.3 ms，私有仓库 1.0 ms）：每翻一页都把全部标签
  遍历并 peel 一遍，Desktop 检出上这一步占 4.3 ms。装饰索引现在按仓库缓存，以 `packed-refs`、`HEAD` 与
  `refs` 树的修改时间、大小和 inode 做指纹，新建、删除、改写引用、切换分支和 pack-refs 都会失效；表中 tag-index
  行是命中缓存的数值（指纹开销）。同一进程里第一次翻页约 6 ms（含首次加载 pack 索引和建装饰索引），之后 2 ms 左右。
- 带修订号的三种查询（单个提交、`upstream..branch`、`HEAD --not --remotes`）以前每次起一个 git 进程，
  现在快 7× 到 36×；两侧返回的提交数相同（合成仓库 1/5/5，Desktop 检出 1/14/0，Homebrew 1/0/0）。
  有排除端时 git 先用 `limit_list` 求出全部感兴趣的提交再输出（含 SLOP 5 的时钟倒错容忍），快速路径逐步照搬，
  以合成的时钟倒错夹具和四个真实仓库逐字节比对；悬空的远端符号引用、`HEAD~n` 等其余写法让位给 git。
- ahead-behind 以前每个分支起一个 `git rev-list`，现在快 9× 到 16×，计数相同（5/14/0）。
  照 `handle_dotdot_1` 的对称差：gix 求合并基作为排除端，A 带 SYMMETRIC_LEFT 走同一个受限遍历；
  合成夹具里八个引用两两组合、无共同祖先的两条历史，以及五个真实仓库都与 git 的计数一致。
- lfs-state 以前每次都跑 `git lfs version` 和 `git lfs track --json`（约 110 ms，含 git-lfs 内部的
  `config -l`、`ls-files --others`、`check-attr` 等），现在先在进程内确认 git-lfs 会读的属性文件（已跟踪与未忽略的
  `.gitattributes`、`info/attributes`、全局与系统属性文件）都不含 `lfs`，就直接得出「未使用」；含 `lfs` 时才问 git-lfs。
  快 2× 到 10×，剩下的主要是 gix 的未跟踪文件遍历（合成仓库 5 万个文件）。
- 上一轮 status 优化（并行遍历与步骤重叠）测于 2026-10-28 16:51 的另一次 `bun run bench`（合成、冲突、Desktop 检出、Homebrew 同一次运行），
  快 1.6× 到 3.5×；同一次运行里改动前的做法（下面的「previous」阶段）是 65.6 / 12.5 / 42.7 / 12.2 ms，
  现在 55.4 / 11.1 / 21.6 / 8.3 ms。旧、新两个 release 构建在同机交替跑三轮（每轮各 10 次，机器负载 5–9）：
  合成仓库旧 1.52–1.60×、新 1.91–2.37×，Desktop 检出旧 1.17–1.31×、新 1.56–1.75×，Homebrew 旧 2.32–2.43×、新 3.55–3.81×。
  基准里的 status phase 分段表（每段都从新打开的仓库开始）给出改动依据：
  - 合成仓库（5 万个跟踪文件）的关键路径是已跟踪文件的 lstat（单线程 103 ms，6 线程 53 ms，12 线程反而 60 ms），
    目录遍历 37 ms、HEAD 与索引比较 13 ms 和它并行。macOS 内核的 lstat 只能扩到 4–6 个线程，
    gix 默认用全部核心，所以线程数固定为 `min(核数, 6)`。
  - Desktop 检出和 Homebrew 的关键路径是未跟踪文件的目录遍历（gix 单线程，Homebrew 9.2 ms，占整体的大半；
    剖析里 64% 是 `opendir`、19% 是 `getdirentries`）。现在在已跟踪且下面至少有 32 个已跟踪父目录的子树处切分，
    最多 4 个线程并行遍历（`status::untracked::Walk`，Homebrew 9.2 → 6.4 ms）。只发未跟踪文件、不发被忽略文件时
    gix-dir 不会折叠目录，子树的输出只取决于子树本身，所以切分不改变结果；每个子树要重新分类一次根（约 0.1–0.25 ms），
    所以只切大子树。Desktop 检出的遍历受 `app/test/fixtures` 这一棵大子树和内核读目录吞吐所限，并行几乎没有收益。
  - 其余步骤改为与遍历重叠：已跟踪比较在主线程、遍历在另一线程，领先/落后、冲突检查（复用已读的索引，不再重开）
    在等待遍历时完成；HEAD 与上游相同时领先/落后直接返回 0/0。改动前这些步骤串行，Desktop 检出上合计约 4 ms。
  - 结果不变：并行遍历与 gix 单线程遍历逐字相同（基准计时前断言），Rust 测试在带嵌套与否定忽略规则、info/exclude、
    被忽略目录里强制加入的文件、嵌套仓库、符号链接、FIFO、中文路径的夹具与 6 轮随机目录树上，以 1/2/4/8 线程、
    每个目录都切分和默认阈值两种设置，与 gix 单线程遍历和 `git status --porcelain=2 --untracked-files=all` 对照。
    遍历出错时回退到 gix 自己的单线程遍历。
  - 剩余开销：合成仓库剩 lstat，Desktop 检出与 Homebrew 剩目录遍历（`app/test/fixtures` 这类大子树受读目录速度限制），
    后者由下面的未跟踪缓存处理。
- 未跟踪缓存（`src-tauri/src/status/untracked_cache.rs`）：下面的分段来自 2026-10-28 18:16 的
  同一次 `bun run bench`（结果表的冷 / 热两行已换成 2026-10-29 的运行）（机器负载 10–13，另有并行任务在跑基准；18:12 的另一次运行倍数相近：Desktop 检出热 7.5×、Homebrew 热 6.9×）。
  「冷」每次调用前丢掉缓存，等于打开仓库后的第一次调用；「热」先调一次，之后是文件监听触发的那种重复调用。
  - 做法同 git dir.c 的 untracked cache（`valid_cached_dir`），但只存在进程内存，不写 `.git/index` 扩展、不碰用户仓库。
    遍历时 gix-dir 读每个目录之前先记下它的 lstat 签名（dev、inode、mode、nlink、size、mtime 与 ctime 纳秒）、
    `.gitignore` 的 lstat（符号链接再加目标的 stat）、是否含 `.git`；另记索引里该目录整棵子树条目（路径、mode、flags，
    `.gitignore` 加对象 id）的 128 位哈希加和（按 ASCII 小写归并，和 gix 忽略大小写的查找一致），以及遍历报出的直接子项。
    全局输入（`core.excludesFile`、XDG 全局 ignore、`info/exclude` 的内容，完整配置，遍历选项，HOME/XDG 环境）合成一个签名，
    在 gix 构建忽略规则栈之前读，变了就整个作废。
  - 失效规则：目录签名、`.gitignore`、索引子树都没变且不「易变」才复用它的直接子项，子目录逐个校验；目录签名变了，它和父目录都重读
    （子项分类在父目录里做，例如出现 `.git`）；某目录的 `.gitignore` 变了，整棵子树作废；含嵌套仓库或含 `.git` 子目录的目录每次都重读
    （嵌套仓库判定要读 `.git` 内部，目录签名覆盖不到）。重读用同一个 gix-dir 从该目录起遍历，遇到仍有效的子目录不进去、改用记录；
    要重读的起点超过 16 个就整体遍历。racy：签名时间离本次调用开始不到「粒度 + 1 秒」的目录与 `.gitignore` 不可信，下次必定重读
    （参照 git `is_racy_timestamp`）；时钟回拨整体作废。只在 `statfs` 判定为本地 APFS（纳秒）/ HFS+（秒）的卷上启用，
    网络卷、FAT/exFAT 和判断不了的都退回完整遍历；跨设备的目录不信任。缓存只留一个仓库（工作区 + 公共目录 + 索引路径），
    换仓库或出错即丢弃，路径总量超过 64 MiB 不留。
  - 首次调用的成本：整体并行遍历外加每个读过的目录三次 lstat（目录、`.git`、`.gitignore`）和建记录。同一次运行里
    「parallel dirwalk 4 threads」对「untracked cache, cold」：合成仓库 37.1 → 39.1 ms、冲突仓库 4.3 → 4.4 ms、
    Desktop 检出 13.8 → 15.9 ms、Homebrew 7.3 → 9.5 ms（另一次运行 36.2 → 38.7、4.2 → 4.3、14.1 → 15.5、6.4 → 7.3），
    即冷路径多 5–30%。热路径的遍历只剩并行 lstat 所有记录的目录（Desktop 检出 912 个、Homebrew 428 个）：
    6.0 / 1.1 / 2.1 / 1.5 ms。status 总耗时热 4.0–4.5 ms（Desktop 检出）、3.9–4.3 ms（Homebrew），这时关键路径变成
    已跟踪文件的 lstat（约 3 ms）和 HEAD 与索引比较（约 2 ms）。合成仓库与冲突仓库的关键路径本来就是已跟踪文件的 lstat，
    缓存热时总耗时不变（54.6 / 10.6 ms）。
  - 正确性依据：`untracked_cache` 的 11 个 Rust 测试每一步都把缓存结果与不用缓存的并行遍历和
    `git status --porcelain=2 --untracked-files=all` 三方对照，并断言稳定后确实复用了缓存：增删改名文件与目录、空目录、
    改名后把目录 mtime 设回原值（只有 ctime 记下改动）、根与嵌套 `.gitignore` 原地改写 / 新增 / 删除 / 符号链接及其目标改写、
    info/exclude、core.excludesFile（绝对 / 相对路径、换路径、改内容、取消）、add / rm --cached（含整个目录）/ add -f /
    skip-worktree / 提交 / reset、嵌套仓库出现、`.git` 失效、消失、空 `.git`、`.git` 文件、已跟踪目录里的嵌套仓库 HEAD 被删又恢复、
    符号链接与目录互换、已跟踪文件换成目录 / 悬空链接、core.ignoreCase 开关下目录与文件只改大小写、索引里改名、只改配置、
    40 层深目录、按秒截断时间戳（模拟 HFS+）的同一秒内连续改动，以及 150 步随机操作序列。13 个变异（不校验 `.gitignore`、
    不做 racy 判定、不比索引子树、不看易变、子目录变了不重读父目录、不读 info/exclude、只记 excludesFile 路径、目录没变就不查
    `.gitignore`、含 `.git` 的子目录不让父目录易变、`.gitignore` 变了不作废子树、不记配置与选项、嵌套仓库不让父目录易变、
    签名不含 ctime）都至少让一个测试失败。
  - 仍有的风险：正确性建立在「目录条目增删改名必然更新目录 ctime」这一 APFS/HFS+ 语义和系统时钟不大幅回拨上（与 git 的 untracked
    cache 相同的前提）；在别的进程刚好改目录的同一时间粒度内取的签名靠 racy 余量兜底，余量取 1 秒。
- stat 预检、cache-tree 与宽目录切片（`src-tauri/src/status/preload.rs`、`tree_index.rs`、`status.rs` 的 `untracked::Task`）：
  下列分段来自 19:53 那次运行，括号里是 19:56 那次（结果表的 status 行已换成 2026-10-29 的运行）。先测再改，依据如下：
  - git 自己为什么快（`GIT_TRACE2_PERF`，Homebrew）：preload-index 3.3 ms（多线程 lstat 打上 CE_UPTODATE），
    HEAD 与索引的比较只有 0.1 ms，因为 diff-index 信任索引里的 cache-tree（TREE 扩展），根记录和 HEAD 树相同就整棵跳过；
    剩下 12.8 ms 是 read_directory。合成仓库上 preload-index 40–48 ms、diff-index 2.5 ms。
  - 已跟踪比较：gix 的 `index_as_worktree` 每个条目都要 lstat 路径上的每一级目录（防符号链接替换）再 lstat 文件，
    合成仓库 4 线程 66.0 ms（66.0）。改为先做一遍与 git preload-index 同样的 stat 预检：最多 4 个线程按索引顺序分块，
    同一目录的连续条目只确认一次各级目录（逐级 lstat 必须是目录），一个目录里待查条目不少于 16 个时打开目录、用
    `fstatat(AT_SYMLINK_NOFOLLOW)`，否则直接 lstat 全路径；stat 与索引相符（gix 的 `Stat::matches` 与同样的
    trust_ctime / check_stat / use_nsec 选项）、类型与可执行位没变、不 racy、对象不是空 blob（或 size 为 0）的条目算没变，
    其余条目原样组成一个小索引交给 gix，一个都不剩就不调用 gix。skip-worktree、assume-valid、fsmonitor-valid、
    intent-to-add、冲突 stage、gitlink、稀疏索引一律交给 gix。合成仓库 stat 预检 37.6 ms（38.2），
    加上 gix 处理剩下的条目共 39.4 ms（38.6）；冲突仓库 7.3 → 4.7 ms（7.4 → 5.6，200 个 racy 条目留给 gix 读内容）；
    Desktop 检出 3.1 → 2.0 ms（3.6 → 2.9）；Homebrew 3.4 → 1.8 ms（3.6 → 2.6，留给 gix 0 个条目）。
    阈值的依据在分段表里：每目录都打开（从 1 个条目起）Desktop 检出 6.1 ms，从不打开 1.7 ms，合成仓库从不打开 59.3 ms。
    getattrlistbulk 也测过（C 微基准）：合成仓库 50k 文件 4 线程 lstat 39 ms、fstatat 18.7 ms、getattrlistbulk 13.2 ms，
    但它返回目录里的全部条目，Homebrew 这种已跟踪文件稀疏分布在大目录里的仓库上 7.7 ms 对 lstat 1.0 ms，没有采用。
    线程数 8 以上反而变慢（12 线程 48.4 ms），固定为 `min(核数, 4)`。
  - HEAD 与索引：gix `tree_index_status` 先把 HEAD 整棵树展开成一个索引再逐条比较，合成仓库 12.3 ms（12.5）。
    改为照 git diff-index 的做法用 cache-tree：某个目录的记录有效、记录的树 id 与 HEAD 中对应的树相同、记录的条目数与索引里
    该前缀下的条目数相同，就跳过这棵子树；其余树逐层读出与索引条目归并。合成仓库 5.6 ms（5.8，跳过 411 棵树），
    Desktop 检出 2.1 → 0.8 ms，Homebrew 2.5 → 0.6 ms（根记录与 HEAD 相同，一棵树都不读）。
    稀疏索引、有冲突或 intent-to-add 条目、同时有新增与删除（要做改名检测）、配置了复制检测且有新增时整体交给 gix，
    冲突仓库因此不变（1.8 ms）。
  - 宽目录切片：合成仓库 `src` 下 500 个模块目录，原来的切分只能把 `src` 整个交给一个线程，并行遍历 1–8 线程都是 33 ms。
    现在排进队列的目录有至少 64 个已跟踪子目录时切成每线程一片：各片都读这个目录，只进入按名字哈希分给自己的已跟踪子目录，
    目录本身的直接子项与记录只由第 0 片报出。合成仓库 4 线程遍历 24.0 ms（19.4），未跟踪缓存冷 28.7 ms（21.0），
    改动前同机单独测是 33.0 / 37.4 ms；Homebrew 遍历 6.5 → 4.9 ms。
  - 仍是瓶颈：Desktop 检出与 Homebrew 缓存热时总耗时 3.5–3.9 ms 基本没变。分开测时预检 1.8 ms、未跟踪缓存的目录校验
    1.3–1.6 ms，两者并行时争用内核 lstat 吞吐（单独串行跑合计约 3 ms，并行时预检一段就到 3.1 ms），换线程数也不改变。
    合成仓库的瓶颈仍是 5 万次 stat，git 一侧也一样（preload-index 40–48 ms）。
  - 正确性依据：`preload` 12 个测试、`tree_index` 7 个测试。每个预检测试都断言「预检后交给 gix」与「整份索引交给 gix」逐条相同、
    与 `git status --porcelain=2` 的工作区一列相同，以及默认设置与关闭两项优化的 `status` 结果相同；覆盖干净工作区、
    racy 写入（mtime 设到将来、trustctime=false）、同 size 同 mtime 只有 ctime 不同的改写、assume-unchanged / skip-worktree /
    intent-to-add、chmod 与类型变化、core.fileMode=false、已跟踪符号链接、路径上的目录被换成符号链接、CRLF 与 filter 属性、
    子模块与冲突、稀疏检出（非 cone 模式与稀疏索引，后者回退），120 步随机操作序列，以及直接构造的
    intent-to-add / 各 stage / 空 blob / 可执行位 / gitlink / 目录条目。cache-tree 测试与 gix 的完整比较和 git 的暂存一列
    对照：干净时一棵树不读、深层暂存只展开路径上的目录、reset --soft 后记录有效但与 HEAD 不同、没有扩展、各种回退、冲突、
    记录的条目数与索引对不上、150 步随机暂存序列。并行遍历测试与未跟踪缓存测试都加了「每个排进队列的目录都切片」的设置。
  - 变异：预检 11 个变异（不做 racy 判定、不确认各级目录、不比 ctime、不看类型与可执行位、不看 skip-worktree 等标记、
    冲突条目也预检、inode 换算丢失、fstatat 用错名字、去掉空 blob 条件……）中 9 个被测试抓到；「gitlink 也预检」「目录也算没变」
    两个存活，是等价变异：工作区里是目录时 `change_to_match_fs` 与目录判断互为冗余，任一保留都不会放过。cache-tree 10 个变异
    （根 / 子目录记录不比 id、不比条目数、不比 mode、各项回退去掉、索引侧不跳过区间）全部被抓到；宽目录切片 5 个变异
    （其余各片也报子项 / 也记录根目录、未跟踪子目录按哈希分片、不按片过滤、只排一片）全部被抓到。
  - 与 git 的差异：core.checkStat=minimal 时 git 不比 ctime，gix 仍比较 ctime 的秒数，预检沿用 gix 的判定（结果更保守，
    只会多交给 gix 读内容，不会漏报），测试里这一步不与 git 对照。
- 预检与未跟踪缓存共享目录 lstat、冲突时的 cache-tree（`preload.rs` 的 `unresolved_with_dirs`、`untracked_cache.rs` 的
  `check`、`tree_index.rs`）：下列分段来自 2026-10-28 20:38 那次运行，括号里是 20:42 那次；结果表的 status 行是 2026-10-29 的运行。
  - 先测：上一轮的判断是「预检与目录校验并行、争内核 lstat 吞吐」。把两者从已打开的仓库开始分开计时（status 分段表
    `warm:` 各行）：Desktop 检出预检单跑 1.4 ms（2.2）、校验单跑 0.5 ms（0.8）、并跑 3.0 ms（2.9）、先后跑 2.4 ms（3.0）、
    合并 2.5 ms（2.4）；Homebrew 预检 2.4（2.1）、校验 0.3（0.3）、并跑 2.8（2.8）、先后 2.6（2.7）、合并 2.7（2.6）。
    并跑确实比单跑之和还慢，单纯错开（先后跑）收益不稳定。再给 `status::status` 各段打点（临时插桩，300 次中位数）看关键路径：
    主线程是打开与读索引 0.6 ms → 预检 2.9 ms（并跑时被校验拖慢，单跑约 2.3）→ gix 处理剩下的 3 个子模块条目 0.2 ms →
    领先/落后 0.1 ms；遍历线程的校验 1.5 ms 之后还有大小写不敏感查找表 0.3 ms、逐个搬记录 0.2 ms。合并后校验要等预检，
    这 0.5 ms 尾巴会落到关键路径上，所以只合并不够（实测 Desktop 4.1 ms，比不合并的 3.8 ms 还慢）。
  - 改动：预检确认各级目录时把 lstat 结果收集起来（每个目录约一次，Desktop 检出 926 个、Homebrew 457 个），经通道交给
    遍历线程；校验时根目录、未跟踪目录和已有 `.gitignore` 的 lstat 在等的同时做完，索引里有条目的目录等预检送来，
    缺的收到后再自己 lstat；预检没做（稀疏索引、关掉预检、gix 兜底遍历）时发送端被丢掉，校验全部自己 lstat。签名不可信
    的记录照旧直接重读，不等。全部记录都能复用时记录原样留着，不再逐个搬到新表；大小写不敏感查找表只在真要重读目录时建。
    `status::status` 缓存热：Desktop 检出 3.2 ms（3.1），同一次运行里关掉共享 3.9 ms（3.7）；Homebrew 3.0（3.2）对 3.1（3.4）；
    合成仓库 40.9（45.8）对 49.0（45.1）、冲突仓库 8.7（8.4）对 8.8（8.5），这两个仓库的关键路径是 5 万次 stat / 200 个 racy
    条目读内容，两次运行方向不一致，算持平。关掉共享的那一行已经带上「全部复用不搬记录」「按需建查找表」，不是改动前的代码。
  - 仍是瓶颈：缓存热时 Desktop 检出与 Homebrew 的总耗时现在就是预检本身（约 2 ms）加打开、读索引（约 0.6 ms）；Desktop
    检出还有 gix 处理 3 个未初始化子模块条目的 0.2 ms 固定开销。代价：缓存热但有目录要重读时，增量重读要等预检做完才开始
    （以前与预检并行），重读的目录很少时这段很短。
  - HEAD 与索引：索引里有冲突条目时不再整体交给 gix。照 gix `diff::index` 的规则逐条归并：冲突的各个 stage 与
    intent-to-add 条目不报改动，与 HEAD 同一路径的条目对上时一起消耗一次；区间里有这类条目的目录不按记录跳过，其余子树
    照常跳过；同时有新增与删除时仍交给 gix 做改名检测。冲突仓库 `tree_index::changes` 1.2 ms（1.1）对 gix 1.9 ms（1.7）；
    冲突仓库的 status 总耗时由预检里 200 个 racy 条目读内容决定，总体倍数 2.16×（2.12×），改动前 2.09×，在噪声范围内。
  - 正确性：`tree_index` 9 个测试与 gix 的完整比较和 `git status --porcelain=2` 的暂存一列对照，新增：七种冲突形状
    （两边都改、两边都加、删对改、改对删、两边改成不同名字、文件对目录、深处冲突加别处的干净改动）各在 merge 与
    cherry-pick 下、再暂存一处修改、刷新索引后对照（42 步里 36 步没交给 gix，共跳过 84 个目录）；冲突中只有删除、
    有新增、新增加删除（仍回退）、解决冲突；随机序列里加入「把路径换成随机几个 stage」（`update-index --index-info`）；
    在内存里构造覆盖冲突条目、条目数也对得上的有效记录（含「删掉别的路径、新路径只有一个 stage」这种跳过就漏报删除的情形）。
    intent-to-add 原来的回退测试改为断言不回退且其余目录照常跳过。未跟踪缓存测试的每次调用在「用预检送来的 lstat」
    「预检没送」「不等预检」之间轮换，另加两个测试：四种方式各自确认没改动时一个目录都不重读、已跟踪与未跟踪目录里改名后把
    mtime 设回（只有 ctime 记下改动）都能发现；同一秒内只改名、按秒截断签名完全相同时由预检送 lstat 也能发现。
  - 变异：18 个，16 个被抓到。cache-tree：相等时不看冲突、新增一侧不跳过冲突、含冲突的目录也跳过、根记录跳过不看冲突、
    只认冲突不认 intent-to-add、只认 intent-to-add 不认冲突、区间判断少算最后一个条目、跳过的冲突仍记作新增（多回退）8 个
    全部被抓到（后两个和第三个最初存活，补了上面的内存构造用例与「冲突中只有删除」一步后被抓到）。共享 lstat：原始 stat
    换算丢 ctime、丢纳秒，目录变了也不查原来不在的 `.gitignore`，收尾只补等预检的目录，预检记成父目录的路径，`.gitignore`
    变了不作废子树，子目录变了不让父目录重读，送来的 lstat 覆盖已有结论，8 个被抓到（丢 ctime、记成父目录最初存活，补了
    固定方式的测试后被抓到）。存活 2 个：「签名不可信的记录也等预检」是等价变异（不可信的记录在判断等不等之前就定为重读，
    多出来的条件已删掉）；「全部复用时不核对能否从根走到每个记录」也是等价的（走不到的记录原来会被丢掉、现在留着，
    结果相同，`build` 保证每个记录都挂在父目录下）。
- 第一次测量时 Desktop 检出上 GitCub 的 status 反而慢一倍（61 ms 对 29 ms）：
  当时 `status::status` 每次都另起 `git rev-list` 算领先/落后，仓库有子模块时还再起一次完整的 `git status`
  取子模块脏法。两处已改为 gix（隐藏起点的 rev walk、gix 自带的子模块状态）。
- 合成仓库的 status 绝对值在两次运行间从 170 ms 变到 78 ms，git 一侧同步从 246 ms 变到 89 ms，
  倍数稳定；5 万个新文件刚生成时系统索引还在扫描，绝对值只能和同一次运行里的另一侧比。
- 工作区 diff 以前每选中一个文件起一个 `git diff`，现在在进程内生成同样的字节：合成仓库 3.3×（改动文件）和
  2.6×（未跟踪文件），两个真实仓库的空 diff 2.4× 和 18×（Desktop 一行在几次运行里是 1.9× 到 5.6×）。补丁正文来自 git v2.54 xdiff 的逐行移植（`src-tauri/src/xdiff.rs`：
  Myers 不带 `--minimal`、`xdl_cleanup_records`、`xdl_change_compact` 的缩进启发、3 行上下文、`def_ff` 函数名与
  `sane_truncate_line` 的 UTF-8 截断），头部照 `builtin_diff` / `fill_metainfo` / `diff_flush_raw`：raw 记录的第二个对象
  按 `ie_match_stat` 判断工作区是否「脏」（`USE_NSEC`、`USE_STDEV` 四种编译组合结论不一致时让位），缩写照
  `odb_find_abbrev_len` 对不在库里的对象同样加长，路径照 `quote_two` 转义。`-w`、重命名、符号链接、子模块、
  模式变化、带特殊标志的索引条目、稀疏索引、会改变转换或驱动的属性（text/crlf/eol/filter/ident/
  working-tree-encoding/diff/binary 与非空的系统属性文件）、`core.autocrlf`/`core.eol`/`core.bigFileThreshold`/
  `core.checkStat`/非默认的 `core.trustctime`、`core.filemode`、`core.fsmonitor`，任何改变输出的 `diff.*` 设置、
  `GIT_DIFF_OPTS` 等环境变量、子目录与 glob 路径、超过 16 MiB 的文件都交给 git。差分测试覆盖 40 多种形状、
  600 次随机对照、四个四万行级的大文件（只有这种规模 `xdl_split` 的蛇形启发才会生效）和前缀冲突的缩写，
  并用变异（改缩进权重、蛇长、代价上限、函数名长度、INVESTIGATE 阈值、U+FFFF 校验）确认测试能抓到偏差。
  剩余开销主要是读索引、属性栈和 pack 索引；真实仓库只测到了空 diff，改动文件的倍数只来自合成仓库。
- 提交文件列表在进程内用 gix 做第一父（根提交为空树）对提交树的递归差异，再照 git v2.54 diffcore-rename 做重命名检测
  （`src-tauri/src/rename.rs`）。Desktop 的 `-C -M` 里 `-M` 在后，diff.c 把检测模式改回 `DIFF_DETECT_RENAME`，
  所以实际只做重命名、从不报复制：目标是新增，来源只有删除。移植的步骤：`find_exact_renames` 按对象 id 配对，
  候选按 git 哈希表链表的顺序遍历（插入逆序、扩容时链表反转，205 个相同来源恰好在最后一次插入时扩容）、同名优先、
  最多看 100 个；`find_basename_matches` 对来源与目标里各自唯一的文件名比较，门槛 75%；剩下的进 4 候选的相似度矩阵
  （`record_if_better` 同分不替换、`score_compare` 同分时同名优先、稳定排序后贪心配对，门槛 50% 含等号）；
  相似度照 `estimate_similarity`：只比普通文件、大小预筛，`hash_chars` 按换行或 64 字节切块、文本里 CRLF 的 CR 不算。
  raw 记录照 `diff_flush_raw` 拼出来交给同一个解析器。让位：目标数 × 来源数超过 1000²（git 放弃模糊检测并警告）、
  配了 `diff.renameLimit`、`GIT_BASENAME_FACTOR` 与 `GIT_CONFIG_*` 等环境变量、要算相似度的路径带 diff/binary/text 等属性
  （文本与否取决于 `diff` 属性）、裸仓库与稀疏索引里需要算相似度、缺对象（部分克隆 git 会去懒加载）、超过 16 MiB、
  子模块，以及原有的浅克隆、`info/grafts`、`refs/replace/*`、`log.showRoot=false` 的根提交、`log.diffMerges`、短 SHA。
  文件与目录互换现在也作答（gix 与 git 一样报一删一增，树序里 `x` 在 `x/…` 前）。
  差分测试把 raw 段的状态与分数、numstat 段的增删行数（`builtin_diffstat`：二进制 `-\t-\t`，对象相同 0/0，重命名的
  `\0旧\0新\0`）整段与 git 逐字节对照：精确/相似/同名优先/多来源并列/目录移动/二进制/CRLF/空文件/符号链接/模式变化/
  类型变化/文件名阶段命中与不命中/41 档相似度梯度/正好 50%/4 候选上限/1000² 边界、200 个随机提交（128 个重命名，
  56 个带修改），以及 Homebrew 最近 1000 个提交全部逐字节一致（24 个含重命名）、Desktop 最近 1000 个提交里 340 个
  完整输出一致、另 657 个 git 自己缺 blob 算不了 numstat 时对照 raw 段解析结果一致（1 个让位，2 个 git 也读不了）。
  变异测试 19 个变异抓到 16 个，剩下 3 个是等价变异：去掉大小预筛（被筛掉的对分数必然低于门槛）、spanhash 乘数
  0x61 改 0x62（只在哈希碰撞时有差别）、numstat 跳过 0/0 修改（不忽略空白时不会出现）。
  最近 200 个提交里快速路径作答从 Desktop 157 个、Homebrew 168 个变成两边都是 200 个（分别含 3 个、5 个重命名提交）；
  HEAD 两个仓库都是「新增加修改」，以前让位，现在 Homebrew 0.95× → 20×，最近 20 个提交 2.6× → 23×；合成仓库 19×。
  Desktop 检出在完整克隆上复测：HEAD 一行 0.81× → 20×，最近 20 个提交 3.1× → 20×。
- 历史里选中文件的 diff 复用工作区 diff 的 xdiff 移植与头部拼装，比较第一父（根提交为空树）与提交里这一个路径：
  Desktop 与 Homebrew 最近 200 个提交的第一个文件全部 200 个由进程内作答且与 git 逐字节相同（Homebrew 含 1 个重命名）。
  Homebrew HEAD 一行 11×，最近 20 个提交 11×，合成仓库 3.2×；冲突仓库 HEAD 的第一个文件是二进制图片，以前让位（0.84×，
  让位前白花约 0.9 ms：打开仓库、读 5 070 条索引、属性栈与两个 blob），现在两侧照 diff.c `builtin_diff` 判定
  （前 8000 字节有 NUL；diff/binary 属性让位）后输出补丁头加 `Binary files <a> and <b> differ`（标签照 `quote_two`，
  新增或删除的一侧是 `/dev/null`，没有 `---`/`+++`），6.7×，最近 20 个提交 4.0× → 7.0×；二进制的重命名仍让位。
  Desktop 检出（完整克隆）HEAD 一行 11×、最近 20 个提交 9.4×。带旧路径时（Desktop 对重命名文件传 `oldPath`）pathspec 只留这两个路径，旧路径被删、新路径新增就是
  一对一的 diffcore-rename：对象相同满分，否则分数只取决于这一对，过 50% 就输出 `similarity index`、`rename from`、
  `rename to`（`quote_c_style`）、对象不同时才有的 index 行与 `a/旧`、`b/新` 标签；没配上（git 分别输出删除与新增）、
  旧路径只是修改、模式变化、二进制、`diff.renames`/`diff.renameLimit`、旧路径带属性都让位。提交没改这个路径
  （带 pathspec 的 `git log -1` 会顺着第一父往前找最近一次改它的提交）、`-w`、符号链接、子模块、目录、超过 16 MiB，
  以及工作区 diff 那一套属性、配置与环境变量检查（另加 `diff.external`、`GIT_EXTERNAL_DIFF`，`git log -p` 会用它们）
  都交给 git。差分测试覆盖 40 多种形状在普通提交、根提交与合并提交里的 diff、600 次随机对照、重命名的 10 种形状与
  150 个随机一删一增（115 个被 git 配成重命名，全部进程内作答且逐字节相同）、`core.quotePath` 与 `core.abbrev`，以及让位的各种形状。
- blob 读取在进程内按 `<完整 SHA 或 HEAD>[^]:<路径>` 找树条目、读对象：Desktop 5.4×，Homebrew 25×，合成仓库 27×。
  `git show` 输出 blob 时只有命令行给了 `--textconv` 才转换（builtin/log.c `show_blob_object`），不做 textconv、
  行尾或 filter 转换；差分测试在配了 textconv、smudge filter、`eol=crlf` 与 `core.autocrlf=true` 的仓库里对照
  `git show` 的字节确认这一点，并覆盖符号链接、空文件、二进制、中文路径、`HEAD`、`^` 与 partial 读取的前缀长度。
  路径不存在、目录、子模块、根提交的 `^`、短 SHA 或其他修订号写法、缺失对象（部分克隆要懒加载）、替换对象、
  浅克隆与移植都交给 git，错误与退出码仍是 git 的。partial 读取命中快速路径时也省掉了先跑的 `rev-parse --verify`。
- 冲突细节以前每次刷新状态起三个进程（`diff --numstat <rev>` 要把工作区和 `<rev>` 整棵比一遍），现在只对
  冲突路径在进程内作答：冲突仓库 12.8×，读索引阶段 9.8×。git 自己算这两件事时，
  diff-index 对冲突路径比较 `<rev>` 里的 blob 与工作区文件（内容相同就被 skip_stat_unmatch 丢掉，任一侧前 8000
  字节有 NUL 就记 `-\t-\t`）；diff-files 对冲突路径只比 stage 2 与工作区（`diff_unmerged_stage` 默认 2，`--check`
  不走 combined diff），builtin_checkdiff 只看新的一侧是否二进制，对每条 `+` 行调用 `is_conflict_marker`
  （默认长度 7，xdiff 给不完整的末行补了换行）。组的上下滑动只在相同的行之间移动，`+` 行的多重集合不变，
  所以 checkdiff 不开缩进启发也不影响条数；`merge` 属性取 gix 属性栈里优先级最高的那条，`Value("binary")`
  才算（宏 `binary` 是 `-merge`，不算）。`<rev>` 里没有这个路径或工作区缺这个文件（新增或删除可能被配成重命名）、
  模式变化、符号链接或子模块、`.gitattributes` 自身冲突、`conflict-marker-size` 和会改变转换或驱动的属性、
  `attr.tree`、`GIT_ATTR_SOURCE`、冲突条目的 stat 恰好与工作区一致、超过 16 MiB，以及工作区 diff 那一套配置检查，
  都让位给原来的三条命令。差分测试覆盖合并、变基（REBASE_HEAD）和弹出贮藏（HEAD）三种冲突，
  modify/delete、delete/modify、add/add、CRLF、不完整的末行、基线里本来就有的标记行、部分解决与全部解决、
  `info/attributes` 与宏，另有 60 个文件 × 9 轮随机改动的对照。冲突仓库里 working-diff 选中的是冲突文件。
- 冲突文件的工作区 diff 以前一律让位（0.92×，让位前白花约 0.6 ms）。Desktop 对冲突文件跑的就是普通的
  `git diff --no-ext-diff --patch-with-raw -z --no-color HEAD -- <file>`：app-store.ts
  `updateChangesWorkingDirectoryDiff` 不区分冲突，diff.ts `getWorkingDirectoryDiff` 里 `Conflicted` 落在 `else` 分支。
  这条命令是 diff-index（不带 `--cached`，也没有 `-c`/`--cc`），不是 combined diff：unpack_trees 把这个路径
  阶段最小的条目交给 `do_oneway_diff`（`find_cache_entry`，其余阶段 `mark_ce_used_same_name`），`show_modified` /
  `show_new_file` 的 `get_stat_data` 拿它的 stat 对工作区做 `ie_match_stat`（preload 跳过有阶段的条目），脏了比工作区
  内容、raw 第二个对象全零，干净时比这个条目的对象。进程内照此作答，同时补上 HEAD 里没有（新增）、索引里没有
  （报 HEAD 一侧删除）、两边都没有（空）三种形状，二进制照 `builtin_diff` 输出；HEAD blob 推迟到确认内容不同之后才读。
  条目带 CE_VALID/skip-worktree（git 改走 `diff_unmerge`）、阶段 0 与冲突阶段并存仍让位。冲突仓库 7.2×（前一次运行 8.8×）。
  差分测试覆盖合并、变基、弹出贮藏、拣选四种冲突里的 modify/delete、delete/modify、add/add、二进制、
  文本对二进制、CRLF、不完整的末行、基线已有标记行、部分解决、全部解决（回到 ours 时输出为空）、删掉工作区文件、
  `git add` 与 `git rm --cached` 之后、`core.abbrev`/`core.quotePath`，以及 stage 1 的 stat 恰好与工作区一致
  （raw 第二个对象变成 stage 1 的对象）；二进制另测 8000 字节边界、需要转义的标签、新增删除与根提交。
  14 个变异（标签的 `/dev/null` 一侧、不转义、少换行、只看一侧的二进制判定、阈值 8001、取最后一个阶段、
  未跟踪与删掉工作区文件的空输出、干净条目的 raw、索引缺失时的删除、新增一侧的 index 行与二进制）全部被抓到。
- blame 改成进程内实现（`src-tauri/src/blame_engine.rs`），照 git v2.54 `blame.c` 自己写，不用 gix-blame。
  上线那次运行（2026-10-28）：blame-sample 在 Desktop 检出 500.3 对 891.1 ms（1.78×），Homebrew 291.9 对 929.7 ms（3.2×），
  合成仓库 2.0×，合并冲突仓库 4.3×。加上 commit-graph 过滤器、逐路径属性检查、异步先算 diff、支链跨批次预取与
  xdiff 共同开头只分类一次之后，2026-10-29 结果表那次运行（GitCub / git CLI 中位数 ms，括号里是倍数）：

  | 仓库 | blame-sample | blame-old | blame（单个文件） |
  |---|---:|---:|---:|
  | Desktop 检出 | 193.5 / 924.5（4.8×） | 58.3 / 179.9（3.1×） | 2.6 / 14.5（5.6×） |
  | Homebrew | 208.9 / 1007.5（4.8×） | 195.1 / 1098.9（5.6×） | 7.8 / 21.3（2.73×） |
  | 合成仓库 | 71.2 / 161.2（2.26×） | 34.4 / 69.8（2.03×） | 8.9 / 17.3（1.94×） |
  | 合并冲突仓库 | 21.7 / 115.8（5.3×） | 11.6 / 60.5（5.2×） | 2.9 / 13.7（4.7×） |

  这次运行里四个仓库各 13 个文件 × 两种形状共 52 份输出全部与 git 逐字节相同，没有让位。
  - 算法：`assign_blame` 的优先队列（提交时间，同时间先入先出）；`pass_blame` 两遍找父提交（同一路径，再对整棵树
    做 diffcore-rename，复用 `crate::rename`），与子提交 blob 相同的父提交整份接手，与更早父提交 blob 相同的跳过；
    `pass_blame_to_parent` 照 `xdi_diff` 先 `trim_common_tail` 再 Myers + 缩进启发（`crate::xdiff`）；
    根提交是 `boundary`；不带修订号时照 `fake_working_tree_commit` 造假提交（父提交是 HEAD，合并中接上 MERGE_HEAD，
    lstat 得到的模式，未合并的文件也照样取工作区内容）；输出照 `emit_porcelain`（`previous`、`MORE_THAN_ONE_PATH`
    时的 `filename`、`core.quotePath`）。
  - 让位（`Err` 交回 `git blame --porcelain -- <file>`）：mailmap、`blame.ignoreRevsFile` 等改变归属的配置、
    改了 diff 算法或缩进启发、会改变工作区内容的属性与 `core.autocrlf` 的 CRLF、filter/ident/working-tree-encoding、
    浅克隆、移植、替换对象、非 UTF-8 提交编码、路径在某个版本里是目录或子模块、工作区与 HEAD 类型不同、
    上级目录是符号链接、稀疏索引、超过 16 MiB 的 blob、缺对象（部分克隆），以及 `crate::rename` 让位的重命名设置。
  - 快的来源（每一步都先加计时找出来，再改）：
    1. 沿第一父链批量预取路径条目（批量 64 起翻倍到 1024），合并提交的其余父链在同一次调用里接着查；
       大批次交给本次调用常驻的线程池（至多 8 线程）分段并行。路径缓存键是（树，路径名编号），重命名不重读整棵树。
    2. 预取后把 `pass_blame` 会做的相邻两版 diff 先算（diff 只取决于两份内容，结果与串行相同）：交给按需启动的
       另一组线程、发出去不等，用到时还没开始的由本线程认领现算（见下面 Desktop 检出 blame-sample 一条）。
    3. 自己解 pack（`src-tauri/src/pack_reader.rs`）：gix 只缓存链末对象，深 delta 链每次都要从链根重新解压；
       现在像 git 的 delta base cache 一样把链上每一级放进按内存限额淘汰的缓存（每个读者 16 MiB）。
       对 Desktop 检出 274 837 个、Homebrew 369 117 个 pack 内对象逐个与 gix 读到的字节对照，全部相同。
    4. xdiff 的行哈希从 SipHash 换成按 8 字节块的乘法哈希，按行切分用 memchr。
  - 验证：差分测试覆盖根提交边界、工作区改动与无末尾换行、CRLF、NUL 与空文件、整文件重命名与复制、
    合并（两侧都改、一侧改名、父提交顺序、整份让给同 blob 的父提交、合并进行中的工作区与冲突文件）、
    同一提交两个路径负责行、时钟回拨、类型变化、删除后重建、尾部裁剪改变滑动位置、路径引号与非 ASCII、
    符号链接与可执行位、属性与行尾，以及随机历史（每轮随机增删改、合并、改名，奇数轮 `repack -f --depth=50`
    让对象走深 delta 链）。真实仓库抽样（被忽略的测试，手动跑）：Homebrew 与 Desktop 检出各等距取 400 个文件，
    HEAD 与工作区两种形状共 1 600 份输出全部逐字节相同，没有让位；合计耗时 Homebrew 23.5 对 91.5 s，
    Desktop 10.8 对 30.7 s（与 git 交替跑，不是 bench 数据，只说明抽样里没有大面积变慢）。
  - 变异测试：对算法与 pack 解码植入 17 处单点错误（不裁尾、父提交倒序、队列反序、delta 偏移错位等），
    15 处被测试杀死。存活的两处是等价变异：队列按时间反序只会让同一提交被多处理几次，每行沿哪条父链、
    每一步 diff 都不变；跳过「与更早父提交 blob 相同」的判断时，后一个父提交拿到的 diff 与前一个相同，分不到行。
  - 过滤器的差分测试（`bloom过滤器与git逐字节一致`，6 轮随机历史，含非 ASCII 路径 `目录é`、改名与合并）：
    版本 1 与 2、把版本 2 的文件头改成 1（非 ASCII 路径上出现漏报）、配置要版本 2 时不用版本 1 的过滤器、
    BDAT 全清零（每个提交都说没变）、`core.commitGraph=false` 与 `readChangedPaths=false`、CDAT 世代号清零配
    `generationVersion=1`、随机清字节与乱写 BIDX（越界、递减）、两层链（正常、上层清零、下层版本不同）、
    commit-graph 之后的新提交；每轮把所有跟踪文件的 HEAD 形状与 git 比对，断言过滤器确实改变了 git 的输出
    （最近一次 115 个文件的输出被错误过滤器改变，全部一致、0 次让位）。另有 t0095 的 murmur3 与过滤器字节向量、
    高位字节路径两个版本的哈希，以及删掉又加回的路径被漏报带进没有它的提交时 git 失败、我们让位的用例。
    对过滤器代码植入 17 处单点错误（版本检查、版本 1 按无符号、越界与递减偏移照用、混合层不停用、不看世代号、
    忽略两个配置、键不乘 hash1、位序反了、任一键改成所有键、改名不加键、按 origin 比而不是按子提交的条目比、
    缓存不随键数失效、子提交缺路径不让位等），15 处被杀死；存活两处是等价的：非第一父提交也查过滤器（第一父
    提交 blob 相同时 git 先把整份交给它）、层内偏移不加基数（那个字段只用于校验，已删掉）。
  - 老文件（2026-10-28 晚，先加 blame-old 与分段再改）：此前「Desktop 夹具 `COMMIT_EDITMSG` 约 92 对 59 ms」
    是抽样比对程序里的单次计时，在 `--blame-only` 下复现不出来：同一时段改动前已是 1.8 到 1.9×。分段显示老文件的
    大头不在读树（lookup），而在 other：每个 origin 进 `get_origin` 都对路径做一次属性检查（`.gitattributes` 栈），
    几万个提交就是几万次。属性只取决于路径，改成每个路径查一次后，Desktop 老文件约 13.8 → 10.2 ms（同一时段
    git 约 40 ms，2.9× → 4×），Homebrew 4.3 到 4.9× → 5.3 到 6.3×。提交节点的父提交改用 commit-graph 位置直接取
    （不在 commit-graph 里的提交仍按对象名查，否则会退回逐个解析提交对象），按对象名做键的表换成 Fx 哈希。
  - commit-graph changed-path Bloom 过滤器：git 的 `find_origin` 在第一父提交上先问 `maybe_changed_path`，过滤器说
    没变就不比树，直接把父提交的 blob 设成子提交的。两个被测仓库都**没有**过滤器：Desktop 检出是单文件
    commit-graph（OIDF、OIDL、CDAT、GDA2 四个块），Homebrew 是三层链，都没有 BIDX/BDAT。git 只在
    `commit-graph write --changed-paths` 或已有的 commit-graph 带过滤器时才写；`gc`、`fetch.writeCommitGraph`、
    `maintenance` 默认都不加，所以普通 Desktop 用户的仓库多半没有，git 在这两个仓库上也是逐个比树——它不是靠
    过滤器快。对照：在借用 Homebrew 对象的临时仓库里写一份带过滤器的 commit-graph（`--reachable --changed-paths`，
    版本 1，k=7），git blame `a.out` 从关掉过滤器（`commitGraph.changedPathsVersion=0`）的 354 ms 降到 25 ms。
    现在 `src-tauri/src/changed_paths.rs` 照 git v2.54 `bloom.c`/`commit-graph.c` 读过滤器：单文件与分层链
    （链文件逐层校验 BASE 与尾部哈希）、`core.commitGraph`、`commitGraph.generationVersion`、
    `commitGraph.readChangedPaths` 与 `changedPathsVersion`（-1 时跟随最上层带设置的层，层间设置不同的停用，
    世代号混用时照 `validate_mixed_generation_chain`）、长度为 0 与越界或递减的 BIDX 偏移不用、世代号为
    `GENERATION_NUMBER_INFINITY` 的提交不查；murmur3 版本 1 照 git 把字节当平台的 `char`（macOS arm64 上有符号，
    高位字节符号扩展），版本 2 无符号；键在重命名时追加来源路径，任一键可能变了就比树。过滤器的结论照 git 原样
    采信：即使过滤器错了（漏报）输出也与 git 相同；漏报把路径带进一个其实没有它的提交、git 会
    `die("internal error in blame::find_origin")` 时让位。有过滤器时预取只查会比较到的提交。`GIT_TEST_COMMIT_GRAPH`、
    `GIT_OBJECT_DIRECTORY`/`GIT_ALTERNATE_OBJECT_DIRECTORIES`、SHA-256 仓库、没有 commit-graph 但有 alternates 时让位。
    同一个带过滤器的临时仓库，HEAD 形状 4 个老文件（`--blame-only --blame-revision HEAD`，同一次运行交替）：
    `shims/super/c++` 17.5 对 30.1 ms（1.72×）、`AppWithBinary.zip` 21.2 对 53.8（2.54×）、`a.out` 17.8 对 28.2（1.59×）、
    `testball_bottle` 15.3 对 28.6（1.87×）；没有过滤器的同样 4 个文件是 5.4 到 6.3×。过滤器让 git 快了十倍，
    我们只快两到三倍：剩下的约 10 ms 在 other（每个提交仍要经过优先队列和 `pass_blame`，2 万多个 origin），
    setup 约 4 ms 里包括读 4 MB 的 commit-graph。读 alternates 里的 pack 也是这次补上的（`pack_reader::Packs::open`）。
  - Desktop 检出 blame-sample 曾偏低（2026-10-28 两次运行 2.0 到 2.1×，其它仓库 4 到 5×）的原因：8 个文件里 7 个是 3.7 到 5.5×，
    `app/src/lib/stores/app-store.ts` 一个就占 git 一侧约 680 ms 里的大半，单独只有 1.6 到 1.7×。blame 它要做
    4 100 多次 diff（如今 1.1 万行、35 万字节），时间几乎全在 diff：单线程时我们的 diff 一段约 545 ms，git 的整个 blame 约 680 ms，
    每份 diff 的工作量（切行、行分类、Myers）两边相当，只能靠并行先算拉开。Desktop 的历史是大量短分支合并，
    预取每次只碰到一个分支（原来 622 批、平均 6 对 diff），刚发现就要用，并行度上不去。改成：父提交还没查到的
    提交记在父提交名下、查到后再决定要不要先算；先算的 diff 交给按需启动的另一组线程、发出去不等，
    `pass_blame_to_parent` 用到时还没有线程开始的由本线程认领现算。原来先算 3 797 次（每批同步等齐）、
    到时候现算 312 次；现在后台先算约 3 450 次、本线程认领约 700 次，没有重复计算。app-store.ts 同一时段
    1.58 到 1.65× → 1.70 到 1.71×。试过但没有效果、已撤回的：线程按小段轮流领活
    （1.37×，delta 基缓存分散到各线程）、两版内容先在本线程读好再并行算（持平）、xdiff 首尾相同段不查表与
    8 字节一组切行（单线程 diff 段 545 → 555 ms，不变）。
  - 2026-10-29 再改两处（`benchmark --blame-only --blame-file app/src/lib/stores/app-store.ts`，Desktop 完整克隆，
    5 次中位数，同一次运行逐字节断言）：预取的批次在主线上满了时，合并带出来的支链记在 `frontier` 里下一批
    先走，不再等主线程走到它才单独查一小批（`profile.carried` 计数，测试 `大量短分支合并时支链跨批次预取`）；
    xdiff 分类时两份内容逐字节相同的开头每行只分类一次、两边各记一次（类号与 git 先 a 后 b 的顺序相同，
    `共同开头只分类一次与两边完整分类相同` 与原顺序逐条对照），切行改为 8 字节一组找换行。2026-10-29 18:53
    单独一次 `benchmark --blame-only --blame-file app/src/lib/stores/app-store.ts --blame-file app/src/ui/repository.tsx`
    （main 3812f18 的 release 示例，Desktop 完整克隆，10 次中位数，两侧在这一次运行里交替，load 2.8）：
    app-store.ts GitCub 122.2 ms 对 git 638.1 ms（5.2×；分段 setup 3.1、lookup 35.5、diff 54.4、rename 2.4、other 19.7 ms，
    13 211 个 origin、18 233 次路径查找），repository.tsx 21.0 对 81.2 ms（3.9×；lookup 9.2、other 6.1）。
    改动前后没有同一次运行的对比数据，这里只给改动后的两侧同次对比；它与结果表的 blame-sample（含 app-store.ts）
    来自不同的运行，互不换算。
  - 仍不如 git 的地方：没有哪个被测文件比 git 慢；最接近的是有过滤器时的老文件（1.6 到 2.5×）。`-C`/`-M` 行移动与复制检测、`--first-parent`、忽略提交都不在 Desktop 参数里，没有实现。
- gix 自带的 gix-blame 仍**没有采用**：同一次运行 Desktop 检出 0.46×、Homebrew 0.59×，归属也不总与 git 相同
  （2026-10-27 等距 200 个文件的比对：Homebrew 16 个不同，Desktop 检出 2 个不同）。不同的原因有三类：
  xdiff 先 `trim_common_tail` 再 diff（不裁尾滑动位置会变），整文件重命名有多个来源时选源与 diffcore-rename 不同，
  含 NUL 的 blob 被当作二进制；gix-blame 都没有可以接入的点。报告里保留候选行以便升级 gix 后复测。
- 远端读取以前每次刷新起 3 个以上进程（远端列表）加 1 个（origin），现在在进程内照 remote.c 的
  `handle_config`、`add_url`（空值清空）与 `alias_url`（最长 `insteadOf` 前缀，等长取先出现的）读配置，
  快 103× 到 254×（列表）和 20× 到 70×（origin）。`get-url` 只认本仓库或工作树配置里出现过的远端，
  或没有配置 URL 时的旧式 `.git/remotes`、`.git/branches` 文件（`configured_in_repo`），其余都是「没有这个远端」；
  旧式文件、以名字兜底的 URL、空值或无值的键和 `transfer.credentialsInUrl` 仍交给 git，十余种配置形状与 git 逐字节比对。
- 本地身份以前每次打开仓库起 `git config --local` 读 `user.name` 与 `user.email`（各两次），现在直接读公共目录下的
  `config`：照 `--local` 只读这一个文件、不跟随 include、取最后一个值并按 git 规范化引号与转义，快 33× 到 65×；
  空值、无值的键和非常规键名仍交给 git，链接工作树、大小写、续行、include 等情形与 git 逐字节比对。
  `branch::list` 里的 `git remote` 也改用同一份进程内远端配置（任一作用域里有键的远端，排序去重）。
- 分支详情以前每次起 `for-each-ref` 和 `git remote` 两个进程，现在照 `branch_get_upstream` 与 `fill_remote_ref_details`
  在进程内求上游：`branch.<名>.remote` 取最后一个值、`merge` 取第一个，经该远端的 fetch refspec 映射（先匹配者胜，
  通配只替换一个 `*`），引用按名排序、按路径前缀匹配模式，快 10× 到 29×。`.` 远端（要走 `dwim_ref`）、旧式远端文件、
  否定或非常规 refspec、空值或无值的键、通配模式仍交给 git；追踪分支、带 `/` 的远端名、短名 merge、URL 远端、
  多个 merge、packed refs、自定义 refspec 与三个真实仓库都和 git 逐字节一致。
- 贮藏列表以前每次刷新起一个 `git log -g`，现在直接读 `refs/stash` 的 reflog，按 `log -g` 从新到旧的顺序拼出同样的记录，
  快 20× 到 55×。没有 `refs/stash`（也没有它能展开成的其他引用）时与 git 的 128 退出一样返回空列表；
  符号引用、没有 reflog、空 SHA 或对象缺失仍交给 git，多条、删除中间一条、清空几种情形与 git 逐字节比对。
- open-repository（热缓存）快 2.0× 到 4.6×，差距来自 status、history 和远端列表。
- 前四张表全部来自 2026-10-29 的同一次运行（open-repository 每次先丢掉未跟踪缓存，等于打开仓库后的第一次调用）。倍数是同一次运行里两侧的比值，绝对值随系统状态波动。
- 提交图改为从全部本地分支、远端跟踪分支、标签、HEAD 与贮藏遍历（2026-10-27，用户决定）之后单独复测，
  `bun run bench` 同一次运行（合成仓库、Desktop 检出、Homebrew），中位数 ms，git 一侧仍是 Desktop 只走 HEAD 的
  同一页历史命令（Desktop 没有提交图），所以 git 一侧遍历的范围更小：

  | 仓库 | graph 第一页 | git CLI | graph 翻到第 2000 行（新增 `history-graph-deep-page`） | git CLI |
  |---|---:|---:|---:|---:|
  | 合成仓库（1 个分支，3 条贮藏） | 1.2 | 12.5 | 1.1 | 11.0 |
  | Desktop 检出（691 个引用，690 个起点） | 2.1 | 13.7 | 2.5 | 14.1 |
  | Homebrew（543 个标签） | 2.3 | 14.1 | 3.0 | 15.2 |

  第一版直接把全部起点交给 gix `rev_walk`，Desktop 检出第一页从 2.3 ms 涨到 5.0 ms：`Sorting::ByCommitTime`
  入队时从对象库把每个起点解码一遍取提交时间（690 个起点约 2.8 ms），commit-graph 只在之后的遍历里用到。
  `graph.rs` 的 `DateWalk` 改成和 `query_details` 快速路径一样先查 commit-graph（34 位时间戳与父提交），
  不在图里的才读对象，浅克隆边界按 shallow 文件截断；起点顺序照 `git log --all`（引用按全名、HEAD 最后，
  同一时间按入队先后），Rust 测试与 `git rev-list --all` 在读对象和读 commit-graph 两条路径上逐个比对。
  同机同一次交替运行旧、新两个 release 构建（各 20 次）：Desktop 检出第一页旧 1.97 / 2.09 ms、新 2.09 / 2.01 ms，
  持平。遍历起点（去掉非提交对象）随引用索引缓存，贮藏每次读 `refs/stash` reflog。
- 文件历史（2026-10-28，GitLens 参考功能第四项）以前是一次 `git log --follow -n500`，不分页，取满 500 条就提示截断。
  现在照 GitLens 一页 100 条、多取一条判断 hasMore，并在进程内实现 `--follow`：gix 按 git 的日期顺序遍历，
  每个非合并提交只比这个路径沿途的树（tree-diff.c 的 pathspec 比较），路径新建时按 diffcore-rename 的
  精确→估计相似度（`find_copies_harder`、`single_follow`、50% 阈值、每个目标 4 个候选）找来源并改跟旧路径，
  二进制判定照 diff 属性与 NUL 规则，`log.showRoot` 照读。`bun run bench` 同一次运行（机器上另有一个
  agent 在跑 release 测试，load 5 到 9），中位数 ms：

  | 仓库 | 第一页 | GitLens 第一页 | 第二页 | GitLens 加载更多 | 全量 145 条 | git 同参数 |
  |---|---:|---:|---:|---:|---:|---:|
  | 合成仓库（8 个提交） | 3.2 | 27.8 | — | — | 3.3 | 28.8 |
  | 合并冲突仓库（2 个提交） | 1.1 | 14.0 | — | — | 1.2 | 13.3 |
  | Desktop 检出（40 382 个提交） | 44.6 | 62.9 | 137.5 | 261.8 | 127.4 | 270.7 |
  | Homebrew（53 361 个提交） | 50.7 | 177.5 | 141.2 | 326.4 | 138.9 | 483.1 |

  - 第一版逐个提交顺序比树，Desktop 检出全量 406 ms、Homebrew 643 ms，比 git（279 / 372 ms）慢。分段计时：
    遍历 4 万个提交与读父提交树只要 8 到 18 ms，85% 以上的时间在读路径沿途的树对象（增量解压）；
    换成不解码整棵树的 `TreeRefIter`、关掉对象缓存、调大增量基缓存只省到 531 ms。现在按遍历顺序分批
    （256 起、倍增到 8192），每批分给最多 8 个线程各用自己的仓库句柄查「路径变了没有」，本线程再按顺序消费；
    遇到改名就用新路径重查本批剩余部分，所以结果与顺序处理相同（1 200 个提交、三次改名的回归测试覆盖重查）。
    这样全量降到 127 / 139 ms，快 2.1× / 3.5×。git 没有用 commit-graph 的 changed-path Bloom 过滤
    （两个仓库的 commit-graph 都没有 BDAT 块），所以两边都是逐个提交比树。
  - GitLens 第一页还要算 `--numstat --raw -M`，git 一侧做的事更多。第 101 条在 Desktop 检出的遍历顺序里排第 1 239 个提交、
    Homebrew 排第 14 829 个。上面这张小表测于 blobless 克隆积了 571 个按需取 blob 留下的 promisor pack 时；
    换成完整克隆后 Desktop 检出（当时的文件 `copilot-store.ts`）第一页 3.6×、第二页 3.4×、全量 3.2×，Homebrew 4.0× / 2.4× / 3.6×。
    那时第二页 GitCub 照前 201 条重走，第一页的工作重做一遍（Homebrew 第二页 130 ms 对第一页 46 ms）。
  - 续走游标（2026-10-28）：每页把遍历停下时的状态——日期优先队列、已见集合、入队序号、当前跟着的（可能已改名的）
    路径、这一批已经并行查好但还没消费的提交与结果、批大小，以及多取的那一条——存在进程内，前端拿到不透明编号，
    翻页时传回。游标只用一次，最多 4 个、10 分钟，同一仓库同一文件只留最新的；仓库、文件、skip、剥开后的 HEAD、
    `log.showRoot` 任何一项对不上，或队列里的提交在现在的仓库里排序日期不同（commit-graph 重写只是重新定位），
    就按前 skip+limit+1 条从头走，所以两种走法结果相同。改名检测读过 gitattributes 的遍历不留游标（属性来自工作区）。
    提交在输出它的那一页才渲染，装饰与缩写按当时的引用和对象库。2026-10-28 那次运行：Desktop 检出
    `app/package.json` 第二页带游标 3.5 ms、不带游标重走 9.0 ms（2.6×），第三页带游标 8.5 ms；Homebrew 第二页
    155.5 ms 对重走 259.8 ms（1.7×）。2026-10-29 结果表：Desktop 检出第二页带游标 4.2 ms、重走 9.7 ms（2.3×），
    第三页 8.2 ms；Homebrew 第二页 88.0 ms 对重走 131.8 ms（1.5×），全量 131.6 ms。Homebrew 这个文件只有 145 条，第二页剩下 45 条，接着走仍要一直走到根提交才能确定
    没有第 146 条（git 也一样），所以它和全量 161.8 ms 几乎相同：省掉的是第一页那段，剩下的是遍历本身。第三页
    行只在历史超过两页时出现（Homebrew 没有）。GitLens 的加载更多同样走到根，且这次 load 高，git 一侧 614.7 ms 波动大
    （442 到 876 ms），倍数只按同一行看。
  - GitLens 的「加载更多」不只是快慢问题：Desktop 检出上它的第二页只有 34 条，git 全量第 101 到 145 条里有 11 个
    提交不在其中——都是侧分支上的提交（如 `120cd3f39`），日期早于第一页最后一个提交、但不是它的祖先，
    `<sha>^` 起步就走不到。GitCub 接着同一条 git 日期顺序遍历走（游标失效时按前缀重走），第二页 45 条与 git 全量的
    切片一致，这是相对 GitLens 的有意差异。
  - 让位给 git 的情形：pathspec 魔法或通配符、某个版本里这个路径是目录或子模块、replace 引用、grafts、浅克隆、
    读不到的对象（blobless 克隆缺少改名检测要读的 blob 时，git 会按需联网取）。Desktop 检出与 Homebrew 各抽 61 个
    文件逐字节比对全量历史全部一致；加上游标后在完整克隆上重抽各 41 个文件，全量一致，并按每页 100 条与 37 条
    带游标逐页翻到底：Desktop 21 页、Homebrew 39 页与 git 全量切片逐页一致（其中 13 / 19 页接着游标走）；更早用顺序版本跑的 327 个 Desktop 文件里 326 个一致，1 个因 blob 缺失让位。
- 未覆盖：冷缓存下首次打开仓库（无法在进程内可重复测量）、`A...B`、`HEAD~n`、短 SHA 等其余修订号写法（`history::query_details` 遇到时仍起 git 进程；
  2026-11-02 核对调用方：`getCommits` 只传 `HEAD`、完整 SHA、`A..B` 与 `HEAD --not --remotes`，`A...B` 只给 `getAheadBehind`（已由 `left_right_counts` 在进程内作答），
  `revRangeInclusive`（`from^..to`）没有调用方，所以这几种写法不在应用的任何路径上，不算热路径缺陷）、
  推送/拉取等网络操作、FSEvents 触发的状态刷新节流，以及 WebView 渲染。没有测过的路径不做更快的声明。
  应用整体的启动时间与常驻内存另见下面「应用启动与内存」。

- Desktop 检出改用完整克隆（2026-10-28）：`Vendor/desktop` 按 Vendor 规则是 blobless 单分支克隆，git 一侧读旧提交缺 blob 时
  会联网按需补取，每取一次留下一个 promisor pack——一次 `bun run bench` 就让它从 2 个 pack 涨到 274 个，git 一侧计入的是网络
  往返，GitCub 打开对象库也随 pack 数变慢（`gix::open` 在 274 个 pack 时 4.4 ms，Homebrew 0.14 ms）。现在 `bun run bench`
  拒绝部分克隆（`remote.*.promisor`），子进程一律带 `GIT_NO_LAZY_FETCH=1`；Desktop 检出用
  `git clone --single-branch https://github.com/desktop/desktop.git test-results/bench-repos/desktop`（与 Vendor 同为 c3a5c51ea），
  在 `commit-graph write --reachable` 之后测量。这份克隆的 691 个引用全是松散文件（git 2.54 克隆未打包），
  其中 689 个是标签。
- 松散引用（2026-10-28）：上面那次运行里 branch-details 在 Desktop 检出只快 1.34×（8.3 对 11.2 ms）。分段计时
  （`refs_breakdown`，Desktop 检出，中位数）：`gix::open` 0.16 ms，`references().all()` 8.0 ms，同样遍历但只走
  `refs/heads/` 与 `refs/remotes/` 0.22 ms；直接用 std::fs 逐个读 691 个松散文件 7.3 ms（每个 open+read 约 10 µs，
  只 stat 约 1 µs），读配置 0.15 ms。也就是 8 ms 几乎全花在读标签文件上，而 `records_in_process` 遍历全部引用
  再按前缀过滤；git 的 `for-each-ref refs/heads/ refs/remotes/` 只读这两个目录。现在按请求的前缀遍历
  （`references().prefixed`，与 files 后端一样先列目录、再与 packed-refs 归并、松散优先），branch-details 降到
  0.4 ms，两次运行分别 29× 与 28.5×（Homebrew 21× 与 25×）。`refs/tags` 里的坏引用也不再让分支列表让位给 git。
  新增差分测试覆盖松散与 packed 混合、同名引用松散优先、绕过 git 删掉松散文件后回落到 packed 值、`git branch -D`、
  残留 `.lock` 文件、符号引用、带 `/` 的远端名、空的或损坏的引用文件（交给 git），与 `for-each-ref` 逐字节对照。
- 引用索引（history 翻页、标签、提交图起点共用）命中缓存时只剩指纹，Desktop 检出 1.4 到 2.0 ms（691 次 stat 加目录遍历；
  4 线程 stat 省不到 0.4 ms，没有做）。但任何引用变化都会整表重建：Desktop 检出 12 到 16 ms（读松散文件约 8 ms，
  剥 annotated 标签约 3.5 ms），Homebrew 3.5 到 5 ms，提交或 fetch 之后的第一页因此变慢。并行读松散文件收益不稳定
  （4 线程有时快一倍，8 线程回到串行水平），所以没有绕开 gix 自己并行读。现在缓存同时保存解析好的引用表：
  指纹里只有 `refs/` 下的松散文件变了时，按全名用 gix 的「松散优先、否则 packed-refs」查找只重读这些名字，
  符号引用每次都重新解析（目标变了它自己的文件不变）；`packed-refs` 变了、链接工作树、命名空间、非 ASCII 名字、
  坏引用或查到的是补前缀后的别的引用都整表重读。同一次运行里关掉增量路径对照：Desktop 检出「刚移动过一个分支」的
  第一页 18.9 对 git 24.9 ms（1.32×），打开后 5.2 对 25.1（4.85×）；2026-10-28 的两次运行 Desktop 检出 8.5× 与 4.4×
  （后一次 git 一侧中位数 56 ms、GitCub 12.6 ms，负载波动大，最小值 6.0 对 47.8），Homebrew 4.2× 与 4.7×；
  2026-10-29 结果表里 Desktop 检出 7.3 对 35.0 ms（4.8×）、Homebrew 4.1 对 18.2 ms（4.4×）。修改时间在 3 秒内的文件记为 racy，
  指纹相同也照样重读（原地改写、大小、inode 与修改时间都不变时 stat 看不出差别，原先的缓存会返回旧结果）；
  测试先构造这种改写，确认关掉 racy 判定时会失败。增量结果与整表重建的每个字段逐项对照（提交、移动符号引用目标、
  悬空符号引用变得可解析、删建标签、删分支连同目录、分离与回到 HEAD、pack-refs、松散覆盖 packed、replace 引用、坏引用），
  并在其中几步与 `git log` 逐字节对照。

## 应用启动与内存（2026-10-29）

> 本节 GitCub「打开仓库」一列计时有误（列表加载完之前就停了表），以「打开仓库：计时更正与重复读取（2026-11-01）」为准。

`bun run bench:app`（`scripts/bench-app.ts`）把打包好的 GitCub 和已安装的 GitHub Desktop 用同一种方式各启动 5 次、
交替进行，取中位数；数据在 `test-results/benchmark/app.json`（不入库）。这次运行：2026-10-29 18:51，main 提交 3812f18，
启动时 load 1.8（1 分钟），macOS 27.2，GitHub Desktop 3.6.7（`/Applications` 里的正式版），GitCub 为
`bun scripts/prepare-e2e.ts` 构建的 `src-tauri/target/debug/bundle/macos/GitCub.app`（Tauri 3.0.0-alpha.5，
Rust **debug** 配置加 `hasgard-testing`）。

| 应用 | 启动到就绪 | 启动到窗口 | 就绪后 RSS | 打开仓库后 RSS |
|---|---:|---:|---:|---:|
| GitCub（debug 包） | 429 ms（337–506） | 297 ms（278–420） | 272 MiB（251–272） | 434 MiB（411–438） |
| GitHub Desktop 3.6.7 | 792 ms（730–893） | 858 ms（844–1027） | 500 MiB（492–522） | 535 MiB（532–569） |

括号里是 5 次的最小–最大。打开仓库那一步两边做的事不同（见下），只记不比：GitCub 从重载到改动列表出现 513 ms（510–515），
Desktop 从 `cli-action` 发出到改动列表出现 308 ms（306–384）。

方法：

- 为什么是 debug 包：tauri-plugin-hasgard 在非 debug 构建里是空插件（`init` 在 `debug_assertions` 之外直接返回空 plugin），
  release 包起不来 socket，窗口也不会被挪到测试显示器（本机 release 包实测 20 秒内没有 socket）。所以 GitCub 一侧的
  Rust 进程是未优化、带调试信息的 123 MB 二进制，启动与内存都偏保守；WebKit 的几个 XPC 进程不受影响。Desktop 是正式版。
- 就绪：照 Desktop 自己的 E2E（`tests/conformance/upstream/desktop/e2e/app-launch-test.ts`）的定义——`#desktop-app-container` 的 innerHTML 超过 100 个
  字符，即 React 应用已渲染（两边第一屏都是欢迎页）。GitCub 经 tauri-hasgard 的 `eval` 轮询（每次约 25 ms），Desktop 经
  `--remote-debugging-port` 的 Chrome DevTools 协议 `Runtime.evaluate` 轮询。从 `spawn` 起算，含进程启动、WebView 创建和页面加载。
- 窗口：另一条并行轮询（每 50 ms 一次 `CGWindowListCopyWindowInfo`，只认 layer 0 的在屏窗口），记第一次看到窗口的时间。
  System Events 的 `count windows` 对启动中先被查过的进程会一直报 0，不用。GitCub 在测试构建里先隐藏窗口、由 hasgard
  挪到副显示器后再显示，所以它的窗口时间含这一步；Desktop 的窗口先出现在主显示器上，就绪后再用 System Events 挪到副显示器
  （启动计时不受影响）。每 50 ms 起一个 osascript 进程会与启动中的应用争 CPU，两边一样。
- 内存：`ps -axo pid,ppid,rss,comm` 的 RSS 求和。GitCub 是主进程加它的 WebKit XPC 辅助进程（WebContent、GPU、Networking；
  它们由 launchd 启动、父进程不是应用，按「启动前不存在的 WebKit XPC 进程」归属）；Desktop 是主进程加全部子进程
  （两个 Helper 和 Renderer）。RSS 把共享的框架页按进程各算一次，两边都偏大，只能两边互比。「就绪后」在就绪再静置 3 秒后取，
  「打开仓库后」在改动列表渲染出来再静置 3 秒后取；每次启动的进程清单与各自的 RSS 都记在 app.json 里。
- 仓库：脚本生成的合成仓库（50 000 个跟踪文件、201 次提交、603 处改动，与 `bun run bench` 共用
  `scripts/synthetic-repository.ts`，放在 `*.noindex` 目录里避开 Spotlight）。两边都用干净的新配置目录：GitCub 以
  `GITCUB_TEST_DATA_DIR` 隔离，预先写好 state.json 让它选中这个仓库并跳过 Desktop 导入询问；Desktop 以 `--user-data-dir`
  隔离（单实例锁随之独立，开发者已开着的 Desktop 不受影响，它的数据不被读写）。打开仓库的做法不同：GitCub 在欢迎页上写
  `has-shown-welcome-flow` 后 `location.reload()`，计的是整个应用重载到改动列表出现；Desktop 不响应 `location.reload()`，
  按它的 E2E 点「Skip this step」和「Finish」走完欢迎流程，再在渲染进程里发 `cli-action`（`github <path>` 命令行走的路径），
  在 DOM 里点「Add Repository」，计的是从发出到改动列表出现。两边的改动列表都数到 601 个改动，与结果表 status 行
  GitCub 一侧返回的条目数相同。
- 没有注入键盘事件；但每次启动应用都会激活、短暂抢走焦点，脚本开头会打印这条警告。

未覆盖：

- 真正的冷启动：两边的二进制都已在页缓存里（Desktop 正在被用户使用，GitCub 刚构建），没有测重启后的第一次启动。
- GitCub 的 release 包（原因见上）；Rust 侧的 debug 开销没有单独量化。
- 只有 RSS，没有 `phys_footprint`、压缩内存与 GPU 内存；Electron 的 GPU 进程和 WebKit 的 GPU XPC 都计入各自一侧。
- Desktop 在新配置目录下启动会联网检查更新，GitCub 这条路径不联网；网络条件不同不在控制之内。
- 只测了一个仓库形状、到改动列表出现为止；没有测 diff 渲染、滚动、切换仓库、历史页和长时间运行后的内存。
- 窗口时间的分辨率是 50 ms 轮询；只在 macOS 上测。

## 运行中起的 git 进程（2026-11-01）

上面各项是单个函数的耗时，基准进程用的是 PATH 上的 git；这一节数**打包后的应用**实际跑起来时还起了哪些 git 进程。
方法：debug 包在原生测试夹具里启动（冒烟仓库：一个提交、一个未跟踪文件），整个进程树设 `GIT_TRACE2_EVENT`，只数顶层
`start` 事件（sid 不含 `/`），不计测试脚本自己的 git 与欢迎页读写全局身份。测试套件给 git 设了 `GIT_CONFIG_GLOBAL`，
快速路径见到它会按设计让位，所以这次运行给应用换了临时 `HOME`（空的 `.gitconfig`）并去掉这个变量。

第一次测量发现一个缺陷：打包 git 的系统配置（dugite 的 `etc/gitconfig`）开头就是 `[include] path=/etc/gitconfig`，
而 `raw_diff::in_process::config` 见到 include 就让位，于是**打包后的应用里**工作区 diff、提交文件 diff 与 blame 的
进程内快速路径从来没生效（上面的结果表只在用 PATH 上 git 的基准进程里成立）。改为照 git 的 include 语义展开：
开头连续的无条件 include、绝对路径、被包含的文件不再嵌套时把它按位置插进去，文件不存在时跳过（git 同样静默跳过），
其余形状仍让位；`raw_diff` 的单元测试逐键对照 `GIT_CONFIG_SYSTEM=<文件> git config --system --includes`。

| 阶段 | 修复前 | 修复后 |
| --- | --- | --- |
| 空闲 10–20 s | 0 | 0 |
| 改一个文件（FSEvents 触发刷新） | 1：选中未跟踪文件的 `diff --no-index` | 0 |
| History / Changes 来回切两次 | 2–3：根提交的 `log … --raw --numstat`、文件 diff、`show <sha>^:README.md` | 1：`show <sha>^:README.md` |

剩下的 `show <sha>^:README.md` 是 Desktop 取旧版本内容的同一条请求，根提交没有父提交，git 报错、调用方忽略；
只在选中根提交时出现。

同日再收三处，并把计数接进基准：

- `bun run bench` 的 GitCub 一侧默认和应用一样认 `resources/git` 里打包的 git 与它的系统配置（`--system-git` 换回
  PATH 上的 git），报告里记下 `gitcub_git`。合成仓库上两种方式各跑一次，工作区 diff、提交 diff、blame 的比值一致，
  blame 26/26 与 git 相同、0 次让位，说明打包配置下快速路径确实在作答。
- `bun run bench:app` 每次启动都设 `GIT_TRACE2_EVENT`，报告「启动到打开仓库后 settle」与「再空闲 settle」两段的
  顶层 git 进程数。它原来用 `GIT_CONFIG_GLOBAL` 隔离身份，快速路径因此一直让位，打开仓库的耗时量的是回退路径；
  改为临时 `HOME` 下的 `.gitconfig`（内容不变）。
- 打开仓库时还剩的进程换成进程内：`branch::symbolic_ref`（`symbolic-ref -q -- HEAD`，每次完整刷新取 tip）与
  `remote_ops::head`（`refs/remotes/<remote>/HEAD`）由 gix 读一层符号引用，gix 按前缀找到的同名分支不算；
  `git_config::get` 的全局读取照 `git config --global` 只读一个文件（有 `~/.gitconfig` 就只读它，否则 XDG 那份，
  `GIT_CONFIG_GLOBAL` 优先，不展开 include）；根提交的 `<sha>^` 不再起进程，直接给出 git 那两条路径各自的原话。
  三处都有逐个形状对照 git 的单元测试。

`bench:app`（5 万文件合成仓库，debug 包，3 次启动中位数）：启动到打开仓库 8 个 git 进程（`config` 4、
`symbolic-ref` 3、`var` 1）→ 1 个（`var GIT_ATTR_SYSTEM`，每个进程只问一次）；空闲 0 → 0。

未覆盖：推送、拉取、提交这些写操作本来就交给 git；没有在真实大仓库上数，也没有数长时间运行后的进程数。

## 打开仓库：计时更正与重复读取（2026-11-01）

**更正**：此前各节 GitCub「打开仓库」的数字都不成立。脚本找的计数格式（`n/m`）早已不在界面上，读到的
始终是 0，列表还没加载出来就停了表；此外 GitCub 一侧从整页重载开始计时，Desktop 一侧从添加对话框开始，
起点也不同。本节起改为：

- 两边都等改动列表显示**全部**改动才停表：先用 `git status --porcelain -uall` 数出预期个数，计数等于它才算。
- 计时放在页面里：点击时记起点，`MutationObserver` 在计数达标那次 DOM 变动时记终点。外部轮询两边开销不同
  （GitCub 每次起一个 hasgard 进程，Desktop 共用一个 DevTools 连接），只用来取结果。
- Desktop：在「Add Local Repository」对话框里点提交。GitCub 添加仓库走系统文件夹选择框，脚本驱动不了，
  改为从侧栏的小仓库切到被测仓库。Desktop 多一步添加校验，这一差别对 GitCub 有利，数字按此理解。
- `--dirty N` 在合成仓库里再改 N/2 个已跟踪文件、加 N/2 个未跟踪文件。

**发现并修掉的重复工作**（先在前端给 IPC 临时打点，按数据改，改后复测）：

1. 一次切换同时跑 3 次 `repo_status`：提交框与分支下拉各自取分支策略时又各读一遍 status，只为领先／落后。
   改为策略不再读 status，提交框的 aheadBehind 渲染时取自仓库 store 的 status（Desktop 也取自仓库状态）。
2. `lfs_state` 跟着每次刷新都会递增的 `reloadKey` 重跑，切换时还跑两遍，每次都完整遍历工作区找未跟踪的
   `.gitattributes`；前端取消只丢结果，后端照跑。改为并进同一次刷新、排在 status 之后，未跟踪列表直接取自
   这份 status（`-uall`、不含忽略），不再遍历；测试断言两种来源结论一致，并都与 `git lfs track` 对照。
3. 换仓库那次提交里，加载 diff 的 effect 拿到的还是旧仓库的选中文件，在新仓库里起了一次 `git diff`。
   改为从 store 取当前值。
4. 刚 `git init`、没有 `.git/index` 的仓库，工作区 diff 快速路径打不开索引而回退 git；改为按空索引处理，
   新增用例与 git 逐字节对照（含空文件）。

**结果**：`bun run bench:app -- --launches 5 [--dirty 5000 | --repo …] --app <release 包>`，同一次运行交替启动，中位数。
release 包另编于 `target/bench`：hasgard 驱动只在 `debug_assertions` 下编入，所以用
`CARGO_PROFILE_RELEASE_DEBUG_ASSERTIONS=true` 加 `--features hasgard-testing`。debug 包的 Rust 未优化，
status 慢一个数量级，不用于和 Desktop 比较。

| 仓库 | 改动 | GitCub 打开仓库 (ms) | Desktop 打开仓库 (ms) |
|---|---:|---:|---:|
| 合成 5 万文件 | 601 | 100 | 140 |
| 合成 5 万文件 `--dirty 5000` | 5 585 | 102 | 143 |
| Desktop 完整克隆（干净） | 0 | 30 | 31 |

同一组改动前后（release 包、合成仓库 601 个改动，IPC 打点）：切换后 `repo_status` 从 3 次并发、每次约 140 ms，
变为 1 次 67 ms；`lfs_state` 从 2 次各 130–200 ms 变为 1 次 14 ms；全部改动出现在点击后约 185 ms → 99 ms。

git 进程：三个仓库从启动到打开后 settle 都只起 1 个（`var GIT_ATTR_SYSTEM`，每进程一次），空闲 0 个；
改动前合成仓库多 2 个 `git diff`（上面第 3、4 条）。

启动到就绪、启动到窗口（release 包，合成仓库这次）：GitCub 501 / 300 ms，Desktop 849 / 1004 ms。

未覆盖：冷启动（两边二进制都在页缓存里）；GitCub 通过系统选择框添加仓库的整条路径。

## release 包内存、diff 打开与滚动（2026-11-02）

`bun run bench:app -- --launches 5 --app src-tauri/target/bench/release/bundle/macos/GitCub.app`（main 7521a6f 加本节改动，
release 包编法同上节；GitHub Desktop 3.6.10；5 万文件合成仓库，602 处改动；同一次运行交替启动，中位数，括号里是最小–最大；
运行时 load 6.7，绝对值偏高，只比同一次运行里的两侧）。

| 应用 | 启动到就绪 (ms) | 就绪后 RSS (MiB) | 打开仓库 (ms) | 打开仓库后 RSS (MiB) |
|---|---:|---:|---:|---:|
| GitCub（release 包） | 711（519–1586） | 293（236–296） | 110（101–124） | 587（481–623） |
| GitHub Desktop 3.6.10 | 855（802–1494） | 413（346–497） | 140（134–154） | 473（439–545） |

| 应用 | 打开 5 000 行 diff (ms) | 滚到末行 (ms) | diff 后 RSS (MiB) |
|---|---:|---:|---:|
| GitCub（release 包） | 43（42–51） | 14（11–17） | 579（434–628） |
| GitHub Desktop 3.6.10 | 42（36–62） | 3（3–8） | 489（461–519） |

结论按数据：

- 启动和打开仓库 GitCub 快。上表的 RSS 不能定内存结论，见下面「内存改用 phys_footprint」：3 秒静置时 WebKit
  还没回收，而机器有内存压力时 RSS 又不计被压缩的页，同一阶段 5 次能差一倍。
- 打开 5 000 行 diff 两边持平（差异在波动内），不宣称更快。
- 把 diff 滚到末行 GitCub 慢：14 ms 对 3 ms，是本节唯一明确落后的计时，原因尚未定位。

方法：

- 合成仓库里再提交 `0-first.txt` 与 `1-bench-diff.txt` 两个文件，然后改 `0-first.txt` 一行、给 `1-bench-diff.txt`
  加 `--diff-lines`（默认 5 000）行。两边打开仓库都会自动选中第一个改动，被测文件排第二，它的 diff 只在计时的那次点击时加载。
  被测文件必须是已跟踪的：未跟踪文件排在全部已跟踪改动之后，不在第一屏。
- 打开：在 `.changes-list-container` 里点被测文件那一行（GitCub 按行的 `title`，Desktop 按文件名所在的叶节点），
  到 `.diff-container` 的文本出现第 0 行为止。滚动：再等 500 ms，把 `.diff-container` 里可滚动高度最大的元素
  （Desktop 是 react-virtualized 的 Grid，GitCub 是 diff 视口）直接设到底，到最后一行出现为止。两边都虚拟化，
  量的是一次跳到底的重绘，不是连续滚动的帧率。
- 计时同样放在页面里，由 `MutationObserver` 停表。**更正**：脚本最初没有断开上一步的 observer，「打开仓库」那个条件
  一直成立，新的计时在第一次 DOM 变动就停了（GitCub 停在「载入中…」，Desktop 停在第一个文件），读到 2–18 ms 的假数；
  现在每次计时前断开旧的，点击前还检查被测内容尚未出现。
- 「diff 后 RSS」在滚到底再静置 settle 后取，口径与上节相同。

**内存改用 phys_footprint**：`bench:app` 在每个取样点对同一组进程再跑一次 `footprint`（活动监视器「内存」一列的
口径：计入压缩页，共享的框架页不重复计），报告新增 `footprintKiB`。同机 5 次、静置 10 秒（load 11–19），中位数 MiB：

| 应用 | 就绪后（欢迎页） | 打开仓库后 | diff 后 |
|---|---:|---:|---:|
| GitCub（release 包） | 121 | 247 | 280 |
| GitHub Desktop 3.6.10 | 158 | 199 | 203 |

5 次之间只差几 MiB，比 RSS 稳定得多。按进程拆：两边停在欢迎页时页面进程都约 70 MiB；打开仓库后 Desktop 的
Renderer 103–108 MiB，GitCub 的 WebContent 179–211 MiB；主进程反而 GitCub 30–41 MiB、Desktop 50–56 MiB。
**结论：打开仓库后 GitCub 多约 50 MiB，全在页面一侧，是真实差距。** 用临时探针（不入库）排除了几项：

- 不是 Trending 内嵌网页：子 webview 只在左侧浮板可见时创建，整个过程只有一个 WebContent 进程，页面内没有 GitHub 内容。
- 不是 `location.reload()` 的残留：欢迎页原地重载前后 68 / 67 MiB。此后 `bench:app` 改为不重载：测试构建设
  `GITCUB_TEST_SKIP_WELCOME` 时由 `main.rs` 的初始化脚本在页面脚本之前写好欢迎页标记（测试窗口是 incognito，
  localStorage 不落盘，两次启动的办法不行），GitCub 一启动就是主界面。同机 5 次、静置 10 秒：打开仓库后 footprint
  GitCub 270 / Desktop 204 MiB，差距仍在。GitCub 的「就绪」从此是主界面而不是欢迎页，那一列不再与 Desktop 互比。
- 不是泄漏或空转：空仓库主界面 2 分钟内稳定在约 130 MiB，空闲 5 秒内没有 DOM 变动、页面定时器、CSS 动画或 IPC，
  WebContent CPU 为 0。
- 不是图层：`footprint` 分类里 WebContent 的增量几乎全是 `WebKit Malloc`，graphics 只有十几 MiB。空仓库主界面
  已比欢迎页多约 65 MiB，大仓库再多约 25–75 MiB。
- 不是存活的 JS 对象（此前据 254 个 DOM 节点推断是 JS 对象，推断有误）：`bench:app --heap-snapshot`
  （tauri-hasgard 0.6.3 之后的 `heap-snapshot`，引擎先做一次完整回收）显示主界面存活 JS 对象 9.5 MiB（14.6 万个节点），
  打开大仓库后 12.7 MiB（20.8 万个），函数、字节码与结构体合计约 5 MiB。同一时刻 `vmmap -summary` 的 WebContent
  footprint 187 MB，其中 WebKit Malloc 脏页 144 MB、可回收 54 MB，JIT 代码 13 MB；20 秒后 WebKit Malloc 驻留降到约
  113 MB（另约 32 MB 换出）。高亮 worker 首次给 diff 上色才创建，主界面的差距与它无关；主包 2.3 MB、CSS 274 KB。

**未定位（记账，暂不处理）**：多出的部分最可能是 WebKit 分配器留着已释放、尚未归还的内存（可回收 54 MB），
来自启动与打开仓库时的大块临时分配，但没有实测证实；也没有用不带 `hasgard-testing` 的包对照排除插件的原生开销。
拍快照会接上检查器，那次运行的内存数字只用于分析，不计入上表。

同一次测量发现并修掉的问题：被切走的小仓库是刚 `git init`、HEAD 未出生的仓库，`history::query_details` 处理 Desktop
的未推送提交查询（`HEAD --not --remotes`）时解析不到 HEAD 就让位 git，每次切换多起 2 个 `git log`（git 自己也报
`bad revision 'HEAD'`，调用方当作空）。改为 HEAD 未出生且修订号的一端是 HEAD（含 `A..B` 省略的一端）时直接返回空；
单元测试对 `HEAD --not --remotes`、`HEAD`、`main..HEAD`、`..` 四种形状逐个对照 git，不涉及 HEAD 的解析失败仍让位。
改后从启动到打开仓库回到 1 个 git 进程（`var GIT_ATTR_SYSTEM`）。

未覆盖：

- 冷启动：要清页缓存（`sudo purge`）才算冷，脚本不提权，两边的二进制都在页缓存里。（11-13 已测，见「冷启动」一节。）
- 页面一侧多出的约 50 MiB 落在 WebKit Malloc 的哪一块（见上，记账未做）。
- diff 滚到末行 GitCub 12–13 ms、Desktop 3 ms（记账，暂不处理）：页面内拆分计时显示两边都在 scroll 事件里同步渲染到末行
  （GitCub 行号 48 → 5001，单次同步渲染 13 ms；Desktop 2.8 ms），差距在单次渲染本身，不是调度或等帧。Desktop 同样每行
  `CellMeasurer` 测高、行组件是原版移植；把「量最宽行」从 state 改为直接写样式（省一次重渲染）实测仍 12 ms，已撤回。
  React 渲染与排版各占多少要用性能分析器才能拆开，未做。两边都在一帧（16 ms）以内。
- 连续滚动帧率、历史页 diff、长时间运行后的内存。

### diff 滚到末行：拆开后是持平，原先的口径对 Desktop 偏宽（2026-11-12）

`BENCH_SCROLL_PROFILE=1 bun run bench:app -- --launches 3 --files 3000 --settle 1000 --app src-tauri/target/bench/release/bundle/macos/GitCub.app`
（GitCub 是 11-02 的基准包；此后 diff 目录有两个提交：一次格式化（7b85287），一次改为从 @nyssance/shadcn 包引用组件（9206bd4），本次没有用当前代码重编复测；GitHub Desktop 3.6.10；5 000 行 diff；同一次运行交替启动；
WebKit 的 `performance.now()` 只有 1 ms 精度）。探针在页面里把一次跳到底拆成：同步的 scroll 派发、派发期间读几何量
引起的强制排版（包住 `getBoundingClientRect`、`offsetHeight`、`scrollHeight` 等的读取计数计时）、派发后强制一次排版，
以及视口重新填满（行数回到跳转前的八成以上）的时刻。

| 应用 | scroll 派发 (ms) | 派发内强制排版 | 派发后那一刻的行数 | 视口填满 (ms) |
|---|---:|---|---:|---:|
| GitCub | 4 / 4 / 5 | 4 次读取，0 ms | 98（跳转前 98） | 11 / 11 / 12 |
| GitHub Desktop 3.6.10 | 5.9 / 2.9 / 4.0 | 4 次读取，0.4–0.9 ms | 3（跳转前 77） | 14.3 / 11.6 / 35.6 |

- 原先「滚到末行」在最后一行出现时停表。Desktop 的 react-virtualized 在那一刻只渲染了 3 行（含末行），其余行在之后的
  更新里补齐；GitCub 一次同步渲染出整屏。所以 14 ms 对 3 ms 比的不是同一件事。
- 按「视口填满」算，GitCub 11–12 ms，Desktop 11.6–35.6 ms（中位数 14.3）。GitCub 的数字里含探针自己强制的一次排版
  （约 7 ms，本来在下一帧绘制时才发生），Desktop 的不含补齐那些行的排版，口径对 GitCub 偏严。3 次、差距在波动内，**报持平，
  不宣称更快**。
- 之前怀疑的「虚拟列表挂载时逐行测高引起排版抖动」不成立：派发期间两边都只有 4 次几何读取。
- 未覆盖：连续滚动的帧率；用当前代码重编的基准包（本次用的是 11-02 的包）；更大的 diff。

### diff 连续滚动：每步主线程耗时从 8–9 ms 降到约 3 ms，与 Desktop 持平（2026-11-13）

`BENCH_SCROLL_FRAMES=240 bun run bench:app -- --launches 3 --files 3000 --settle 1000 --app src-tauri/target/bench/release/bundle/macos/GitCub.app`
（GitCub 是用当前代码重编的基准包；GitHub Desktop 3.6.10；5 000 行 diff；同一次运行交替启动；副屏刷新周期约 13.3 ms；
WebKit 的 `performance.now()` 只有 1 ms 精度，GitCub 一侧的数字都是整数）。探针每个动画帧把 diff 往下滚 80 px，共 240 步，
每步在页面里计：同步的 scroll 派发（虚拟列表渲染新进入视口的行）加上派发后强制的一次排版。这两项之和要小于一个刷新周期，
滚动才跟得上；另记相邻动画帧的间隔。

| 应用 | 每步耗时 中位 / p95 / 最大 (ms) | 其中派发 / 排版 中位 (ms) | 帧间隔 中位 / p95 (ms) | 超过 1.5 个周期的帧 | 挂载行数 |
|---|---|---|---|---:|---:|
| GitCub 改动前 | 8 / 9 / 10，9 / 10 / 11，8 / 9 / 10 | 6–7 / 2 | 13 / 14–15 | 0 / 0 / 0 | 106 |
| GitCub 改动后 | 3 / 4 / 7，3 / 4 / 8，3 / 4 / 8 | 1–2 / 2 | 13 / 14–15 | 0 / 0 / 0 | 106 |
| GitHub Desktop 3.6.10 | 2.9 / 3.1 / 7.5，2.4 / 3.2 / 12.7，2.3 / 2.6 / 6.8 | 2.1–2.6 / 0.2–0.3 | 13.3 / 13.8–14.3 | 0 / 0 / 0 | 77 |

（每格三个数是三次启动；Desktop 一行取自改动后的那次运行，改动前那次是 2.9 / 3.0 / 2.6，另有 1 帧超时。）

- **改动前的差距在「要不要重渲染」的判断，不在渲染**。换步长测：1 px 一步（视口行不变）每步 1 ms；20 px 一步（换 1 行）
  和 80 px 一步（换 4 行）派发都是 6 ms，与新进入的行数无关。临时插桩的包里，200 步共调用行组件的
  `shouldComponentUpdate` 12 495 次、耗时 1 056 ms（每步约 62 次、5.3 ms），而实际重渲染的行每步只有 6 个。
  行组件照原版对 `row` 做深比较；本项目每次渲染都给每一行重新拼一份带语法与搜索 token 的对象，深比较只能逐项走完。
- **改法**：输入没变（源行、语法 token、搜索词与当前命中、该行的选中状态）就沿用上一次拼好的对象，深比较在引用相等处短路；
  行的回调和分组对象也改成固定引用。先只改了回调与分组对象那一半，复测没有变化（8 / 9 ms），可见耗时不在那里；
  加上对象缓存后才降下来。
- 两边 240 帧都没有掉帧。改动前 GitCub 每步 8–9 ms，离 13.3 ms 的周期只剩 4–5 ms；改动后与 Desktop 的差在 1 ms 的计时精度内，
  **报持平，不宣称更快**。GitCub 的排版一项（2 ms）仍比 Desktop（0.2–0.3 ms）高，它挂载的行更多（106 对 77，预渲染 15 行）；
  1 ms 精度下拆不开，未进一步定位。
- 同一次运行里「滚到末行」仍是 GitCub 11–12 ms、Desktop 2 ms，口径问题见上一节，不重复解读。
- 窗口被遮挡或被台前调度收起时页面收不到动画帧（一次运行里 240 帧 60 秒没跑完）。探针在页面不可见时改用 MessageChannel
  驱动，只报每步耗时、不报帧间隔。
- 未覆盖：真实的触控板或滚轮输入（合成器线程的异步滚动、惯性）；并排视图与开启换行；带搜索高亮或拖选时的滚动；
  历史页的 diff；更大的 diff。冷启动和页面多出的约 50 MiB 内存本次没有新数据。

### diff 连续滚动的「排版」一项：两边分摊方式不同，总量持平（2026-11-13）

上一节留下 GitCub 排版 2 ms 对 Desktop 0.2–0.3 ms。WebKit 的时钟只有 1 ms 精度，中位数拆不开；探针加了均值
（240 步取平均，量化误差相互抵消），同一条命令复测，三次启动：

| 应用 | 派发 均值 (ms) | 排版 均值 (ms) | 合计 (ms) |
|---|---|---|---|
| GitCub | 1.42 / 1.48 / 1.40 | 1.69 / 1.62 / 1.70 | 约 3.1 |
| GitHub Desktop 3.6.10 | 2.60 / 2.74 / —（第三次窗口不可见，不可比） | 0.23 / 0.26 / — | 约 2.9 |

- 两边每步合计差 0.2 ms，**报持平**。Desktop 的派发比 GitCub 长 1.2 ms、排版短 1.4 ms：同一份工作落在计时点的两侧，
  不是 GitCub 多做了一次排版。
- 试过两个能压低排版的猜测，都不成立，没有改代码：
  - 给每一行加 `contain: layout style paint`（`BENCH_PAGE_CSS` 临时注入，一次启动）：派发 1.38、排版 1.63，没有变化。
  - 行高与虚拟列表的预估不符会在测高后整体重排：实测行高 20 px，与预估值相同，不存在这次重排。
- `BENCH_PAGE_CSS=<css>` 在连续滚动前给页面加一段样式，用来不重编就试样式改动。
- 未覆盖：没有把预渲染行数（15）调小来对比，那需要重编基准包；Desktop 一侧只有两次可比的启动。

### 打开仓库起的 git 进程：9 个回到 1 个（2026-11-13）

`bun run bench:app -- --launches 5 --settle 2000 --app src-tauri/target/bench/release/bundle/macos/GitCub.app`（当前代码重编的基准包，
5 万文件合成仓库，中位数）。11-01 记录的是启动到打开仓库 1 个 git 进程；这次复测是 9 个，之后移植进来的 Desktop store
在每次选中仓库时多问了四件事：

| 每个仓库起的进程 | 谁在问 | 现在 |
|---|---|---|
| `rev-parse --is-bare-repository --show-cdup --git-dir` | `getRepositoryType` | 进程内 |
| `rev-parse --git-path SQUASH_MSG` | 合并状态（`isSquashMsgSet`） | 进程内 |
| `config -z user.name`、`config -z user.email` | 提交身份 | 进程内 |

基准里先后选中两个仓库，所以是 4 × 2 加一个 `var GIT_ATTR_SYSTEM`。

| | 启动到打开仓库的 git 进程 | 空闲 |
|---|---:|---:|
| 改动前 | 9（`config` 4、`rev-parse` 4、`var` 1） | 0 |
| 改动后 | 1（`var GIT_ATTR_SYSTEM`） | 0 |

- **仓库类型与 `--git-path`**（`repository::plain_git_dir`）：只认最常见的一种形状——路径正是工作区根目录，`.git` 是普通仓库
  目录（HEAD 合法、有 `objects` 与 `refs`、没有 `commondir`），工作区与 `.git` 都属于当前用户，仓库自己的 config 里没有
  `core.bare=true`、`core.worktree`、扩展或 include。这时 git 的输出必然是 `false`、空行、`.git`。子目录、gitfile、链接工作区、
  裸仓库、所有权不符、环境变量指定目录一律让位。单元测试对 13 种形状逐个核对「答不答」，答了的与 git 的结果逐字段比较；
  Desktop 原版 rev-parse 测试 21 个通过（它用 `GIT_TEST_ASSUME_DIFFERENT_OWNER` 模拟所有权不符，这个开关同样让位）。
- **有效配置**（`git_config::effective_in_process`）：复用 diff 快速路径的那份配置视图（打包 git 的系统配置按 git 的 include
  语义展开，加上全局、本地、工作区各级）。只在用打包的 git 时作答：PATH 上的 git 读哪份安装级配置由它的编译参数决定
  （Apple 的 git 另读 Xcode 里的一份，单元测试第一版就在 `init.defaultBranch` 上对不上），gix 看到的未必相同。
  两处与 git 不同的地方是对照时发现并处理的：gix 把 `GIT_EDITOR` 这类环境变量折成配置项，`git config` 不报，所以只取
  来自文件的值；`GIT_CONFIG_NOSYSTEM` 按 git 的布尔语义处理（为真时不读系统配置，写法不认识时让位）。
  `GIT_CONFIG_GLOBAL`、`GIT_CONFIG_COUNT`、`GIT_CONFIG_PARAMETERS`、子目录、`gitdir` / `onbranch` 之外的 `includeIf` 条件、
  空值与隐式值都让位。单元测试覆盖本地值、include、`includeIf gitdir`、大小写与各种让位形状；另在本机用打包的 git
  对 19 个键（含全局与系统配置里的、设了 `GIT_PAGER` 等环境变量时）临时对照过一遍，全部相同，该对照依赖本机配置，没有入库。
- 打开仓库的耗时这次没有可比的前后数据：两次运行的机器负载不同（改动前 93 ms、改动后 78 ms，Desktop 同期 129 / 127 ms），
  不据此宣称变快；这一节的结论只是进程数。
- 未覆盖：真实仓库里带链接工作区、子模块的形状仍走 git（按设计让位）；写操作本来就交给 git。

### 页面多出的内存：归因到 JavaScript 引擎的对象堆块与代码元数据（2026-11-13）

复测（当前代码的基准包，`--launches 5 --settle 10000`，footprint 中位数 MiB）：

| 应用 | 就绪后 | 打开仓库后 | diff 后 |
|---|---:|---:|---:|
| GitCub | 277 | 266 | 255 |
| GitHub Desktop 3.6.10 | 159 | 198 | 192 |

差距还在（约 70 MiB，全在页面进程：WebContent 165–245，Desktop 的 Renderer 107）。这次把两件没验证过的事做了：

- **不是静置后会归还的暂留**。静置 60 秒（`--settle 60000`，2 次）：打开仓库后 WebContent 150 / 171，Renderer 80 / 90；
  总量 GitCub 235、Desktop 163。11-02 的猜测（分配器留着已释放、尚未归还的内存）不成立。
- **按分配调用栈归因**。`__XPC_Malloc=1 __XPC_MallocStackLogging=lite` 启动（WebKit 的辅助进程改走系统分配器并记调用栈），
  `BENCH_REPOSITORY_HOOK` 在打开仓库静置 10 秒后对 WebContent 跑 `heap -s`。该进程 footprint 201 MiB，
  系统分配器里存活 144.6 MiB、44 万个块：

  | 类别 | MiB |
  |---|---:|
  | JavaScriptCore 的对象堆块（32 KiB 一块，约 2 200 块） | 69.0 |
  | JavaScriptCore 其他（内联缓存、JIT 链接数据、哈希表等） | 24.9 |
  | 已链接的代码块与基线 / DFG JIT 数据 | 11.8 |
  | 未链接字节码 | 10.2 |
  | CSS 样式规则 | 7.5 |
  | 字符串 | 4.7 |
  | 资源数据（SharedBuffer） | 3.3 |
  | 其余（渲染树 0.8、字体 1.3、图片 0.1 等） | 13.2 |

  即约 116 MiB 属于 JavaScript 引擎，DOM、渲染树、图片合计不到 2 MiB。11-02 的堆快照里存活 JS 对象只有 12.7 MiB，
  而对象堆块占着 69 MiB：JavaScriptCore 不搬移对象，一块里还有一个存活对象整块就不能还。启动时大量临时对象与长期对象
  交错分配，留下的是稀疏的块。代码元数据约 47 MiB 则随执行过的函数数量增长（主包 2.3 MB，按函数惰性编译）。
- 这次运行换了分配器并开了调用栈记录，绝对值只用于归因，不与上表比较。
- **没有做的**：没有定位启动时是哪些代码分配了那些临时对象（`heap` 只能把一块记到第一次触发分配的函数上，看不出块里
  后来是谁的垃圾），所以没有改任何代码，差距原样保留。要继续得用 Web Inspector 的分配时间线看启动阶段的分配量。
  Desktop 一侧没有做同样的归因（V8 的堆不走系统分配器）。

#### 更正：多出的部分在内存警告下会归还，不是碎片（2026-11-13）

上面「一块里还有一个存活对象整块就不能还」的解释不成立。`BENCH_REPOSITORY_HOOK` 在打开仓库静置 10 秒后，对 WebContent
记一次 footprint，发 `notifyutil -p org.WebKit.lowMemory`（WebKit 自带的模拟内存警告，走的是系统真有内存压力时的同一条处理），
5 秒和 15 秒后再各记一次（`--launches 3 --no-desktop --settle 10000`，默认分配器，MiB）：

| 启动 | 警告前 | 5 秒后 | 15 秒后 |
|---|---:|---:|---:|
| 1 | 153.6 | 94.6 | 94.5 |
| 2 | 177.5 | 116.0 | 111.7 |
| 3 | 161.5 | 97.4 | 92.4 |

- 每次降约 60 MiB，降到 92–112 MiB，落在 Desktop 的 Renderer（静置后 80–107 MiB）同一区间。警告之后的 diff 打开与滚动
  照常跑完。
- 所以页面多出的约 70 MiB 主要是**尚未回收的垃圾与可丢弃的缓存**（启动时产生、之后页面空闲不再触发回收），系统内存紧张时
  WebKit 会自己还掉；它不是泄漏，也不是还不掉的碎片。静置 60 秒不降只说明空闲时引擎不主动做这次回收。
- 应用自己没法触发这次回收：WKWebView 没有公开接口让页面或宿主要求完整回收，能做到的只有私有接口，正式包不用。
  因此没有改代码。footprint 的差距在没有内存压力的机器上仍会看到。
- 未覆盖：没有对 Desktop 发同等的内存警告（Chromium 不听这条通知），它在压力下能降多少没测；没有拆开这 60 MiB 里
  垃圾对象、JIT 代码和资源缓存各占多少；这条通知是全系统广播，测试时本机其他 WebKit 页面也收到了。

顺带：`vite.config.ts` 原先对所有构建都出 sourcemap，`dist` 整个嵌进二进制，正式包因此带着 20 MB 的 `.map`
（gzip 后约 5.7 MB），没有任何代码读取。改为只在 debug 包里出。正式包体积的实际变化要等下次发布构建才有数。

### 冷启动：清页缓存后 GitCub 到就绪 1.3 秒，Desktop 1.5 秒（2026-11-13）

`BENCH_BEFORE_LAUNCH=<请求一次 purge 并等它完成，再等 2 秒> bun run bench:app -- --launches 5 --settle 2000 --app src-tauri/target/bench/release/bundle/macos/GitCub.app`
（当前代码的基准包；GitHub Desktop 3.6.10；每次启动前由一个 root 进程执行 `/usr/sbin/purge`，脚本自己不提权；
紧接着不清缓存再跑同一条命令作对照；ms，5 次的中位数与范围）：

| 应用 | 冷：到窗口 | 冷：到就绪 | 热：到窗口 | 热：到就绪 |
|---|---:|---:|---:|---:|
| GitCub | 931（753–1029） | 1300（1131–1415） | 293（282–402） | 477（462–789） |
| GitHub Desktop 3.6.10 | 1617（1353–1703） | 1543（1258–1622） | 829（814–861） | 749（735–763） |

- 冷启动到就绪 GitCub 中位数比 Desktop 少约 240 ms，但两边的范围有重叠（Desktop 有一次 1258，GitCub 有一次 1415），
  5 次的样本只能说 GitCub 不慢于 Desktop、中位数更低。到窗口出现的差距更大（931 对 1617），范围不重叠。
- 清缓存让 GitCub 到就绪多约 820 ms，Desktop 多约 790 ms：冷的代价两边相当，热启动时的差距原样带到了冷启动。
- 清缓存后打开仓库、打开 diff、滚动的数字与热的一次相同（78 / 47 / 12 ms 对 78 / 47 / 12 ms），冷只影响进程启动那一段。
- 未覆盖：`purge` 清的是页缓存，不等于重启后的第一次启动（那时系统服务、字体与 WebKit 框架的共享缓存也是冷的）；
  purge 之后只等了 2 秒，系统自身回填缓存的活动会算进两边的数字；没有在机械硬盘或内存紧张的机器上测。

### 打开 5000 行 diff：点选时就发请求，从 45 ms 到 32–36 ms，与 Desktop 持平

`BENCH_DIFF_TRACE=1 bun run bench:app -- --launches 5 --settle 1500 --app src-tauri/target/bench/release/bundle/macos/GitCub.app`
（当前代码重编的基准包；GitHub Desktop 3.6.10；ms，5 次，从点击到 diff 第一行出现）：

| | GitCub | GitHub Desktop 3.6.10 |
|---|---:|---:|
| 改前 | 45（38–56） | 39（34–47） |
| 改后，第一轮 | 36（33–43） | 38（31–42） |
| 改后，第二轮 | 32（31–52） | 38（31–45） |

- 改前把这 45 ms 按页面里的时刻拆开（`BENCH_DIFF_TRACE` 记下每条 Tauri 命令相对点击的发出时刻与耗时）：点击后 8–15 ms
  才发出 `working_directory_diff`，往返 15–21 ms，收到后到第一行出现约 20 ms。前一段是白等：取 diff 的请求写在 App
  的 effect 里，要等选中状态引起的整棵 App 重渲染结束才发。
- 改动：点选文件时在同一个事件里选中并发出请求（`useChangesStore.selectFile`），App 的 effect 随后以同样的参数调用
  `loadDiff` 时接管这次请求，不再发第二次。请求在点击后 0–1 ms 发出，后端与那轮渲染重叠；往返 11–14 ms。
- 改后两轮的中位数 GitCub 都更低，但两边的范围重叠，**报持平，不宣称更快**。
- 收到之后的约 20 ms（临时计时点，未入库）：解析 1 ms，App 重渲染 4 ms，diff 组件首次渲染并提交 5 ms，虚拟列表量到
  滚动区域后渲染出行 11 ms。给虚拟列表预设初始高度（`initialRect`）让第一次渲染就带行，实测反而到 43–46 ms（行渲染了
  两遍），没有采用。
- 之后把 diff、语法高亮与勾选状态的订阅从 App 拆到两个小组件（`ChangesDiff`、`ConnectedChangesSidebar`），diff 到达时
  不再重渲染整棵 App。拆分前后两个包在同一时段交替各跑 4 轮（每轮 5 次，`--no-desktop`，当时机器负载 6–7，绝对值偏高）：
  拆分前中位数 45 / 39 / 41 / 38，拆分后 42 / 38 / 36 / 40。差别在波动内，**不宣称更快**；保留是因为它不变慢，
  且去掉了一次与 diff 无关的整树渲染。
- 历史页里点选提交的文件也改成点选即发请求（`useHistoryStore.selectCommitFile`），做法相同。
- 未覆盖：键盘上下移动选中项走的是同一个入口，没有单独计时。历史页的 diff 打开见下一节。

### 历史页打开 5000 行 diff：42 ms 对 44 ms，与 Desktop 持平（2026-11-16）

`bun run bench:app -- --launches 5 --settle 1500 --app src-tauri/target/bench/release/bundle/macos/GitCub.app`
（2026-11-13 的基准包，已含历史页点选即发请求；GitHub Desktop 3.6.11；ms，5 次，从点击提交里的文件到 diff 第一行出现）：

| | GitCub | GitHub Desktop 3.6.11 |
|---|---:|---:|
| 历史页打开 5000 行 diff | 42（31–49） | 44（37–50） |
| 同一次运行里改动页打开 5000 行 diff | 46（43–48） | 40（32–44） |

- 口径：最新提交（`Diff probe`）新增一个 5000 行的 `2-bench-history.txt`。两边进入历史页都自动选中最新提交和它的
  第一个文件，探针文件的 diff 只在计时的那次点击时才读。这一步放在改动页 diff 的内存采样之后，之前各节的内存数字口径不变。
- 两边范围重叠，**报持平**。
- 同一次运行里改动页是 GitCub 46、Desktop 40，范围只在 43–44 重叠，仍按持平记；这一轮 GitCub 的绝对值比上一节的
  32–36 高，当时机器负载约 6，未再重跑。
- 未覆盖：没有历史页改造前的同口径数字，所以不能说点选即发请求在历史页省了多少；多选提交的合并 diff 没有计时。

## 每个账号一套提交身份的开销，以及 commit-files 三行的现值（2026-12-16）

机器同上（Apple M4 Pro、24 GB、macOS 27.3、git 2.54.0、rustc 1.100.1），`bun run bench`（默认的两个脚本仓库，每项 10 次，
中位数，单位 ms），运行时 load 约 6，所以只比同一行的两侧。

**身份查询。** Desktop 4.0.0 的「每个账号一套提交身份」让每条会写入的 Git 命令在起进程之前多做一步：按仓库的指派
找到账号身份（`commit_identity::environment`，Desktop 模式、仓库已指派账号）。新增 `managed-identity` 一行来测它；
git 一侧是 Desktop 取生效身份的 `git var GIT_AUTHOR_IDENT`（`getAuthorIdentity`），只作为「一次 git 进程」的参照，
两侧做的不是同一件事。

| 仓库 | GitCub | git var |
| --- | --- | --- |
| 合成仓库（50 000 个文件） | 0.0005 | 7.3 |
| 合并冲突中的仓库 | 0.0005 | 6.9 |

- 每条写入命令多出约 0.5 微秒，相对它随后要起的那个 git 进程（约 7 ms）不到万分之一，**不计入开销**。
- 未覆盖：链接工作树的回退（读一次 `.git` 文件与 `commondir`）没有单独计时；仓库没有指派账号时才走到它。

**commit-files 三行与上面 2026-10-29 的表对不上。** 这次运行合成仓库是 commit-files 4.1（git 8.7，2.1×）、
commit-files-recent 81.5（git 187.4，2.3×）、commit-file-diff-recent 74.6（git 153.7，2.1×）；10-29 的表记的是
0.7、16.2 与 82.7。为确认是不是近期改动引入，同一天在同一台机器上用 2026-11-16 的提交 0242cf1 单独构建并跑了一遍：

| 负载（合成仓库） | 0242cf1（11-16） | 当前 | git CLI（当前那次） |
| --- | --- | --- | --- |
| commit-files | 4.2 | 4.1 | 8.7 |
| commit-files-recent | 84.4 | 81.5 | 187.4 |
| commit-file-diff-recent | 73.7 | 74.6 | 153.7 |
| status | 39.1 | 36.9 | 96.2 |
| history 第一页 | 2.5 | 2.5 | 10.2 |

- 11-16 到现在**持平**，不是这段时间引入的回归。变化发生在 10-29 到 11-16 之间；那段历史在 11-16 压成了一个提交，
  已无法逐个提交定位。进程内路径现在连 numstat 段一起算（每个文件要读内容并过属性检查），这是提交列表上显示
  增删行数的代价，10-29 的两个数字应视为过时。
- 现值仍是 git 的 2 倍以上，但 commit-files 相对 git 的优势从当时记的 20× 降到了 2×，于是当天接着查。

**原因与修复（同日）。** 给基准加了 `--commit-files-only` 分段（`benchmark --repo <仓库> --commit-files-only`），在一个固定的
合成仓库（50 000 个文件、201 次提交）上测：整条路径 4.5 ms，其中 `open_index`（重新解析整个索引）3.2 ms。
属性检查要用索引找没检出的 `.gitattributes`，每点一个提交都把 5 万条索引重新解析一遍，而连续点提交时索引并没有变。
改为按文件身份（长度、修改时间、尾部校验和）复用最近一份解析结果（`raw_diff::in_process::shared_index`），
提交内单文件 diff、冲突读取这三处只读的索引解析一并换成它。同一个仓库、同一条分段命令：

| 分段 | 改前 | 改后 | git CLI |
| --- | --- | --- | --- |
| commit_files（HEAD） | 4.5 | 1.2 | 8.4–9.9 |
| commit_files（最近 20 个逐个选中） | 81.1 | 19.8 | 168–184 |

改后再跑一遍完整的 `bun run bench`（load 约 3.7）：

| 负载 | 合成仓库 GitCub | git CLI | 倍数 | 冲突仓库 GitCub | git CLI | 倍数 |
| --- | --- | --- | --- | --- | --- | --- |
| commit-files | 1.0 | 9.0 | 9.0× | 1.2 | 9.0 | 7.5× |
| commit-files-recent | 20.2 | 181.0 | 9.0× | 47.1 | 112.5 | 2.4× |
| commit-file-diff | 0.7 | 8.0 | 12× | 1.3 | 8.5 | 6.5× |
| commit-file-diff-recent | 13.2 | 159.4 | 12× | 13.3 | 82.1 | 6.2× |
| conflict-details | — | — | — | 3.3 | 41.0 | 12× |

- 合成仓库的四行都回到 9× 以上；commit-file-diff 从 3.7 降到 0.7，是顺带受益（它同样每次解析索引）。
- 冲突仓库的 commit-files-recent 仍是 47 ms（2.4×）：那里的提交各改上千个文件，与索引无关，没有改善。

**剩下的时间在哪（同日，`--commit-files-only` 再加分段，最近 20 个提交合计，ms）。**

| 分段 | Desktop 源码检出（部分克隆，20 个提交共 104 个文件） | 合成仓库（共 399 个文件） |
| --- | --- | --- |
| 整条路径 | 52.4 | 17.0 |
| 打开仓库（`gix::open` × 20） | 9.3 | 2.4 |
| 打开仓库 + 取两棵树 + 树比较 + 重命名检测（`commit_pairs`） | 24.5 | 11.9 |
| 检查 numstat 相关设置 | 0.6 | 0.5 |
| 建属性栈（索引已缓存） | 0.6 | 2.8 |
| 逐文件查属性 + 读两侧内容 + 数增删行 | 17.4 | 4.7 |
| git CLI 同一条命令 × 20 | 178.8 | 174.2 |

- 先试了「数增删行时不渲染补丁正文」（`xdiff::count_changes`，只累加改动块的行数）：整条路径 48.7 → 49.0，**没有可测的变化**，
  说明行数统计本身不是瓶颈。这个改动留着（少分配一份补丁文本，与 git 逐字节对照的差分测试照过），但不记为提速。
- 真实仓库上最大的两块是每个提交都重新打开一次仓库（每次约 0.5 ms）和读对象。现值相对 git 是 3.4×（Desktop 检出）
  到 10×（合成仓库）。
- **评估过复用已打开的仓库，决定不做。** 按上表，打开仓库占整条路径的 18%（Desktop 检出 9.3 / 52.4）和 14%
  （合成仓库 2.4 / 17.0），这是只省掉 `gix::open` 的上限；对象缓存保持温热可能再多省一些，没有测。代价是已打开的仓库
  持有打开那一刻的配置快照：`check_numstat_settings`、`log.showRoot`、`log.diffMerges`、重命名相关设置都从它读，
  配置（含全局与 include 进来的文件）变了而快照没换，进程内结果就可能和 git 不一致，而这条路径的前提正是「只在能证明
  与 git 逐字节一致时作答」。索引缓存能用尾部校验和证明没变，配置没有这样一个便宜又完整的身份。收益上限不到两成、
  要动摇的是正确性前提，所以保持每次重新打开。
- 缓存只在文件身份完全相同时复用，任何一次 git 写入都会改尾部校验和；`索引缓存在索引被改写后失效` 这条回归
  覆盖新增条目、同长度改内容与跨仓库三种情形。未覆盖：stage.rs 与 blame_engine.rs 里另外两处索引解析没有换，
  它们不在这几条热路径上，没有测。
- lfs-state 这次是 3.3（10-29 记 38.2），同样与表不符，方向是变快；未追查是哪次改动。

## 复现

```sh
bun run bench                      # 合成仓库 + 可选的真实仓库路径参数
bun run bench -- --no-synthetic /path/to/repo
bun run bench -- --iterations 20 --files 100000 --commits 500
bun scripts/prepare-e2e.ts         # 带 hasgard-testing 的 debug 包，bench:app 要用
bun run bench:app                  # 启动、内存与 diff（改动页与历史页），5 次；--launches、--repo、--no-desktop、--settle、--diff-lines 可调
BENCH_SCROLL_FRAMES=240 bun run bench:app   # 另测 diff 连续滚动每步耗时与帧间隔；BENCH_SCROLL_STEP 改步长（默认 80 px）
BENCH_REPOSITORY_HOOK=<命令> bun run bench:app   # 打开仓库静置后跑一条命令（进程号在 BENCH_PIDS），配合 __XPC_Malloc=1 做内存归因
BENCH_BEFORE_LAUNCH=<命令> bun run bench:app      # 每次启动前跑一条命令并等它结束；测冷启动时在这里清页缓存（脚本自己不提权）
BENCH_PAGE_CSS=<css> BENCH_SCROLL_FRAMES=240 bun run bench:app   # 连续滚动前给页面加一段样式
BENCH_DIFF_TRACE=1 bun run bench:app              # 打开 diff 时记下每条 Tauri 命令相对点击的发出时刻与耗时
```

## Windows 可移植覆盖（2026-11-23）

机器：Windows x64，Git 2.56.1.windows.1；当前仓库 `gitcub`（15 commits、2,743 tracked files），每项 2 次。命令为 `bun run bench --no-build --no-synthetic --iterations 2 .`，完整 JSON 在 `test-results/benchmark/report.json`（运行产物不入库）。Windows 例程现在会在同一进程中用 gix 与 git CLI 对照可移植路径：打开并读取 HEAD、索引条目、引用；报告明确标出 Unix 专属 status preload/未跟踪缓存、进程内 blame/raw-diff 未覆盖，不把排除项伪装成通过。

| 负载 | GitCub (ms) | git CLI (ms) | 倍数 |
|---|---:|---:|---:|
| open-head | 3.5 | 101.0 | 28.89× |
| index-entries | 5.6 | 62.9 | 11.31× |
| refs | 5.0 | 60.6 | 12.11× |
| status | 78.5 | 115.7 | 1.47× |

这组 Windows 数据来自 5 次样本；status 的两次运行绝对值随系统状态波动，但同一次运行中 gix 与 git CLI 都按同一口径比较。它不能替代 macOS 的完整 status、history、graph、diff 和 blame 对照；Windows blame/raw-diff 仍未覆盖。
