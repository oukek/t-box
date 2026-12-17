# 双容器 SDK 验收

从仓库根目录运行。使用已安装的工作区依赖和现有 Capacitor 公开应用索引 `capacitor/www/tbox-bundled-applications.json`。干净检出时先按项目原生构建流程生成并复制 Web 资源。请使用独立临时目录和测试浏览器配置，验证入口会切换本地测试账号。

```sh
out=$(mktemp -d)
node scripts/runtime-lab/build.mjs "$out"
bash scripts/runtime-lab/build.sh "$out"
python3 -m http.server 5963 -b 127.0.0.1 --directory "$out"
```

- Web 打开 http://127.0.0.1:5963/ 并保持可见，检查 window.results。
- macOS 启动临时目录的 mac.app，检查 ~/Documents/ark-runtime-check.json。
- iPhone、iPad 各使用已启动的测试模拟器，将 device 设为设备 UDID 后运行以下命令。

```sh
bundle=cn.tboxos.runtimelab
xcrun simctl install "$device" "$out/ios.app"
xcrun simctl launch "$device" "$bundle"
data=$(xcrun simctl get_app_container "$device" "$bundle" data)
cat "$data/Documents/ark-runtime-check.json"
```

结果会持续覆盖，等到 done 为 true 或 error 非空。完成后可用 `xcrun simctl uninstall "$device" "$bundle"` 清理验证包。首屏在后台时先记录休眠，切回前台才继续。保持前台时四端均应有 50 条通过记录。测试通过 SDK 的导航事件驱动应用，使用请求观察器采集结果，不替代宿主授权应答。host.txt 和 client.txt 仅由验证构建注入，不进入正式应用包。
