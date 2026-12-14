fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        println!("cargo:rerun-if-changed=icon.ico");
        winresource::WindowsResource::new()
            .set_icon("icon.ico")
            .set("ProductName", "Prestigious Admin")
            .set("FileDescription", "Prestigious native SSH administration")
            .compile()
            .expect("Could not embed the Windows app icon");
    }
}
