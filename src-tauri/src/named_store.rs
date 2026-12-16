//! 命名 KV 存储的桌面侧入口（`@alwith/module-store` 的 Tauri 实现），照搬 ALwith Desktop
//! `features/store.rs`，去掉其 provider 专属过滤；crate 与 ALwith Desktop 共用 crates.io 的 alwith-module-store。
//!
//! 前端的 Desktop 数据库（仓库、用户、Issue、PR、统计）原先放在 WebView 的 IndexedDB（Dexie）里，
//! 不随应用数据备份、各平台落盘位置也不一致；用户于 2026-10-26 决定去掉 Dexie，改走这里。
//! 每个 store 名对应一个 json 文件，复用 alwith-module-store 的单写者实现（原子替换 + `.bak` +
//! 损坏不静默重置），变更经 `store-changed` 事件广播。
//!
//! 文件读写都是阻塞操作，所有命令经 `spawn_blocking` 离开主线程；写入顺序由前端按库串行。

use alwith_module_store::{ScopedStores, Store, StoreScope};
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager};

pub struct NamedStoreState {
    stores: ScopedStores,
}

impl NamedStoreState {
    pub fn store_in(&self, scope: StoreScope, name: &str) -> Result<std::sync::Arc<Store>, String> {
        self.stores.open(scope, name)
    }
}

/// 缓存域 store 的子目录名 —— 单独一层，清缓存时整个删掉即可。
pub const CACHE_STORE_DIRECTORY: &str = "stores";

pub fn init(app: &AppHandle) -> Result<(), String> {
    let data_directory = app.path().app_data_dir().map_err(|error| error.to_string())?;
    let cache_directory = app.path().app_cache_dir().map_err(|error| error.to_string())?.join(CACHE_STORE_DIRECTORY);
    std::fs::create_dir_all(&data_directory).map_err(|error| error.to_string())?;
    std::fs::create_dir_all(&cache_directory).map_err(|error| error.to_string())?;
    let state = NamedStoreState { stores: ScopedStores::new(data_directory, cache_directory) };
    // 所有命名存储的变更走同一条通道，订阅一次即可 —— 不是每开一个 store 各挂一个转发任务。
    let (mut receiver, mut cache_receiver) = state.stores.subscribe();
    let emit_application = app.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            let change = tokio::select! {
                data = receiver.recv() => data,
                cache = cache_receiver.recv() => cache
            };
            match change {
                Ok(change) => {
                    if let Err(error) = emit_application.emit("store-changed", &change) {
                        log::warn!("通知存储变更失败: {error}");
                    }
                }
                Err(tokio::sync::broadcast::error::RecvError::Lagged(skipped)) => {
                    log::warn!("存储变更通知积压，丢弃了 {skipped} 条");
                }
                Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
            }
        }
    });
    app.manage(state);
    Ok(())
}

fn open(app: &AppHandle, scope: StoreScope, store: &str) -> Result<std::sync::Arc<Store>, String> {
    app.state::<NamedStoreState>().store_in(scope, store)
}

pub fn repository_accounts(app: &AppHandle) -> Result<std::sync::Arc<Store>, String> {
    open(app, StoreScope::Data, "repository-accounts")
}

/// 载入提交身份设置并接上仓库指派。读不出合法设置时报错，不把损坏的身份当成 Git 模式悄悄放行。
pub fn install_commit_identity(app: &AppHandle) -> Result<(), String> {
    const KEY: &str = "settings";
    let store = open(app, StoreScope::Data, "commit-identity")?;
    let settings = match store.get(KEY) {
        Some(value) => serde_json::from_value(value)
            .map_err(|error| format!("Unable to load managed commit identity settings: {error}"))?,
        None => crate::commit_identity::Settings::default(),
    };
    let lookup = app.clone();
    crate::commit_identity::install(
        settings,
        std::sync::Arc::new(move |path| {
            assigned_account(&lookup, path).ok().flatten().map(|account| (account.host, account.login))
        }),
        std::sync::Arc::new(move |settings| {
            store.set(KEY.to_string(), serde_json::to_value(settings).map_err(|error| error.to_string())?)
        }),
    )
}

