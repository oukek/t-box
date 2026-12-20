# 方舟快速启动 Rust SDK

适用于 macOS 方舟的本地插件。脚手架已将此 crate 放在插件目录 `sdk/ark-launcher`。编译器仅在开发机使用，插件运行时无需安装 Rust。

## 写一个面板

在生成项目的 `src/lib.rs` 中实现处理函数。宏负责导出 Wasm 接口、读取输入和返回面板。

```rust
use ark_launcher::prelude::*;

fn search(ctx: &Context) -> Panel {
    let count = ctx.query.chars().count();
    Panel::new(result("Unicode 字符数", count, Some("copy")))
        .action(Action::copy("copy", "复制结果", count))
        .primary("copy")
        .log(Level::Debug, "计数完成")
}

export_plugin!(search);
```

这个示例需要在 `plugin.json` 的 `permissions` 里声明 `clipboard.write`。插件仅在用户点击或按回车且已授权时复制。每次调用都使用新的 Wasm 实例，跨回调数据通过 `state` 和 `storage` 传递。

## 接收回调

需要单独处理操作时，写 `fn on_action(id: &str, ctx: &Context) -> Panel` 并改用 `export_plugin!(search, on_action);`。只传 `search` 时，回调也会进入该函数。检查 `ctx.action` 区分调用，初次搜索为空字符串。

- `ctx.query` 为触发词后面的输入。通过 `ctx.field("title")` 读取用户提交的字段，返回 `Option<&str>`。文件或网络回调的正文从 `ctx.data.as_deref()` 获取。
- 通过 `.state("mode", "bytes")` 设置临时状态。下一次回调读取 `ctx.state.get("mode")`。新的面板会覆盖上次状态。
- 用 `ctx.has("storage.local")` 查询已授权限。仅在 `ctx.can_store()` 时返回 `.storage(values)`。保存会替换整个字典，需要保留原有配置时先做 `let mut values = ctx.storage.clone();`。偏好限 16 KiB。
- `.log(Level::Info, "已更新")` 支持 `Debug`、`Info`、`Warn`、`Error`。每次最多 32 条，每条按 UTF-8 安全截断到 2048 字节。总输出超过 128 KiB 时优先丢弃日志。避免输出凭据、真实用户输入或文件正文。

## 布局和动作

| 用途 | 接口 |
| --- | --- |
| 布局 | `column([a, b])`、`row([a, b])`、`card([a])`、`list(items)`、`split(left, right)` |
| 文本 | `text(value)`、`styled(label, Style::Title)`，还可用 `Body`、`Caption`、`Accent` |
| 结果和明细 | `result(label, value, Some("copy"))`、`item(label, value, None)`，传 `None` 仅展示 |
| 表单 | `field("title", "标题", value)`、`button("更新", "update")` |
| 网格 | `grid(2, [text("周五"), styled_button("1", "day", ButtonStyle::Accent, Some("元旦"), true)])`。1–8 列，1–56 个文字或按钮 |
| 时钟 | `clock("上海", "Asia/Shanghai", ClockStyle::Title)`。可换为 `ClockStyle::Body`，最多 8 个 |
| 勾选 | `checked_item("复核", "今天", Some("toggle"), false)`，由回调更新状态 |
| HTML | `html("")` 读取清单指定的模板，或用 `html(source)`。只可作根节点，页面脚本不可用 |
| 动作 | `Action::callback`、`Action::close`、`Action::file` 接收 ID 和标题。另有 `copy`、`fill`、`get`、`open`，第三个参数分别是复制内容、回填内容、HTTPS 地址、方舟应用 ID |

每个动作都要用 `.action(...)` 注册，ID 必须唯一。`.primary(id)` 和 `.alternate(id)` 分别指定回车与 Shift+回车。每个面板限 100 个节点、9 层、12 个字段、64 个动作，单行最多 8 个子节点。底部含主次操作最多 16 项，HTML 总共 16 项。在 `plugin.json` 中设 `"previewOnSelect": true` 后，选中插件时以空参数预览。

## 开发验证

首次配置开发环境运行 `rustup target add wasm32-unknown-unknown`。在生成项目中可直接执行以下命令。

```sh
cargo test --locked
cargo build --target wasm32-unknown-unknown --release --locked
```

测试代码可用 `Context { query: "Hi方舟".into(), ..Context::default() }` 构造输入。用 `panel.action_value("copy")` 检查返回值，用 `ctx.state = panel.state;` 模拟回调。模板在字符和 UTF-8 字节两种统计方式间切换，输入 `Hi方舟` 会得到 4 和 8。

原生单测可用 Rust 调试器打断点。再通过方舟执行器验证实际 Wasm 结果和权限交互。只编译可信源码，Cargo 的构建脚本和过程宏在开发机运行。交付给宿主的是无导入的 Wasm 模块，不支持 WASI、动态库和本机进程。
