#!/usr/bin/env python3
"""Portable auth, account discovery, report export and optional stdio MCP."""
import argparse
import base64
import csv
import getpass
import io
import json
import os
import sys
import uuid
import zipfile
import zlib
from collections import defaultdict
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

from runtime import auth, balance, daily
from runtime.api import PATHS, api_get, discover

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_CONFIG = Path.home() / '.douyin-local-ads' / 'credentials.json'
KEYS = ('app_id', 'app_secret', 'auth_code', 'access_token', 'refresh_token', 'expires_at')


def save_private(path, value):
    path = Path(path).expanduser().resolve()
    if path.is_relative_to(ROOT):
        raise ValueError('凭据和业务输出必须保存在技能仓库之外')
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    temp = path.with_name(path.name + '.tmp-' + uuid.uuid4().hex)
    fd = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, 'w', encoding='utf-8') as stream:
        json.dump(value, stream, ensure_ascii=False, indent=2)
    os.replace(temp, path)


def authorize(config, force=False):
    path = Path(config).expanduser()
    if not path.exists():
        raise ValueError('请先运行setup，在本机安全输入应用信息和首次授权码')
    saved = json.loads(path.read_text())
    answer = auth.main({**saved, 'enabled': '启用', 'force': 'yes' if force else 'no'})
    if answer['ok'] != 'yes':
        raise ValueError(answer['error'])
    saved.update({k: answer[k] for k in ('access_token', 'refresh_token', 'expires_at')})
    saved['auth_code'] = ''
    save_private(path, saved)
    return answer['access_token']


def setup(config, stdin=False):
    if stdin:
        value = json.load(sys.stdin)
        if not isinstance(value, dict) or set(value) - set(KEYS):
            raise ValueError('仅允许应用ID、密钥、授权码或令牌字段')
    else:
        app_id = input('应用ID: ').strip()
        secret = getpass.getpass('应用密钥（不显示）: ')
        print('请在该应用的官方授权页面完成账户授权，将返回的auth_code填在下面。')
        value = {'app_id': app_id, 'app_secret': secret, 'auth_code': getpass.getpass('首次授权码（不显示）: ')}
    if not str(value.get('app_id', '')).isdigit() or not value.get('app_secret'):
        raise ValueError('应用ID和应用密钥必填；首次还需账户授权码')
    if not any(value.get(k) for k in ('auth_code', 'refresh_token', 'access_token')):
        raise ValueError('应用密钥不等于账户授权，请补充首次授权码')
    save_private(config, value)
    authorize(config)
    return {'status': '已授权', 'credential_location': str(Path(config).expanduser()), 'secrets_printed': False}


def validate_dates(start, end):
    first, last = date.fromisoformat(start), date.fromisoformat(end)
    today = datetime.now(timezone(timedelta(hours=8))).date()
    if last < first or (last - first).days >= 31 or last >= today:
        raise ValueError('日期范围须为1至31天，结束日期不晚于北京时间昨日')
    return [str(first + timedelta(days=i)) for i in range((last - first).days + 1)]


def accounts_input(token, source=None):
    if source:
        result = {'accounts': json.loads(Path(source).read_text()), 'warnings': [], 'complete': True}
    else:
        result = discover(token)
    rows = result['accounts']
    if not rows or len(rows) > 500:
        raise ValueError('需要1至500个本地推账户；没有可用账户时请检查授权或提供清单')
    ids = [str(x.get('id') or '') for x in rows]
    if len(ids) != len(set(ids)) or any(not x.isdigit() for x in ids) or any(not x.get('name') for x in rows):
        raise ValueError('账户清单必须包含不重复的数字字符串id及非空name')
    return result


def decode_jobs(result):
    rows = {'standard': [], 'roi2': [], 'dashboard': []}
    for encoded in result['jobs']:
        job = json.loads(encoded)
        payload = job['payload']
        binary = base64.b64decode(payload.split(':', 1)[1])
        if payload.startswith('b64z:'):
            binary = zlib.decompress(binary)
        rows[job['kind']].extend(json.loads(binary))
    return rows


def csv_bytes(rows, columns):
    stream = io.StringIO(newline='')
    writer = csv.writer(stream)
    writer.writerow(columns.values())
    for row in rows:
        values = []
        for key in columns:
            v = row.get(key)
            if isinstance(v, (dict, list)):
                v = json.dumps(v, ensure_ascii=False)
            # Spreadsheet formula injection: API names are data, never formulas.
            if isinstance(v, str) and v.lstrip().startswith(('=', '+', '-', '@')):
                v = "'" + v
            values.append('' if v is None else v)
        writer.writerow(values)
    return ('\ufeff' + stream.getvalue()).encode('utf-8')


