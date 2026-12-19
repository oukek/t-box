//! Compile for wasm32-unknown-unknown. The SDK supplies the host ABI.
use ark_launcher::prelude::*;

fn search(ctx: &Context) -> Panel {
    let count = ctx.query.chars().count();
    Panel::new(result("Unicode 字符数", count, Some("copy")))
        .action(Action::copy("copy", "复制字数", count))
        .primary("copy")
}

export_plugin!(search);
