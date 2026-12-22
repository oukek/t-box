# 应用 SDK

应用统一使用 `@t-box/app-sdk` 的 `AppClient` 接口。公共核心不依赖 Vue、Capacitor、浏览器全局登录状态或具体应用业务。内置模块由 `app-shell-sdk` 适配，独立 Web 容器由 `app-web-sdk` 适配，服务端继续使用 `app-server-sdk`。

```text
应用 → AppClient → 内置适配器 / MessageChannel 适配器
                     → 宿主 sdkHost → 平台 API → 应用后端
```

业务页面的输入、日期时间选择、文件选择和弹窗遵循仓库的[方舟界面开发约定](../AGENTS.md)。

## Web 独立应用的存储与通信

正式 Web 包在不含 `allow-same-origin` 的沙箱中运行。即使两个窗口的 `self.origin` 都显示为 `null`，它们也不能互读 DOM。通过 `client.storage` 持久化数据，不依赖 Cookie、localStorage、sessionStorage、IndexedDB、Cache Storage 或应用 Service Worker。之前直接写到共享来源的内容不会自动分配给任一应用。

宿主为每次加载生成独立凭证，先交付空的挑战端口，验证页面后才通过专用通道提供校验包和 SDK 握手。不要把字符串 `null` 当作身份凭证。重载重新建连，撤权和账号切换会使旧连接失效。开发热更新地址和宿主内置可信模块不使用该沙箱。

使用项目标准 Vite 相对路径构建及模块入口。宿主从包内加载模块、样式与静态文件，支持按文档相对路径 GET 资源和下载。业务请求走 SDK。离线条件和产物服务的 CORS 配置见[本地资源](application-local-resources.md)。

### 首屏与在线权限

子应用挂载可交互页面后立即调用 `ready()`。初始 `context.access` 可能是 `local`，已登录的用户也会先拿到本机权限。需要账号能力时，在页面内异步调用 `client.auth.getSession()`，确认状态为 `signed_in` 且 `subject` 与启动上下文一致，然后调用 `client.runtime.getContext({ online: true })`。只有在线结果的 `access` 为 `online`，且 `appId`、`subject`、`generation` 和 `releaseId` 与当前会话一致时，才用新权限更新入口。实际业务请求仍逐次校验。

不带参数的 `getContext()` 沿用本机优先规则。离线或旧宿主无法核实在线权限时保留本机功能。账号已更换、应用已卸载或只有不同版本的内置回退包时，不得沿用旧账号的在线权限或数据库授权。

## 本机结构化数据

小型偏好继续使用 `client.storage`。结构化 JSON 文档通过 `client.database` 读写，由宿主使用 IndexedDB 保存。应用声明并获得 `storage` 授权后，检查 `(await client.runtime.getContext()).capabilities.includes('database.request')`。旧宿主、无授权或设备缺少该能力时，明确提示不可用。不要回退到子页面的共享浏览器存储。

```ts
const db = await client.database.open('notebook', {
  version: 2,
  migrations: [
    { version: 1, collection: 'notes', action: 'index', field: 'updatedAt' },
    { version: 2, collection: 'notes', action: 'rename', from: 'label', to: 'title' },
    { version: 2, collection: 'notes', action: 'default', field: 'pinned', value: false },
  ],
})
const notes = db.collection('notes')
const id = await notes.insert({ title: '会议记录', pinned: false, updatedAt: Date.now() })
const page = await notes.page({ orderBy: 'updatedAt', direction: 'desc', limit: 20 })
await db.transaction([
  { collection: 'notes', action: 'put', document: { id, title: '周会', pinned: true, updatedAt: Date.now() } },
  { collection: 'changes', action: 'insert', document: { id, kind: 'pinned' } },
], page.revision)
const off = db.onChange(({ version, collections }) => {
  // 版本变化时重新打开兼容版本，其他窗口的提交和本窗口提交均可触发。
  if (version === 2 && collections.includes('notes')) {
    void notes.find({ orderBy: 'updatedAt', direction: 'desc' }).then(renderNotes)
  }
})
// 视图销毁时调用 off()
```

- 库、集合、索引字段名以英文字母开头，最长 64 字符，可包含数字、下划线、点、短横线。字段按顶层属性读取。记录 ID 为 1 至 128 位字母、数字、下划线、点或短横线，单条 `insert` 可省略并返回自动生成的 ID。仅接受 JSON 值。
- `get(id)` 返回记录或 null。`put` 整条替换或新增，`remove(id)` 删除。批量 `transaction` 可跨同库集合，最多 100 个操作，全部成功才提交。重复 ID 或可选的库级 `expectedRevision` 不匹配时抛出 `DATABASE_CONFLICT`，应重新读取并处理冲突。
- `find` 返回数组，`page` 返回 `rows / revision / total`。默认按 ID 升序，可按已建索引排序，`equals` 过滤当前排序字段，支持 `offset`、`limit`（默认 50、最多 100）。索引接受数字或字符串，缺少字段和 null 不计入该索引。每次请求沿用 64,000 字符上限，单页最多 1,048,576 个 JSON 字符。
- 初始版本为 1。应用提供从初版开始的完整迁移列表，版本 2 起每次升级都要有步骤。支持 `index`、`dropIndex`、`rename`、`default`。迁移对已有数据执行，新增文档需自行设置默认值。失败时保留旧版本和内容。重复打开同版本不重放。降级、缺失步骤和过期版本访问返回 `DATABASE_VERSION`。
- 同一宿主内已打开该库的窗口在提交后收到库名、版本、修订号和变更集合，需要自行重读。取消订阅、换号及窗口关闭后清理。跨浏览器标签页没有实时通知。个人文档可按集合启用下方的离线同步。
- 宿主按应用和账号分区。游客独立，登录账号不能借内置回退访问已卸载应用的数据。已知撤权、卸载及换号后旧连接失效，重装保留本地数据，需恢复授权才能读取。掉线期间无法提前获知远端撤权。清理网站数据、删除宿主或设备回收存储可能丢失本地数据。
- 首版每应用每账号共享 8 MiB 逻辑配额，最多 32 个库，每库 64 个集合，每集合 10,000 条、8 个二级索引。库按快照读写，适合小型结构化数据。用 `db.info()` 查看当前库版本、修订号、逻辑字节和共享上限，应用管理中心可查看汇总。超限返回 `DATABASE_QUOTA`，底层存储不可用返回 `DATABASE_UNAVAILABLE`。附件仍走文件 SDK，账务、共享写入和权限裁决由服务端负责。

### 分开读取目录和正文

较大的可编辑文档可将目录存为结构化记录，正文以独立字符串存放。使用 `db.commit(writes, payloads, expectedRevision?)` 将目录和正文一起提交。列表查询只读目录。打开详情时再调用 `db.payload(id)`，不存在时返回 `null`。

```ts
const library = await client.database.open('documents')
const { revision } = await library.collection('index').page({ limit: 1 })
const id = crypto.randomUUID()
const payloadId = id + '.1'
await library.commit(
  [{ action: 'put', collection: 'index', document: { id, title: '方案', payloadId } }],
  [{ id: payloadId, data: JSON.stringify({ sections: ['草稿'] }) }],
  revision,
)
const raw = await library.payload(payloadId)
if (raw !== null) {
  const document = JSON.parse(raw)
  // 按应用自己的格式验证正文后展示。
}
```

- 每批提供 1 至 32 个正文条目。ID 使用 1 至 128 个 ASCII 字母、数字、下划线、点或短横线，批内不能重复。`data: null` 删除正文。单批正文按 UTF-8 合计不超过 1 MiB。
- 结构化部分仍遵守 64,000 个 JSON 字符和原有 8 MiB 配额。独立正文每库最多 10,000 条，按应用和账号共用 128 MiB。设备可用空间可能更小。
- 提交冲突、撤权或容量不足时整笔回滚。重读库修订号和目标记录后再判断是否重试。正文沿用本机存储授权，不会自动出现在账号库或其他设备。需要保留历史的应用应使用稳定的版本 ID，并在清理历史时同时删除不再引用的正文。
- 文件 SDK 的单文件上限由 `@t-box/app-sdk` 导出的 `APPLICATION_FILE_MAX_BYTES` 提供。导出前可用它预检最终文件大小。

## 离线同步中心

适用于登录账号的个人 JSON 文档。应用版本需声明并获授 `storage` 和 `storage.sync`。在应用首屏就绪后打开数据库，每次启动都注册需要同步的集合。首次注册会把该集合已有文档加入上传队列，请先明确告知用户同步范围。其他集合仍只保存在本机。

```ts
// 沿用上面的 db，notes 的增删改仍使用原有数据库接口。
const sync = await db.sync.register({ collection: 'notes', conflict: 'manual' })
const { phase, pending, conflicts } = await sync.status()
const first = conflicts[0]
if (first) {
  const { local, remote } = await sync.conflict(first.key)
  // 任一版本为 null 表示已删除。由用户比较并选择后再调用
  // await sync.resolve(first.key, 'local') 或 sync.resolve(first.key, 'remote')
}
```

- 宿主在同一笔本地事务中保存文档和待发操作。联网时逐条按版本提交，再增量拉取变更及删除标记。跨记录事务只保证本地原子性。请求丢失响应时使用原操作 ID 重试。
- `phase` 包括 `idle`、`offline`、`syncing`、`failed` 和 `conflict`。`pending` 按操作计数。注册、写入、重新联网和窗口重新获得焦点时触发同步。临时失败最多自动退避重试 6 次。`await sync.retry()` 仅安排重试，应用可再查状态。宿主的应用管理页可查看活跃任务、重试和处理冲突。
- 默认 `manual` 仅暂停冲突记录。选本地会基于云端版本重新提交最新本地内容，选云端会放弃该记录的本地待发操作。比较期间如有新修改，请重新获取冲突。注册时显式选 `remote` 会自动采用云端版本，包括删除。同一安装期间重复注册需使用相同策略。
- 同一宿主多窗口共享任务。`await sync.stop()` 释放本窗口的注册，保留规则和队列。最后一个注册窗口退出后停止传输，再次注册时恢复。没有常驻后台传输或实时推送。宿主获知撤权、切换账号时中止旧请求，服务端另行检查安装实例及授权。重装后重新注册会将保留的本地文档视为新候选，不重放旧安装的操作。
- 本地队列和游标计入本地配额。云端每账号每应用最多 8 MiB 文档内容、50,000 条记录（含删除标记）。附件走文件 SDK。资金与共享业务仍调用各自的服务端接口。
- 部署先运行 `pnpm db:init`，再更新 API 和宿主，最后由应用声明权限并接入 SDK。

