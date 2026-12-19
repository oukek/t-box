use crate::{Callback, Context, Search};
use std::cell::RefCell;

// One Wasm instance per request. Keep the buffer alive across the host's
// alloc/write/run/read cycle without trusting a guest-supplied raw pointer.
thread_local! {
    static PACKET: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

pub fn alloc(len: u32) -> u32 {
    assert!(len > 0 && len <= 128 * 1024, "invalid input size");
    PACKET.with(|cell| {
        let mut packet = cell.borrow_mut();
        *packet = vec![0; len as usize];
        packet.as_mut_ptr() as u32
    })
}

pub fn run(ptr: u32, len: u32, search: Search, callback: Option<Callback>) -> u64 {
    PACKET.with(|cell| {
        let mut packet = cell.borrow_mut();
        assert!(
            ptr == packet.as_ptr() as u32 && len as usize == packet.len(),
            "invalid input buffer"
        );
        let context: Context = serde_json::from_slice(&packet).expect("invalid launcher input");
        let panel = match (context.action.as_str(), callback) {
            ("", _) | (_, None) => search(&context),
            (id, Some(handler)) => handler(id, &context),
        };
        *packet = panel.encode();
        ((packet.as_ptr() as u64) << 32) | packet.len() as u64
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::prelude::*;
    use serde_json::{json, Value};

    fn search(ctx: &Context) -> Panel {
        Panel::new(result("结果", &ctx.query, None))
    }

    fn on_action(id: &str, ctx: &Context) -> Panel {
        assert!(ctx.can_store());
        let value = ctx.field("title").unwrap();
        let mut storage = ctx.storage.clone();
        storage.insert("last".into(), value.into());
        Panel::new(column([
            field("title", "标题", value),
            split(
                card([styled(id, Style::Title)]),
                list([item("输入", value, None)]),
            ),
            row([button("保存", id)]),
        ]))
        .state("page", "2")
        .storage(storage)
        .action(Action::callback(id, "保存"))
        .action(Action::copy("copy", "复制", value))
        .primary("copy")
        .alternate(id)
        .log(Level::Info, "saved")
    }

    // Exercise the same single-buffer ABI as the runtime, without unsafe access.
    fn dispatch(input: Value, callback: Option<Callback>) -> Value {
        let bytes = serde_json::to_vec(&input).unwrap();
        let len = bytes.len() as u32;
        let ptr = alloc(len);
        PACKET.with(|cell| cell.borrow_mut().copy_from_slice(&bytes));
        let packed = run(ptr, len, search, callback);
        PACKET.with(|cell| {
            let buf = cell.borrow();
            assert_eq!(packed as u32, buf.len() as u32);
            assert_eq!((packed >> 32) as u32, buf.as_ptr() as u32);
            serde_json::from_slice(&buf).unwrap()
        })
    }

    #[test]
    fn omitted_input_properties_and_absent_callback_fall_back_to_search() {
        for input in [
            json!({"query": "🌐"}),
            json!({"action":"again","query":"🌐"}),
        ] {
            assert_eq!(
                dispatch(input, None),
                json!({"view":{"kind":"result","text":"结果","value":"🌐"}})
            );
        }
        assert_eq!(
            dispatch(json!({"query": "x"}), Some(on_action))["view"]["value"],
            "x"
        );
    }

    #[test]
    fn callback_replaces_view_and_preserves_preferences() {
        let reply = dispatch(
            json!({
                "action":"save", "permissions":["storage.local"],
                "storage":{"mode":"grid"}, "fields":{"title":"方舟"}
            }),
            Some(on_action),
        );
        assert_eq!(reply["storage"], json!({"mode":"grid","last":"方舟"}));
        assert_eq!(reply["state"], json!({"page":"2"}));
        assert_eq!(
            reply["actions"][1],
            json!({"id":"copy","title":"复制","type":"copy","value":"方舟"})
        );
        assert_eq!(reply["view"]["children"][1]["kind"], "split");
        assert_eq!(
            reply["view"]["children"][2]["children"][0]["action"],
            "save"
        );
        assert_eq!(reply["primary"], "copy");
        assert_eq!(reply["alternate"], "save");
        assert_eq!(reply["logs"], json!([{"level":"info","message":"saved"}]));
        assert!(dispatch(json!({}), None).get("state").is_none());
    }

    #[test]
    fn storage_requires_user_action_and_grant() {
        let mut ctx = Context::default();
        assert!(!ctx.can_store());
        ctx.permissions.push("storage.local".into());
        assert!(!ctx.can_store());
        ctx.action = "save".into();
        assert!(ctx.can_store());
        ctx.permissions.clear();
        assert!(!ctx.can_store());
    }

    #[test]
    fn logs_preserve_utf8_and_cannot_crowd_out_the_view() {
        let mut panel = Panel::new(text("Hi"));
        for _ in 0..40 {
            panel = panel.log(Level::Warn, "舟".repeat(900));
        }
        let output: Value = serde_json::from_slice(&panel.encode()).unwrap();
        assert_eq!(output["logs"].as_array().unwrap().len(), 32);
        assert_eq!(output["logs"][0]["message"], "舟".repeat(682));
        let mut panel = Panel::new(html("a".repeat(90 * 1024)));
        for _ in 0..32 {
            panel = panel.log(Level::Debug, "x".repeat(2048));
        }
        let output: Value = serde_json::from_slice(&panel.encode()).unwrap();
        assert!(output.get("logs").is_none());
        assert_eq!(output["view"]["text"].as_str().unwrap().len(), 90 * 1024);
    }
}
