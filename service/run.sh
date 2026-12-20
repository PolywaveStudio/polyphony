#!/bin/zsh
# 由 launchd 服务启动；已有监听时等待，不抢占。
cd "$(dirname "$0")/.." || exit 1
mkdir -p data
PORT=$(node --input-type=module -e "import {PORT} from './config.mjs'; console.log(PORT)") || exit 1
while /usr/sbin/lsof -tnP -iTCP:$PORT -sTCP:LISTEN >/dev/null 2>&1; do sleep 2; done
exec node --no-warnings server.mjs >> data/server.log 2>&1
