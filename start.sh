#!/usr/bin/env bash
# 启动本地服务器。用法：./start.sh [端口]
set -euo pipefail
cd "$(dirname "$0")"
PORT="${1:-8765}"
echo "CS3D · DUST LINE → http://127.0.0.1:${PORT}/"
exec python3 tools/serve.py "$PORT"
