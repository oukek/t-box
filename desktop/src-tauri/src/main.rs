mod file_picker;
#[cfg(target_os = "macos")]
mod finder_worker;
mod login_bridge;
#[cfg(target_os = "macos")]
mod plugin_worker;
use login_bridge::{desktop_login_identity, LoginBridge};
mod packages;
mod server;
mod system_ui;
mod system_update;
use system_update::{apply_system, check_system, desktop_transfer, system_ready, Updates};

use packages::Package;
use serde::Serialize;
use server::PackageServer;
use std::{
    collections::HashMap,
    fs,
    path::PathBuf,
    sync::{Arc, Mutex},
};
use tauri::{ipc::Channel, Manager, State};
use uuid::Uuid;

struct Desktop {
    root: PathBuf,
    bundled: PathBuf,
    key: String,
    servers: Mutex<HashMap<PathBuf, PackageServer>>,
    writes: packages::PackageWrites,
}

fn origin() -> &'static str {
    option_env!("TBOX_ARTIFACT_ORIGIN").unwrap_or("https://apps.tboxos.cn")
}

fn authorize<'a>(desktop: &'a Desktop, key: &str) -> Result<&'a Desktop, String> {
    if key == desktop.key {
        Ok(desktop)
    } else {
        Err("仅允许方舟主窗口操作本地资源".into())
    }
}

fn bundled_package(state: &Desktop, pkg: &Package) -> Option<(PathBuf, packages::Files)> {
    let dir = pkg.directory(&state.bundled, origin()).ok()?;
    let files = packages::verified_files(&dir, &pkg.digest, true)?;
    Some((dir, files))
}

#[tauri::command]
fn bundled_applications(key: String, state: State<'_, Arc<Desktop>>) -> Result<String, String> {
    authorize(&state, &key)?;
    fs::read_to_string(state.bundled.join("index.json")).map_err(|_| "未找到内置应用目录".into())
}

#[tauri::command]
fn desktop_version(
    key: String,
    state: State<'_, Arc<Desktop>>,
    app: tauri::AppHandle,
) -> Result<String, String> {
    authorize(&state, &key)?;
    Ok(app.package_info().version.to_string())
}

#[cfg(target_os = "macos")]
mod notification_reply {
    use std::ffi::{c_char, c_void, CStr};
    use tokio::sync::oneshot;

    pub fn channel<T>() -> (*mut c_void, oneshot::Receiver<T>) {
        let (sender, receiver) = oneshot::channel::<T>();
        (Box::into_raw(Box::new(sender)).cast(), receiver)
    }

    // Each Objective-C completion consumes precisely one sender.
    pub extern "C" fn finish(context: *mut c_void, result: i32) {
        let sender = unsafe { Box::from_raw(context.cast::<oneshot::Sender<i32>>()) };
        let _ = sender.send(result);
    }

    pub extern "C" fn finish_ids(context: *mut c_void, json: *const c_char) {
        let sender = unsafe { Box::from_raw(context.cast::<oneshot::Sender<Option<Vec<u32>>>>()) };
        let ids = if json.is_null() {
            None
        } else {
            serde_json::from_slice(unsafe { CStr::from_ptr(json) }.to_bytes()).ok()
        };
        let _ = sender.send(ids);
    }
}

#[tauri::command]
async fn pending_reminder_ids(
    key: String,
    state: State<'_, Arc<Desktop>>,
) -> Result<Vec<u32>, String> {
    authorize(&state, &key)?;
    #[cfg(target_os = "macos")]
    {
        use std::ffi::{c_char, c_void};
        extern "C" {
            fn ark_pending_reminder_ids(
                context: *mut c_void,
                finish: extern "C" fn(*mut c_void, *const c_char),
            );
        }
        let (context, reply) = notification_reply::channel();
        unsafe { ark_pending_reminder_ids(context, notification_reply::finish_ids) };
        return reply
            .await
            .ok()
            .flatten()
            .ok_or_else(|| "读取待发提醒失败".into());
    }
    #[cfg(not(target_os = "macos"))]
    Err("当前设备不支持系统通知".into())
}

