#!/usr/bin/env python3
"""Optional local stdio MCP adapter; never expose an unauthenticated HTTP server."""
import os
from pathlib import Path
from mcp.server.fastmcp import FastMCP
from local_ads import DEFAULT_CONFIG, authorize, query
from runtime.api import PATHS, api_get, discover

mcp = FastMCP('抖音本地推数据助手')
CONFIG = Path(os.environ.get('DOUYIN_LOCAL_ADS_CONFIG', str(DEFAULT_CONFIG)))


@mcp.tool()
def local_accounts() -> dict:
    """获取已授权本地推账户清单；不返回令牌或应用密钥。"""
    return discover(authorize(CONFIG))


@mcp.tool()
def local_report(kind: str, parameters: dict) -> dict:
    """读取官方报表单页。kind为account/project/promotion/material/audience/projects/awemes。

    按官方参数传账户ID、日期、指标和分页；该工具不自动完成全量分页。
    """
    if kind not in PATHS:
        raise ValueError('不支持的只读报表类型')
    return api_get(authorize(CONFIG),PATHS[kind],parameters)


@mcp.tool()
def local_export(start_date: str, end_date: str, output_directory: str, accounts_file: str = '', scope: str = '全部') -> dict:
    """按日期分页读取标准/权益及全域数据并导出中文CSV报表包；不修改投放计划。

    需要1至31天、截止昨日。输出目录必须在技能仓库之外且尚不存在。
    """
    return query(CONFIG,start_date,end_date,output_directory,accounts_file or None,scope)


if __name__=='__main__':
    mcp.run(transport='stdio')
