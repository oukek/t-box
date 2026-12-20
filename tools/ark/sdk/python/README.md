# 方舟快速启动 Python SDK

在编辑器中打开生成的插件目录。Pyright 或 Pylance 会从 `sdk/ark.pyi` 读取类型。开发机用 PScript 把单文件 Python 子集转成 JavaScript，macOS 方舟通过 QuickJS 运行产物。用户无需安装 Python。

## 写一个面板

在 `main.py` 顶层保留 `from sdk import ark`。这是编译器识别的类型声明，运行时由方舟提供 `ark`。只有这条导入受支持，不要改成相对导入、别名或嵌套导入。

```python
from sdk import ark  # pyright: ignore[reportMissingModuleSource]


def search(query: str, context: ark.Context) -> ark.Panel:
    value = query.upper() if context["action"] == "upper" else query
    ark.log("文本长度", len(value))
    return {
        "view": ark.column(ark.text(value or "请输入文本"), ark.button("转大写", "upper")),
        "actions": [
            {"id": "upper", "type": "callback", "title": "转大写"},
            {"id": "copy", "type": "copy", "title": "复制", "value": value},
        ],
        "primary": "upper",
        "alternate": "copy",
    }
```

在清单的 `permissions` 中声明 `clipboard.write`。首次调用的 `context["action"]` 为空字符串。若定义 `on_action(action, context)`，后续回调交给它处理，否则仍调用 `search`。

## 布局和数据

- 在 `plugin.json` 中设置 `"previewOnSelect": true`，用户选中插件时右侧会以空查询预览。首次渲染应提供可用的默认内容，写入或打开操作留给用户触发。用户可在「管理插件」里更改此设置。
- 用 `ark.grid(2, ark.text("周五"), ark.button("1", "day", "accent", "元旦", True))` 建立网格。网格支持 1–8 列和 1–56 个文字或按钮，按钮可以显示副标题和圆点。
- `ark.clock("上海", "Asia/Shanghai", "title")` 显示实时钟，最多 8 个。`ark.item("复核", "今天", "toggle", False)` 显示可勾选的项目，在回调里返回更新后的状态。示例中的 `day` 和 `toggle` 都要注册为动作。
- 用 `ark.column`、`row`、`card`、`list` 和 `split(left, right)` 组合 `text`、`result`、`item`、`field` 和 `button`。根节点支持 `ark.html(source)`，传空字符串使用清单中指定的模板。页面脚本不可用。
- 按钮和结果引用 `actions` 中的唯一 ID。`primary` 对应回车，`alternate` 对应 Shift+回车。用 `callback` 提交输入，在回调中从 `context["fields"]` 读取并计算新的复制内容。
- 每次调用都使用新环境。用返回的 `state` 传递本次查询的临时数据。获得 `storage.local` 后，可在用户操作的回调里返回 `storage` 整体替换偏好。这两个字典的值都必须是字符串。
- 通过 `ark.utf8Length(text)` 检查 UTF-8 字节数。单个字段或结果内容最多 8192 字节。较长内容可展示摘要，复制时仍传入完整字符串。
- 从 `context["permissions"]` 读取已授权限。打开方舟应用、选择文件、访问 HTTPS 地址分别需要 `application.open`、`file.read`、`network.get`。网络地址须匹配清单 `domains`。文件或网络动作成功后从 `context.get("data", "")` 读取文本。
- 不支持 Python 标准库、第三方包或本机进程。部分字符串操作和数值精度遵循 JavaScript 语义。每次调用限时 350 毫秒，QuickJS 内存上限 24 MiB，面板 JSON 上限 128 KiB。

## 调试模板

从方舟仓库或独立开发包根目录执行，目录名替换为插件的实际路径。仅首次需要 `setup python`。已有安装 PScript 的虚拟环境时，也可设置 `ARK_LAUNCHER_PYTHON` 指向其中的 Python 可执行文件。单独检查类型时，在生成的项目目录执行 `pyright main.py`，这样能找到同级 `sdk`。

```sh
tools/ark/bin/ark setup python
tools/ark/bin/ark test ./demo
tools/ark/bin/ark preview ./demo --query Hello --action upper --fields '{"text":"Hello"}'
tools/ark/bin/ark dev ./demo --query Hello
```

使用方舟执行器预览，直接运行 `python main.py` 无法获得宿主接口。在 Mac 的「管理插件 → 开发模式」选择 `demo/target/plugin` 可查看真实面板。编译失败时检查 Python 语法和支持范围，运行期异常的行号指向生成的 `main.js`。调试时用 `ark.log` 记录步骤，每次调用最多 32 条，每条 2048 字节。请勿记录凭据、用户原文或文件内容。