#[tauri::command]
async fn apple_login(
    key: String,
    url: String,
    state: State<'_, Arc<Desktop>>,
) -> Result<String, String> {
    authorize(&state, &key)?;
    #[cfg(target_os = "macos")]
    {
        use std::ffi::{c_char, c_void, CStr, CString};
        extern "C" {
            fn ark_apple_login(
                url: *const c_char,
                context: *mut c_void,
                finish: extern "C" fn(*mut c_void, *const c_char),
            );
        }
        extern "C" fn finish(context: *mut c_void, value: *const c_char) {
            let sender =
                unsafe { Box::from_raw(context.cast::<tokio::sync::oneshot::Sender<String>>()) };
            let _ = sender.send(
                unsafe { CStr::from_ptr(value) }
                    .to_string_lossy()
                    .into_owned(),
            );
        }
        let url = CString::new(url).map_err(|_| "无效的授权地址")?;
        let reply = {
            let (context, reply) = notification_reply::channel::<String>();
            unsafe { ark_apple_login(url.as_ptr(), context, finish) };
            reply
        };
        return reply.await.map_err(|_| "Apple 授权中断".into());
    }
    #[cfg(not(target_os = "macos"))]
    Err("当前设备不支持 Apple 登录".into())
}

#[tauri::command]
async fn open_notification_settings(
    key: String,
    state: State<'_, Arc<Desktop>>,
    app: tauri::AppHandle,
) -> Result<(), String> {
    authorize(&state, &key)?;
    #[cfg(target_os = "macos")]
    {
        extern "C" {
            fn ark_open_notification_settings() -> bool;
        }
        let (sender, reply) = tokio::sync::oneshot::channel();
        app.run_on_main_thread(move || {
            let _ = sender.send(unsafe { ark_open_notification_settings() });
        })
        .map_err(|_| "无法打开系统设置".to_string())?;
        if reply.await.unwrap_or(false) {
            return Ok(());
        }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = app;
    Err("请在系统设置中打开通知".into())
}

#[tauri::command]
async fn notification_permission(
    key: String,
    request: bool,
    state: State<'_, Arc<Desktop>>,
) -> Result<&'static str, String> {
    authorize(&state, &key)?;
    #[cfg(target_os = "macos")]
    {
        use std::ffi::c_void;
        extern "C" {
            fn ark_notification_permission(
                request: bool,
                context: *mut c_void,
                finish: extern "C" fn(*mut c_void, i32),
            );
        }
        let reply = {
            let (context, reply) = notification_reply::channel();
            unsafe { ark_notification_permission(request, context, notification_reply::finish) };
            reply
        };
        return match reply.await {
            Ok(0) => Ok("prompt"),
            Ok(1) => Ok("granted"),
            Ok(2) => Ok("denied"),
            _ => Err("读取系统通知权限失败".into()),
        };
    }
    #[cfg(not(target_os = "macos"))]
    Err("当前设备不支持系统通知".into())
}

#[tauri::command]
async fn post_notification(
    key: String,
    id: String,
    title: String,
    body: String,
    at: Option<f64>,
    route: Option<String>,
    state: State<'_, Arc<Desktop>>,
) -> Result<(), String> {
    authorize(&state, &key)?;
    if id.is_empty()
        || id.len() > 128
        || title.is_empty()
        || title.chars().count() > 100
        || body.chars().count() > 1000
    {
        return Err("无效的通知内容".into());
    }
    #[cfg(target_os = "macos")]
    {
        use std::ffi::{c_char, c_void, CString};
        extern "C" {
            fn ark_post_notification(
                id: *const c_char,
                title: *const c_char,
                body: *const c_char,
                at: f64,
                route: *const c_char,
                context: *mut c_void,
                finish: extern "C" fn(*mut c_void, i32),
            );
        }
        let text = |s: String| CString::new(s.replace('\0', " ")).expect("NUL removed");
        let (identifier, title, body) = (text(id), text(title), text(body));
        // The native presenter copies the strings before dispatching to the main queue.
        let reply = {
            let (context, reply) = notification_reply::channel();
            unsafe {
                ark_post_notification(
                    identifier.as_ptr(),
                    title.as_ptr(),
                    body.as_ptr(),
                    at.unwrap_or_default(),
                    text(route.unwrap_or_default()).as_ptr(),
                    context,
                    notification_reply::finish,
                )
            };
            reply
        };
        if !matches!(reply.await, Ok(1)) {
            return Err("系统未接受通知".into());
        }
    }
    Ok(())
}

