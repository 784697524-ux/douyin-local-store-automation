# MCP 可选接入

## 本技能的本地 MCP

支持 stdio MCP 的宿主可调用相同查询实现。先按对话导数说明完成安全授权，再在技能目录创建虚拟环境：

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements-mcp.txt
```

向宿主配置**新增**以下 server，不能覆盖已有 MCP。Windows 将解释器路径换成 `.venv/Scripts/python.exe`：

```json
{
  "mcpServers": {
    "douyin-local-ads": {
      "command": "/ABSOLUTE/SKILL/PATH/.venv/bin/python",
      "args": ["/ABSOLUTE/SKILL/PATH/scripts/mcp_server.py"],
      "env": {
        "DOUYIN_LOCAL_ADS_CONFIG": "/PRIVATE/PATH/credentials.json"
      }
    }
  }
}
```

这里的环境变量仅是本机凭据文件路径，不是密钥。可用工具包括账户发现、白名单单页报表和中文文件导出。仅提供本地 stdio，不开启未经鉴权的公网 HTTP 服务。纯云端 Agent 若无本机进程能力，需要在其支持的受控运行环境部署，不可填写 `localhost` 假装已接通。

## 巨量官方 AD MCP

官方地址为 `https://open.oceanengine.com/ad/mcp`，协议为 Streamable HTTP。两种授权不要混淆：

- 官方应用授权 URL 的 `API_KEY` 是机密，整个 URL 都应保密。
- 开发者应用授权使用 `Access-Token` 请求头，可配 `Content-Type: application/json`。

官方文档支持通过 `Tool-Range` 请求头选择工具，值为 JSON 字符串数组；必须先查当前工具列表再使用真实工具名，不猜测工具名。DEAP JSON 导入的类型值按页面校验填写 `streamable-http`，不要使用 `streamableHttp`。

本技能可以与官方 AD MCP 共存。默认工具列表不等于全部本地推能力，因此通用导出和钉钉工作流走官方 API 白名单；不会因为 MCP 连接成功就声称全域计划、核销等字段全部开放。

来源：[官方 MCP 授权](https://open.oceanengine.com/mcp?app_id=1841425772187712)、[AD MCP 工具列表](https://open.oceanengine.com/labels/7/docs/1847297391943370?origin=left_nav)。