## 桌面注册与系统入口

普通独立应用通过目录中的发布契约和安装记录接入。宿主按安装版本装配通用 Web 容器，使用已有的窗口、导航、菜单与权限服务。应用可通过 SDK 注册命令和上报 Dock 状态。目录数据不能指定宿主 Vue 组件、授予自身系统角色或强制固定图标。

- [可信注册表](../app/src/applications/registry.ts) 中的 `desktopRegistration` 指定设置、应用市场和默认固定顺序。默认固定顺序是记账、日历、计算器、应用市场。未固定的应用运行时自动加入 Dock，同一应用的窗口合并显示。
- [系统入口策略](../app/src/core/app-runtime/entryPoints.ts) 区分入口展示与维护操作。隐藏市场时仍允许已安装应用通过 `client.updates.openMarket()` 进入自己的维护页。服务端继续执行安装权限检查。
- 目录同步确认卸载后移除失效窗口，释放窗口绑定。临时离线、安装中和安装失败保留恢复入口。切换账号时按新账号重新装配目录模块，原生能力与可信扩展沿用显式注册。

## 系统事件总线

应用按窗口调用 `client.system.subscribe(topic, listener)`，返回可重复调用的取消函数。同一客户端重复注册相同主题和函数只订阅一次。业务数据变更继续使用 `client.events.subscribe`。

```ts
const stop = client.system.subscribe('lifecycle', (state) => {
  if (state === 'active') {
    refreshIfStale()
  }
})
onBeforeUnmount(stop)
```

| 主题 | 回调值 | 用途 |
| --- | --- | --- |
| lifecycle | active、inactive、background | 当前窗口、非当前窗口、宿主页面隐藏 |
| network | unknown、offline、reachable、unreachable | 结合设备联网状态和宿主服务探测结果 |
| theme | light、dark | 宿主环境的深色外观偏好 |
| language | 语言标记或 und | 宿主环境的首选语言 |
| permissions | changed | 权限可能变化，按需重新查询。切窗、回到前台也可能触发 |
| account | changed | 当前会话失效，不包含账号信息或凭据 |

前四项异步提供初值，此后仅在值变化时回调。每个客户端共用一份宿主观察，取消最后一个状态监听时释放。旧宿主回退到工作区的网络与可见性事件，不推测主题和语言。

后两项只通知失效。账号变化会清空原会话订阅，关窗时宿主主动释放资源。页面重载、强制退出或主线程阻塞时，末次通知可能无法送达，应用应随操作保存必要状态，不能依赖退出回调写入数据。

## 设备本地窗口会话

宿主按当前设备、客户端、启动时的 PC 或移动布局和账号保存最近 30 个窗口。访客使用独立空间。桌面临时变窄时继续使用同一会话，切换器只显示一个前台窗口。恢复时按当前工作区约束窗口边界，保留贴靠、最大化、最小化、前后顺序及主动收起到桌面的状态。

窗口总览可按应用名或窗口标题查找，也可将整个窗口移到已有或新建的工作区。切换工作区时，宿主保留已挂载的实例和应用内部弹窗，只激活目标区最近使用的未最小化窗口。没有可见窗口时显示桌面。只有空工作区可以移除，至少保留一个工作区。

宽屏从 Dock 或方舟菜单进入总览，窄屏从应用切换器进入。Dock 的运行标记与切换器列表按当前工作区计算，菜单和快捷键按前台窗口分派。工作区列表、当前工作区及窗口归属随本地会话保存。旧会话默认归入工作区 1。重启后的恢复范围仍由应用提供的定位参数决定，未保存的表单与弹窗不会写入会话。

应用将可重复打开的位置交给 SDK。宿主把定位参数通过正常启动参数传回当前应用，不自动保存任意深链参数。应用打开文档后可再次提供实时窗口标题。

```ts
if (await client.runtime.supports('navigation.setRestorePoint')) {
  await client.navigation.setRestorePoint({ noteId, documentWindow: '1' }, title)
}
```

- 参数只放稳定、非敏感的字符串标识符。最多 12 项，键长最多 40，值长最多 160。禁止传入正文、密钥、支付、分享导入和其他一次性操作。可选标题最多 120 字符，只用于当前附加窗口显示，不写进会话。
- 传入空对象恢复应用首页，传入 `null` 让当前窗口不参与恢复。未接入的普通主窗口默认恢复首页，有参数的附加窗口需显式提供恢复点。应用的草稿保存、权限和资源有效性检查仍由各自的接口负责。
- 恢复前按当前应用目录核对安装代次、账号绑定和授权集合。跳过卸载、撤权和损坏记录。若前台窗口失效，优先显示最近一个有效且未最小化的窗口。外部深链优先于会话焦点。

## 应用设置入口

运行中的应用可在首屏挂载后异步注册。用户在方舟菜单或「设置 → 桌面与外观 → 系统集成 → 应用设置」中选择入口，宿主激活对应窗口，应用在自己的窗口内展开设置。应用名称和图标由宿主从应用信息读取。

```ts
if (await client.runtime.supports('settings.register')) {
  const registration = await client.settings.register([
    { id: 'reminders', title: '提醒设置', open: showReminderSettings },
  ])
  // 页面卸载时调用 await registration.dispose()
}
```

- 每个窗口最多 16 项。ID 为 1–64 个英文字母、数字、下划线、点或连字符，标题最多 40 个字符。重复 ID 会使整批注册失败，原入口保留。
- 同应用多窗口的相同 ID 合并显示，优先使用当前窗口，其次使用最近活动的注册窗口。跨应用的相同 ID 各自保留。回调留在应用内，宿主只接收 ID 和标题。
- 关窗、卸载、换账号或撤销该应用的授权时清理相应注册。入口不持久化，重新启动应用时重新注册。应用仍需在操作时检查所需权限。

## Dock 角标与应用状态

每个已连接窗口通过 `client.dock` 提交自己的完整状态。桌面端显示在方舟 Dock，移动端显示在应用切换器。与旧宿主兼容时可用 `client.runtime.supports('dock.set')` 探测。状态上报无需阻塞应用首屏。

```ts
await client.dock.set({ unread: 12, progress: 35, state: 'busy' })
await client.dock.set({ unread: 12, progress: 35, state: 'paused' })
await client.dock.set({ unread: 12 }) // 处理完成，仅保留未读数
await client.dock.clear() // 清除当前窗口的全部状态
```

- 每次提交替换上次状态，省略的字段会清空。未读数是当前应用的总数，范围为 0–999999 的整数。0 隐藏角标，超过 99 显示 99+，读屏提供完整数字。进度是 0–100 的整数百分比，0 也会显示。运行状态可选 `busy`、`paused`、`error`。字段非法时拒绝整次提交，保留上次状态。
- 窗口由宿主连接确定，不能指定其他应用或窗口。桌面端同一应用取各窗口上报的最大未读数，避免重复累计。优先展示失败、暂停、处理中的窗口，同级取最近置前的窗口。进度随所选窗口展示。移动端逐窗显示。
- 切窗、最小化保留状态。关窗、连接失效、换账号和宿主收到撤权更新后清除对应状态。状态仅保留在内存中，重新打开后由应用重新上报。清空角标不会取消后台任务。


## 菜单栏与全局快捷键

macOS 12 及以上的方舟客户端会根据当前账号已安装版本的 manifest 生成入口。打开完整应用可以直接在设置中绑定，无需增加代码。要在主窗口隐藏时打开独立编辑页，在应用自己的 manifest 中声明快捷动作。

```ts
quickActions: [
  { id: 'create', title: '新建记录', requiresLogin: true, requiredGrants: ['api.request'] },
]
```

- 每个应用最多声明 12 项。标识使用小写英文字母开头，后接小写字母、数字、下划线或连字符，总长不超过 64。标题不超过 32 个字符。动作只声明入口，不能指定外部 URL、脚本或键位。
- 启动时读取 `connection.context.params.quickAction`。应用处理已知标识，再按自己的路由规则校验其他参数。展示编辑页前仍要核对业务权限。用户确认后才写入数据。
- 快捷浮窗使用单独的 SDK 会话。通过 `ready({ beforeSystemUpdate })` 或现有的关闭检查保护未保存内容。完成或取消后调用 `client.navigation.back()` 关闭浮窗。用户点击关闭或在浮窗按 ⌘Q 时直接销毁该浮窗，不等待保存检查，也不自动提交。需要保留的草稿应由应用在编辑时保存。该窗口不参与桌面会话恢复。
- 目前同一时间保留一个快捷浮窗。重复触发会激活当前窗口，切换到其他快捷动作前先结束正在编辑的内容。独立 WebView 不可用时，宿主在主窗口中展示应用。
- 仅 macOS 原生客户端提供「设置 → 菜单栏与快捷键」，也可以从主窗口的方舟菜单进入。菜单栏图标、弹窗内容、星标顺序和全局快捷键保存在本机并区分方舟账号。
- 搜索可找到已开启类别中未加星标的入口。隐藏图标时暂停打开快捷中心的组合键，应用和操作的快捷键继续生效。主窗口按 ⌘Q 或点关闭按钮会隐藏窗口，快捷键仍能使用。通过方舟菜单或菜单栏弹窗退出后释放。
- macOS 13 及以上的已打包客户端可以设置登录时自动启动。登录项属于当前 Mac 用户，与方舟账号无关。若系统要求批准，可从设置跳转到系统登录项，切回方舟后刷新状态。

### 自定义搜索面板

Web、iOS、iPadOS 和桌面客户端共用应用内全局搜索。Mac 的系统快捷键还可以打开同一应用提供的原生面板。应用自己定义内容、布局、按钮和回填逻辑，宿主处理输入、焦点、剪贴板、导航和窗口隔离。

应用首屏挂载后先发 `ready()`，再按能力注册。默认通过「展开面板」或「应用名 / 应用 ID + 空格 + 内容」进入。传入 `{ previewOnSelect: true }` 后，选中应用即在候选旁展示面板。选中预览只会收到空 `query`，包括模糊匹配、上下键切换和其他预览项。仅在用户明确指定应用后才会收到输入内容。示例可参考[单位换算](../apps/converter/web/src/searchPanel.ts)。