#[tauri::command]
async fn export_file(
    window: tauri::WebviewWindow,
    key: String,
    name: String,
    base64: String,
    action: String,
    session: Option<Uuid>,
    state: State<'_, Arc<Desktop>>,
) -> Result<bool, String> {
    authorize(&state, &key)?;
    if name.is_empty()
        || name.starts_with('.')
        || name.contains(['/', '\\', '\0'])
        || name.len() > 255
        || base64.len() > 44739244
        || !["save", "share"].contains(&action.as_str())
    {
        return Err("无效的导出文件".into());
    }
    #[cfg(target_os = "macos")]
    {
        use base64::Engine;
        use std::ffi::{c_char, c_void, CString};
        extern "C" {
            fn ark_export_file(
                window: *mut c_void,
                session: *const c_char,
                name: *const c_char,
                bytes: *const u8,
                length: usize,
                share: bool,
                context: *mut c_void,
                finish: extern "C" fn(*mut c_void, i32),
            );
        }
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(base64)
            .map_err(|_| "文件编码无效")?;
        let (send, reply) = tokio::sync::oneshot::channel();
        let session = CString::new(session.unwrap_or_else(Uuid::new_v4).to_string()).unwrap();
        let name = CString::new(name).unwrap();
        window
            .clone()
            .run_on_main_thread(move || {
                let Ok(native) = window.ns_window() else {
                    let _ = send.send(-1);
                    return;
                };
                unsafe {
                    ark_export_file(
                        native,
                        session.as_ptr(),
                        name.as_ptr(),
                        bytes.as_ptr(),
                        bytes.len(),
                        action == "share",
                        Box::into_raw(Box::new(send)).cast(),
                        notification_reply::finish,
                    );
                }
            })
            .map_err(|_| "无法打开系统文件面板")?;
        return match reply.await {
            Ok(0) => Ok(false),
            Ok(1) => Ok(true),
            _ => Err("文件操作失败".into()),
        };
    }
    #[cfg(not(target_os = "macos"))]
    Err("系统不支持".into())
}

#[tauri::command]
fn cancel_file_export(
    key: String,
    session: Uuid,
    state: State<'_, Arc<Desktop>>,
) -> Result<(), String> {
    authorize(&state, &key)?;
    #[cfg(target_os = "macos")]
    unsafe {
        extern "C" {
            fn ark_cancel_file_export(session: *const std::ffi::c_char);
        }
        ark_cancel_file_export(
            std::ffi::CString::new(session.to_string())
                .unwrap()
                .as_ptr(),
        );
    }
    Ok(())
}

#[tauri::command]
fn cancel_notification(
    key: String,
    id: String,
    state: State<'_, Arc<Desktop>>,
) -> Result<(), String> {
    authorize(&state, &key)?;
    #[cfg(target_os = "macos")]
    {
        use std::ffi::{c_char, CString};
        extern "C" {
            fn ark_cancel_notification(id: *const c_char);
        }
        unsafe { ark_cancel_notification(CString::new(id).map_err(|_| "无效通知")?.as_ptr()) }
    }
    Ok(())
}

