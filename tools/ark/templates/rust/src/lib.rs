use ark_launcher::prelude::*;

fn count(ctx: &Context, bytes: bool) -> Panel {
    let (label, value, next) = if bytes {
        ("UTF-8 字节数", ctx.query.len(), "统计字符")
    } else {
        ("Unicode 字符数", ctx.query.chars().count(), "统计字节")
    };
    Panel::new(column([
        result(label, value, Some("copy")),
        button(next, "toggle"),
    ]))
    .action(Action::copy("copy", "复制结果", value))
    .action(Action::callback("toggle", next))
    .primary("copy")
    .alternate("toggle")
    .state("mode", if bytes { "bytes" } else { "chars" })
    .log(Level::Debug, label)
}

fn search(ctx: &Context) -> Panel {
    count(ctx, false)
}

fn on_action(id: &str, ctx: &Context) -> Panel {
    let use_bytes = id == "toggle" && ctx.state.get("mode").map(String::as_str) != Some("bytes");
    count(ctx, use_bytes)
}

export_plugin!(search, on_action);

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn toggle_changes_units_without_changing_the_input() {
        let mut ctx = Context {
            query: "Hi方舟".into(),
            ..Context::default()
        };
        let initial = search(&ctx);
        assert_eq!(initial.action_value("copy"), Some("4"));
        ctx.action = "toggle".into();
        ctx.state = initial.state;
        let bytes = on_action(&ctx.action, &ctx);
        assert_eq!(bytes.action_value("copy"), Some("8"));
        ctx.state = bytes.state;
        assert_eq!(on_action(&ctx.action, &ctx).action_value("copy"), Some("4"));
    }
}
