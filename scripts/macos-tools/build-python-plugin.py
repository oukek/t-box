"""Build a launcher module from Python source without importing the plugin."""

import argparse
import ast
import json
import re
from importlib import metadata
from pathlib import Path
from tempfile import TemporaryDirectory

try:
    from pscript import JSError, py2js
except ImportError:
    raise SystemExit("请先在独立虚拟环境安装 scripts/macos-tools/requirements-launcher.txt")


class PluginTypes(ast.NodeTransformer):
    """Remove IDE-only annotations. Never resolve imports or evaluate a type."""

    def visit_FunctionDef(self, node):
        node.returns = None
        return self.generic_visit(node)

    def visit_arg(self, node):
        node.annotation = None
        return node

    def visit_AnnAssign(self, node):
        if node.value is None:
            return None
        return ast.copy_location(ast.Assign(targets=[node.target], value=node.value), node)


def compile_module(source):
    tree = ast.parse(source, filename="main.py")
    # The SDK is a static stub, not a Python package loaded by the compiler.
    # Keep the legacy global ark syntax and reject nested, relative or aliased imports.
    for node in list(tree.body):
        if (isinstance(node, ast.ImportFrom) and node.module == "sdk" and node.level == 0
                and len(node.names) == 1 and node.names[0].name == "ark" and node.names[0].asname is None):
            tree.body.remove(node)
    if any(isinstance(node, (ast.Import, ast.ImportFrom)) for node in ast.walk(tree)):
        raise ValueError("只支持单文件 Python 子集，仅允许顶层 from sdk import ark")
    functions = {node.name for node in tree.body if isinstance(node, ast.FunctionDef)}
    if "search" not in functions:
        raise ValueError("请在 main.py 中定义 search(query, context)")
    exports = ["search"]
    if "on_action" in functions:
        exports.append("on_action as onAction")

    # Pass text, never a Python module or function object. Only QuickJS runs it.
    result = py2js(ast.unparse(PluginTypes().visit(tree)), docstrings=False)
    unknown = sorted(name for name in result.meta["vars_unknown"] if not name.startswith("ark."))
    if unknown:
        raise ValueError("未定义或无法在插件中使用的名称：" + "、".join(unknown))
    license_text = metadata.distribution("pscript").read_text("licenses/LICENSE")
    if not license_text:
        raise ValueError("未找到 PScript 许可说明，请使用指定版本")
    return f"/* PScript\n{license_text}*/\n{result}\nexport {{ {', '.join(exports)} }}\n"


def read(folder, name, limit):
    path = folder / name
    if path.is_symlink() or not path.is_file() or not 0 < path.stat().st_size <= limit:
        raise ValueError(f"{name} 文件无效或超过大小限制")
    return path.read_text(encoding="utf-8")


def build(folder, output):
    manifest = read(folder, "plugin.json", 16 * 1024)
    config = json.loads(manifest)
    if not isinstance(config, dict) or config.get("runtime") != "javascript" or config.get("entry") != "main.js":
        raise ValueError("plugin.json 请使用 javascript 运行时和 main.js 入口")
    code = compile_module(read(folder, "main.py", 256 * 1024))
    if len(code.encode()) > 4 * 1024 * 1024:
        raise ValueError("编译后的插件超过 4 MiB")
    files = {"plugin.json": manifest, "main.js": code}
    if "ui" in config:
        name = config["ui"]
        if not isinstance(name, str) or not re.fullmatch(r"[a-zA-Z0-9_-][a-zA-Z0-9._-]{0,90}\.html", name):
            raise ValueError("ui 应指向同目录的 HTML 文件")
        files[name] = read(folder, name, 96 * 1024)
    if output.is_symlink() or output.parent.is_symlink() or output.resolve() == folder.resolve():
        raise ValueError("请使用独立的构建目录")
    output.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=output) as staging:
        for name, text in files.items():
            (Path(staging) / name).write_text(text, encoding="utf-8")
        for name in files:
            (Path(staging) / name).replace(output / name)


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description="把单文件 Python 插件编译成方舟 QuickJS 插件")
    cli.add_argument("folder", type=Path)
    cli.add_argument("--output", type=Path)
    args = cli.parse_args()
    destination = args.output or args.folder / "target" / "plugin"
    try:
        build(args.folder, destination)
    except (OSError, SyntaxError, ValueError, JSError) as exc:
        cli.error(str(exc))
    print("在方舟快速启动插件中导入此目录", destination.resolve(), sep="\n")
