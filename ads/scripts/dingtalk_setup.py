#!/usr/bin/env python3
"""Provision a new merchant base with dws; resume from a local ID-only manifest."""
import argparse
import ast
import json
import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ASSETS = ROOT / 'assets/aitable'
TOKEN = re.compile(r'@@(BASE|TABLE:[\w_]+|FIELD:[\w_]+:[\w_]+)@@')


def materialize(value, manifest):
    def substitute(match):
        key = match.group(1).split(':')
        if key[0] == 'BASE':
            return manifest['base_id']
        table = manifest['tables'][key[1]]
        return table['table_id'] if key[0] == 'TABLE' else table['fields'][key[2]]
    return json.loads(TOKEN.sub(substitute, json.dumps(value, ensure_ascii=False)))


def find_workflow(flows, name, saved_id=None):
    # DingTalk may append a suffix to a created name; IDs are the resume authority.
    if saved_id:
        found = [x for x in flows if x['flowId'] == saved_id]
        if len(found) != 1:
            raise RuntimeError('保存的工作流ID无法唯一回读，不能重建代替：' + name)
        return found
    found = [x for x in flows if x['name'] == name]
    if len(found) > 1:
        raise RuntimeError('工作流重名，停止：' + name)
    return found


def auth_with_accounts(flow):
    """Successful authorization also imports authorized LOCAL accounts, never secrets."""
    flow = json.loads(json.dumps(flow))
    s = flow['steps']
    f = lambda table, key: '@@FIELD:' + table + ':' + key + '@@'
    r = lambda path: {'ref': '$.' + path}
    account_values = {f('accounts','account_key'): r('account_row.result.account_id'),
        f('accounts','local_account_id'): r('account_row.result.account_id'), f('accounts','account_name'): r('account_row.result.account_name')}
    code = (ROOT / 'scripts/runtime/api.py').read_text() + '''
def main(params: dict):
    try:
        result = discover(params['access_token'])
        return {'ok': 'yes', 'accounts': [json.dumps(x, ensure_ascii=False) for x in result['accounts']], 'error': '；'.join(result['warnings'])}
    except Exception as exc:
        return {'ok': 'no', 'accounts': [], 'error': str(exc)}
'''
    s['save']['next'] = 'discover_accounts'
    s.update({
        'discover_accounts': {'type':'Python','next':'account_note','data':{'code':code,
            'params':[{'name':'access_token','type':'string','value':r('authorize.result.access_token')}],
            'output':{'type':'json','sample':{'ok':'yes','accounts':[''],'error':''}}}},
        'account': {'type':'Loop','loopEntry':'account_row',
            'data':{'mode':'array','items':r('discover_accounts.result.accounts[*]'),'maxRuns':500}},
        'account_row': {'type':'Python','next':'find_account','data':{
            'code':'import json\ndef main(params: dict):\n    row = json.loads(params["row"])\n    return {"account_id": row["id"], "account_name": row["name"]}\n',
            'params':[{'name':'row','type':'string','value':r('account.item')}],
            'output':{'type':'json','sample':{'account_id':'','account_name':''}}}},
        'find_account': {'type':'FindRecords','next':'account_exists','data':{'sheetId':'@@TABLE:accounts@@',
            'where':{'left':f('accounts','local_account_id'),'op':'EQ','right':r('account_row.result.account_id')},
            'outputFields':['rowId'],'terminateIfNotFound':False}},
        'account_exists': {'type':'ConditionBranch','branches':[{'id':'yes','to':'update_account'},{'id':'default','to':'create_account'}],
            'data':{'conditions':{'yes':{'left':r('find_account.records[*].rowId'),'op':'EXIST'}}}},
        'update_account': {'type':'UpdateRecord','data':{'sheetId':'@@TABLE:accounts@@',
            'target':{'type':'match','where':{'left':f('accounts','local_account_id'),'op':'EQ','right':r('account_row.result.account_id')}},
            'values':account_values}},
        'create_account': {'type':'CreateRecord','data':{'sheetId':'@@TABLE:accounts@@','values':{
            **account_values,f('accounts','scope'):{'option':'全部'},f('accounts','sync_status'):{'option':'未运行'}}}},
        'account_note': {'type':'UpdateRecord','next':'account','data':{'sheetId':'@@TABLE:config@@',
            'target':{'type':'previous','step':'start','rowId':r('start.rowId')},
            'values':{f('config','error'):r('discover_accounts.result.error')}}},
    })
    return flow


