#!/bin/zsh
# 由 launchd 服务启动；已有监听时等待，不抢占。
cd "$(dirname "$0")/.." || exit 1
mkdir -p data
# 每次启动都重新找一次：版本管理工具升级后，安装时记下的 Node 可能已经不在。
NODE=$(/usr/bin/python3 service/manage.py node) || { print -u2 -r -- "$NODE"; exit 1; }
export PATH="${NODE:h}:$PATH"
PORT=$("$NODE" --input-type=module -e "import {PORT} from './config.mjs'; console.log(PORT)") || exit 1
while /usr/sbin/lsof -tnP -iTCP:$PORT -sTCP:LISTEN >/dev/null 2>&1; do sleep 2; done
exec "$NODE" --no-warnings server.mjs >> data/server.log 2>&1
