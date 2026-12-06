fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo:rerun-if-changed=src/notification.m");
        println!("cargo:rerun-if-changed=src/workspace.m");
        cc::Build::new()
            .file("src/notification.m")
            .file("src/workspace.m")
            .flag("-fobjc-arc")
            .flag("-fblocks")
            .compile("ark_notifications");
        println!("cargo:rustc-link-lib=framework=UserNotifications");
        println!("cargo:rustc-link-lib=framework=Foundation");
    }
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "desktop_login_identity",
            "desktop_version",
            "post_notification",
            "export_file",
            "cancel_notification",
            "take_workspace_event",
            "notification_permission",
            "check_system",
            "apply_system",
            "desktop_transfer",
            "system_ready",
            "prepare_package",
            "open_package",
            "remove_package",
        ]),
    ))
    .expect("build desktop shell");
}
