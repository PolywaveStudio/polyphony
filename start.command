#!/bin/zsh
# 双击仅启动/打开已托管的工作台；已运行时不重启、不另起node。
cd "$(dirname "$0")" || exit 1
exec /usr/bin/python3 service/manage.py start --open