```ts
import type { SearchPanelRenderer } from '@t-box/app-sdk'

const preview: SearchPanelRenderer = ({ query, action, fields, surface = 'search' }) => {
  const value = action === 'update' ? fields.note ?? '' : query
  return {
    view: {
      kind: 'column',
      children: [
        { kind: 'field', id: 'note', text: surface === 'menu' ? '快捷输入' : '内容', value },
        { kind: 'card', children: [{ kind: 'text', style: 'title', text: value || '输入文本' }] },
        { kind: 'row', children: [
          { kind: 'button', text: '更新预览', action: 'update' },
          { kind: 'button', text: '打开应用', action: 'open' },
        ] },
      ],
    },
    primary: 'update',
    alternate: 'open',
    actions: [
      { id: 'update', type: 'callback', title: '更新预览' },
      { id: 'open', type: 'open', title: '打开应用', params: { query: value } },
    ],
  }
}

if (connection.context.capabilities.includes('search.registerPanel')) {
  const unregister = await connection.client.search.registerPanel(preview, {
    previewOnSelect: true,
    menu: {
      titles: [
        { id: 'date', label: '日期和星期', format: 'M月d日 EEE' },
        { id: 'clock', label: '时间', format: 'HH:mm' },
      ],
    },
  })
  // 入口不再可用时调用 await unregister()。
}
```

- 回调可以异步返回。把 `signal` 传给可取消的查询。输入变化、面板关闭、撤权、窗口销毁或切换账号时，宿主取消旧请求。单次等待上限为 2.5 秒。预览过程避免写入业务数据、提交订单或计费。
- 每个窗口可注册一次，重复注册会失败。多窗口优先选择前台窗口，其次选择最近注册的存活窗口。注册绑定账号、应用、版本和安装代次。应用尚未启动或注册已失效时，保留常规搜索和打开应用入口。
- 可用 `column`、`row`、`split`、`list`、`card` 组合布局。`text` 支持正文、标题、说明和强调样式。`field` 提交字符串值。`result` 展示重点结果，`item` 展示可选行，两者都可绑定动作。`item.checked` 展示完成状态，点击后由应用提交变更并返回更新后的视图。树最多 9 层、100 个节点、12 个字段、64 个动作。应用仅传递数据，不能注入脚本、样式、HTML 或其他应用的组件。
- `grid` 的 `columns` 为 1–8，`children` 含 1–56 个 `text` 或 `button`。网格按钮可设 `style` 为 `key`、`quiet`、`accent`、`primary`，`detail` 为不超过 24 个 UTF-16 单元的第二行，`marked` 为圆点标记。`clock` 使用 `text`、IANA 时区 `zone` 和可选 `style: 'body' | 'title'`，每个面板最多 8 个，由宿主更新时间。
- `primary` 和 `alternate` 分别绑定回车和 Shift+回车。中文输入法组词时，回车用于选择候选字。按钮和快捷键只能触发当前面板声明的动作。`callback` 带回动作 ID 和当前字段，应用重新返回视图。`fill` 将文本放回本应用的搜索输入，`copy` 复制指定文本，`open` 只打开本应用且参数仍需通过应用的导航校验，`close` 收起面板。Mac 上 `open` 可带 `quick: true` 请求相应快捷窗口，无对应入口时打开常规窗口。
- 要在未打开应用时预览，在应用自己的 shell 模块提供 `searchPanel`。预览与已有快捷创建、定向搜索并存时用 `selectionOnly: true`，避免接管带参数的命令。只有随宿主构建的受信模块可声明隐式匹配规则，动态应用和插件都不能拦截任意搜索文本。
- 可信提供者可以声明 `usesApi: true`。仅当当前账号、安装版本、代次和权限通过验证时，宿主才提供绑定到本应用的 `api.request` 与 `api.invoke`。接口缺失时展示本地内容或提示登录联网。每个面板会话有独立 `memory`。异步刷新可返回 `refresh` Promise，在完成时更新当前会话并重绘。需检查 `signal`，且重绘后不应无条件重复请求。参见[日历](../apps/calendar/shell/src/searchPanel.ts)、[待办事项](../apps/todo/shell/src/index.ts)和[备忘录](../apps/notes/shell/src/index.ts)。
- 完整类型见[面板契约](../packages/app-contracts/src/search-panel.ts)。Mac 插件使用[插件协议](macos-launcher-plugins.md)，共用上述布局组件，独立管理本地权限。

#### 在 Mac 菜单栏注册标题和面板

