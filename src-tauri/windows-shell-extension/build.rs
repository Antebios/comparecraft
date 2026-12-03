fn main() {
    // DllCanUnloadNow and DllGetClassObject are COM entry points that Windows finds with
    // GetProcAddress. MSVC's linker warns (LNK4104) that they should be PRIVATE, meaning left out
    // of the import library; nothing links against this DLL's import library, so the warning is noise.
    if std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc") {
        println!("cargo:rustc-cdylib-link-arg=/IGNORE:4104");
    }
}
