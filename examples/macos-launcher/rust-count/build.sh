#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
target="${1:-$PWD/target}"
cargo build --target wasm32-unknown-unknown --locked --release --target-dir "$target"
mkdir -p "$target/plugin"
cp "$target/wasm32-unknown-unknown/release/ark_count.wasm" "$target/plugin/count.wasm"
cp plugin.json "$target/plugin/"
printf '在方舟快速启动插件中导入此目录\n%s\n' "$target/plugin"
