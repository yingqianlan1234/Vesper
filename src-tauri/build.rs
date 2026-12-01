fn main() {
    #[cfg(target_os = "macos")]
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo:rerun-if-changed=src/desktop_lyric_panel.m");
        cc::Build::new()
            .file("src/desktop_lyric_panel.m")
            .flag("-fobjc-arc")
            .compile("vesper_lyric_panel");
        println!("cargo:rustc-link-lib=framework=AppKit");
    }
    tauri_build::build()
}
