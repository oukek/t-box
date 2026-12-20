# 方舟快速启动 JavaScript 和 TypeScript SDK

打开生成的插件目录。编辑器通过 `sdk/ark.d.ts` 和 `jsconfig.json` 或 `tsconfig.json` 提供补全。运行时由 macOS 方舟在 QuickJS 内注入全局 `ark`。只保留 `main.js` 或 `main.ts` 中的一份源码，构建后入口均为 `main.js`。

## 写一个面板

在 `main.ts` 导出搜索函数。下面的例子需要在清单的 `permissions` 中声明 `clipboard.write`。

```ts
export function search(query: string, context: Ark.Context): Ark.Panel {
  const value = context.action === 'upper' ? query.toUpperCase() : query
  ark.log('字符数', Array.from(value).length)
  return {
    view: ark.column(ark.text(value || '请输入文本'), ark.button('转大写', 'upper')),
    actions: [
      { id: 'upper', type: 'callback', title: '转大写' },
      { id: 'copy', type: 'copy', title: '复制', value },
    ],
    primary: 'upper',
    alternate: 'copy',
  }
}
```

JavaScript 使用相同的接口。去掉类型标注，改用 `/** @type {Ark.Search} */` 标记函数。首次调用的 `context.action` 为空字符串。若导出 `onAction(action, context)`，后续回调交给它处理，否则仍调用 `search`。两个入口都可以返回面板或解析为面板的 Promise。

## 布局和数据

- 在 `plugin.json` 中设置 `"previewOnSelect": true`，用户选中插件时右侧会以空查询预览。首次渲染应提供可用的默认内容，写入或打开操作留给用户触发。用户可在「管理插件」里更改此设置。
- 用 `ark.grid(2, ark.text('周五'), ark.button('1', 'day', 'accent', '元旦', true))` 建立网格。网格支持 1–8 列和 1–56 个文字或按钮，按钮可以显示副标题和圆点。
- `ark.clock('上海', 'Asia/Shanghai', 'title')` 显示实时钟，最多 8 个。`ark.item('复核', '今天', 'toggle', false)` 显示可勾选的项目，在回调里返回更新后的状态。示例中的 `day` 和 `toggle` 都要注册为动作。
- 用 `ark.column`、`row`、`card`、`list` 和 `split(left, right)` 组合 `text`、`result`、`item`、`field` 和 `button`。需要 HTML 时把 `ark.html(source)` 放在根节点，传空字符串使用清单中指定的模板。页面脚本不可用。
- 按钮和可点击结果都引用 `actions` 中的唯一 ID。`primary` 对应回车，`alternate` 对应 Shift+回车。`callback` 会提交当前字段，可从 `context.fields` 读取。复制动作使用上次返回的 `value`，编辑字段后需要先回调计算新值。
- 每次调用都使用新环境。用返回的 `state` 传递本次查询的临时数据。获授 `storage.local` 后，可在用户操作的回调里返回 `storage` 整体替换偏好。这两个字典的值都必须是字符串。
- 通过 `ark.utf8Length(text)` 计算 UTF-8 字节数。结果或字段内容超过 8192 字节时用摘要展示，复制操作可返回完整字符串。面板总量上限为 128 KiB。
- 已授权限在 `context.permissions`。复制、打开方舟应用、选择文件、访问 HTTPS 地址分别需要 `clipboard.write`、`application.open`、`file.read`、`network.get`。网络地址须匹配清单 `domains`。文件或网络动作成功后从 `context.data` 读取文本。
- 运行时没有 Node.js、DOM、模块加载器或任意网络访问。每次调用限时 350 毫秒，QuickJS 内存上限 24 MiB，面板 JSON 上限 128 KiB。

## 调试模板

从方舟仓库或独立开发包根目录执行，目录名替换为插件的实际路径。预览模拟系统动作，不会写入真实剪贴板。

```sh
tools/ark/bin/ark test ./demo
tools/ark/bin/ark preview ./demo --query Hello --action upper --fields '{"text":"Hello"}'
tools/ark/bin/ark dev ./demo --query Hello
```

在 Mac 的「管理插件 → 开发模式」选择 `demo/target/plugin` 可查看真实面板。用 `ark.log` 或 `console.log/info/debug/warn/error` 记录诊断信息。调试时每次调用最多 32 条，每条 2048 字节。普通运行不返回日志。请勿记录凭据、用户原文或文件内容。
