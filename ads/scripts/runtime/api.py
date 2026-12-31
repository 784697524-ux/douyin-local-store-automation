"""Read-only OceanEngine calls; no credentials in arguments or error text."""
import json
import time
import urllib.parse
import urllib.request

PATHS = {k: '/open_api/v3.0/local/report/' + k + '/get/' for k in ('account', 'project', 'promotion', 'material', 'audience')}
PATHS.update(projects='/open_api/v3.0/local/project/list/', awemes='/open_api/v3.0/local/aweme/authorized/get/')


def api_get(token, path, params):
    encoded = {k: json.dumps(v, ensure_ascii=False) if isinstance(v, (dict, list)) else v
               for k, v in params.items() if v is not None}
    req = urllib.request.Request('https://api.oceanengine.com' + path + '?' + urllib.parse.urlencode(encoded),
                                 headers={'Access-Token': token})
    for attempt in range(4):
        try:
            with urllib.request.urlopen(req, timeout=30) as response:
                body = json.loads(response.read())
        except Exception as exc:
            raise RuntimeError('官方请求失败：' + type(exc).__name__) from None
        if body.get('code') == 40100 and attempt < 3:
            time.sleep(2 ** (attempt + 1))
            continue
        if body.get('code') != 0:
            raise RuntimeError('官方错误码：' + str(body.get('code')) + '；请求ID：' + str(body.get('request_id', '')))
        return body.get('data') or {}


def discover(token):
    """Direct LOCAL accounts and customer-center LOCAL children, with explicit limits."""
    initial = api_get(token, '/open_api/oauth2/advertiser/get/', {'access_token': token})
    rows = initial.get('list')
    if not isinstance(rows, list):
        raise RuntimeError('授权账户响应缺少列表，不能视为没有账户')
    result, warnings = {}, []
    def add(row):
        aid = str(row.get('account_id') or row.get('advertiser_id') or row.get('local_account_id') or '')
        name = str(row.get('account_name') or row.get('advertiser_name') or ('本地推账户' + aid if row.get('local_account_id') else ''))
        if not aid.isdigit() or not name:
            raise RuntimeError('授权账户缺少有效ID或名称')
        if aid not in result or row.get('account_name') or row.get('advertiser_name'):
            result[aid] = {'id': aid, 'name': name}
    for row in rows:
        kind = row.get('account_type')
        if kind == 'LOCAL':
            add(row)
        elif kind in ('CUSTOMER_ADMIN', 'CUSTOMER_OPERATOR', 'PLATFORM_ROLE_LIFE'):
            page = 1
            while True:
                time.sleep(1.1)
                if kind == 'PLATFORM_ROLE_LIFE':
                    data = api_get(token, '/open_api/v3.0/local/life/advertiser/list/', {
                        'life_account_id': row['account_id'], 'page': page, 'page_size': 100})
                    children = data.get('adv_list')
                else:
                    data = api_get(token, '/open_api/v3.0/customer_center/account/list/', {
                        'account_id': row['account_id'], 'filter': {'account_type': 'LOCAL'}, 'page': page, 'page_size': 100})
                    children = data.get('accounts')
                if not isinstance(children, list):
                    raise RuntimeError('工作台账户响应缺少accounts，未静默忽略')
                for child in children:
                    add(child)
                info = data.get('page_info') or {}
                total = int(info.get('total_page') or 1)
                if total > 100 or int(info.get('total_number') or 0) > 10000:
                    raise RuntimeError('账户超过工作台在线接口10000条上限，请使用官方离线接口或导入明确账户清单')
                if page >= total:
                    break
                page += 1
        elif kind in ('AGENT', 'AGENT_ADMIN', 'AGENT_OPERATOR', 'PLATFORM_ROLE_LOCAL_AGENT', 'CHILD_AGENT'):
            warnings.append('代理商管理账户未自动展开，请提供本地推账户清单，或授权工作台/本地推业务账户')
        elif kind == 'ADVERTISER':
            warnings.append('直接广告账户类型未区分本地推，请提供已确认的本地推账户清单；未自动混入其他广告业务')
    if len(result) > 500:
        raise RuntimeError('本技能单次最多500个账户，请缩小授权范围；没有截断账户列表')
    if not result:
        warnings.append('未发现可直接查询的本地推账户，请检查账户授权类型或提供账户清单')
    return {'accounts': list(result.values()), 'warnings': warnings, 'complete': not warnings}