def export_bundle(out, dataset):
    out = Path(out).expanduser().resolve()
    if out.is_relative_to(ROOT):
        raise ValueError('业务输出必须保存在技能仓库之外')
    if out.exists():
        raise ValueError('输出目录已存在，请使用新的目录，避免覆盖历史报表')
    out.mkdir(parents=True, mode=0o700)
    columns = json.loads((ROOT / 'assets/columns.json').read_text())
    files = {}
    mapping = []
    for kind, title in [('standard', '标准及权益明细'), ('roi2', '全域投放明细')]:
        data = dataset[kind]
        cols = {k: v for k,v in columns[kind].items() if k not in ('raw_json', 'merchant_id')
                and (not data or any(r.get(k) is not None and r.get(k) != '' for r in data))}
        files[title + '.csv'] = csv_bytes(data, cols)
        mapping.extend({'表': title, '字段': k, '中文': v} for k,v in cols.items())
    totals = defaultdict(lambda: {'消耗': None, '成交订单数': None, '成交金额': None, '曝光': None})
    for row in dataset['dashboard']:
        key = (row['stat_date'], row['local_account_id'], row['account_name'], row['data_type'], row['subtype'])
        item = totals[key]
        for source, dest in [('cost', '消耗'), ('order_count', '成交订单数'), ('order_amount', '成交金额')]:
            if row.get(source) is not None:
                item[dest] = (item[dest] or 0) + row[source]
        if row.get('show_count') is not None:
            item['曝光'] = (item['曝光'] or 0) + row['show_count']
    summary = [dict(zip(('日期','账户ID','账户名称','投放类型','业务分类'), key), **value) for key,value in totals.items()]
    cols = {k:k for k in ('日期','账户ID','账户名称','投放类型','业务分类','消耗','曝光','成交订单数','成交金额')}
    files['汇总.csv'] = csv_bytes(summary, cols)
    files['字段对应表.csv'] = csv_bytes(mapping, {'表':'数据表','字段':'接口或归一化字段','中文':'中文名称'})
    files['查询记录.csv'] = csv_bytes(dataset['runs'], {k:k for k in ('账户ID','账户名称','日期','状态','提示')})
    files['读取说明.txt'] = ('明细仅包含官方返回过非空值的列，0为有效值。汇总仅代表已返回记录，完整性以查询记录为准。\n'
        '全域对象是账户/门店/抖音号，不是后台全域计划ID。没有核销数据。门店全域不提供曝光。\n'
        'CSV为UTF-8带BOM。Excel/WPS请用“从文本/CSV导入”，把账户和项目ID列设为文本，防止长ID丢精度。\n'
        '原始数据.json保留数字字符串ID及完整返回字段。需要xlsx时，交由Agent的表格工具转换并将ID设为文本。\n').encode()
    for name, content in files.items():
        (out / name).write_bytes(content)
    save_private(out / '原始数据.json', dataset)
    with zipfile.ZipFile(out / '本地推报表.zip', 'w', zipfile.ZIP_DEFLATED) as archive:
        for name, content in files.items():
            archive.writestr(name, content)
    return {'directory': str(out), 'file': str(out / '本地推报表.zip'), 'standard_rows': len(dataset['standard']),
            'roi2_rows': len(dataset['roi2']), 'query_days': len(dataset['runs']),
            'failed_or_partial': sum(x['状态'] != '成功' for x in dataset['runs'])}


def query(config, start, end, out, source=None, scope='全部'):
    days = validate_dates(start, end)
    token = authorize(config)
    discovery = accounts_input(token, source)
    dataset = {'standard': [], 'roi2': [], 'dashboard': [], 'runs': [], 'discovery_warnings': discovery['warnings']}
    batch = uuid.uuid4().hex
    for account in discovery['accounts']:
        for day in days:
            token = authorize(config)
            result = daily.main({'access_token': token, 'merchant_id': 'LOCAL', 'local_account_id': str(account['id']),
                'account_name': account['name'], 'day': day, 'batch_id': batch, 'scope': scope})
            for kind, rows in decode_jobs(result).items():
                dataset[kind].extend(rows)
            dataset['runs'].append({'账户ID': str(account['id']), '账户名称': account['name'], '日期': day,
                                    '状态': result['status'], '提示': result.get('error', '')})
            print(json.dumps({'account': str(account['id']), 'date': day, 'status': result['status']}, ensure_ascii=False), file=sys.stderr)
    result = export_bundle(out, dataset)
    result['discovery_warnings'] = discovery['warnings']
    result['complete'] = discovery['complete'] and result['failed_or_partial'] == 0
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--config', type=Path, default=DEFAULT_CONFIG)
    sub = parser.add_subparsers(dest='action', required=True)
    p = sub.add_parser('setup'); p.add_argument('--credentials-stdin', action='store_true')
    sub.add_parser('auth')
    sub.add_parser('accounts')
    p = sub.add_parser('balances'); p.add_argument('--accounts', type=Path)
    p = sub.add_parser('query')
    for flag in ('start', 'end', 'out'):
        p.add_argument('--' + flag, required=True)
    p.add_argument('--accounts', type=Path); p.add_argument('--scope', choices=['全部','标准投放','全域投放'], default='全部')
    p = sub.add_parser('report'); p.add_argument('--kind', choices=PATHS, required=True); p.add_argument('--params', type=Path, required=True)
    args = parser.parse_args()
    try:
        if args.action == 'setup':
            result = setup(args.config, args.credentials_stdin)
        elif args.action == 'auth':
            authorize(args.config, True); result = {'status': '已授权'}
        elif args.action == 'accounts':
            result = discover(authorize(args.config))
        elif args.action == 'balances':
            token = authorize(args.config)
            discovery = accounts_input(token, args.accounts)
            result = balance.main({'access_token': token, 'records': json.dumps(discovery['accounts'])})
            result['rows'] = [json.loads(x) for x in result['rows']]
            result['discovery_warnings'] = discovery['warnings']
            result['complete'] = discovery['complete'] and result['ok'] == 'yes' and all(x['ok'] == 'yes' for x in result['rows'])
        elif args.action == 'query':
            result = query(args.config, args.start, args.end, args.out, args.accounts, args.scope)
        else:
            result = api_get(authorize(args.config), PATHS[args.kind], json.loads(args.params.read_text()))
        print(json.dumps(result, ensure_ascii=False, indent=2))
    except (ValueError, RuntimeError, OSError) as exc:
        print(json.dumps({'status': '失败', 'error': str(exc)}, ensure_ascii=False))
        return 1
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
