# 方舟 Mac 快速启动插件

## 先试一个

1. 在 Mac 版「设置 → 菜单栏与快捷键 → 通用」点「管理插件」，也可以从 macOS 应用菜单打开「快速启动插件…」。
2. 点「添加示例」，看清所需权限。只试排版可以不勾选，想复制结果就勾选写入剪贴板，然后点「安装」。
3. 按 **⌃空格**，输入 `转换 Hello Ark`。左右两张卡片分别显示原文和处理结果。点「整理空格」切换处理方式，回车复制结果。按 Esc 返回搜索。
4. 在管理窗口点「导出源码」，选择保存位置。编辑生成的 `main.js`，用「导入或更新…」选择包含 `plugin.json` 的目录，再确认替换。正式安装保存的是当次副本，需重新导入才会更新。开发中可使用下面的热更新。

同一插件 ID 再次导入时会提示替换并重新确认权限。安装、授权、偏好与快捷键按方舟账号保存在本机。禁用可暂时停用入口，卸载会一并移除此插件在当前账号下保存的偏好。导出包含安装时的清单、入口和可选 HTML 文件，不含偏好与授权。TypeScript、Python 和 Rust 导出的是编译产物，源工程请另行保留。

## 开发工具快速上手

本机插件仅在 macOS 12 及以上的方舟客户端中可用。要接入应用自己的数据和跨端搜索，请使用[应用自定义搜索面板](application-sdk.md#自定义搜索面板)。希望让 AI 直接开发插件，可使用仓库里的 [ark-launcher-plugin Skill](../skills/ark-launcher-plugin/SKILL.md)。

从已装好依赖的方舟仓库根目录开始。开发工具采用 Node.js 24.15 或更高版本。首次缺少调试执行器时先执行 `pnpm desktop:build`。已有匹配版本可将 `ARK_LAUNCHER_WORKER` 设为其 `.app/Contents/MacOS/tbox-desktop` 的绝对路径。`doctor` 会实际启动一次执行器，Python 与 Rust 按需安装。

```sh
export PATH="$PWD/tools/ark/bin:$PATH"
ark doctor
ark create "$HOME/ArkPlugins/text-demo" --lang ts --name "文本示例" --keyword "示例"
cd "$HOME/ArkPlugins/text-demo"
ark test
ark dev --query Hello
```

打开刚构建的 Mac 开发版，进入「设置 → 菜单栏与快捷键 → 通用 → 管理插件 → 开发模式…」，选择终端输出的 `target/plugin` 目录，核对并选择本次需要的权限，点「开始开发」。点「试运行」或按 **⌃空格** 输入 `示例 Hello`。编辑 `main.ts`，保存后面板会保留当前查询自动刷新。可回到开发卡片查看「调试控制台」。

### 三套语言 SDK

| 创建参数 | 源码与开发支持 | 运行产物 |
| --- | --- | --- |
| `--lang ts`（默认）或 `--lang js` | [JS / TS SDK](../tools/ark/sdk/javascript/README.md)，`sdk/ark.d.ts`、全局 `ark`、严格类型检查、编辑器补全 | `main.js`，QuickJS |
| `--lang python` | [Python SDK](../tools/ark/sdk/python/README.md)，`sdk/ark.pyi`、`from sdk import ark`、PScript 转译 | `main.js`，QuickJS |
| `--lang rust` | [Rust SDK](../tools/ark/sdk/rust/README.md)，本地 crate、类型化面板、宏、序列化与内存管理 | `main.wasm`，无导入 Wasm |

每个脚手架都自带清单、源文件、SDK 和 `ark-tests.json`。这些 SDK 是随项目复制的源码或声明，升级方舟不会改写已有工程。JS / TS 与 Python 使用单文件源码，不能载入外部模块。安装后用户无需安装开发语言环境。旧的手写 JS、Python 和 Wasm 插件仍可按原协议运行。

### 预览和交互测试

未指定目录时在当前工程执行。也可在仓库根目录用 `pnpm ark test /路径/工程` 等命令。命令行输入只传触发词之后的内容。

```sh
ark preview --query Hello --json
ark preview --query Hello --action upper --fields '{"text":"Ark"}'
ark preview --query Hello --action copy --grant clipboard.write
ark test --json
ark dev --once --query Hello
```

`preview`、`test` 和带查询的 `dev` 使用真实 macOS 执行器，系统操作均为模拟。`--grant` 用逗号分隔权限，只接受清单中的子集，默认无授权。`--storage` 可提供 JSON 字符串字典作为模拟偏好。`--data` 仅供 `file` 和 `get` 回调使用，传入模拟正文，不能用路径代替内容。命令行不读取真实偏好、不联网获取正文、不写剪贴板、不打开应用。`--json` 适合自动化，`preview` 返回 `result` 和每次调用的 `traces`，持续开发时每条事件一行。

`ark-tests.json` 的每个场景都从独立搜索开始，`steps` 顺序执行当前面板中的动作。`expect` 按点路径比较，`expectError` 验证失败原因。任一断言失败时进程返回非零退出码。例如默认的 JS / TS / Python 模板可以运行以下测试。

```json
[
  {
    "name": "编辑后转大写再复制",
    "query": "Hello",
    "permissions": ["clipboard.write"],
    "expect": { "actions.0.value": "Hello" },
    "steps": [
      { "action": "upper", "fields": { "text": "Ark" }, "expect": { "actions.0.value": "ARK" } },
      { "action": "copy", "expect": { "effect.type": "copy", "effect.value": "ARK" } }
    ]
  },
  {
    "name": "未授权",
    "query": "Hello",
    "steps": [{ "action": "copy", "expectError": "permission" }]
  }
]
```

### 热更新与调试

- `ark dev` 监听源码、清单、SDK 和 HTML。构建中不会加载半成品。失败时保留上次成功产物，原生开发面板暂停，修复后重跑查询，不重放回调。修改名称、ID、入口、运行时、关键词、前台限制、域名或权限后，重新选择开发目录确认。
- 开发会话暂时代替同 ID 正式版。开发权限和偏好仅在内存中，停止开发或换账号后清空，已安装版本与偏好保留。终端 Ctrl+C 停止编译监听，客户端点「停止开发」结束开发会话。
- 客户端控制台只保留最近一次执行的输入、输出、耗时、日志和异常。文件正文、网络响应和偏好在输入预览中遮盖，输出、查询、字段和日志仍可能包含敏感内容。命令行模拟数据也会出现在调试输出中，避免使用真实凭据。
- JS / TS 可以调用 `ark.log` 或 `console.log/warn/error`，Python 用 `ark.log`，Rust 使用 `.log(Level::Info, "完成")`。每次最多 32 条，每条最多 2048 字节。正常安装运行不返回调试日志。从源码执行 `ark preview` 时会将 TypeScript 运行异常映射回 `main.ts`。原生控制台和 Python 运行异常显示编译后的 JS 位置。Rust 可用 `cargo test --locked` 单测和本机调试器定位，再跑 Wasm 验证。
- 「试运行」会在真实搜索浮层中显示布局和按钮，授权后的点击可触发真实系统操作。自动化验证优先使用命令行的模拟权限与数据。

### 打包、升级和回退

```sh
ark build
ark version
ark pack
# 下次交付时才递增版本
ark version patch
ark test
ark pack
```

正式安装选择「管理插件 → 导入或更新…」并选中 `target/plugin`。分发时发送 `target/packages/<id>-<version>.zip`。解压后选中**直接包含 `plugin.json` 的那一层**，一般是 `<id>-<version>/`。预览编译成品可用 `ark preview --built <这一层目录> --query Hello`，不编译或执行附带的工程脚本。

ZIP 只包含清单、运行入口和可选 HTML。开发标记、测试、源映射、授权、偏好与调试记录不打包。同版本内容改变会拒绝覆盖，开发包可用 `--force` 明确覆盖。`version` 支持 `major`、`minor`、`patch` 和明确的更高版本号，改变的是 `plugin.json` 中的插件版本。保留旧包，重新导入同一 ID 时会区分升级、同版替换和降级，并重新确认权限。回退代码不会回退偏好，变更存储格式时需兼容旧值。

### 让 AI 开发

使用完整源码时，可将仓库中的 `skills/ark-launcher-plugin` 链接到本机的 Codex 技能目录。已存在同名 Skill 时先检查其来源，避免覆盖。

给其他开发者或 AI 使用时，执行 `pnpm ark:skill`，将 `output/ark-sdk/ark-launcher-plugin.zip` 解压到技能目录。这个[独立开发包](../skills/ark-launcher-plugin/references/setup.md)包含三套 SDK、脚手架、TypeScript 编译器、命令行和示例。创建、构建和打包不需要方舟源码。运行插件还需通过 `ARK_LAUNCHER_WORKER` 指定支持调试的 Mac 客户端。开发包不包含客户端、账号配置、插件偏好或凭证。

在新会话中可使用下面的指令。

> 用 $ark-launcher-plugin 做一个关键词为「整行」的文本工具，去掉空白行，提供切换去重和复制结果两个操作。用 TypeScript，验证空输入、重复行和未授权的情况，交付可导入的 ZIP。

## 四个可运行的例子

| 示例目录 | 操作 | 试用输入 |
| --- | --- | --- |
| [文字工具](../examples/macos-launcher/text-kit) | 直接导入。演示表单、文件选择、处理按钮和保存偏好 | `文字 Hello Ark` |
| [名片排版](../examples/macos-launcher/web-card) | 直接导入。演示自定义 HTML、CSS、状态与按钮 | `名片 小方` |
| [Python 标签整理](../examples/macos-launcher/python-tags) | 按下文编译后导入 `target/plugin`，点「每行一个」切换排版 | `标签 方舟 日历，方舟` |
| [Rust 字符统计](../examples/macos-launcher/rust-count) | 先按本文末尾的步骤编译，导入生成的 `target/plugin` | `字数 abc方舟` |

在插件管理页点「试运行」可打开带有触发词的搜索框。运行后回到管理页可查看最近一次耗时或错误。需要独立唤起时，在「全局快捷键」找到「插件 · 插件名」录入组合键。

## 写一个 JavaScript 插件

新建文件夹 `greeting`，在同一层新建以下两个 UTF-8 文件。无需安装 Node.js。

**plugin.json**

```json
{
  "id": "local.greeting",
  "name": "打招呼",
  "version": "1.0.0",
  "keyword": "问好",
  "aliases": ["hi"],
  "runtime": "javascript",
  "entry": "main.js",
  "permissions": ["clipboard.write"]
}
```

**main.js**

```js
export function search(query, context) {
  const name = query.trim() || '方舟'
  const greeting = context.action === 'evening' ? '晚上好' : '你好'
  const text = greeting + '，' + name
  return {
    view: ark.column(
      ark.card(ark.text('预览', 'caption'), ark.text(text, 'title')),
      ark.row(ark.button('换成晚安问候', 'evening')),
    ),
    actions: [
      { id: 'copy', title: '复制问候', type: 'copy', value: text },
      { id: 'evening', title: '换成晚安问候', type: 'callback' },
    ],
  }
}
```

导入目录后输入 `hi 小方`。搜索框只把触发词和第一个空格之后的内容交给插件。未命中触发词时，插件不会收到普通搜索的文本。

## 清单与触发条件

- `id` 由小写英文字母开头，可包含小写英文字母、数字、点和连字符，共 2–64 个字符。`name` 最长 48 个字符，`description` 可选，最长 300 个字符。`version` 使用三段数字，如 `1.0.0`。
- `keyword` 是主触发词，`aliases` 是别名数组。合计最多 8 个，每个 1–24 个字符，不能包含空白。英文忽略大小写。避免与其他插件或方舟应用入口重名。
- `previewOnSelect` 可选，布尔值，默认关闭。设为 `true` 后，输入名称或关键词并选中插件，右栏即展示面板。用户可在管理插件中修改「选中即预览」，覆盖项按账号和插件保留，更新包不会重置。选中预览只收到空字符串。要传参，使用「触发词 + 空格 + 内容」。
- 「剪贴板」「剪切板」「粘贴板」「复制」「复制历史」「剪贴板历史」「剪切板历史」及 `clipboard`、`copy`、`pasteboard` 由宿主保留。插件不能读取、筛选或订阅系统剪贴板历史。`clipboard.write` 只允许用户确认后写入。
- 可选 `frontmost` 按唤起搜索框时的前台应用限制可用范围，例如 `"frontmost": ["com.apple.TextEdit"]`。最多 12 个 bundle ID。省略或传空数组表示不限制。方舟只做条件匹配，不把前台应用内容交给插件。
- `runtime` 为 `javascript` 或 `wasm`。`entry` 指向单个 `.js` 或 `.wasm` 文件。`ui` 可选，指向一个 `.html` 文件。文件放在清单同级，使用英文字母、数字、下划线、点和连字符命名。禁止路径、符号链接和外部依赖。
- `permissions` 仅声明需要的权限。申请 `network.get` 时还须填写 `domains`，例如 `["api.example.com"]`，最多 8 个小写域名，不接受通配符。

## 输入与返回值

JavaScript 模块导出 `search(query, context)`，可另外导出 `onAction(id, context)` 处理按钮回调。没有 `onAction` 时，回调仍调用 `search`。每次调用都会创建新执行环境，不能依赖全局变量保存上次的值。

| context 属性 | 内容 |
| --- | --- |
| `query` | 本次插件输入，最多 4096 个字符、16 KiB |
| `action` | 首次为空字符串，回调时为动作 ID |
| `fields` | 本次提交的字段值，键和值都是字符串 |
| `state` | 上次返回的临时字符串字典，搜索词变化或关闭后清空 |
| `storage` | 当前账号已授权的本地偏好，未授权时为空对象 |
| `data` | 选中文件或同意网络请求后的 UTF-8 文本，其他时候可缺省 |
| `permissions` | 当前已授予的权限名数组 |

返回一个对象，必须有 `view`，可选 `actions`、`primary`、`alternate`、`state` 和 `storage`。状态和偏好均为字符串到字符串的映射。每次返回的 `state` 替换临时状态。只在用户操作后的回调中返回 `storage`，保存时整份替换，最大 16 KiB。保留其他偏好可返回 `storage: { ...context.storage, mode: 'upper' }`。

### 自定义布局

用 `ark.column(...children)`、`ark.row(...children)`、`ark.split(left, right)`、`ark.card(...children)`、`ark.list(...children)` 组合纵向、横向、双栏、卡片和列表。表单与文本可用以下组件。

- `ark.text(text, style)` 支持 `body`、`caption`、`title`、`accent`。
- `ark.field(id, label, value)` 生成文本字段。给每个字段唯一 ID，在回调中通过 `context.fields[id]` 读取。需要保留输入时，在新视图中传回字段值。
- `ark.result(text, value, actionId)` 显示重点结果卡片，`ark.item(text, value, actionId)` 显示左右排列的明细行。省略动作 ID 时只展示内容。要绑定复制等操作，仍需在 `actions` 中声明动作并通过相应权限检查。
- `ark.button(title, actionId)` 绑定当前返回值中声明的动作。需要读取编辑后的字段时，先用 `callback` 重新计算，再展示新的复制结果。
- `ark.grid(columns, ...cells)` 使用 1–8 列，接受 1–56 个文字或按钮。网格按钮可写成 `ark.button('1', 'day', 'accent', '元旦', true)`，第三项样式支持 `quiet`、`accent`、`key`、`primary`，再传最多 24 个 UTF-16 单元的第二行和圆点标记。
- `ark.clock('上海', 'Asia/Shanghai', 'title')` 显示由宿主自动更新的时钟。每个面板最多 8 个，使用 IANA 时区，样式为 `title` 或 `body`。`ark.item('复核', '今天', 'toggle', false)` 增加未完成标记，回调完成后返回 `true` 显示已完成。

例如，在 `plugin.json` 中增加 `"previewOnSelect": true` 后，下面的插件在选中时展示时钟和一项可点击的任务。它只使用本次面板状态，不写入任何应用的待办数据。

```js
export function search(_query, context) {
  const before = context.state.done === '1'
  const done = context.action === 'toggle' ? !before : before
  return {
    view: ark.column(
      ark.clock('上海', 'Asia/Shanghai', 'title'),
      ark.item('复核清单', '今天', 'toggle', done),
    ),
    state: { done: done ? '1' : '0' },
    actions: [{ id: 'toggle', type: 'callback', title: done ? '撤销完成' : '标记完成' }],
  }
}
```

每个视图最多 100 个节点、9 层、12 个字段，横排最多 8 个子节点。单个普通文本或字段值最多 8 KiB。用 `ark.utf8Length(text)` 检查 JS、TS 和 Python 字符串占用的字节数，Rust 字符串使用 `.len()`。超过显示限制时可改用摘要，保留完整复制内容。

### 自定义 HTML 和 CSS

清单指定 `"ui": "index.html"`，返回 `view: ark.html('')` 使用该文件，或用 `ark.html(source)` 返回 HTML 片段。HTML 只能作为根节点。下面的写法可以配合上面的打招呼插件，将返回值中的 `view` 换成 `ark.html('')`，再加上 `state: { greeting: text }`。

```html
<style>
  article {
    padding: 18px;
    border-radius: 14px;
    color: white;
    background: #205549;
  }
</style>
<article>
  <h2>{{greeting}}</h2>
  <button data-ark-action="evening">换成晚安问候</button>
</article>
```

`{{query}}` 读取本次输入，其他占位符读取同名 `state` 字段。替换时执行 HTML 转义，缺失的字段显示为空。仅在文本和带引号的普通属性中使用占位符。模板内真实点击 `data-ark-action` 会提交页面中带 `name` 的文本框和多行字段。动作 ID 必须在 `actions` 中声明。

页面在独立、非持久化的 WebView 中显示。只使用内联 CSS 和内嵌图片。页面脚本、外部资源、页面跳转、媒体采集和网页文件选择器均不可用，交互逻辑由插件回调处理。

用 `ark preview --built examples/macos-launcher/web-card --query 小方 --action switch --json` 检查模板切换。`result.view` 保留原始响应，`result.renderedHTML` 显示转义并替换占位符后的 HTML。可在场景的 `expect.renderedHTML` 中断言完整文本。这个字段仅供开发工具使用，页面排版和点击效果在 Mac「试运行」中检查。

### 动作与授权

`actions` 最多 64 项。底部操作最多 16 项，包括主次操作及所有未放入原生布局的动作。HTML 根视图仍限 16 项。每项包含唯一的 `id`、`title`、`type`，需要参数时提供字符串 `value`。在左栏选择插件后，回车进入插件，右栏的按钮可以直接点击。进入插件输入后，回车默认执行第一项。可以在返回对象中用 `primary` 和 `alternate` 指定回车和 Shift+回车对应的动作 ID。两个 ID 都必须存在于本次返回的动作列表。参见[文本工具示例](../examples/macos-launcher/text-kit/main.js)。

| type | value 与执行行为 | 所需权限 |
| --- | --- | --- |
| `callback` | 以动作 ID 和当前字段重新运行插件 | 无 |
| `fill` | 替换本插件参数，保留原触发词 | 无 |
| `close` | 收起面板 | 无 |
| `copy` | 将非空文本写入剪贴板并收起 | `clipboard.write` |
| `open` | 打开当前账号可用的方舟应用，值为应用 ID | `application.open` |
| `file` | 由用户选择一份纯文本、JSON 或 CSV，回调仅获得内容 | `file.read` |
| `get` | 请求清单允许的完整 HTTPS 地址，每次都要确认 | `network.get` |

文件和网络响应上限为 32 KiB。取消选择或拒绝网络请求不会交付内容。网络限域名精确匹配和默认 HTTPS 端口，无 Cookie、无重定向。插件无法直接读剪贴板、遍历磁盘或执行终端命令。撤权、禁用、换账号或退出搜索会中断当前插件会话。撤销 `storage.local` 后插件无法再读取偏好，重新授权时原偏好仍在。

## 用 Python 写插件

只在开发时使用 [PScript](https://github.com/flexxui/pscript) 将单文件 Python 子集编译成 JavaScript。方舟运行的是 QuickJS 模块，使用插件的人无需安装 Python。适合字符串、列表、字典和简单计算，不支持导入标准库或第三方模块。数字、日期和字符串操作以编译后的 JavaScript 行为为准。

在仓库根目录执行以下命令。首次配置需要 Python 3.9 或更高版本，编译依赖装入独立虚拟环境。

```sh
pnpm ark setup python
pnpm ark build examples/macos-launcher/python-tags
```

导入 `examples/macos-launcher/python-tags/target/plugin`。输入 `标签 方舟 日历，方舟`，应得到「方舟、日历」。点击「每行一个」切换分行，再按回车复制。复制需要同意写入剪贴板。

可从[示例源码](../examples/macos-launcher/python-tags/main.py)开始修改。在 `main.py` 中定义 `search(query, context)`，用可选的 `on_action(action, context)` 处理回调，直接使用 `ark.text` 等布局函数。`plugin.json` 指定 `"runtime": "javascript"` 和 `"entry": "main.js"`。新项目使用 `from sdk import ark` 获取编辑器类型支持，编译器会移除这条声明。旧项目可沿用全局 `ark`。开发时运行 `pnpm ark dev examples/macos-launcher/python-tags`。编译工具读取源码文本，不在本机执行插件。

## Rust 与执行限制

在仓库根目录执行下面两条命令。首次安装目标后只需运行第二条。

```sh
rustup target add wasm32-unknown-unknown
pnpm ark build examples/macos-launcher/rust-count
```

导入 `examples/macos-launcher/rust-count/target/plugin`。参考 [Rust 源文件](../examples/macos-launcher/rust-count/lib.rs)，使用 `ark_launcher::prelude::*` 编写 `search` 和可选的 `on_action`，通过 `export_plugin!` 导出处理函数。SDK 负责 `memory`、`alloc` 和 `run` 接口及 JSON 编解码。已有的无导入 Wasm 模块仍可直接使用原协议。仅编译可信源码，Cargo 构建脚本与过程宏在开发机上运行。

清单上限 16 KiB，入口上限 4 MiB，HTML 上限 96 KiB，模板展开后最多 128 KiB。单次执行输入、输出各限 128 KiB。QuickJS 引擎内存上限 24 MiB，执行时间约 350 毫秒。Wasm 线性内存上限 24 MiB，按 800 万 fuel 限制计算量。父进程在 2.5 秒后中止未结束的执行器。

执行器使用一次性子进程和受限语言运行时，未启用单独的 macOS App Sandbox。只导入信任的插件，谨慎授予网络和本地存储权限。当前不支持直接运行本机 Python、Node.js、原生 Rust 程序或 WASI 模块。

## 在灵动岛中使用

JavaScript、Python 和 Rust 共用 [灵动岛注册协议](macos-island.md#注册接收方)，在 plugin.json 顶层增加 `"island": { "label": "文字工具", "accepts": ["text"] }`。安装后，从灵动岛模块库拖入卡片即可。用户明确选择该插件作为接收方时，文字通过已有的 query 参数进入 search。不要在首次渲染时执行有外部影响的操作。