#[tauri::command]
fn take_workspace_event(
    key: String,
    kind: String,
    acknowledge: Option<String>,
    state: State<'_, Arc<Desktop>>,
    app: tauri::AppHandle,
) -> Result<Option<String>, String> {
    authorize(&state, &key)?;
    if kind == "share" {
        let dir = app
            .path()
            .data_dir()
            .map_err(|_| "系统目录不可用")?
            .join("cn.tboxos.ark/incoming");
        if let Some(id) = acknowledge {
            Uuid::parse_str(&id).map_err(|_| "无效分享标识")?;
            if id.len() != 36 {
                return Err("无效分享标识".into());
            }
            let file = dir.join(id);
            if file.is_file() {
                fs::remove_file(file).map_err(|_| "无法确认接收")?;
            }
            return Ok(None);
        }
        if let Ok(entries) = fs::read_dir(dir) {
            for e in entries.flatten() {
                let path = e.path();
                let Some(id) = path.file_name().and_then(|name| name.to_str()) else {
                    continue;
                };
                if id.len() != 36 || Uuid::parse_str(id).is_err() {
                    continue;
                }
                let Ok(meta) = e.metadata() else { continue };
                if !meta.is_file() {
                    continue;
                }
                let Ok(modified) = meta.modified() else {
                    continue;
                };
                let Ok(age) = modified.elapsed() else {
                    continue;
                };
                if age.as_secs() >= 600 || meta.len() > 24_000_000 {
                    let _ = fs::remove_file(path);
                    continue;
                }
                if let Ok(value) = fs::read_to_string(&path) {
                    let mut packet: serde_json::Value =
                        serde_json::from_str(&value).map_err(|_| "分享内容无效")?;
                    packet["id"] = id.into();
                    let created = modified
                        .duration_since(std::time::UNIX_EPOCH)
                        .unwrap_or_default();
                    packet["expiresAt"] = (created.as_millis() as u64 + 600_000).into();
                    return Ok(Some(packet.to_string()));
                }
            }
        }
    } else if matches!(
        kind.as_str(),
        "notification" | "push-register" | "push-token" | "push-click"
    ) {
        #[cfg(target_os = "macos")]
        {
            use std::ffi::{c_char, CStr};
            extern "C" {
                fn ark_take_notification() -> *mut c_char;
                fn ark_push_state(start: bool, take: bool) -> *mut c_char;
                fn ark_free_string(value: *mut c_char);
            }
            unsafe {
                let p = if kind == "notification" {
                    ark_take_notification()
                } else {
                    ark_push_state(kind == "push-register", kind == "push-click")
                };
                if !p.is_null() {
                    let text = CStr::from_ptr(p).to_string_lossy().to_string();
                    ark_free_string(p);
                    return Ok(Some(text));
                }
            }
        }
    }
    Ok(None)
}

#[derive(Clone, Serialize)]
struct Progress {
    completed: usize,
    total: usize,
    bytes: usize,
}

#[derive(Serialize)]
struct PackageInspection {
    state: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    bytes: Option<usize>,
    bundled: bool,
}

#[tauri::command]
async fn inspect_package(
    key: String,
    pkg: Package,
    state: State<'_, Arc<Desktop>>,
) -> Result<PackageInspection, String> {
    authorize(&state, &key)?;
    let state = Arc::clone(state.inner());
    tauri::async_runtime::spawn_blocking(move || {
        let dir = pkg.directory(&state.root, origin())?;
        let shipped = pkg.directory(&state.bundled, origin())?;
        let write = state.writes.for_dir(&dir)?;
        let _guard = write.lock().map_err(|_| "资源缓存不可用")?;
        for (path, bundled) in [(&dir, false), (&shipped, true)] {
            if let Some((_, bytes)) = packages::inspect_files(path, &pkg.digest, bundled) {
                return Ok(PackageInspection {
                    state: "ready",
                    bytes: Some(bytes),
                    bundled,
                });
            }
        }
        Ok(PackageInspection {
            state: if dir.exists() || shipped.exists() {
                "damaged"
            } else {
                "missing"
            },
            bytes: None,
            bundled: false,
        })
    })
    .await
    .map_err(|_| "应用资源校验中断")?
}

#[tauri::command]
async fn prepare_package(
    key: String,
    pkg: Package,
    progress: Channel<Progress>,
    state: State<'_, Arc<Desktop>>,
) -> Result<(), String> {
    authorize(&state, &key)?;
    let state = Arc::clone(state.inner());
    tauri::async_runtime::spawn_blocking(move || {
        let dir = pkg.directory(&state.root, origin())?;
        if packages::ready(&dir, &pkg.digest) || bundled_package(&state, &pkg).is_some() {
            return Ok(());
        }
        let write = state.writes.for_dir(&dir)?;
        let _guard = write.lock().map_err(|_| "资源缓存不可用")?;
        packages::prepare(&state.root, origin(), &pkg, |completed, total, bytes| {
            let _ = progress.send(Progress {
                completed,
                total,
                bytes,
            });
        })
    })
    .await
    .map_err(|_| "应用资源任务中断")?
}