struct AuthorshipStorage(std::sync::Arc<Store>);

const AUTHORSHIP_KEY: &str = "external-authorship-installation";

impl crate::external_authorship::Storage for AuthorshipStorage {
    fn read(&self) -> Result<Option<crate::external_authorship::Installation>, String> {
        self.0
            .get(AUTHORSHIP_KEY)
            .map(serde_json::from_value)
            .transpose()
            .map_err(|_| "Unable to read the external authorship installation.".to_string())
    }
    fn write(&self, installation: &crate::external_authorship::Installation) -> Result<(), String> {
        self.0.set(AUTHORSHIP_KEY.to_string(), serde_json::to_value(installation).map_err(|error| error.to_string())?)
    }
    fn remove(&self) -> Result<(), String> {
        self.0.remove(AUTHORSHIP_KEY)
    }
}

/// 按当前的身份设置、仓库列表与指派对账外部署名。出错时返回原因，同时记日志；
/// 后台触发的调用方忽略返回值，用户刚保存设置的那次把它交给界面。
pub fn synchronize_external_authorship(app: &AppHandle, apply_global_config: bool) -> Result<(), String> {
    let result = (|| {
        let storage = AuthorshipStorage(open(app, StoreScope::Data, "commit-identity")?);
        let settings = crate::commit_identity::settings();
        let repositories: Vec<_> = crate::store::load(app)?
            .repositories
            .into_iter()
            .map(|path| {
                let account = assigned_account(app, &path).ok().flatten().map(|account| (account.host, account.login));
                crate::external_authorship::Repository { path, account }
            })
            .collect();
        crate::external_authorship::synchronize(
            &settings,
            &repositories,
            &storage,
            &crate::external_authorship::locate_global_config,
            apply_global_config,
        )
    })();
    if let Err(error) = &result {
        log::error!("Unable to synchronize external Git authorship: {error}");
    }
    result
}

pub fn assigned_account(app: &AppHandle, path: &str) -> Result<Option<crate::branch::RepositoryAccount>, String> {
    repository_accounts(app)?.get(path).map(serde_json::from_value).transpose().map_err(|error| error.to_string())
}

pub async fn account_for_path(
    app: &AppHandle, path: Option<String>,
) -> Result<Option<crate::branch::RepositoryAccount>, String> {
    let Some(path) = path else {
        return Ok(None);
    };
    let handle = app.clone();
    let lookup = path.clone();
    if let Some(assigned) = blocking(move || assigned_account(&handle, &lookup)).await? {
        return Ok(Some(assigned));
    }
    unassigned_account(app, path).await
}

pub const ACCOUNT_CHOICE_REQUIRED: &str = "Choose an account for this repository before continuing.";

/// 没有指派账号的仓库用谁（Desktop repository-account-dialog：有多个候选时由用户选，不替他挑）。
/// 候选是已登录的主账号加实例上的附加账号，登录名不分大小写去重。只剩主账号或一个都没有：`None`，
/// 调用方照旧走实例的主凭据；只剩一个附加账号：就用它；不止一个：报错，等用户在界面上选定。
pub fn default_account(
    host: &str, primary_login: Option<&str>, additional: &[String],
) -> Result<Option<crate::branch::RepositoryAccount>, String> {
    let mut others: Vec<&String> = Vec::new();
    for login in additional {
        let same = |known: &str| known.eq_ignore_ascii_case(login);
        if !primary_login.is_some_and(same) && !others.iter().any(|known| same(known)) {
            others.push(login);
        }
    }
    match (primary_login, others.as_slice()) {
        (_, []) => Ok(None),
        (None, [login]) => Ok(Some(crate::branch::RepositoryAccount {
            primary: false,
            host: host.to_owned(),
            login: (*login).clone(),
        })),
        _ => Err(ACCOUNT_CHOICE_REQUIRED.into()),
    }
}

