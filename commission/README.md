# 林客、来客佣金自动化

本目录包含卡券判断规则、每日核对脚本和四字段回写逻辑。

- [卡券佣金规则](COMMISSION_RULES.md)
- [每日执行手册](DAILY_COMMISSION_SYNC.md)
- `work/commission_policy.mjs` 实现权益包判断。
- `work/commission_feedback_core.mjs` 生成四字段实际状态。
- `tests/policy.test.mjs` 覆盖规则、状态和费率边界。

## 本机配置

Node.js 22、OpenCLI、DWS 和已登录的对应账号页面为运行依赖。通过环境变量设置 `runtime_config.mjs` 中的组织、Base、林客合作、来客账号及浏览器会话。指定费率文件使用 `COMMISSION_TARGETS_FILE`，格式见示例。人工特殊商品 ID 放入 `COMMISSION_PROTECTED_IDS`。接口模板保存在本机，运行时设置 `COMMISSION_TEMPLATE_DIR` 和 `PROMOTION_AUDIT_DIR`。

先运行 `node --test tests/policy.test.mjs`。平台写入需显式执行参数和当次用户授权。不要提交真实账号配置、Cookie、审批回执或商品清单。每日只以 AI 表已上架主品为设置来源。
