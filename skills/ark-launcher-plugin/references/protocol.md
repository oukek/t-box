# 接口与权限

## 工程

- `plugin.json` 包含 `id`、`name`、`version`（三段数字）、`keyword`、`runtime` 和 `entry`。`aliases` 和主触发词合计不超过 8 个，忽略英文大小写，每个至多 24 字且无空白。`frontmost` 可限定触发时的前台应用 bundle ID。清单文件都放在项目根目录，入口与 `ui` 文件必须同级，不使用链接。
- `previewOnSelect` 可选布尔值。开启后选中即在右栏预览，用户可在管理插件中覆盖。预览参数为空，仅输入「触发词 + 空格 + 内容」才会传入正文。勿占用剪贴板、剪切板、粘贴板、复制、复制历史、剪贴板历史、剪切板历史、clipboard、copy、pasteboard 等保留词。不能读取系统剪贴板或历史。
- JavaScript / TypeScript 读 `sdk/ark.d.ts`。写单文件 `main.js` 或 `main.ts`，导出 `search(query, context)`，可导出 `onAction(id, context)`。使用全局 `ark`。运行在 QuickJS，不支持 import、Node、DOM、fetch 或外部模块。TypeScript 可声明 `context: Ark.Context` 和 `: Ark.Panel`。
- Python 读 `sdk/ark.pyi`。在 `main.py` 顶层仅可 `from sdk import ark`，用 `search(query, context)` 和可选 `on_action(id, context)`。如 `context["fields"].get("text", query)`。单文件 Python 子集经 PScript 编译，使用 JS 语义，不能导入标准库或第三方模块。以上两类使用 `javascript` 和 `main.js`。
- Rust 读 `sdk/ark-launcher/README.md`。在 `src/lib.rs` 引入 `use ark_launcher::prelude::*;`，写 `fn search(ctx: &Context) -> Panel` 和可选 `fn on_action(id: &str, ctx: &Context) -> Panel`，调用 `export_plugin!(search);` 或 `export_plugin!(search, on_action);`。模板使用 `wasm` 和 `main.wasm`，无 imports 或 WASI。修改逻辑要同步更新 Rust 模板自带的测试并跑 `cargo test --locked`。不手写指针和 ABI。

## 面板

首次 `context.action` 为空。没有单独回调函数时，后续操作也会调用搜索函数。每次执行环境全新。`query` 限 4096 字、16 KiB。`state` 为上次返回的临时字符串字典，`fields` 为用户提交的字符串字段。重新返回字段时传回编辑值。仅在用户操作后且 `permissions` 包含 `storage.local` 时可返回 `storage`，它会替换本插件当前账号的完整偏好，限 16 KiB。状态同样整份替换。

返回 `{view, actions?, primary?, alternate?, state?, storage?}`。布局用 `ark.column`、`row`、`card`、`list`、`split(left,right)`。文字用 `ark.text(text, style)`，样式可为 `title`、`caption`、`accent` 或 `body`。`ark.field(id,label,value)`、`ark.button(title,actionId)`、`ark.item(label,value,actionId?,checked?)` 和 `ark.result(label,value,actionId?)` 负责交互。面板最多 100 个节点、9 层、12 个字段、横排 8 项、64 个动作。底部含主次操作最多 16 项，HTML 总共 16 项。普通文本或字段值限 8 KiB。输入超长要截断用于显示的值或给出提示。

`ark.grid(columns,...cells)` 支持 1–8 列、1–56 个文字或按钮。网格按钮支持 `ark.button("1","day","accent","元旦",true)`，样式为 `quiet`、`accent`、`primary`、`key`，第二行最多 24 个 UTF-16 单元，最后一项控制圆点。`ark.clock("上海","Asia/Shanghai","title")` 使用 IANA 时区和 `title` 或 `body` 样式，最多 8 个，宿主自动刷新。勾选项用 `ark.item("复核","今天","toggle",false)`，注册 `callback` 动作并返回新状态。Rust 对应 `grid`、`styled_button`、`clock`、`checked_item`。预览要测空参数、显式参数以及操作前后的面板。

JS、TS、Python 使用 `ark.utf8Length(value)` 检查 UTF-8 字节数，Rust 字符串用 `.len()`。超出 8 KiB 的结果可用摘要展示，复制动作仍可保留完整结果。单次返回总量不能超过 128 KiB。

自定义网页可在清单写 `"ui":"index.html"` 并返回 `ark.html('')`，仅作根节点。用内联 CSS、`{{query}}` 和 `{{状态键}}` 输出转义文本，`data-ark-action="动作ID"` 绑定点击，带 `name` 的文本框参与提交。页面无脚本、外部资源或导航。参考 `examples/macos-launcher/web-card`。`ark preview --json` 中的 `result.renderedHTML` 是替换占位符后的文本，可用场景 `expect.renderedHTML` 验证。

## 动作

每项都有唯一 `id`、`title`、`type`。`primary` 和 `alternate` 均引用当前动作 ID，对应回车和 Shift+回车。默认回车执行第一项。按钮必须指向声明过的动作。

| type | value 或回调 | permissions |
| --- | --- | --- |
| callback | 提交当前字段，重新渲染 | 无 |
| fill / close | 回填触发词后的参数 / 关闭 | 无 |
| copy | 复制非空字符串 | clipboard.write |
| open | 打开可用的方舟应用 ID | application.open |
| file | 用户选择的文本经 context.data 返回 | file.read |
| get | 指定 HTTPS URL，用户逐次确认，正文经 context.data 返回 | network.get |

网络和文件限 32 KiB UTF-8 文本。网络需清单 `domains` 精确列出小写域名，仅默认 HTTPS 端口，无重定向。点击前后处理好权限缺失或用户取消。只有宿主可以执行系统操作。

### 灵动岛

JS、Python 和 Rust 的 plugin.json 可选顶层字段 `"island":{"label":"文本工具","accepts":["text"],"mini":{"text":"Aa","effect":"spark"}}`。label 限 20 个 UTF-16 单元。accepts 可省略，可用 text、url、formula、json、color、timestamp，不可重复。mini 可省略，text 最长 4 个 UTF-16 单元，progress 为可选整数 0–100，effect 可选 spark 或 pulse。使用已有 search 和 onAction 契约。安装并启用后，用户在灵动岛模块库添加卡片。紧凑卡片优先使用声明式 UI，HTML 只在详情显示。未选择接收方时插件不能读取拖放或剪贴板内容，用户明确投递的文本作为 query。不要在首次渲染时写入、发送或执行外部操作。插件停用、权限变化、收起面板和切换账号后旧回调失效。
