mod login_bridge;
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
    writes: Mutex<()>,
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

fn bundled_package(state: &Desktop, pkg: &Package) -> Option<PathBuf> {
    let dir = pkg.directory(&state.bundled, origin()).ok()?;
    (fs::read_to_string(dir.with_extension("complete"))
        .ok()
        .as_deref()
        == Some(&pkg.digest)
        && dir.join("index.html").is_file())
    .then_some(dir)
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
    use std::ffi::c_void;
    use tokio::sync::oneshot;

    pub fn channel() -> (*mut c_void, oneshot::Receiver<i32>) {
        let (sender, receiver) = oneshot::channel::<i32>();
        (Box::into_raw(Box::new(sender)).cast(), receiver)
    }

    // Each Objective-C completion consumes precisely one sender.
    pub extern "C" fn finish(context: *mut c_void, result: i32) {
        let sender = unsafe { Box::from_raw(context.cast::<oneshot::Sender<i32>>()) };
        let _ = sender.send(result);
    }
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
    key: String,
    name: String,
    base64: String,
    action: String,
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
        let reply = {
            let (ctx, reply) = notification_reply::channel();
            unsafe {
                ark_export_file(
                    CString::new(name).unwrap().as_ptr(),
                    bytes.as_ptr(),
                    bytes.len(),
                    action == "share",
                    ctx,
                    notification_reply::finish,
                )
            };
            reply
        };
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
                if let Ok(meta) = e.metadata() {
                    if meta
                        .modified()
                        .ok()
                        .and_then(|v| v.elapsed().ok())
                        .is_some_and(|age| age.as_secs() > 600)
                    {
                        let _ = fs::remove_file(path);
                        continue;
                    }
                }
                if let Ok(value) = fs::read_to_string(&path) {
                    let Some(id) = path.file_name().and_then(|name| name.to_str()) else {
                        continue;
                    };
                    if Uuid::parse_str(id).is_err() {
                        continue;
                    }
                    let mut packet: serde_json::Value =
                        serde_json::from_str(&value).map_err(|_| "分享内容无效")?;
                    packet["id"] = id.into();
                    return Ok(Some(packet.to_string()));
                }
            }
        }
    } else if kind == "notification" {
        #[cfg(target_os = "macos")]
        {
            use std::ffi::{c_char, CStr};
            extern "C" {
                fn ark_take_notification() -> *mut c_char;
                fn ark_free_string(value: *mut c_char);
            }
            unsafe {
                let p = ark_take_notification();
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
        let _guard = state.writes.lock().map_err(|_| "资源缓存不可用")?;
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
fn open_package(
    key: String,
    pkg: Package,
    state: State<'_, Arc<Desktop>>,
) -> Result<String, String> {
    authorize(&state, &key)?;
    let dir = pkg.directory(&state.root, origin())?;
    let dir = if packages::ready(&dir, &pkg.digest) {
        dir
    } else {
        bundled_package(&state, &pkg).ok_or("请先在应用市场下载或修复此版本")?
    };
    let mut servers = state.servers.lock().map_err(|_| "本地服务不可用")?;
    if let Some(server) = servers.get(&dir) {
        return Ok(server.url.clone());
    }
    let server = PackageServer::start(dir.clone(), &pkg.digest, &pkg.app_id)?;
    let url = server.url.clone();
    servers.insert(dir, server);
    Ok(url)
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
        let _guard = state.writes.lock().map_err(|_| "资源缓存不可用")?;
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
    let mut context = tauri::generate_context!();
    let active = system_ui::Active::default();
    context.assets = Box::new(system_ui::UiAssets {
        embedded: context.assets,
        active: active.clone(),
    });
    tauri::Builder::default()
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
                writes: Mutex::default(),
            }));
            let initialization = format!(
                "if (window === window.top && location.protocol === 'tauri:' && location.hostname === 'localhost') Object.defineProperty(window,'__TBOX_DESKTOP_KEY__',{{value:'{key}'}});"
            );
            tauri::WebviewWindowBuilder::from_config(app, &app.config().app.windows[0])?
                .devtools(true)
                .initialization_script(initialization)
                .build()?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            check_system,
            apply_system,
            desktop_transfer,
            system_ready,
            desktop_login_identity,
            desktop_version,
            notification_permission,
            post_notification,
            export_file, cancel_notification, take_workspace_event,
            bundled_applications,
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
                }
            }
        })
        .build(context)
        .expect("run T Ark")
        .run(|app, event| {
            if let tauri::RunEvent::ExitRequested { code, api, .. } = event {
                if app.state::<Updates>().prevents_exit(code)
                {
                    api.prevent_exit();
                }
            }
        });
}
