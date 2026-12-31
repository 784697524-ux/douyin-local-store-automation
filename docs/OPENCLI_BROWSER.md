# OpenCLI 浏览器执行说明

OpenCLI 通过已登录的 Chrome 会话读取页面和调用页面已登录状态下的接口。它不保存 Cookie，也不把账号密码写进源码。

基本检查：

```bash
opencli doctor
opencli browser state --session talent --profile <chrome-profile> --window background
```

执行原则：先 snapshot 或 state，再执行单个动作，最后读取页面或接口回执确认结果。遇到未知写入结果时只读核对，不能自动重放。达人采集任务先按 UID、抖音号、昵称+城市+品类去重，再决定是否消耗查看联系方式额度。

本仓库分支说明：

- `talent-info` 保存达人采集与去重文档。
- `linke-laike-commission` 保存林客/来客佣金和钉钉 AI 表回写源码。