/// 仓库 origin 所在实例上的候选账号。没有附加账号的实例（绝大多数用户）不去查凭据，直接返回 `None`。
pub async fn unassigned_account(
    app: &AppHandle, path: String,
) -> Result<Option<crate::branch::RepositoryAccount>, String> {
    let handle = app.clone();
    let instance = blocking(move || {
        let state = crate::store::load(&handle)?;
        let Some(url) = crate::remote_ops::get_url(std::path::Path::new(&path), "origin")? else {
            return Ok(None);
        };
        let Some(remote) = crate::remote::parse(&url) else {
            return Ok(None);
        };
        let host = crate::remote::credential_instance(&remote, &state.account_hosts);
        let additional = state.additional_accounts.get(&host).cloned().unwrap_or_default();
        Ok((!additional.is_empty()).then_some((host, additional)))
    })
    .await?;
    let Some((host, additional)) = instance else {
        return Ok(None);
    };
    if crate::settings::is_ignored(&host) || crate::credentials::find_async(&host).await.is_none() {
        return default_account(&host, None, &additional);
    }
    // 主账号登录着：它的登录名取最近一次验证的结果。还没验证过就不拦——宁可照旧用主凭据，
    // 也不能因为不知道它是谁而把只有一个账号的用户卡住。
    type ByHost = std::collections::HashMap<String, crate::account::Account>;
    let cached = crate::cache::read::<ByHost>(app, &format!("account-{host}"), std::time::Duration::MAX)
        .and_then(|(mut accounts, _)| accounts.remove(&host))
        .and_then(|account| account.login);
    match cached {
        Some(login) => default_account(&host, Some(&login), &additional),
        None => Ok(None),
    }
}

#[tauri::command]
pub async fn assign_repository_account(
    app: AppHandle, path: String, account: Option<crate::branch::RepositoryAccount>,
) -> Result<(), String> {
    blocking(move || {
        write_assignment(&app, path, account, false)?;
        // 改了指派，外部署名的路由跟着变；失败已记日志，不让指派本身失败。
        let _ = synchronize_external_authorship(&app, false);
        Ok(())
    })
    .await
}

pub fn write_assignment(
    app: &AppHandle, path: String, account: Option<crate::branch::RepositoryAccount>, preserve_existing: bool,
) -> Result<Option<crate::branch::RepositoryAccount>, String> {
    static WRITES: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _guard = WRITES.lock().map_err(|_| "Repository account store unavailable")?;
    let store = repository_accounts(app)?;
    let previous = store.get(&path);
    if preserve_existing && let Some(value) = previous {
        return serde_json::from_value(value).map(Some).map_err(|error| error.to_string());
    }
    match &account {
        Some(value) => store.set(path, serde_json::to_value(value).map_err(|error| error.to_string())?)?,
        None if previous.is_some() => store.remove(&path)?,
        None => {}
    }
    Ok(account)
}

async fn blocking<T: Send + 'static>(task: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(task).await.map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn store_entries(app: AppHandle, scope: StoreScope, store: String) -> Result<Value, String> {
    let store = open(&app, scope, &store)?;
    blocking(move || Ok(Value::Object(store.entries().into_iter().collect()))).await
}

#[tauri::command]
pub async fn store_set(
    app: AppHandle, scope: StoreScope, store: String, key: String, value: Value,
) -> Result<(), String> {
    let store = open(&app, scope, &store)?;
    blocking(move || store.set(key, value)).await
}

#[tauri::command]
pub async fn store_delete(app: AppHandle, scope: StoreScope, store: String, key: String) -> Result<(), String> {
    let store = open(&app, scope, &store)?;
    blocking(move || store.remove(&key)).await
}

#[tauri::command]
pub async fn store_clear(app: AppHandle, scope: StoreScope, store: String) -> Result<(), String> {
    let store = open(&app, scope, &store)?;
    blocking(move || store.clear()).await
}

#[tauri::command]
pub async fn store_reload(app: AppHandle, scope: StoreScope, store: String) -> Result<(), String> {
    let store = open(&app, scope, &store)?;
    blocking(move || store.reload()).await
}
