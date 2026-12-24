fn main() {
    println!("cargo:rerun-if-changed=../../branding/nova.ico");
    println!("cargo:rerun-if-changed=../../branding/ids.json");
    // {"extensions":{"nova":{"key":"…","id":"…"},…
    let ids = std::fs::read_to_string("../../branding/ids.json").expect("run: node tools/keys.mjs");
    let id = ids.split("\"id\": \"").nth(1).and_then(|s| s.split('"').next()).expect("extension id");
    assert_eq!(id.len(), 32);
    println!("cargo:rustc-env=NOVA_EXTENSION_ID={id}");
    let window = ids.split("\"window\": {").nth(1).expect("run: node tools/keys.mjs");
    for (field, name) in [("id", "NOVA_WINDOW_ID"), ("key", "NOVA_WINDOW_KEY")] {
        let value = window.split(&format!("\"{field}\": \"")).nth(1).and_then(|s| s.split('"').next()).expect("window key");
        println!("cargo:rustc-env={name}={value}");
    }

    let mut res = winresource::WindowsResource::new();
    res.set_icon("../../branding/nova.ico")
        .set("ProductName", "NOVA Browser")
        .set("FileDescription", "NOVA Browser")
        .set("CompanyName", "NOVA Browser contributors")
        .set("LegalCopyright", "GPL-3.0. Based on Chromium and Helium.");
    if let Err(e) = res.compile() {
        println!("cargo:warning=resources not embedded: {e}");
    }
}