def prepare_template(key):
    flow = json.loads((ASSETS / 'workflows' / (key + '.json')).read_text())
    if key == 'auth':
        return auth_with_accounts(flow)
    if key in ('query', 'bulk'):
        # Keep the cloud module identical to the separately tested CLI runtime.
        tree = ast.parse(flow['steps']['query']['data']['code'])
        embedded = [n for n in ast.walk(tree) if isinstance(n, ast.Call)
                    and isinstance(n.func, ast.Name) and n.func.id == 'exec']
        if len(embedded) != 1:
            raise ValueError('云端运行时模板结构已改变，停止安装')
        embedded[0].args[0] = ast.Constant((ROOT / 'scripts/runtime/daily.py').read_text())
        flow['steps']['query']['data']['code'] = ast.unparse(tree)
    if key == 'auth_refresh':
        # Weekly keep-alive reuses the CLI auth module verbatim, like the query/bulk flows.
        flow['steps']['authorize']['data']['code'] = (ROOT / 'scripts/runtime/auth.py').read_text()
    if key == 'balance':
        code = (ROOT / 'scripts/runtime/balance.py').read_text().split('\n', 1)[1]
        flow['steps']['fetch']['data']['code'] = "ACCOUNT_ID_FIELD = '@@FIELD:accounts:local_account_id@@'\n" + code
    return flow


