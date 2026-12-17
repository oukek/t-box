use super::{authorize, Desktop};
use std::sync::Arc;
use tauri::State;
use uuid::Uuid;

#[cfg(target_os = "macos")]
mod native {
    use std::ffi::{c_char, c_void};
    pub type Sender = tokio::sync::oneshot::Sender<Result<Vec<u8>, String>>;
    extern "C" {
        pub fn ark_pick_files(
            window: *mut c_void,
            session: *const c_char,
            filter: *const c_char,
            multiple: bool,
            upload: bool,
            context: *mut c_void,
            reply: extern "C" fn(*mut c_void, *const u8, usize),
        );
        pub fn ark_cancel_pick(session: *const c_char);
    }
    pub extern "C" fn finish(context: *mut c_void, data: *const u8, len: usize) {
        // AppKit invokes this callback once, while the NSData is still alive.
        let sender = unsafe { Box::from_raw(context as *mut Sender) };
        let result = if !data.is_null() {
            Ok(unsafe { std::slice::from_raw_parts(data, len) }.to_vec())
        } else {
            match len {
                0 => Ok(Vec::new()),
                1 => Err("FILE_PICKER_BUSY".into()),
                _ => Err("无法读取文件，请检查文件大小、数量及访问权限".into()),
            }
        };
        let _ = sender.send(result);
    }
}

#[tauri::command]
pub async fn pick_files(
    window: tauri::WebviewWindow,
    key: String,
    session: Uuid,
    accept: String,
    multiple: bool,
    upload: bool,
    state: State<'_, Arc<Desktop>>,
) -> Result<tauri::ipc::Response, String> {
    authorize(&state, &key)?;
    #[cfg(target_os = "macos")]
    {
        use std::ffi::CString;
        if accept.len() > 2000 {
            return Err("文件格式无效".into());
        }
        let filter = CString::new(accept).map_err(|_| "文件格式无效")?;
        let session = CString::new(session.to_string()).unwrap();
        let (send, reply) = tokio::sync::oneshot::channel();
        let send: native::Sender = send;
        window
            .clone()
            .run_on_main_thread(move || {
                let Ok(host) = window.ns_window() else {
                    let _ = send.send(Err("无法打开文件窗口".into()));
                    return;
                };
                unsafe {
                    native::ark_pick_files(
                        host,
                        session.as_ptr(),
                        filter.as_ptr(),
                        multiple,
                        upload,
                        Box::into_raw(Box::new(send)).cast(),
                        native::finish,
                    );
                }
            })
            .map_err(|_| "无法打开文件窗口")?;
        return reply
            .await
            .map_err(|_| "文件窗口已关闭")?
            .map(tauri::ipc::Response::new);
    }
    #[cfg(not(target_os = "macos"))]
    Err("系统不支持".into())
}

#[tauri::command]
pub fn cancel_pick(
    key: String,
    session: Uuid,
    state: State<'_, Arc<Desktop>>,
) -> Result<(), String> {
    authorize(&state, &key)?;
    #[cfg(target_os = "macos")]
    unsafe {
        native::ark_cancel_pick(
            std::ffi::CString::new(session.to_string())
                .unwrap()
                .as_ptr(),
        );
    }
    Ok(())
}
