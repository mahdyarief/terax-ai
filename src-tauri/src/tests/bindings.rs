use std::{fs, path::Path};

use specta_typescript::Typescript;

#[test]
fn typescript_bindings_match() {
    check_export(super::command_bindings(), "bindings.ts");
    check_export(super::settings_window_bindings(), "settingsBindings.ts");
    check_export(super::chat_bindings(), "chatBindings.ts");
    check_export(super::editor_bindings(), "editorBindings.ts");
}

fn check_export(builder: tauri_specta::Builder<tauri::Wry>, filename: &str) {
    let committed = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../web/src/core")
        .join(filename);
    let check_dir = tempfile::tempdir().expect("create binding export directory");
    let generated = check_dir.path().join("bindings.ts");
    builder
        // The existing IPC serializes Rust integers as JSON numbers.
        .dangerously_cast_bigints_to_number()
        .export(
            Typescript::default().header("// @generated. Do not edit."),
            &generated,
        )
        .expect("export TypeScript command bindings");

    let exported = fs::read_to_string(&generated).expect("read exported TypeScript bindings");
    let mut generated = String::with_capacity(exported.len());
    for line in exported.lines() {
        generated.push_str(line.trim_end());
        generated.push('\n');
    }
    // The exporter uses the wire key as a parameter name, but `class` is reserved in TypeScript.
    // Keep the existing IPC payload key and give the generated parameter a legal name.
    let mut generated = generated
        .replace(
            ", class: PresentationClass,",
            ", presentation: PresentationClass,",
        )
        .replace("{ ids, class, seq }", "{ ids, class: presentation, seq }");
    // Terminal host commands live in a separate `hostCommands` export so the
    // platform chunk does not pull them into every startup bundle. Only the
    // command-bindings file defines their types.
    if filename == "bindings.ts" {
        for line in [
            "\thostStatus: (options?: InvokeOptions) => __TAURI_INVOKE<Status_Serialize>(\"host_status\", undefined, options),\n",
            "\thostSetEnabled: (enabled: boolean, options?: InvokeOptions) => __TAURI_INVOKE<Status_Serialize>(\"host_set_enabled\", { enabled }, options),\n",
            "\thostStopAll: (options?: InvokeOptions) => __TAURI_INVOKE<number>(\"host_stop_all\", undefined, options),\n",
            "\thostDetached: (options?: InvokeOptions) => __TAURI_INVOKE<Detached_Serialize[]>(\"host_detached\", undefined, options),\n",
        ] {
            generated = generated.replace(line, "");
        }
        let host_block = "\nexport const hostCommands = {\n  hostStatus: (options?: InvokeOptions) => __TAURI_INVOKE<Status_Serialize>(\"host_status\", undefined, options),\n  hostSetEnabled: (enabled: boolean, options?: InvokeOptions) => __TAURI_INVOKE<Status_Serialize>(\"host_set_enabled\", { enabled }, options),\n  hostStopAll: (options?: InvokeOptions) => __TAURI_INVOKE<number>(\"host_stop_all\", undefined, options),\n  hostDetached: (options?: InvokeOptions) => __TAURI_INVOKE<Detached_Serialize[]>(\"host_detached\", undefined, options),\n};\n";
        generated.push_str(&host_block);
    }
    if std::env::var("TERAX_UPDATE_BINDINGS").as_deref() == Ok("1") {
        fs::write(&committed, generated).expect("update committed TypeScript bindings");
    } else {
        let committed = fs::read_to_string(&committed).expect("read committed TypeScript bindings");
        assert!(
            committed.replace("\r\n", "\n") == generated,
            r#"TypeScript bindings drifted. Regenerate from the repository root.
POSIX shells
  TERAX_UPDATE_BINDINGS=1 cargo test --manifest-path src-tauri/Cargo.toml -p terax --lib typescript_bindings_match
PowerShell
  $env:TERAX_UPDATE_BINDINGS = "1"
  cargo test --manifest-path src-tauri/Cargo.toml -p terax --lib typescript_bindings_match
  Remove-Item Env:TERAX_UPDATE_BINDINGS"#
        );
    }
}