class Installer:
    def __init__(self, profile, state):
        self.profile, self.state_path = profile, Path(state).expanduser().resolve()
        if self.state_path.is_relative_to(ROOT):
            raise ValueError('安装状态请放在技能仓库之外')
        self.state = json.loads(self.state_path.read_text()) if self.state_path.exists() else {'profile':profile,'tables':{},'workflows':{}}
        if self.state['profile'] != profile:
            raise ValueError('状态文件属于另一个钉钉profile，不能跨组织续装')
        self.schema = json.loads((ASSETS / 'schema.json').read_text())

    def save(self):
        self.state_path.parent.mkdir(parents=True, exist_ok=True)
        temp = self.state_path.with_suffix('.tmp')
        temp.write_text(json.dumps(self.state, ensure_ascii=False, indent=2))
        temp.replace(self.state_path)

    def call(self, args, base=True, write=False):
        command = ['dws','aitable',*args,'--profile',self.profile,'--format','json']
        if base:
            command += ['--base-id',self.state['base_id']]
        if write:
            command += ['--yes']
        try:
            proc = subprocess.run(command,capture_output=True,text=True,timeout=150)
            value = json.loads(proc.stdout or proc.stderr)
        except (subprocess.TimeoutExpired, json.JSONDecodeError):
            raise RuntimeError('dws响应未知：' + ' '.join(args[:2]) + '。先回读对象，不能盲目重复创建。') from None
        if proc.returncode or (value.get('status') not in (None,'success')):
            # No credentials are ever passed to this installer.
            raise RuntimeError('dws操作失败：' + ' '.join(args[:2]) + '；' + json.dumps(value.get('error',{}),ensure_ascii=False)[:1500])
        return value.get('data',value)

    def tables(self):
        result = self.call(['+list-tables'])
        return result['tables']

    def provision_tables(self, name):
        if 'base_id' not in self.state:
            if self.state.get('pending_base'):
                raise RuntimeError('上次Base创建结果未知，请用dws +base-search回读并将确认的base_id填入状态文件后续装')
            self.state['pending_base'] = name
            self.save()
            value = self.call(['base','create','--name',name],base=False,write=True)
            self.state['base_id'] = value['baseId']
            self.state.pop('pending_base')
            self.save()
        for kind, table in self.schema.items():
            print('创建/核对数据表：' + table['name'],flush=True)
            found = [t for t in self.tables() if t['tableName'] == table['name']]
            if len(found) > 1:
                raise RuntimeError('数据表重名，停止：' + table['name'])
            if not found:
                simple = [v for v in table['fields'].values() if v['type'] not in ('button','formula')]
                self.call(['+table-bootstrap','--name',table['name'],'--fields',json.dumps(simple[:100],ensure_ascii=False)],write=True)
                found = [t for t in self.tables() if t['tableName'] == table['name']]
            if len(found) != 1:
                raise RuntimeError('未能唯一回读新建表：' + table['name'])
            tid = found[0]['tableId']
            saved = self.state['tables'].get(kind)
            if saved and saved['table_id'] != tid:
                raise RuntimeError('数据表ID发生变化，请确认是否删除或重建')
            self.state['tables'][kind] = {'table_id':tid,'fields':{}}
            self.save()
            fields = self.call(['+field-get','--table-id',tid])['fields']
            known = {f['fieldName']:f for f in fields}
            missing = [v for v in table['fields'].values() if v['fieldName'] not in known]
            for start in range(0,len(missing),15):
                self.call(['field','create','--table-id',tid,'--fields',json.dumps(missing[start:start+15],ensure_ascii=False)],write=True)
            fields = self.call(['+field-get','--table-id',tid])['fields']
            for key, spec in table['fields'].items():
                matches = [f for f in fields if f['fieldName'] == spec['fieldName'] and f['type'] == spec['type']]
                if len(matches) != 1:
                    raise RuntimeError('字段类型或名称不匹配：' + spec['fieldName'])
                if spec['type'] == 'singleSelect':
                    existing = matches[0].get('config',{}).get('options',[])
                    additions = [o for o in spec['config']['options'] if o['name'] not in {x['name'] for x in existing}]
                    if additions:
                        config = {**matches[0].get('config',{}),'options':existing+additions}
                        self.call(['field','update','--table-id',tid,'--field-id',matches[0]['fieldId'],
                                   '--config',json.dumps(config,ensure_ascii=False)],write=True)
                self.state['tables'][kind]['fields'][key] = matches[0]['fieldId']
            self.save()

    def seed(self):
        for kind, key, values in [('config','config_key',{'config_key':'本店应用授权'}),
                                 ('bulk','name',{'name':'全部本地推账户','status':'未运行'})]:
            t = self.state['tables'][kind]
            rows = self.call(['record','query','--table-id',t['table_id'],'--field-ids',t['fields'][key],'--all'])['records']
            if rows:
                continue
            cells = {t['fields'][k]:v for k,v in values.items()}
            self.call(['record','create','--table-id',t['table_id'],'--records',json.dumps([{'cells':cells}],ensure_ascii=False)],write=True)
            verified = self.call(['record','query','--table-id',t['table_id'],'--field-ids',t['fields'][key],'--all'])['records']
            if len(verified) != 1:
                raise RuntimeError('初始记录未读回，不继续重复创建')

    def flows(self):
        value = self.call(['workflow','list','--limit','100'])
        if value['recordCount'] > 100:
            raise RuntimeError('工作流超过100项，需要明确目标而不是截断列表')
        return value['list']

    def provision_workflows(self):
        # Fetch the current DSL contract before publishing, rather than assuming compatibility.
        guide = self.call(['workflow','edit-example'],base=False)
        (self.state_path.parent / 'workflow-contract.json').write_text(json.dumps(guide,ensure_ascii=False))
        order = ['auth','auth_refresh','write_standard','write_roi2','write_dashboard','finalize','bulk_finalize','balance','query','bulk']
        generated = self.state_path.parent / 'generated-workflows'
        generated.mkdir(exist_ok=True)
        for key in order:
            template = prepare_template(key)
            flow = materialize(template,self.state)
            path = generated / (key+'.json')
            path.write_text(json.dumps(flow,ensure_ascii=False,indent=2))
            found = find_workflow(self.flows(),flow['name'],self.state['workflows'].get(key))
            if not found and self.state.get('pending_workflow'):
                raise RuntimeError('上次工作流创建结果未知，需回读确认真实ID后续装：'+self.state['pending_workflow'])
            print('发布/核对自动化：'+flow['name'],flush=True)
            command = ['workflow','update','--workflow-id',found[0]['flowId']] if found else ['workflow','create']
            if not found:
                self.state['pending_workflow']=key; self.save()
            result = self.call([*command,'--dsl','@'+str(path),'--locale','zh-CN'],write=True)
            if not result.get('valid') or result.get('issues'):
                raise RuntimeError('工作流未通过发布校验：'+json.dumps(result.get('issues'),ensure_ascii=False))
            fid = result['flowId']
            self.state['workflows'][key] = fid
            self.state.pop('pending_workflow',None)
            self.save()
            self.call(['workflow','enable','--workflow-id',fid],write=True)
            actual = next(x for x in self.flows() if x['flowId'] == fid)
            if actual['status'] != 'RUNNING':
                raise RuntimeError('自动化尚未启用：'+flow['name'])

    def provision_dashboard(self):
        if not self.state.get('dashboard_id'):
            if self.state.get('pending_dashboard'):
                raise RuntimeError('仪表盘创建结果未知，请先回读并将dashboard_id填入状态文件')
            self.state['pending_dashboard'] = True; self.save()
            value = self.call(['dashboard','create','--name','本地推投放仪表盘'],write=True)
            self.state['dashboard_id'] = value['dashboardId']
            self.state.pop('pending_dashboard'); self.save()
        did = self.state['dashboard_id']
        for item in materialize(json.loads((ASSETS/'charts.json').read_text()),self.state):
            current = self.call(['dashboard','get','--dashboard-id',did])['charts']
            known_id = self.state.get('charts',{}).get(item['name'])
            found = [c for c in current if c['chartName'] == item['name'] or (known_id and c['chartId'] == known_id)]
            if known_id and not any(c['chartId'] == known_id for c in found):
                raise RuntimeError('保存的图表ID未能读回，需确认是否被删除；不会重复新建：'+item['name'])
            if len(found)>1:
                raise RuntimeError('图表重名：'+item['name'])
            config = {**item['config'],'name':item['name']}
            if not found:
                if self.state.get('pending_chart'):
                    raise RuntimeError('上次图表创建结果未知，请先回读并确认：'+self.state['pending_chart'])
                self.state['pending_chart']=item['name']; self.save()
                made = self.call(['chart','create','--dashboard-id',did,'--config',json.dumps(config,ensure_ascii=False),
                                 '--layout',json.dumps(item['layout'])],write=True)
                self.state.setdefault('charts',{})[item['name']]=made['chartId']
                self.state.pop('pending_chart'); self.save()
            elif found[0]['chartName'] != item['name']:
                self.call(['chart','update','--dashboard-id',did,'--chart-id',found[0]['chartId'],
                           '--config',json.dumps(config,ensure_ascii=False)],write=True)
            current = self.call(['dashboard','get','--dashboard-id',did])['charts']
            if sum(x['chartName']==item['name'] for x in current)!=1:
                raise RuntimeError('图表创建未读回：'+item['name'])

    def run(self, name):
        self.provision_tables(name)
        self.seed()
        self.provision_workflows()
        self.provision_dashboard()
        managed = set(self.state['workflows'].values())
        extra = [x['flowId'] for x in self.flows() if x['status']=='RUNNING' and x['flowId'] not in managed]
        if extra:
            raise RuntimeError('发现不在安装清单中的已启用工作流，请确认是否重复；不会自动停用或删除：'+','.join(extra))
        result = {'status':'已创建并启用','base_url':'https://alidocs.dingtalk.com/i/nodes/'+self.state['base_id'],
                  'tables':len(self.state['tables']),'workflows':len(self.state['workflows']),
                  'next':'管理员填写应用ID、应用密钥、首次授权码，点击获取或刷新授权；自动导入授权本地推账户。仅建表不代表广告数据已查询。'}
        self.state['verification'] = result
        self.save()
        return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--profile',required=True)
    parser.add_argument('--state',type=Path,required=True)
    parser.add_argument('--name',default='本地推AI表')
    parser.add_argument('--yes',action='store_true',help='确认在指定组织创建独立新表和启用工作流')
    parser.add_argument('--plan',action='store_true',help='仅显示创建计划，不写云端')
    args = parser.parse_args()
    try:
        installer = Installer(args.profile,args.state)
        if args.plan:
            print(json.dumps({'tables':{k:len(v['fields']) for k,v in installer.schema.items()},'workflows':10,'dashboard_charts':10},ensure_ascii=False))
        elif not args.yes:
            raise ValueError('请确认目标组织和新表影响后添加--yes')
        else:
            print(json.dumps(installer.run(args.name),ensure_ascii=False,indent=2))
    except (RuntimeError,ValueError,KeyError,OSError) as exc:
        print(json.dumps({'status':'未完成','error':str(exc),'state':str(args.state)},ensure_ascii=False))
        return 1
    return 0


if __name__=='__main__':
    raise SystemExit(main())