#[tauri::command]
async fn open_package(
    key: String,
    pkg: Package,
    state: State<'_, Arc<Desktop>>,
) -> Result<String, String> {
    authorize(&state, &key)?;
    let state = Arc::clone(state.inner());
    tauri::async_runtime::spawn_blocking(move || {
        let dir = pkg.directory(&state.root, origin())?;
        let (dir, files) = if let Some(files) = packages::verified_files(&dir, &pkg.digest, false) {
            (dir, files)
        } else {
            bundled_package(&state, &pkg).ok_or("本地应用资源缺失或已损坏，请重新打开或修复资源")?
        };
        let mut servers = state.servers.lock().map_err(|_| "本地服务不可用")?;
        if let Some(server) = servers.get(&dir) {
            return Ok(server.url.clone());
        }
        let server = PackageServer::start(dir.clone(), &pkg.digest, &pkg.app_id, files)?;
        let url = server.url.clone();
        servers.insert(dir, server);
        Ok(url)
    })
    .await
    .map_err(|_| "应用资源校验中断")?
}

#[tauri::command]
async fn remove_package(
    key: String,
    pkg: Package,
    state: State<'_, Arc<Desktop>>,
) -> Result<(), String> {
    authorize(&state, &key)?;
    let state = Arc::clone(state.inner());
    tauri::async_runtime::spawn_blocking(move || {
        let dir = pkg.directory(&state.root, origin())?;
        let write = state.writes.for_dir(&dir)?;
        let _guard = write.lock().map_err(|_| "资源缓存不可用")?;
        state
            .servers
            .lock()
            .map_err(|_| "本地服务不可用")?
            .remove(&dir);
        if dir.exists() {
            fs::remove_dir_all(dir).map_err(|_| "移除资源失败")?;
        }
        Ok(())
    })
    .await
    .map_err(|_| "清理资源任务中断")?
}

