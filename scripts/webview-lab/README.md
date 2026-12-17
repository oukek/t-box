# Apple 独立容器实验

仅供本机调试。验证程序包含私有 PID 读取、故意阻塞及定向终止计算器内容进程的测试，禁止打入正式包。使用独立测试设备和全新实验进程。不要并行操作同一个实验目录。详见[测试口径与结果](../../docs/webview-isolation-lab.md)。

在 Apple Silicon Mac 的仓库根目录执行，使用已经装好依赖的工作区与 Xcode。

```sh
out=$(mktemp -d)
node scripts/webview-lab/build.mjs "$out"
bash scripts/webview-lab/build.sh "$out"
"$out/mac.app/Contents/MacOS/Lab" &
lab=$!
sleep 2
python3 scripts/webview-lab/verify.py "$lab" "$HOME/Documents/ark-lab"
kill -TERM "$lab"
```

模拟器需提前启动，把目标设备 UDID 赋给 device。卸载命令仅清理本实验包。

```sh
bundle=cn.tboxos.webviewlab
xcrun simctl install "$device" "$out/ios.app"
data=$(xcrun simctl get_app_container "$device" "$bundle" data)
lab=$(xcrun simctl launch "$device" "$bundle" | awk '{print $2}')
sleep 3
python3 scripts/webview-lab/verify.py "$lab" "$data/Documents/ark-lab"
xcrun simctl uninstall "$device" "$bundle"
```

看到 pass 表示完成。测试目录会保存输入、恢复点和命令结果，仅使用测试数据。若 PID 共享，脚本会在终止进程前停止，需记录实际分配。测试桥接只实现本实验所需的最小协议。
