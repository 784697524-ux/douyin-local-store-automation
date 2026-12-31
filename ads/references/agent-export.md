# 对话查询与文件导出

## 安全初始化

需要 Python 3.10+、联网以及商家自己的巨量开发者应用权限。核心 CLI 不依赖第三方库。

在技能目录执行：

```sh
python3 scripts/local_ads.py setup
```

终端交互输入应用 ID、应用密钥和首次授权码；密钥及授权码不显示。默认保存到 `~/.douyin-local-ads/credentials.json`，POSIX 文件权限为 0600。Windows 上还应使用当前用户专属目录和系统访问控制。

授权码来自**该商家应用**在巨量开放平台配置的授权页面及回调。引导用户按应用的真实授权 URL 完成授权；不能把历史商家的授权、MCP API_KEY 或任意回调地址当作新应用凭据。应用权限申请和 OAuth 登录无法被建表脚本代替。

宿主有安全凭据输入通道时，可向 `setup --credentials-stdin` 的标准输入传入 JSON，键仅允许 `app_id`、`app_secret`、`auth_code`、`access_token`、`refresh_token`、`expires_at`。不要将真实密钥拼入 shell 命令、示例文件或聊天回复。`expires_at` 为毫秒时间戳。已有令牌也须有正确有效期或可刷新授权。

多商家使用不同的仓库外配置文件：全局参数 `--config /PRIVATE/PATH/credentials.json` 放在子命令之前。

## 发现账户

```sh
python3 scripts/local_ads.py accounts
```

自动遍历已授权工作台的 LOCAL 账户，以及生活服务管理账户下的本地推账户。生活服务接口不返回账户名称时，使用“本地推账户 + ID”作为明确的临时名称，可由商家修订。

代理商等未实现的授权层级、无法判断业务类型的 ADVERTISER 会产生警告，不会假装全量成功。此时让用户提供已知本地推账户清单，文件放在仓库外：

```json
[
  {"id": "替换为数字字符串账户ID", "name": "我的门店账户"}
]
```

最多 500 个、不重复的本地推 ID。手工清单不会扩大 Access Token 的权限。账户 ID 必须为字符串，不能经浮点数转换。

## 查询并导出

将日期替换为用户指定的历史日期，输出目录必须尚不存在：

```sh
python3 scripts/local_ads.py query \
  --start 2026-08-01 --end 2026-08-31 \
  --out /PRIVATE/PATH/本地推八月报表
```

可加 `--accounts /PRIVATE/PATH/accounts.json`；否则自动发现。可选 `--scope 全部`、`标准投放` 或 `全域投放`。标准投放通路内部按官方项目属性区分标准与权益推广。

输出包含：

- 标准及权益明细.csv：项目 × 日。
- 全域投放明细.csv：官方可用账户/门店/抖音号 × 日，不是后台全域计划 ID。
- 汇总.csv、字段对应表.csv、查询记录.csv、读取说明.txt。
- 本地推报表.zip：上述中文报表。
- 原始数据.json：单独保留完整归一化数据及原始字段，便于追溯；不随公共技能发布。

仅保留至少一行出现非空值的明细列，真实 `0` 属于有效值。汇总只包括已返回记录，必须同时检查 `complete`、`failed_or_partial` 和账户发现警告。

CSV 使用 UTF-8 BOM。Excel/WPS 应通过“从文本/CSV导入”，将账户 ID、项目 ID、门店 ID 等长标识设为文本。用户要求 `.xlsx` 时，调用宿主的表格生成能力进行转换并复核行数、中文标题及 ID 精度；本技能不内置 XLSX 依赖。

## 余额与原始报表

```sh
python3 scripts/local_ads.py balances
python3 scripts/local_ads.py report --kind project --params /PRIVATE/PATH/params.json
```

`report` 是固定白名单接口的**单页**工具，不自动拼接任意 API 路径；调用者需按官方字段构造参数、处理分页并说明范围。`query` 才是自动分页、按日整理并交付报表的入口。余额失败保留错误，不伪造为 0 元。

遇到授权失败先刷新/重新授权；权限错误须由商家申请权限。不要无限重试，不要将错误响应中的敏感内容原样公开。
