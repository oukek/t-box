#[cfg(target_os = "macos")]
fn build_compositor() {
    use std::{env, path::PathBuf, process::Command};
    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    let arch = match env::var("CARGO_CFG_TARGET_ARCH").unwrap().as_str() {
        "aarch64" => "arm64",
        "x86_64" => "x86_64",
        _ => panic!("Unsupported macOS target"),
    };
    let swift = Command::new("xcrun")
        .args(["--find", "swiftc"])
        .output()
        .unwrap();
    let compiler = PathBuf::from(String::from_utf8(swift.stdout).unwrap().trim());
    let libs = compiler.parent().unwrap().join("../lib/swift/macosx");
    let sources = [
        "src/GlobalKeys.swift",
        "src/QuickMenu.swift",
        "src/QuickCenter.swift",
        "src/windows/WindowChrome.swift",
        "src/windows/QuickPanels.swift",
        "src/windows/AutomaticUpdates.swift",
        "src/windows/WindowMaterial.swift",
        "src/windows/PanelDragArea.swift",
        "src/launcher/LauncherCatalog.swift",
        "src/launcher/ClipboardHistory.swift",
        "src/launcher/CapturePasteboard.swift",
        "src/launcher/ClipboardStore.swift",
        "src/launcher/ClipboardView.swift",
        "src/launcher/CaptureShortcuts.swift",
        "src/launcher/LauncherInputs.swift",
        "src/launcher/PanelLayout.swift",
        "src/launcher/PanelWidgets.swift",
        "src/launcher/ApplicationPanel.swift",
        "src/launcher/MenuPresentation.swift",
        "src/launcher/MenuStatusGroup.swift",
        "src/launcher/LauncherResults.swift",
        "src/launcher/LauncherStyle.swift",
        "src/launcher/LauncherController.swift",
        "src/launcher/LauncherSurface.swift",
        "src/launcher/SearchFieldEditor.swift",
        "src/launcher/plugins/LauncherPlugins.swift",
        "src/launcher/plugins/PluginDevelopment.swift",
        "src/launcher/plugins/PluginDevelopmentView.swift",
        "src/launcher/plugins/PluginLibrary.swift",
        "src/launcher/plugins/PluginManager.swift",
        "src/launcher/plugins/PluginNetwork.swift",
        "src/launcher/plugins/PluginPage.swift",
        "src/launcher/plugins/PluginProtocol.swift",
        "src/launcher/plugins/PluginRunner.swift",
        "src/launcher/plugins/PluginSession.swift",
        "src/launcher/plugins/PluginView.swift",
        "../../native/apple/AppleWebLogin.swift",
        "../../native/apple/RuntimeWebViews.swift",
        "../../native/apple/WindowCompositor.swift",
    ];
    for file in sources {
        println!("cargo:rerun-if-changed={file}");
    }
    // Keep platform-specific features out of the shared Apple runtime.
    let mut modules = Vec::new();
    for module in [
        "capture/Screen",
        "capture/Editor",
        "capture/Interface",
        "capture/Services",
        "capture/Scroll",
        "capture/Recording",
        "macTools/Core",
        "macTools/Finder",
        "macTools/Monitor",
        "macTools/Storage",
        "macTools/Applications",
        "macTools/Privacy",
        "macTools/Permissions",
        "macTools/Interface",
        "island/Core",
        "island/Interface",
        "island/Services",
    ] {
        let dir = format!("src/{module}");
        println!("cargo:rerun-if-changed={dir}");
        for entry in std::fs::read_dir(&dir).expect("read native module") {
            let file = entry.expect("read Swift source").path();
            if file.extension().and_then(|s| s.to_str()) == Some("swift") {
                modules.push(file);
            }
        }
    }
    modules.sort();
    let sdk = Command::new("xcrun")
        .args(["--sdk", "macosx", "--show-sdk-path"])
        .output()
        .unwrap();
    let status = Command::new(compiler)
        .arg("-sdk")
        .arg(String::from_utf8(sdk.stdout).unwrap().trim())
        .args([
            "-parse-as-library",
            "-emit-library",
            "-static",
            "-O",
            "-j4",
            "-target",
        ])
        .arg(format!("{arch}-apple-macos11.0"))
        .args(sources)
        .args(modules)
        .arg("-o")
        .arg(out.join("libark_views.a"))
        .status()
        .expect("compile Apple window compositor");
    assert!(status.success(), "Apple window compositor failed");
    println!("cargo:rustc-link-search=native={}", out.display());
    println!("cargo:rustc-link-search=native={}", libs.display());
    println!("cargo:rustc-link-search=native=/usr/lib/swift");
    println!("cargo:rustc-link-arg=-Wl,-rpath,/usr/lib/swift");
    println!("cargo:rustc-link-lib=static=ark_views");
    println!("cargo:rustc-link-arg=-Wl,-weak_framework,ScreenCaptureKit");
    for framework in [
        "WebKit",
        "FinderSync",
        "SwiftUI",
        "Carbon",
        "ServiceManagement",
        "ImageIO",
        "CoreImage",
        "CoreMedia",
        "CoreVideo",
        "AVFoundation",
        "AVFAudio",
        "AudioToolbox",
        "VideoToolbox",
        "Vision",
        "IOKit",
        "CoreAudio",
        "CoreBluetooth",
        "CoreLocation",
        "MapKit",
        "Speech",
        "Photos",
        "Quartz",
        "CoreGraphics",
        "CoreText",
    ] {
        println!("cargo:rustc-link-lib=framework={framework}");
    }
    println!("cargo:rustc-link-lib=sqlite3");
    println!("cargo:rustc-link-lib=framework=Security");
    println!("cargo:rustc-link-lib=framework=QuartzCore");
    println!("cargo:rustc-link-lib=framework=AuthenticationServices");
}

fn main() {
    #[cfg(target_os = "macos")]
    build_compositor();
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo:rerun-if-changed=src/notification.m");
        println!("cargo:rerun-if-changed=src/workspace.m");
        println!("cargo:rerun-if-changed=src/file_picker.m");
        println!("cargo:rustc-link-arg=-Wl,-weak_framework,UniformTypeIdentifiers");
        cc::Build::new()
            .file("src/file_picker.m")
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
            "pick_files",
            "cancel_pick",
            "export_file",
            "cancel_file_export",
            "cancel_notification",
            "take_workspace_event",
            "notification_permission",
            "open_notification_settings",
            "pending_reminder_ids",
            "check_system",
            "apply_system",
            "desktop_transfer",
            "system_ready",
            "bundled_applications",
            "inspect_package",
            "prepare_package",
            "open_package",
            "remove_package",
        ]),
    ))
    .expect("build desktop shell");
}