fn main() {
    #[cfg(target_os = "macos")]
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--ark-finder-worker")) {
        return finder_worker::main();
    }
    #[cfg(target_os = "macos")]
    if std::env::args_os().nth(1).as_deref()
        == Some(std::ffi::OsStr::new("--ark-launcher-plugin-worker"))
    {
        return plugin_worker::main();
    }
    let mut context = tauri::generate_context!();
    let active = system_ui::Active::default();
    context.assets = Box::new(system_ui::UiAssets {
        embedded: context.assets,
        active: active.clone(),
    });
    let builder = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let menu_bar = unsafe {
        extern "C" {
            fn ark_has_quick_center() -> bool;
        }
        ark_has_quick_center()
    };
    #[cfg(target_os = "macos")]
    let builder = builder
        .activate_ignoring_other_apps(!menu_bar)
        .on_web_content_process_terminate(|webview| {
            if webview.label() == "main" {
                // The shell process is still alive. Rebuild the shared UI, leaving
                // the application session journal to validate each saved window.
                if let Err(error) = webview.reload() {
                    eprintln!("Could not reload the terminated workspace: {error}");
                }
            }
        });
    let application = builder
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            #[cfg(target_os = "macos")]
            let _ = app.show();
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(move |app| {
            #[cfg(target_os="macos")] unsafe { extern "C" { fn ark_setup_notification(); fn ark_setup_services(); } ark_setup_notification(); ark_setup_services(); }
            #[cfg(target_os = "macos")]
            {
                static HOST: std::sync::OnceLock<tauri::AppHandle> = std::sync::OnceLock::new();
                extern "C" fn pressure() {
                    if let Some(window) = HOST.get().and_then(|app| app.get_webview_window("main")) {
                        let _ = window.eval("window.dispatchEvent(new Event('ark-memory-pressure'))");
                    }
                }
                extern "C" { fn ark_watch_memory(notify: extern "C" fn()); }
                if HOST.set(app.handle().clone()).is_ok() {
                    unsafe { ark_watch_memory(pressure); }
                }
            }
            let menu = tauri::menu::Menu::default(app.handle())?;
            let inspector = tauri::menu::MenuItem::with_id(app, "developer-tools", "开发者工具", true, Some("CmdOrCtrl+Alt+I"))?;
            let developer = tauri::menu::Submenu::with_items(app, "开发", true, &[&inspector])?;
            menu.append(&developer)?;
            app.set_menu(menu)?;
            let system_dir = app.path().app_local_data_dir()?.join("system");
            app.manage(Updates::new(system_dir, active));
            app.state::<Updates>().boot(app.handle());
            app.manage(LoginBridge::start());
            let key = Uuid::new_v4().to_string();
            let root = app.path().app_local_data_dir()?.join("applications");
            app.manage(Arc::new(Desktop {
                root,
                bundled: app.path().resource_dir()?.join("applications"),
                key: key.clone(),
                servers: Mutex::default(),
                writes: packages::PackageWrites::default(),
            }));
            let initialization = format!(
                "if (window === window.top && location.protocol === 'tauri:' && location.hostname === 'localhost') Object.defineProperties(window,{{__TBOX_DESKTOP_KEY__:{{value:'{key}'}},__TBOX_DESKTOP_PICKER__:{{value:{}}}}});", cfg!(target_os = "macos")
            );
            let shell = tauri::WebviewWindowBuilder::from_config(app, &app.config().app.windows[0])?;
            // On macOS 14+ keep the desktop responsive while occluded. Throttle still
            // allows WebKit to suspend the shell. Child WKWebViews use separate policies.
            #[cfg(target_os = "macos")]
            let shell = shell.visible(!menu_bar).focused(!menu_bar).background_throttling(
                tauri::utils::config::BackgroundThrottlingPolicy::Disabled,
            );
            let _shell = shell
                .devtools(true)
                .initialization_script(initialization)
                .build()?;
            #[cfg(target_os = "macos")]
            unsafe {
                extern "C" { fn ark_set_workspace_window(window: *mut std::ffi::c_void); }
                ark_set_workspace_window(_shell.ns_window()?.cast());
            }
            #[cfg(target_os = "macos")]
            _shell.with_webview(|webview| unsafe {
                extern "C" { fn ark_attach_compositor(view: *mut std::ffi::c_void); }
                ark_attach_compositor(webview.inner().cast());
            })?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            check_system,
            apply_system,
            desktop_transfer,
            system_ready,
            desktop_login_identity,
            desktop_version,
            open_notification_settings,
            apple_login,
            notification_permission,
            pending_reminder_ids,
            post_notification,
            file_picker::pick_files, file_picker::cancel_pick,
            export_file, cancel_file_export, cancel_notification, take_workspace_event,
            bundled_applications,
            inspect_package,
            prepare_package,
            open_package,
            remove_package,
        ])
        .on_menu_event(|app, event| {
            if event.id().as_ref() == "developer-tools" {
                if let Some(window) = app.get_webview_window("main") {
                    if window.is_devtools_open() { window.close_devtools(); } else { window.open_devtools(); }
                }
            }
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if window.state::<Updates>().busy.load(std::sync::atomic::Ordering::Acquire) {
                    api.prevent_close();
                } else if cfg!(target_os = "macos") && window.label() == "main" {
                    api.prevent_close();
                    if let Err(error) = window.hide() {
                        eprintln!("Could not hide the desktop window: {error}");
                    }
                }
            }
        })
        .build(context)
        .expect("run T Ark");
    // Apply before the event loop starts. A regular activation at launch briefly flashes a Dock icon.
    #[cfg(target_os = "macos")]
    let mut application = application;
    #[cfg(target_os = "macos")]
    if menu_bar {
        application.set_activation_policy(tauri::ActivationPolicy::Accessory);
    }
    application.run(|app, event| {
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Reopen { .. } = &event {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }
        if let tauri::RunEvent::ExitRequested { code, api, .. } = event {
            if app.state::<Updates>().prevents_exit(code) {
                api.prevent_exit();
            }
        }
    });
}