- `menu` 省略时仅注册搜索面板，`menu: {}` 允许用户把面板放进菜单栏下拉窗口。`menu.titles` 额外提供可选的菜单栏文字。用户在「设置 → 菜单栏与快捷键 → 菜单栏」选择显示内容和默认面板，应用不能自行占用菜单栏。其他平台继续使用搜索面板。
- 每个应用最多声明 8 个标题。每项包含唯一的 `id`（1–32 个英文字母、数字、下划线或连字符）、`label`（最多 30 个 UTF-16 单元），以及 `format` 或 `text` 其中一项。`text` 最多 12 个 UTF-16 单元，只用于固定短文字，避免放入隐私数据。用户最多组合 3 项。
- `format` 最多 24 个字符，可用日期时间标记为 `yyyy`、`M`、`MM`、`d`、`dd`、`EEE`、`HH`、`mm`、`ss`，分隔字符可用「年」「月」「日」、空格、冒号、点、斜杠和短横线。Mac 原生端按当前时区刷新所选格式。显示时间不会每秒调用应用，也不要求打开应用窗口。
- `surface` 指示本次请求来自 `search`、`menu` 或 `island`，兼容旧宿主时按 `search` 处理。菜单初次打开收到空 `query`，不会收到左侧搜索词。菜单中的 `fill` 在本面板重新渲染，不改变全局搜索内容。各入口的请求、会话内存和动作票据相互独立。关闭菜单、切换面板、移除注册或更换账号后，旧响应和旧票据失效。
- 设置 `menu.standalone: true` 后，用户选中的标题直接打开本应用面板。设置 `menu.island` 后，用户可在带实体刘海的 Mac 上把该面板放入三栏之一。应用按 `size` 返回摘要或详情。参见[灵动岛面板接入示例](macos-island.md#应用接入)。
- 动态应用使用上例运行时注册，窗口退出时注销。需要在窗口还未启动时提供功能的内置应用，在自己的 `apps/<应用>/shell` 中导出可信 `searchPanel`，在其上声明同样的 `menu`。已有可信面板的应用优先使用该提供者。原生端只渲染通用节点和执行当前应用声明的动作。
- 可信模块也可导出 `quickPreview`，为快捷动作参数提供本地预览，或导出 `quickArtwork(date, variant)` 返回按日期生成的 Base64 图标。没有适用样式时应返回 `undefined`，保留用户安装版本的图标。参见[日历扩展](../apps/calendar/shell/src/index.ts)、[时间面板](../apps/time/shell/src/searchPanel.ts)和[面板契约](../packages/app-shell-sdk/src/contracts.ts)。
- 这些注册属于方舟应用 SDK。独立的本地 JS、Python 和 Rust 插件继续使用快速启动插件协议，不能通过脚本直接操作系统菜单栏或读取屏幕。

#### 本机列表与跨窗口更新

具有存储权限的应用可用 `client.storage.prepend(key, value, limit)` 将一条记录加入本机列表头部，返回保留后的列表。上限为 1 至 256 条，超出单键容量时先移除最早的记录。通过 `client.storage.onChange(key => { ... })` 订阅变更，返回值用于取消订阅。事件只携带本应用当前账号的键名，需要内容时再用 `get` 读取。旧宿主须先检测 `storage.prepend`，不可用时沿用原有读写。计算器、快捷计算窗和搜索面板用同一键保存本机最近 20 次计算，预览不会写入。

### 快速启动与输入预填

Mac 上默认按 ⌃空格打开[快速启动](macos-launcher-design.md)。支持参数的应用在 manifest 顶层增加 `quickInput`，指向已声明的快捷动作。每个应用可指定一个接收文字的动作。只需要预填时可省略 `search`。

```ts
export const quickEntries = {
  quickActions: [
    { id: 'create', title: '新建记录', requiresLogin: true, requiredGrants: ['api.request'] },
  ],
  quickInput: { action: 'create', search: true },
}
```

- 输入「应用名或应用 ID 空格 内容」会生成预填入口。只有声明 `search: true`、已登录且有可用搜索提供器时，才会在当前应用内检索内容。输入「动作标题 空格 内容」只预填。没有对应能力的旧版本仍然可以打开普通入口。
- 应用先判断 `connection.context.params.quickAction`，再读取可选的 `connection.context.params.quickInput`。输入上限为 1024 个 UTF-16 代码单元。应用自行校验并解释参数，显示待确认的内容。应避免因预览和预填直接写入、发送或产生费用。
- 内容搜索使用 `GET /host/search/:appId`，最多 100 个 UTF-16 代码单元。由应用的 `ApplicationSearchProvider` 在当前账号范围内查询。打开经 `POST /host/search/open` 复核权限与目标。旧服务不支持定向搜索时保留新建入口，不会将内容转发给其他应用。
- 需要本机预览时，应用的 shell 模块可导出 `QuickPreview`，由 Mac 入口 `app/src/applications/quickPreviews.ts` 静态装配。同步的 `render(input)` 返回可选的 `detail` 和 `copy`。后者表示可由用户选择复制的结果。可选的 `prefix` 用于本地符号触发，如计算器的 `=`。预览函数应保持纯计算，不读写业务数据或发起网络请求。
- [本地插件](macos-launcher-plugins.md)与应用入口相互独立。插件只能读取自身参数和获准的数据，不能访问宿主的 SDK 会话或应用搜索结果。

### macOS 独立快捷文档窗口

受信任的应用 shell 模块可以将 manifest 中已有的快捷动作注册为文档窗口。以下配置来自[画板的 shell 模块](../apps/whiteboard/shell/src/index.ts)。

```ts
const quickDocument = { action: 'draw', defaultKey: 'Ctrl+Cmd+B', width: 640, height: 460 }
```

窗口大小以点计。用户可以修改快捷键、记住各显示器的窗口大小和位置或指定固定打开大小。入口和文档参数由应用注册。用户在方舟桌面点击应用图标仍然走普通应用窗口。全局快捷键仅在 macOS 客户端进程运行时可用。其他平台使用应用内入口。

快捷窗口可能随时关闭。应在每次完成编辑时异步保存，关闭时仅收尾。不要依赖关闭对话框决定是否保存。菜单栏和快速启动可通过应用自身的 `searchPanel` 注册操作和预览，不要让宿主读取应用业务表。

## 窗口命令与快捷键

应用用 `client.commands.register` 注册一组命令。回调留在应用内，方舟只接收命令标识、标题和可选的快捷键。注册无需阻塞 `ready()`。兼容旧宿主时，可先用 `client.runtime.supports('commands.register')` 探测，保留页面上的普通操作入口。

```ts
import { focusCommandInput } from '@t-box/app-web-sdk'

const group = await client.commands.register([
  { id: 'new', title: '新建', shortcut: 'Mod+Enter', run: create },
  { id: 'search', title: '搜索', shortcut: 'Mod+/', run: () => focusCommandInput(searchInput) },
])
// 可根据 group.conflicts 判断哪些命令只显示在菜单里。
// 页面离开时调用 await group.dispose() 撤销这一组。
```

- 同一窗口最多 32 条。标识在窗口内唯一，限 1–64 个英文字母、数字、下划线、点或短横线。标题最多 40 个字符。标识重复或字段非法会拒绝整组，原有命令保持不变。
- `Mod` 表示 ⌘ 或 Ctrl。当前支持 `Mod+Enter`、`Mod+Shift+Enter`、`Mod+/`、`Mod+S`。同窗口先注册的快捷键优先。后续冲突返回 `{ id, reason: 'duplicate' }`，保留或不支持的组合返回 `reserved`，命令仍可从菜单执行。不同窗口可复用相同快捷键。方舟保留 `Mod+K` 打开全局搜索。
- 快捷键仅在方舟内分发给前台窗口。输入、可编辑区域中仅保留保存快捷键。弹窗、组词、按住不放和已处理的事件不触发命令。WebKit 首次从菜单聚焦受限时，`focusCommandInput` 高亮目标，用户直接打字即可输入，切窗后取消等待。
- 关闭窗口、SDK 连接结束或账号变更时清除注册。再次打开时由新窗口重新注册。


## 用组件打开弹窗

窗口内使用 `useXlosWindowDialog`，宿主桌面使用 `useXlosDialog`。先注册普通 Vue 组件，再用 `get(name)` 或 `getSingle(name)` 取弹窗实例。独立应用通过自己的 `<DialogHost scope="window">` 提供本地容器。

```ts
const dialog = useXlosWindowDialog({ EditRecord })

dialog.getSingle('EditRecord', { maskClose: false })
  .off('saved', reload)
  .on('saved', reload)
  .show({ recordId }, { position: 'right', animName: 'slide-right', maskAnimName: 'fade' })
```

`show(props, opts)` 等待进场完成。组件通过 `emit('saved', value)` 等业务事件回传数据，通过 `emit('close')` 请求关闭。`close()` 等待退场，`beforeClose(() => true)` 可以阻止关闭。组件内可使用 `getXlosDialogInstance(inject('uuid', ''))` 设置关闭守卫。同一个窗口里的同名 `getSingle()` 会复用正在显示的实例。普通 `get()` 每次创建独立实例。容器负责外框、遮罩和动效。

## 安全区与状态栏

内置应用和独立应用都通过 `client.layout` 读取宿主布局。数值单位为 CSS 像素。宿主依据当前窗口的系统安全区计算，转屏和窗口尺寸变化时自动同步。

```ts
const current = client.layout.getSnapshot()
const unsubscribe = client.layout.subscribe((layout) => {
  if (!layout) {
    return
  }
  // safeArea 是系统的原始边距；contentSafeArea 是应用还需要预留的边距。
  drawCanvas(layout.contentSafeArea)
})
// 页面卸载时
unsubscribe()
```

订阅会立即收到当前只读快照，随后仅在安全区变化时通知。宿主尚未完成测量或版本较旧时，快照为 `null`。两组边距都包含 `top`、`right`、`bottom`、`left`。宿主已经处理顶部安全区时，`contentSafeArea.top` 为零。

普通页面可直接使用 CSS，例如 `padding-top: max(8px, var(--tbox-content-safe-top, env(safe-area-inset-top)))`。原始边距变量为 `--tbox-safe-top`，其余三个方向按同一规则命名。

iOS 状态栏背景随前台子应用的页面底色变化，宿主根据亮度切换系统时间和图标颜色。独立应用顶部使用独立色块或图片时，可在自己的 HTML 中声明 `<meta name="theme-color" content="#284960">` 指定状态栏底色。切换主题时可更新此标签的六位十六进制颜色。

## 选取本地图片与文件

业务应用在用户点击按钮时调用 `client.files.selectLocal(options, request?)`，或把它传给 `FileTrigger` 的 `select` 属性。返回值是有文件名、类型、大小和内容的标准 `File[]`。取消选择返回空数组，主动中止则拒绝 Promise。只选取不会调用方舟后端或创建服务器文件；iCloud 或第三方文件提供商可能需要先下载用户选中的原件。需要先压缩、加密、裁切或导入时，可先在本地处理。选完立即存入资源库用 `client.files.pick()`，受业务范围约束的附件用 `client.files.private.pick()`，保留原有权限、配额和返回值。

```ts
const photos = await client.files.selectLocal({ sources: ['photos', 'camera', 'files'], accept: 'image/*', multiple: true })
const [shot] = await client.files.selectLocal({ sources: ['camera'], accept: 'image/jpeg' })
const [backup] = await client.files.selectLocal({ source: 'files', accept: '.json,application/json' })
```

- `accept` 接受逗号分隔的扩展名或 MIME 类型。省略 `multiple` 为单选。iOS 的 `source: 'photos'` 打开照片图库，`'files'` 打开「文件」。省略来源时按类型选择，支持图片和文档的入口可在两者之间选择。
- iOS 用 `sources` 指定本次允许的入口和排列顺序。仅有一个可用来源时直接打开，多个来源时显示菜单。可选值为 `photos`（图库）、`camera`（拍照）、`files`（浏览文件）。`source` 保留用于原有单来源调用，两种参数择一传入。`FileTrigger`、公开上传和私有附件选择也支持这组选项。
- iOS 原生端在用户点「拍照」时才请求相机权限，每次返回一张临时照片，不写入系统相册。相机默认输出 JPEG，限定 PNG 时输出 PNG。设备没有相机或允许的类型不支持相机输出时略去拍照入口。如果没有可用入口或相机未获授权，调用返回错误。
- 通用选图入口使用 `<FileTrigger :select="client.files.selectLocal" :sources="['camera', 'photos']" accept="image/*">`，直接传入 SDK 方法以保留来源探测。电脑 Web、桌面 PWA 和 macOS 点击后直接选文件。只允许图库或拍照与图库组合时，未传 `accept` 默认限制图片。允许其他附件时显式加入 `files`，并用 `accept` 指定完整格式。只有严格要求现场拍摄时才单独指定 `['camera']`，不支持时会报错。
- 移动 Web/PWA 按设备和浏览器文件控件能力提供选项，不按窗口宽度区分。iPad 即使使用桌面网站模式也可选图。点击拍照使用 `capture="environment"` 并只选一张，图库不设置 `capture`。浏览器决定最终界面，不能据此证明照片来自现场拍摄。直接调用多来源 SDK 方法时由系统选择器决定展示的入口。
- iOS 宿主使用 `TBoxFilePicker`。图库与文档都由系统授权用户本次选择的内容。原生临时副本仅在当前读取会话内有效；宿主分块读取后清理，子应用只能拿到文件内容。
- Web/PWA 保留用户点击时的浏览器文件选择器，macOS 新版宿主使用 NSOpenPanel 按 MIME 或扩展名过滤，旧版走 WKWebView 文件控件。选完后 SDK 复核类型、大小和数量。旧版 iOS 壳缺少插件时使用网页选择。各应用共用参数与结果。
- 本地选择每次最多 20 个，每个最多 32 MB，合计最多 100 MB。选完即上传仍为每次最多 10 个、每个最多 10 MB；各应用可设置更小的业务限制。组件卸载时取消还未完成的选择。

## 独立应用入口

```ts
import { connectAppClient } from '@t-box/app-web-sdk'

const { client, context, ready } = await connectAppClient({
  // 名称必须与已发布版本的 clientTools 完全一致。这里注册前端工具，不注册 AI 业务。
  calculator_fill_expression: async (args) => fillExpression(args),
})

const session = await client.auth.ensureSignedIn()
const history = await client.storage.get('calculator.history.v1')
const result = await client.api.invoke('calculate', input, {
  idempotencyKey: operationId,
  signal: abortController.signal,
})

// 完成页面初始化后通知宿主，前端工具此时才可被调用。
ready()
window.addEventListener('pagehide', () => client.dispose(), { once: true })
```

`context` 是此安装的运行绑定：应用 ID、版本 ID、安装代次、应用范围用户标识、运行平台、导航参数、权限和能力列表。它不包含登录 token、真实账号 ID、模型凭证或原生插件对象。

## 内置应用入口

```ts
import { createShellApplication } from '@t-box/app-shell-sdk'

export const application = createShellApplication('calendar')

const session = await application.client.auth.getSession()
await application.client.storage.set('view', 'month')
```

内置模块通过同一个 `AppClient` 使用公共能力。`createShellApplication` 延迟连接宿主；宿主初始化前可以安全导入应用。应用更新、卸载导致旧客户端关闭后，再读取 `application.client` 会获得新的客户端。

当前记账、日历、时间的历史 REST 接口通过 `application.request` / `application.mutation` 保留。它们是**仅适用于编译时可信内置模块的迁移接口**，不是独立 Web 应用的能力。应用在 `module.sdk.restPrefixes` 注册自身接口范围；宿主拒绝跨应用路径、路径穿越和非内置运行类型，并校验安装状态。它们保留原 REST 返回结构及写入幂等行为。

内置模块的账号资料、设置和市场特权仍属于 `app-shell-sdk`；目录独立不等于同源 JavaScript 安全隔离。需要独立发布或接入第三方应用时，使用独立来源的 Web 容器，并把业务 API 注册到应用后端。不要给第三方应用复制这些特权兼容接口。

## 公共接口

| 接口                                           | 用途                                                               |
| ---------------------------------------------- | ------------------------------------------------------------------ |
| `auth.getSession()`                            | 登录状态和应用范围身份；获得 `profile.read` 权限才返回昵称         |
| `auth.ensureSignedIn()`                        | 检查登录状态；未登录返回 `AUTH_REQUIRED`，登录表单由宿主提供       |
| `auth.onChange(fn)`                            | 监听恢复、登录、退出及会话替换；返回取消监听函数                   |
| `api.invoke(method, args, options)`            | 调用当前应用的方法，不接受应用 ID、任意 URL 或 bearer token        |
| `files.pick/upload/read`                       | 按应用与安装代次授权的文件选择、上传、私有读取；需要 files 权限 |
| `database.open` | 本机结构化文档、索引、批量事务、迁移和同宿主窗口变更通知 |
| `db.sync.register` | 按集合注册个人文档离线同步、查询进度、重试与处理冲突 |
| `storage.get/set/remove`                       | 使用宿主来源中按应用与用户隔离的存储；不依赖 iframe 第三方存储权限 |
| `events.subscribe(channel, args, fn, options)` | 订阅已注册通道；返回取消订阅函数；可传 `signal` 和 `onError`       |
| `permissions.list/has`                         | 查询安装时授予的权限；仅用于界面提示，后端仍验证权限               |
| `navigation.open(params)`                      | 导航到当前应用自己的页面                                           |
| `navigation.openWindow(params, title?)`         | 在独立窗口打开当前应用，窄屏通过窗口切换器访问                       |
| `navigation.back()`                            | 当前应用返回宿主                                                   |
| `runtime.getContext/supports/onClose`          | 获取绑定、检测能力、监听安装状态变化或关闭                         |
| `dispose()`                                    | 取消请求、清理监听与订阅、关闭传输；可重复调用                     |

### 登录及生命周期

宿主持有账号 token，并负责请求鉴权。应用不能读取或刷新 token，不能调用公共 SDK 修改全局账号密码或退出其他应用。

账号切换、会话替换、退出时，公共客户端取消旧请求和旧事件订阅；独立容器的连接关闭，必须重新打开。内置客户端可以继续查询新会话，但应重新建立业务订阅。恢复中的 `subject` 为 `null`，只有 `signed_in` 且完成运行绑定后才能使用用户存储。

服务端 `/applications/:id/context` 同时支持内置与独立 Web 应用，每次检查平台、安装状态、授权。独立容器绑定固定的版本和安装代次；版本或代次改变后，旧通道不再继续操作。客户端缓存只能用于显示，不能替代后端鉴权。

独立 Web 应用可以用 `client.runtime.supports('navigation.openWindow')` 判断宿主是否支持新窗口。旧宿主可以保留 `navigation.open(params)` 作为当前窗口内的入口。新窗口获得独立的 SDK 连接、导航状态和弹窗，使用同账号、同应用的数据与权限。只在当前窗口响应用户操作时调用新窗口接口，通过 `params` 传文档 ID 等路由参数。应用可用 `ready({ beforeSystemUpdate })` 或 `beforeunload` 检查当前窗口的未保存状态，关闭前宿主只询问目标窗口。窄屏保留各窗口状态，通过「切换应用」选择窗口。

应用在挂载时读取初始参数，并通过 `client.runtime.onNavigate` 处理后续路由时，可调用 `ready({ persistentNavigation: true })`。宿主会把导航参数发送给原窗口内的运行实例，应用可以保留尚未提交的界面状态。

### 全局搜索

应用服务端可通过 `@t-box/app-server-sdk` 的 `ApplicationSearchProvider` 注册内容搜索。提供方声明应用 ID 和所需的已安装权限，由平台在装配应用服务时注册。即使应用窗口尚未启动，宿主也能调用提供方。

`find(query, limit, context)` 只读取当前账号的内容，返回稳定的内容 ID、标题和可选的简短说明。`resolve(id, context)` 再次核对内容是否仍可访问，并返回当前应用可解析的导航参数。宿主在搜索和打开结果时校验当前账号、安装版本、安装代次与授权。提供方应排除已删除或当前用户不可读的内容。

方舟允许从全局搜索直接打开已安装应用。云端内容需要联网和登录，离线可打开设备当前可用的本地应用。

### 后端调用和写入结果

发布版本声明 `${appId}.${method}` 权限，安装时取得该授权。平台调用网关验证账号、安装版本、代次和方法权限，再把应用范围 `subject` 转发给应用后端。内置后端和独立后端使用同样的调用契约。

请求默认 15 秒超时，可设置 1～120000 毫秒。客户端提供取消机制，但取消或超时不保证服务器已经撤销写入。SDK **不会自动重试写入**；结果未知时，使用原 `idempotencyKey` 查询或重试，不能重新生成操作 ID。

`AppSdkError` 保留 `code`、`message`、可选 `status`，通过 MessageChannel 传输时使用普通结构化对象。业务可以区分权限不足、登录变化、版本失效和网络失败。

### 实时事件

应用负责注册通道名称及业务订阅参数，宿主负责认证、连接、重连和取消。记账应用在自己的模块里注册 `books` 通道，宿主通用层没有账本 ID 解析或账单处理逻辑。

```ts
const stop = await application.client.events.subscribe(
  'books',
  { ledgerId },
  (event) => refreshLedger(event),
  { onError: (error) => showConnectionState(error.code) },
)
// 组件卸载、资源变化时停止旧订阅。
stop()
```

独立 Web 应用还必须获得 `events.${channel}` 权限；仅声明通道不足以授权。现有内置通道使用平台的 WebSocket 认证协议。独立远程后端实现 events 接口，宿主通过带游标的短轮询转接同一个 SDK 订阅接口；默认 5 秒，故障退避最多 60 秒，权限或安装失效即停止。游标和事件去重语义由应用提供，不能假定恰好投递一次。

实时订阅是当前页面的通知通道。AI 持久任务继续由后端执行，遇到前端交互时使用现有任务暂停/恢复机制，不依赖这个页面连接保持打开。

### 文件端口

发布版本显式声明 `files` 权限，升级时由用户授予，旧安装不会自动扩大权限。`client.files.pick({ multiple: true })` 由宿主弹系统选择器，上传后返回资源元数据；`upload(file)` 上传 File 或带 name 属性的 Blob；`read(id)` 返回元数据与 Blob。单文件最多 10 MB、一次最多 10 个，不限制文件扩展名，仍遵守账号总容量限制。通用资源页的上传类型限制与此独立应用端口不同。

宿主拥有登录凭据；应用只得到此用户、此应用、此安装代次的文件授权，不能读取另一个应用的资源。卸载重装后旧代次的文件授权失效，文件本身仍保留在用户资源中。关闭应用或切换账号会取消选择器及未完成请求；已成功上传的文件不会因为后续取消而自动删除。已有应用的专用附件入口保持其领域授权，并未一律迁移为这个通用端口。

重装并授予 `files` 后，用户可在「设置 → 设备权限 → 文件与临时副本」中查看该应用曾获授权且仍归当前账号所有的文件，逐个点击「允许读取」。历史授权列表和恢复操作仅由宿主提供。应用继续用原资源 ID 调用 `files.read`，不能通过 SDK 枚举或自行恢复旧授权。已删除的资源、其他应用的资源、仅上传到宿主且从未授权给该应用的文件均不在范围内。

「清理缓存」释放已完成任务的本机文件副本并回收过期分享。再次预览需要联网并重新鉴权。它保留任务记录、下载断点、用户文档、草稿、业务附件和离线应用包。

### 独立后端执行前交互

需要运行中授权/确认的远程应用，在模块里声明 `interactions`，并在 `remoteApplicationModule(..., { preparation: true })` 启用协议。独立后端实现可选 `prepare(BackendPreparation)`，HTTP 端点为 `POST /prepare`：

1. 平台发送固定调用 ID、应用范围 subject、版本、代次、方法及参数；prepare 不允许写业务数据或触发外部副作用。
2. 后端返回 ready + 可选短期执行 ticket，或 interaction + continuation + 已声明的客户端动作。最多 8 次交互。
3. 宿主先执行动作，随后把回执送到 prepare。密码不得作为回执；前端应向应用授权端点换取绑定资源/操作的短期授权 token。回执、continuation 和执行 ticket 不写模型参数或工具结果。
4. 所有交互完成后，平台重新检查安装和资源授权，才记录工具派发并调用 invoke；ticket 仅通过独立字段 `preparationTicket` 传递。前端缺席时停在派发之前，恢复后重新准备，不重复业务写入。

后端必须验证 ticket 绑定的 subject、generation、releaseId、invocationId、参数摘要及有效期，原子消费并持久化相同调用 ID 的最终回执。不能只在内存里存一个“已同意”。执行阶段发生连接丢失仍进入原有不确定副作用核对流程，平台不会盲目重发写入。已发布旧远程绑定默认不启用 preparation，避免破坏旧服务。

### 独立后端事件

应用实现可选 `events(BackendEventRequest)`，HTTP 端点 `POST /events/poll`，返回 `{ cursor, events }`。批次最多 50 条、整个响应最多 256 KB，游标最多 4096 字符。宿主网关每次验证账号、安装版本、代次和 `events.<channel>` 授权；远程地址与服务凭据只由部署绑定决定，应用前端不能自选 URL。后端自行验证成员/资源权限，事件尽量只带变更 ID。授权或安装失效停止订阅，网络故障保留游标退避重连；应用按事件 ID 幂等刷新。该端口是轮询转接，并非已实现跨进程实时 WebSocket 总线。

### 新应用脚手架

在仓库根目录执行 `pnpm create:application notes 5180`，生成 `apps/notes/{contracts,server,web}`、manifest、build.config 与接入说明。模板包含统一 SDK 登录、文件选择、服务端方法与前端工具示例；拒绝覆盖已有目录。生成后按应用 README 注册组装入口、部署后端绑定，执行 `pnpm apps:workflow` 更新手动发布下拉列表。创建脚手架不会自动安装依赖、迁移数据库、授予权限或发布应用。

脚手架验证会实际编译 contracts/server、执行 Vue 类型检查和 Vite 构建。模板中的示例方法无写入副作用；添加写入前必须自行实现持久幂等回执和安装代次隔离。

## 扩展边界

公共 SDK 统一登录态、调用、事件、存储、导航、文件和生命周期；提醒能力通过 device.reminders 端口由宿主适配。资源密码授权仍由应用自己的权限接口与宿主交互协作，不提供跨应用的万能 token。摄像头、定位等新增设备能力必须单独声明权限与宿主适配，不能把账本或日历业务添加进公共 SDK。

SDK 协议 `APP_SDK_VERSION` 与已有应用发布协议 `APP_PROTOCOL` 分开。本轮为增量扩展，不修改已经发布的不可变版本定义；文件授权表已纳入首次初始化基线；部署时先确认数据库结构与后端版本匹配，新能力要在新发布版本声明。应用和宿主发布时应协同升级 SDK；未知 SDK 版本会明确拒绝连接。

## 验证

- `pnpm test:app-sdk`：公共客户端生命周期、取消、错误、订阅及隔离通信适配器测试。
- `pnpm test:app-platform`：安装、卸载、版本代次、授权、运行上下文和后端隔离集成测试。
- `pnpm check:apps`：应用及公共包依赖边界检查。

## 应用更新发现与提示

宿主使用独立的 `/api/v1/app-market/ws` 平台连接同步应用目录，不依赖 AI socket。连接以消息提交现有登录凭证，服务端校验来源、登录有效性并定期复核会话。凭证不放在 URL。每个 API 进程在有订阅者时每 3 秒批量读取一次已发布目录、这些用户的安装记录与会话状态；指纹变化只推送 `catalog.changed` 和不透明 revision，客户端再读取鉴权目录。因此其他 API/worker 进程发布、安装完成也能被发现；草稿和仅提交审核的版本不会提示更新。通常约 3 秒内同步，属于近实时同步，非零延迟推送。

前端只有一个目录同步器：静默读取不会清空列表或触发加载闪烁；断线以指数退避重连，重新连接、窗口聚焦、联网或切回前台会补查。socket 不可用时，仅在前台每 60 秒补查；安装进行中或系统应用安装失败时，前台每 10 秒静默补查处理进度和既有修复流程。通知后的目录读取若暂时失败，也会每 10 秒补查，避免相同 revision 不再推送而丢失更新。更新不会自动安装、重载或切换正在运行的版本。

应用加载完成并处于前台时，宿主检测其**已安装版本**与已发布版本是否不同（包括管理员回滚到旧版本），避开已打开的表单和密码弹窗后展示更新提示。点击「前往更新」进入 `#/applications/market?appId=<当前应用>`，自动打开应用详情和更新说明，用户确认权限后才更新。选择「稍后」后，同一用户、应用和目标版本在本标签页会话内不再打扰；新版本仍会提示。安装进行中、未安装或安装失败时不会弹版本更新提示。

发布定义可选声明：

```ts
const updatePrompt = {
  mode: 'default', // 缺省使用系统弹窗；custom 使用 SDK 注册的应用弹窗
  title: '发现新版本',
  description: '新版本已上架，前往应用市场查看并更新。',
  confirmText: '前往更新',
  deferText: '稍后',
}
```

管理后台的版本表单可以维护这些字段，定义会随版本入库；Actions 构建提交也会保留应用声明。文案都是纯文本，不接受 HTML 模板、脚本或远程组件。发布版本不可直接修改，需通过新草稿发布。**提示策略在对应版本安装后生效**，最新待安装版本无法替正在运行的旧版本开启尚不存在的自定义 UI。

独立 Web 和内置应用都可使用公共 SDK：

```ts
// 在页面 ready() 前注册；已安装发布定义必须声明 mode: 'custom'。
const stopUpdates = await client.updates.registerPrompt((update, { signal }) => {
  const dialog = showMyUpdateDialog({
    title: `${update.name}有新版本`,
    version: update.version,
    notes: update.releaseNotes,
    onUpdate: () => client.updates.openMarket(),
    onLater: () => dialog.close(),
  })
  signal.addEventListener('abort', () => dialog.close(), { once: true })
  return true // UI 已显示才确认；不要等待用户点击后才返回
})

// 也可以按需查询，无需将版本信息或弹窗注册成 AI 工具。
const available = await client.updates.getAvailable()
// 页面释放时调用 stopUpdates()；client.dispose() 也会自动清理。
```

宿主留出 2 秒等待自定义处理器注册并确认显示。未注册、返回 false、抛错、超时或实例关闭时回退系统弹窗。超时、版本变化、离开应用或切换账号时 SDK 会取消旧提示；应用应按 AbortSignal 关闭自己的 UI，避免迟到弹窗与默认提示重叠。应答绑定应用实例和一次性 promptId，其他应用或旧请求不能隐藏当前提示。`updates.openMarket()` 只能由当前应用打开自身的市场详情，不接受跨应用 ID、任意 URL 或安装指令。

## 独立应用布局

宿主将独立应用 iframe 作为完整视口，移除外层页面 gutter、居中最大宽度和额外底部导航留白。应用正文自行排版；不要通过缩小 iframe 为正文留白，否则 iframe 内的 sheet、遮罩、固定元素也会一起缩进去。

内置 UI 工具包提供 `@t-box/ui-kit/application.css`，导入后在正文根节点使用 `application-frame`：移动端单层 12px 左右留白，桌面端 20px，正文随应用窗口铺开，并兼顾安全区域。此容器只约束正文，不设置 transform、contain 或 overflow 来约束弹层。

```ts
import '@t-box/ui-kit/base.css'
import '@t-box/ui-kit/application.css'
// Vue 根页面：<main class="application-frame">标题与正文</main>
```

`BottomSheet` 已 Teleport 到应用自己的 body，并通过 dialog 顶层绘制；手机端铺满该视口宽度，桌面端保留 560px 面板宽度上限。Modal 和 SidePanel 同样以应用视口定位。应用应在自己的文档内展示标题栏并通过 SDK 返回，让弹层能覆盖标题区域，避免把业务标题留在 iframe 外。兼容原本使用宿主标题栏的应用时，先检查 `context.supportsAppNavigation`，支持才渲染自己的标题栏并调用 `ready({ appNavigation: true })`。宿主收到已验证的就绪消息后隐藏旧标题栏；旧版应用不声明时仍保留返回入口，旧宿主也不会因新版应用而出现双标题。

应用 iframe 的统一沙箱策略允许 scripts、same-origin、forms 和 downloads；`allow-forms` 是 Vue `@submit.prevent` 等本地表单处理收到 submit 事件的必要条件，不能只因应用不使用原生 POST 就禁用它。应用仍使用独立来源，未开放顶层导航和弹出窗口；静态产物服务继续设置 CSP `form-action 'none'`，阻止未被拦截的原生表单跳转。

## 原生设备能力与系统快捷指令

统一 SDK 已增加 `client.device` 和 `client.automation`。应用不引用 Capacitor，也不持有原生凭据；通过宿主完成能力发现、按应用授权、系统权限和动作执行。新接口、声明方式、动作版本、离线边界和 iOS 构建参见 [原生能力与快捷指令](native-capabilities-and-shortcuts.md)。

### 统一能力与权限中心

应用初始化时先调用 `client.runtime.getContext()` 确认宿主能力。统一查询支持原有设备能力名（如 `notifications.post`、`share.present`、`calendar.create`）以及 `camera`、`photos` 和 `files`。原有 `client.device` 入口保留。

```ts
const key = 'notifications.post'
const refresh = async () => renderPermission(await client.capabilities.get(key))
const unsubscribe = client.permissions.onChange(() => {
  void refresh()
})
await refresh()

// 仅在用户主动点击时调用
async function enable() {
  const status = await client.permissions.request(key)
  if (status.fallback === 'settings') {
    await client.permissions.openSettings(key)
  }
  return status
}
// 页面卸载时调用 unsubscribe()
```

- `get` 仅读取状态。分别判断平台支持 `supported`、声明 `declared`、安装授权 `installationGranted`、方舟授权 `authorized`、系统状态 `systemPermission` 和前台要求 `foreground / requiresForeground`。文件和照片由用户选取，`authorized: null` 表示无单独的方舟持久授权。
- `available` 表示当前可以尝试操作。系统状态为 `prompt` 时，实际投递通知或访问日历仍可能请求系统授权。相机可在 iOS 通过 `request` 请求系统权限。用户拒绝方舟确认时本次返回 `reason: 'denied'`，不要循环请求。
- 按 `fallback` 展示选择文件、应用内替代、切回前台、请求授权、设置或升级提示。旧宿主未声明 `device.access` 时返回 `old-host`。缺少应用声明或安装权限时不能靠打开系统设置绕过。
- `openSettings` 打开方舟权限中心，用户再选择对应的系统入口。Web 提示浏览器站点设置路径。iOS 可能只打开设置首页。返回前台或收到变更信号后重新查询，不根据跳转成功推断授权结果。
- `client.permissions.revoke(key)` 撤销当前账号下本应用的方舟授权。相机由操作系统管理，支持时引导到设置。正在等待的相关设备请求以 `DEVICE_PERMISSION_DENIED` 结束，宿主尽可能关闭原生面板。系统权限提示可能继续显示，已经交付给外部应用的内容无法撤回。换账号或重建连接后重新订阅。

### 即时系统通知（iOS、macOS）

子应用声明权限 `device.notifications.post`，内置模块也可通过 `sdk.deviceCapabilities` 声明 `notifications.post`。在用户开启或使用相关功能时发送。能力查询只读取状态，初始化应用时无需申请权限。

```ts
const environment = await client.device.getCapabilities()
const permission = environment.capabilities.find((item) => item.capability === 'notifications.post')
if (permission?.supported && permission.declared) {
  await client.device.notifications.post({ title: '导出完成', body: '你的备份文件已经准备好。' })
}
```

返回 `{ status: 'submitted' }` 表示已向本机通知服务提交。首次使用按当前账号和应用确认授权，系统尚未决定时再申请方舟的通知权限。设备能力的 `authorized` 表示方舟授予该子应用的权限。声明且支持系统通知的应用可通过可选字段 `systemPermission` 查询 macOS 或 iOS 的系统授权。旧宿主可能省略该字段，能力查询不会弹出系统授权框。设备权限页面分别显示系统状态与子应用授权；系统授权等待结束后，提交通知前再次核对应用授权。标题最多 100 个 UTF-16 单元，正文最多 1000，均需包含可见文字。专注模式和系统通知设置决定实际展示。这是运行中主动提交的即时通知，宿主退出后的新消息需要单独建设远程推送。

发布时更新宿主 UI、iOS 包和 Mac 核心。旧壳以能力查询结果为准；应用只在实际使用通知时接入此方法并声明权限。Mac 通知中心的「开启 Mac 系统通知」也可主动申请系统授权，后台收件箱同步只检查已有授权。

### 文件、分享和运行状态

应用只提交操作和内容。宿主按原生桥、浏览器实际能力和本次数据选择实现。窗口宽度只影响布局，iPad 横屏和窄窗口电脑都保留各自的设备能力。

- 保存优先使用原生面板。Web 有保存选择器时选择路径，否则提供下载。系统取消后结束请求。
- 分享文字和分享附件分别检测。Web 预览仅在支持当前文件时显示分享。直接请求分享但不支持时，可由用户另选保存，原分享返回 `false`。
- 剪贴板分别检测富内容读取、纯文本读取、文字写入和 PNG 写入。文字复制不可用时可以手动选中。明确拒绝后不再尝试旧接口。
- 拨号只对有手机特征的 Web 设备提供，原生端以桥接能力为准。系统日历在不支持的 Web 环境通过 `client.capabilities.get()` 和 `client.device.getCapabilities()` 返回 `fallback: 'native-download'`，应用可以明确显示下载引导。未声明或安装授权失效时不提供引导。

| 调用 | 约定 |
| --- | --- |
| `client.files.save(file)`、`client.files.share(file)` | 传标准 File，单个最多 32 MiB。iOS 使用文件导出面板或活动面板，Mac 使用另存为或系统分享。支持的浏览器使用保存选择器或文件分享，其他浏览器保存时使用下载。用户取消返回 false。 |
| `client.files.preview(file)` | 宿主显示图片、PDF 或文本。图片支持放大，PDF 支持翻页和缩放，文本最多预览前 500 KiB，保留原文件供保存。 |
| `client.clipboard.read()`、`client.clipboard.write(value)` | 在业务按钮点击后调用，宿主显示发起应用并请用户确认。支持文字和 PNG，取消读取返回 null，取消写入返回 false。是否允许系统读取由平台决定。 |
| `client.images.process(blob, options)`、`client.images.dataUrl(blob, options)` | 分别返回 Blob 或数据 URL。支持按原图定向后裁切、最大宽高、编码格式和压缩质量；重新编码会丢弃原 EXIF。 |
| `client.lifecycle.subscribe(fn)` | 发布当前快照以及应用切换、最小化和宿主退至后台的变化。状态为 active、inactive、background，返回退订函数。 |
| `client.network.subscribe(fn)`、`client.network.check()` | 区分 offline、unknown、reachable、unreachable。宿主共享服务健康探测，首次订阅不阻塞首屏。 |
| `client.drafts.save(key, value, previousRevision)` | 本机按账号、应用隔离。首次传 null，后续传返回的 revision。冲突时重新读取，用户修改不会被另一窗口旧版本覆盖。 |
| `client.drafts.list()`、`client.drafts.remove(key, revision)` | 列出待同步草稿，或只移除一个指定版本。每个应用最多 100 条，单条编码后最多 190 万字符，还受设备存储上限影响。 |
| `client.drafts.synchronize(write, onError)` | 网络恢复后逐条调用 `write(draft, signal)`。业务写入应传入 `signal`，并用 `draft.revision` 做幂等键。成功后删除对应版本，失败或中断则保留。应用运行实例结束或账号变化时自动取消；应用组件卸载时也可调用 `stop()`。重新打开并启动同步后继续处理保存的版本。 |
| `client.device.notifications.schedule({ key, at, title, body, params })` | at 为带时区的未来时间。同账号同应用同 key 替换这次提醒，cancel(key) 取消。即时通知 post 也可带 params，点击只打开来源应用的内部参数。 |

系统文件导出绑定发起窗口。切窗、关窗、换账号或运行授权被撤销时，宿主取消尚未交付的导出。macOS 和 iOS 宿主启动时会清理上次异常退出留下的导出临时文件。已保存到用户目录或已交给系统分享目标的副本由系统和接收方管理。旧原生壳的系统面板可能需要手动关闭。macOS 13 之前的系统分享菜单也需要手动关闭。

## 应用间协作与打开方式

应用通过公开契约接入「打开方式」。每个接收应用在已安装版本中声明所需权限，用户选中应用后才交付本次内容。宿主按当前账号的有效安装、权限、窗口及注册项筛选候选，并在交付和领取时重新核对。应用列表不依赖宿主维护的应用 ID 清单。

| 内容 | 接收权限 | 匹配规则 |
| --- | --- | --- |
| 文件 | `shares.receive.files` 或仅图片的 `shares.receive.images` | `fileTypes` 匹配 MIME、主类型通配或扩展名。旧版 `receiveFileTypes` 限制继续生效 |
| 网页 | `shares.receive.links` | `linkHosts` 精确匹配 URL 的小写主机名。仅接受 HTTP(S)，不允许内嵌账号密码。单独的 `["*"]` 表示所有网页 |
| 前台动作 | `shares.receive.actions` | `actions` 按动作 ID 精确匹配。发起应用还须获准使用 `actions.call` |

需要支持未启动时打开的应用，在发行契约的 `receivers` 字段写入接收规则。仅希望窗口存活时可接收的应用，将 `receivers` 设为 `"runtime"`，在 SDK 就绪后注册。已有应用省略此字段时沿用原有的分享权限规则。运行时声明不能放宽发行契约。

```ts
const rules = {
  fileTypes: ['application/pdf', '.pdf'],
  linkHosts: ['docs.example.org'],
  actions: ['annotate'],
}

if (await client.runtime.supports('cooperation.register')) {
  const unregister = await client.cooperation.register(rules)
  // 在窗口不再接收时调用 await unregister()
}
```

同一窗口重复注册会替换旧规则，旧注销函数不会移除新注册。多个窗口匹配时每个应用只展示一次，交付绑定匹配的窗口。撤权、关窗和换账号会清理运行时注册。需要持久化的接收能力应使用发行契约。

发起方在用户操作后调用一次下面的任一入口。返回 `true` 表示用户确认并发起交接，业务完成状态由接收方管理。取消选择返回 `false`，中断可传入第二个参数 `{ signal }`。旧宿主可通过 `client.runtime.supports('cooperation.openWith')` 探测，文件和链接可分别退回 `client.files.preview(file)`、`client.links.openWith(url)`。

```ts
await client.cooperation.openWith({ file })
await client.cooperation.openWith({ url: 'https://docs.example.org/view' })
await client.cooperation.openWith({ action: { id: 'annotate', params: { title: '会议记录' } } })
```

每次只交接一种内容。文件限一个、最大 16 MiB，接收方获得选中文件的副本，没有目录访问权。动作 ID 以小写字母开头，可包含小写字母、数字、下划线和连字符，最长 64 字符。参数限 16 个字符串字段，序列化后不超过 4096 个字符，确认面板展示全部参数。动作通过 `client.incomingShares.take()` 返回的 `action` 交给前台页面，应用自行校验参数并确认业务操作。需要有返回值、幂等写入的服务端调用继续使用 `client.actions.call`。

具备入站分享能力的应用在 release.permissions 声明 `shares.receive.text`、`shares.receive.images` 或 `shares.receive.files`。宿主按已安装版本过滤，用户选中后才交付。在首次挂载及 runtime.onNavigate 回调中调用 `client.incomingShares.take()`，保存成功后调用 `acknowledge(id)`。接收前只处理当前账号和目标应用的份额。iOS 分享扩展先暂存文件，下次打开方舟时选择应用；Mac 使用系统「服务 → 发送到方舟」，支持 Web Share Target 的已安装 PWA 使用系统分享菜单。单次最多 10 个文件、总计 16 MiB。

应用可以在发行契约中声明 `receiveFileTypes`，例如 `["image/*", "application/pdf", ".ics"]`。支持完整 MIME 类型、主类型通配和文件扩展名。声明必须同时具备 `shares.receive.images` 或 `shares.receive.files`，宿主还会检查已安装授权。每个待交付文件都必须匹配至少一项；未声明类型的旧版本继续按原授权匹配。

系统菜单的「我的文件」和 AI 中心的同名入口共用账号文件库。目录、最近使用、收藏和回收站由宿主管理。应用声明接收类型后，用户可以在文件详情选择「打开方式」。应用只会收到当前选中的单个 `File`，没有资源凭据、父目录、列表或其他文件的访问权限。撤权阻止后续领取，无法收回已交付的字节。

目录移动和回收站恢复保留文件 ID。复制生成独立文件并计入容量，私有副本沿用私有存储。回收站保留原附件引用且占用容量，永久删除才会移除原文件。文件管理需要联网，不依赖个人文档离线同步。部署前运行 `pnpm db:init` 创建目录元数据表，原有文件默认归入根目录。

宿主附件预览的「打开方式」沿用 `incomingShares`。宿主只交付当前预览的一个文件，最多 16 MiB。目标应用的安装版本必须声明并已获准接收该文件，交付与确认时重新核对账号、版本及安装代次。`incomingShare=1` 是宿主的导航标记，业务路由无需声明该参数。取消选择、切换账号或接收应用被撤权会清除宿主持有的待交付文件。关闭接收窗口也会清理本次「打开方式」的待交付文件。

临时交付从接收起有效 10 分钟。系统分享按源端暂存时间计算，旧原生端未提供时间时从宿主首次读取起计时。选择应用、启动失败返回、等待签收都不会延长有效期。到期后不能再取件或确认，宿主释放内存引用并请求删除暂存包，挂起时在恢复后检查。已交付给应用的字节、用户另存的文件以及持久化附件不受该期限控制。

使用鼠标或触控板的桌面工作区可在 `client.files.preview(file)` 打开的附件预览中选择「拖放到其他应用」。把文件拖到另一个已打开窗口，宿主会标出可接收窗口，松手后由用户确认接收应用。窗口被遮挡、使用触控或当前环境无法拖放时，仍可使用「打开方式」。

前台应用可在用户操作时调用 `client.links.openWith(url)`，并用 `client.runtime.supports('links.openWith')` 兼容旧宿主。宿主接受 HTTP 和 HTTPS 链接，列出安装版本已声明且获准使用 `shares.receive.links` 的应用。用户确认后，目标应用通过 `client.incomingShares.take()` 读取 `url`，处理成功后调用 `acknowledge(id)`。`openWith` 发起方收到 `true` 表示方舟已打开所选接收应用，用户取消选择返回 `false`。默认应用按本机账号保存，列在首位，每次打开仍需确认。撤权后该应用从候选列表移除。

### 应用间动作

发起应用在安装版本的 `permissions` 声明 `actions.call` 并取得授权。兼容旧宿主时可先用 `client.runtime.supports('actions.call')` 探测，然后在前台调用 `client.actions.list()`。结果包含其他已安装应用的动作、契约版本与参数结构。

接收应用复用已有 `actions` 注册。本地可信后端在 `ApplicationBackend.actions` 声明，远程应用使用 `AppRelease.actions`。跨应用调用需要显式设置 `crossApplication: true`，接收应用须获得 `应用ID.动作ID` 安装授权。写动作还需注册对应的服务端处理器。`background` 继续控制系统快捷指令。

```ts
const actions = await client.actions.list()
const action = actions.find((item) => item.appId === 'calculator' && item.id === 'calculate' && item.version === 1)
if (action) {
  const result = await client.actions.call({
    appId: action.appId,
    actionId: action.id,
    version: action.version,
    arguments: { kind: 'basic', values: { expression: '(7+5)*3', angle: 'deg', ans: '0' } },
  })
}
```

方舟在交付前显示发起应用、接收应用、动作和将发送的参数，每次由用户确认。等待确认时切窗、关窗、换账号或按取消会终止调用。服务端在派发时复核当前账号、双方安装代次和授权。接收应用按自己的参数契约校验输入并返回结果。

#### 写动作

接收应用声明 `effect: 'write'`，为参数的 `inputSchema.properties` 填写可读的 `title`。应用服务端导出 `ApplicationWriteAction<EntityManager>`，经平台的 `applications.writes.register()` 注册。应用 ID、动作 ID、版本均需与声明一致。处理器负责校验业务参数，只使用传入的事务写入，返回调用方所需的最少信息。此方式支持未打开窗口的接收应用，需要登录并联网。

```ts
const idempotencyKey = crypto.randomUUID()
const result = await client.actions.call<{ eventId: string }>({
  appId: 'calendar',
  actionId: 'create-event',
  version: 1,
  idempotencyKey,
  arguments: {
    title: '项目会议',
    start: '2026-12-15T10:00',
    end: '2026-12-15T11:00',
    timezone: 'Asia/Shanghai',
  },
})
```

每个写操作使用 8–80 位字母、数字、下划线或连字符组成的独立标识。请求超时或结果不确定时，使用原标识和原参数重试。相同标识和参数返回原结果，改变参数会得到 `409 IDEMPOTENCY_CONFLICT`。明确发起新操作时再生成新标识。服务端在事务内锁定双方安装记录并复核权限，复用结果也需通过校验。确认前取消不会发送写请求，已经提交的事务不会因关闭窗口而撤销。

### 通用后台任务

应用通过 `client.runtime.supports('tasks.upload')`、`tasks.download` 或 `tasks.start` 探测宿主接口。调用仍需当前账号登录、联网、有效安装和对应授权。旧宿主可回退到应用原有的前台调用。

```ts
const unsubscribe = client.tasks.onChange((rows) => renderProgress(rows))
const id = await client.tasks.upload(file)
const saved = await client.tasks.wait<{ id: string }>(id)
const downloadId = await client.tasks.download(saved.id, file.name)
// 页面卸载时停止订阅，任务归宿主管理
unsubscribe()
```

#### 同一业务操作只由一个客户端执行

普通手动文件任务留在发起设备，不随消息同步到其他设备。处理任务由服务端执行。同一事件可能由多个客户端提交时，三个任务接口均应传入稳定的 `{ operationId }`，不能各自生成随机数。先检查具体任务能力和 `tasks.submitOnce`，缺少任一项时不要自动降级为普通任务。

```ts
if (await client.runtime.supports('tasks.submitOnce') && await client.runtime.supports('tasks.download')) {
  const taskId = await client.tasks.download(fileId, name, { operationId: `export:${eventId}` })
  const task = await client.tasks.get(taskId)
  // 等待接手时为 queued。通过任务状态订阅跟踪，不要换一个操作标识再提交。
}
```

- 操作标识为 1–160 个字符，以英文字母或数字开头，还可包含 `_`、`.`、`:`、`-`。同一账号、应用和安装代次共用一个命名空间，区分大小写。一个事件有多个独立步骤时，每步使用不同的标识。
- 共享上传和下载由服务端分配执行权。持有者每 15 秒续约，分片请求也续约。服务端 60 秒未收到续约时，已加入同一操作的在线客户端可自动接手。等待者每 3 秒查询一次，不占本机执行名额。后台冻结、网络延迟、队列繁忙都会延长等待。
- 上传要求文件名、大小和 SHA-256 相同，接手端需有原文件。服务端校验分片、合并并提交。文件授权、任务完成和站内通知同事务写入。API 重启或分片缓存失效后从服务端返回的位置重传，已提交的文件不再创建。下载以文件 ID 匹配，接手端从自己的断点读，只有用户明确加入的设备才下载。未参与的设备可在任务中心看到最近一天最多 30 条共享传输摘要，不会自动取得文件或执行参数。
- 旧设备恢复时重新认领。执行中的任务显示进度，已完成的任务返回文件元数据，不再上传或下载。每次接手递增执行代次，过期凭据不能提交、续约或取消。已完成与已取消的操作标识不可复用。等待者退出仅影响本机，执行端在线取消需服务端确认，离线取消仅停止本机。
- 无分片能力、仅本机可访问的输入、旧版认领记录和无法判断外部副作用的处理任务不跨设备自动重放。此类操作仍保留首次认领，先核实结果再手动重试，外部服务须按业务键保证幂等。普通手动任务仍为本机任务。
- 同一浏览器的标签页通过 Web Locks 协调本机任务恢复。不能安全加锁的浏览器不自动重放历史任务。通知只展示消息，不触发执行。共享传输完成通知按账号去重，系统提醒仍按设备授权和偏好投递。
- 部署时先执行 `pnpm db:init` 应用新增扩展，再更新 API、宿主和使用新参数的应用。旧客户端不会自动获得跨端去重能力。

#### 任务生命周期

- 发起、取消和重试需在应用前台进行。文件任务使用已有的 `files` 权限，下载仅接受当前应用有权读取的资源 ID。下载完成表示文件已传到宿主，用户可在任务中心预览或另存为。
- `tasks.list()` 获取当前应用的任务摘要，`tasks.onChange()` 在应用调用任务接口建立观察后推送摘要。摘要不含文件、结果或执行函数。通过 `tasks.get(id)` 查询单项，或用 `tasks.wait(id)` 等待结果。失败抛出 `TASK_FAILED`，取消抛出 `REQUEST_CANCELLED`。使用 `tasks.cancel(id)` 和 `tasks.retry(id)` 控制任务，只有失败的任务可以重试。
- 应用服务端通过 `ApplicationBackend.processing` 注册任务名称、所需方法和执行函数。客户端的 `ClientApplicationModule.sdk.backgroundTasks` 仅注册对应名称、标题、方法及结果导航。宿主先验证安装代次、版本、授权和平台，再提交执行凭据，重复提交相同操作返回同一任务编号。进度百分比对应处理阶段，不估算剩余时间。
- 电商助手示例使用 `client.tasks.start('optimize', input, { operationId })` 发起临时商品优化。回执未确认时，同一页面重试相同输入沿用原操作标识。收到任务编号后只查询该编号的进度和结果。再次主动提交是新的计费操作。结果入口只传任务 ID，应用通过 SDK 读取结果。新任务类型不需要在桌面组件中添加业务分支。
- 每个应用同一账号、安装代次和版本最多同时执行 3 个服务端处理任务。文件队列本机并发上限为 3。列表每应用最多 10 项，宿主共 20 项。关闭窗口、退出登录或换设备不取消已提交的服务端处理。切换账号和撤权清除本机视图，再次读取和进入下一处理阶段时复核授权。
- 文件任务由本机 IndexedDB 保存断点，关闭方舟后暂停。服务端处理任务不向本机任务日志写入输入或结果。在线客户端查询进度，完成后按编号读取结果。iPhone 和 iPad 原生端不提交、查询或展示这些任务。
- 未完成的下载从已确认的分片继续，断网后等待联网。服务端支持按字节偏移读取，每段最多 1.5 MiB，旧服务端返回整个文件时按整文件接收。预览已恢复的结果时重新鉴权并按资源 ID 获取文件。
- `client.tasks.upload` 在开始执行时把原文件副本和 SHA-256 保存到宿主 IndexedDB，单文件仍限 10 MiB。按 512 KiB 顺序上传，每次恢复先查询服务端确认的位置。完成、取消或移除时清掉本机任务副本。失败任务保留副本供手动重试。没有成功保存副本的任务重启后需重选原文件，宿主核对名称、大小和已有摘要。
- 首次查询遇到不支持分片的旧接口（404、405）或没有 Web Crypto 时按整份上传。整份上传中断不自动重放，先检查结果再重试。已使用分片的任务不会静默改为整份上传。普通文件和业务附件接口保持原有行为。
- 分片与账号、应用、安装代次、上传标识、文件名、大小及摘要绑定。服务端每次复核授权，按整文件摘要校验后在同一事务中登记资源和授权。最后一次响应丢失时复用已提交结果。取消尽力清除临时分片，无法撤销已经完成的提交。
- 未提交的分片缓存在单个 API 进程内，每账号最多 4 个、每进程 24 个，最后一次接收后 30 分钟过期。多进程部署应将同一上传路由到同一进程。缓存过期或服务重启后可能从零重传，连续丢失进度会停止并提示重试。建议先更新 API 再更新宿主。
- Web 标签页冻结、macOS 休眠和 iOS 后台挂起均可能暂停任务。未使用系统后台传输服务。回到前台或收到联网事件时重新调度等待网络的文件任务。在线但连接异常时最多自动重试 3 次，间隔 1.5、3、6 秒。失败任务保留手动重试入口。
- 临时处理结果自提交起保留 30 分钟，到期后不能读取，定时清除内容并保留防重记录。执行实例每 15 秒续期，租约有效期 60 秒。服务启动时及每 15 秒检查过期租约，标记任务为中断，拒绝迟到的结果写入。升级前无租约的任务沿用 11 分钟超时。中断后同一操作标识仅查询原任务，不自动重放计费请求。取消不退回已产生的外部用量，重新提交前先核实结果。
