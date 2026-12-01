# gw — AI-GATEWAY 内网穿透管理脚本

一条命令把手机上的 AI-GATEWAY（`127.0.0.1:8790`）暴露到公网，并做完整验收。

## 安装

```bash
cp scripts/gw /usr/local/bin/gw && chmod +x /usr/local/bin/gw
```

## 用法

| 命令 | 作用 |
|---|---|
| `gw start` | 启动隧道，成功后打印公网地址（已探活） |
| `gw stop` | 停止隧道 |
| `gw status` | 查看隧道与网关状态，地址会标注探活结果 |
| `gw url` | 只打印当前可用地址（不可用则退出码 1，适合脚本调用） |
| `gw test` | 完整验收：不带 Key → 401、错误 Key → 401、正确 Key → 200、真实对话 → 200 |
| `gw log` | 跟随日志 |

## 为什么要用这个脚本，而不是直接敲 cloudflared

四件事如果记不住，每次重启都要重新踩一遍：

**一、必须加 `--protocol http2`。** 默认的 QUIC 在这个网络里会超时。实测日志里 QUIC 从
00:17 跑到 01:23 都正常，之后开始反复 `failed to dial to edge with quic: timeout:
no recent network activity`，判断是 UDP 被限；换 http2 一次就连上。

**二、地址每次都变，旧地址立刻失效（返回 530）。**
免账号 quick tunnel 每次启动都申请新域名，不可复用。

**三、同一个进程也可能中途换域名。** 实测见过 cloudflared 重连时重新申请隧道，
日志里出现第二个地址。所以「地址」必须以日志最后一条为准，**而且必须探活确认**——
日志里有地址 ≠ 那个地址现在能通。

**四、免账号 quick tunnel 有频率限制。** 连续启动会返回
`429 Tunnelstore request failed`，等约 100 秒再试即可（脚本会识别并提示）。

## 设计要点（都是踩过的坑）

- **日志按进程绑定**：每次 `start` 生成独立日志文件，路径记在 `/tmp/gw-state/log`。
  早期版本用固定文件名，结果 `status` 读到上一次遗留的日志，报出一个早已失效的旧地址——
  这个错误我实际犯过，所以现在宁可多存一个 state 目录。
- **报地址前必须探活**：`url_alive()` 请求 `/v1/models`，401 或 200 都算通
  （网关开了鉴权时未带 Key 就是 401），530 或超时算不通。
- **网关和隧道分开判断**：隧道在跑不代表网关活着。`gw start` 前会先检查网关，
  免得辛苦建好隧道却发现后端没启动。

## 已知限制

- **隧道不会持久化**：进程跑在 proot 里，手机重启或 Operit 重启后就消失，需要重新 `gw start`。
- **地址不固定**：要长期固定地址，需要 Cloudflare 账号建命名隧道，当前环境没有登录凭证
  （`~/.cloudflared` 不存在），需要先走一次 `cloudflared tunnel login`。
- **鉴权 Key 不写在脚本里**：`gw test` 从 `/tmp/ch.json` 读取（可用 `KEY_CACHE` 覆盖）。
  这样脚本被复制走时不会连 Key 一起泄露。
