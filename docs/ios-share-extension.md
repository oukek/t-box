# 方舟 iOS 分享扩展 · 首次签名与上传准备

**你这次要加的是 iPhone 分享菜单里的「发送到方舟」。** 这段功能随方舟一起安装，Apple 要给它单独签名。项目已经写好了它的 ID：`cn.tboxos.ark.share`。你只要去 Apple Developer 把这个名字登记一次。App Store Connect 里继续用已有的方舟。

| 在 Apple 网站看到的对象 | 本项目要填的值 | 这次做什么 |
| --- | --- | --- |
| 方舟主应用（App ID） | `cn.tboxos.ark` | 已有，打开它改配置 |
| 分享扩展（App ID） | `cn.tboxos.ark.share` | 新建，让 Apple 能给“发送到方舟”签名 |
| 共享群组（App Group） | `group.cn.tboxos.ark` | 新建，然后给上面两个 ID 都勾上它，让方舟能读到分享的内容 |

#### 第 1 步　在 Apple 建一个共享群组

1. 打开 [Apple Developer → Identifiers](https://developer.apple.com/account/resources/identifiers/list)，登录上次给方舟打 iOS 包的 Apple 账号。如果右上角有团队选择器，选团队编号 **8BQ285B3J2** 对应的团队。
2. 点列表标题 **Identifiers** 旁边的 **＋**。
3. 在类型列表选 **App Groups**，点 **Continue**。
4. **Description** 填 `TBox Ark Shared Group`。
5. **Identifier** 填 `group.cn.tboxos.ark`。如果输入框左侧已固定显示 `group.`，框里只填 `cn.tboxos.ark`。
6. 点 **Continue**。确认页面显示的完整值正好是 `group.cn.tboxos.ark`，点 **Register**。

**完成标志**：回到 Identifiers，把右上角类型筛选切到 **App Groups**，能找到 `group.cn.tboxos.ark`。如果之前已经建过且能在这个团队找到，直接做第 2 步。[Apple 群组注册说明](https://developer.apple.com/help/account/identifiers/register-an-app-group/)

#### 第 2 步　在 Apple 创建「分享扩展」的 ID

1. 打开 [Apple Developer → Identifiers](https://developer.apple.com/account/resources/identifiers/list)。把类型筛选切到 **App IDs**。如果列表里已有完整的 `cn.tboxos.ark.share`，直接做第 3 步。
2. 点 **＋**。这次选 **App IDs**，点 **Continue**。
3. 到 **Select a type** 页面，选 **App**，点 **Continue**。“分享扩展”在这里也选 **App**。
4. **Description** 填 `TBox Ark Share Extension`。
5. 在 **Bundle ID** 区域选 **Explicit**。在右侧输入框粘贴 `cn.tboxos.ark.share`。如果页面让你选平台，保留包含 **iOS** 的选项。
6. 点 **Continue**，核对 Bundle ID 最后有 **.share**，点 **Register**。下一步再配置群组。

**完成标志**：App IDs 列表里能分别找到 `cn.tboxos.ark` 和 `cn.tboxos.ark.share`。如果提示标识符已占用，但在当前团队找不到，先核对第 1 步的团队编号；不要临时改一个 ID，打包脚本会核对这个固定值。[Apple App ID 注册说明](https://developer.apple.com/help/account/identifiers/register-an-app-id/)

#### 第 3 步　给主应用勾上群组

1. 点这个直达入口：[打开 Apple Developer 的 Identifiers 列表](https://developer.apple.com/account/resources/identifiers/list)。登录后看左侧，选中 **Identifiers（标识符）**。如果现在看到的是描述文件名称，先点左侧的 **Identifiers**。
2. 看右侧列表上方的类型筛选，选 **App IDs**。在列表的 **Identifier** 一列找到完整值 `cn.tboxos.ark`，点这一行的应用名称。此时应看到这个 App ID 的编辑页面。
3. 按 Mac 键盘 **⌘F**，输入 `App Groups`，找到 **Capabilities** 列表中写着 **App Groups** 的那一行，按 **Esc** 收起查找。
4. **第一个勾**：点这一行左侧的小方框。如果已经有勾就保留。主应用原有的 **Associated Domains** 也保持勾选。
5. 在 **App Groups** 同一行点 **Configure**（已配置过时可能显示 **Edit**），打开群组表。
6. **第二个勾**：在群组表找到完整标识符 `group.cn.tboxos.ark`，点它左边的方框。点 **Continue → Save**。弹出确认框就点 **Confirm**。
7. 如果群组表里没有这条记录，点 **Create App Group**，按第 1 步注册群组，再回到这里选择。

**完成标志**：重新打开 `cn.tboxos.ark`，点 App Groups 旁的 **Edit**，刚才的群组仍然是选中状态。[Apple 能力配置说明](https://developer.apple.com/help/account/identifiers/enable-app-capabilities/)

#### 第 4 步　给分享扩展也勾上同一个群组

1. 回到 [Apple Developer → Identifiers](https://developer.apple.com/account/resources/identifiers/list)，这次点标识符**以 .share 结尾**的 `cn.tboxos.ark.share`。
2. 勾选 **App Groups**，点右侧 **Configure** 或 **Edit**。如果按钮还不能点，先 **Save → Confirm**，重新打开这条扩展 ID。
3. 勾选 `group.cn.tboxos.ark` → **Continue → Save**。出现确认框就点 **Confirm**。

**完成标志**：重新打开扩展 ID，在 **App Groups → Edit** 里也能看到同一个群组已勾选。到这里才开始下载描述文件，否则文件里可能还没有群组权限。

#### 第 5 步　编辑上次成功打包的主应用描述文件

1. 完成上面两个 ID 的 App Groups 绑定后，打开 [Apple Developer → Profiles](https://developer.apple.com/account/resources/profiles/list)，搜索 `TBox iOS App Store Distribution`。
2. 点名称末尾带 **Distribution** 的那一行，确认 App ID 是 `cn.tboxos.ark`，点 **Edit**。上次上传成功的 [iOS 1.0.0 (3) 构建](https://github.com/oukek/t-box/actions/runs/47248628968) 内嵌的是这一份。名称相似的 `TBox iOS App Store` 本地旧文件关联了另一张 iPhone Distribution 证书。
3. 保留原来的证书选择和描述文件名称。如果页面要求重选，按你之前看到的两个选项，选 **shaoxiong yu (Distribution) — For use in Xcode 11 or later**。这张证书的完整名称为 `Apple Distribution: shaoxiong yu (8BQ285B3J2)`，序列号是 `56715169E6073BDC219C01121A7224BF`。成功 IPA 内嵌证书的 SHA-1 是 `B4912AF2E9D06B231350F12CFC9FEF1C65432DBD`。
4. 点 **Generate** 重新生成，再点 **Download**。旧的本地文件没有新加的 App Groups 权限，这里要用刚下载的文件。[Apple 重新生成描述文件的步骤](https://developer.apple.com/help/account/provisioning-profiles/edit-download-or-delete-profiles/)
5. 在 Mac 的 Finder 打开 **下载**，选中刚下载的文件，按回车改名为 `App.mobileprovision`。如果 Finder 隐藏扩展名，只输入 `App`。

**完成标志**：终端执行 `ls -l "$HOME/Downloads/App.mobileprovision"`，能看到刚下载的文件。如果 Apple 列表里确实找不到原记录，可点 **＋ → Distribution → App Store Connect**，用主 App ID 和上面这张证书新建一份，再下载。[Apple 创建描述文件的步骤](https://developer.apple.com/help/account/provisioning-profiles/create-an-app-store-provisioning-profile/)

#### 第 6 步　生成并下载分享扩展的描述文件

1. 再打开 [Apple Developer → Profiles](https://developer.apple.com/account/resources/profiles/list)，点 **＋**。
2. 选 **Distribution → App Store Connect → Continue**。
3. 在 **App ID** 下拉框选 `cn.tboxos.ark.share`，点 **Continue**。
4. 选 **shaoxiong yu (Distribution) — For use in Xcode 11 or later**，也就是第 5 步主应用用的同一张 Apple Distribution 证书，点 **Continue**。
5. **Provisioning Profile Name** 填 `TBox Ark Share App Groups`。点 **Generate → Download**。
6. 在 Finder 的 **下载**里把这次的文件改名为 `Share.mobileprovision`。如果 Finder 隐藏扩展名，只输入 `Share`。

**完成标志**：终端执行 `ls -l "$HOME/Downloads/"{App,Share}.mobileprovision`，能看到两行文件。下面两条复制命令可以在任意目录执行。

#### 第 7 步　把主应用文件放到 GitHub

1. 打开 [方舟仓库 → Settings → Environments](https://github.com/oukek/t-box/settings/environments)，点 **ios-release**。
2. 找到 **Environment secrets**，在已有的 `IOS_PROFILE_BASE64` 右侧点铅笔图标。
3. 在 Mac 终端复制执行：`base64 -i "$HOME/Downloads/App.mobileprovision" | pbcopy`。终端通常没有输出，内容已经在剪贴板里。
4. 回到刚才的 GitHub 页面，点 **Value** 输入框，按 **⌘V**，点 **Update secret**。如果列表里没有这个名称，点 **Add environment secret**，**Name** 填 `IOS_PROFILE_BASE64`，粘贴后点 **Add secret**。

#### 第 8 步　把扩展文件放到 GitHub

1. 留在同一个 **ios-release → Environment secrets** 页面，点 **Add environment secret**。
2. **Name** 填 `IOS_SHARE_PROFILE_BASE64`。如果它已经存在，直接点这一行的铅笔图标。
3. 在 Mac 终端执行：`base64 -i "$HOME/Downloads/Share.mobileprovision" | pbcopy`。
4. 回到 GitHub，在 **Value** 输入框按 **⌘V**，点 **Add secret**；编辑已有记录时点 **Update secret**。

**完成标志**：列表同时显示 `IOS_PROFILE_BASE64` 和 `IOS_SHARE_PROFILE_BASE64`。本次沿用上次成功上传时的 P12、证书密码、团队编号和 Apple 上传密钥。

#### 第 9 步　核对本次上传号码

1. 打开 [App Store Connect → Apps](https://appstoreconnect.apple.com/apps)，点已有的**方舟**。
2. 点顶部 **TestFlight**，左侧选 **iOS**。查看 **Build Uploads（构建版本上传）** 和版本 **1.0.0** 的记录，正在处理的上传也要看。
3. 如果最高号码是 **3** 或更小，本次用 **4**，直接做第 10 步。
4. 如果已经有 **4** 或更高，在项目根目录打开 `release-plan.json`。找到 `"ios"` 里面的 `"buildNumber": 4`，把数字改为你看到的最大值加一。例如最大值是 5，就填 **6**。保留 `"version": "1.0.0"` 和 `"upload": true`，保存。把本批操作单中的构建号同步改为新值。

**完成标志**：工作台「发布计划」顶部显示的 iOS 号码，比 Apple 上已有的最大号码大。[Apple 构建记录说明](https://developer.apple.com/help/app-store-connect/manage-builds/view-builds-and-metadata/)

#### 第 10 步　回工作台开始发布

1. **如果这台 Mac 已经用工作台成功发过上一版**：打开现有工作台 → **发布计划**，继续工作台操作单的“在发布计划页确认”。这一步就结束了。
2. **如果是第一次在这台 Mac 使用发布工具**：在终端执行 `cd /Users/codebear/ios-app/t-box`。输入 `gh auth login`，依次选择 **GitHub.com → HTTPS → Login with a web browser**；如询问是否给 Git 使用该账号，选 **Yes**。按终端提示在浏览器登录。
3. 执行 `cp -n .env.release.example .env.release.local`，再执行 `open -e .env.release.local`。在 `TBOX_RELEASE_ADMIN_USER=` 后填方舟管理后台账号，在 `TBOX_RELEASE_ADMIN_PASSWORD=` 后填对应密码。保留模板里的生产地址，按 **⌘S** 保存。
4. 在项目根目录执行 `pnpm workbench`，打开终端显示的本地网址，点 **发布计划**。按本批操作单继续。

上传完成后，在 TestFlight 安装本次构建。从「照片」选择图片，点「分享 → 更多 → 发送到方舟」。打开方舟，选备忘录，确认图片已经保存。
