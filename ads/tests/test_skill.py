import asyncio
import csv
import io
import json
import os
import stat
import sys
import tempfile
import unittest
from datetime import date
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
import local_ads
import dingtalk_setup as install
from runtime import api, auth, balance, daily


class Response:
    def __init__(self, data): self.data = data
    def __enter__(self): return self
    def __exit__(self, *args): pass
    def read(self): return json.dumps(self.data).encode()


class ContractTests(unittest.TestCase):
    def test_all_templates_bind_to_fresh_ids(self):
        schema = json.loads((ROOT/'assets/aitable/schema.json').read_text())
        state = {'base_id':'TEST_BASE', 'tables':{k:{'table_id':'TEST_'+k,
            'fields':{name:'F_'+k+'_'+name for name in v['fields']}} for k,v in schema.items()}}
        for path in (ROOT/'assets/aitable/workflows').glob('*.json'):
            flow = install.materialize(install.prepare_template(path.stem),state)
            self.assertNotIn('@@', json.dumps(flow),path.name)
            for step in flow['steps'].values():
                if step['type']=='Python': compile(step['data']['code'],path.name,'exec')
        charts = install.materialize(json.loads((ROOT/'assets/aitable/charts.json').read_text()),state)
        self.assertEqual(len(charts),10)
        self.assertNotIn('@@',json.dumps(charts))
        occupied=set()
        for chart in charts:
            p=chart['layout']
            self.assertLessEqual(p['x']+p['w'],12)
            cells={(x,y) for x in range(p['x'],p['x']+p['w']) for y in range(p['y'],p['y']+p['h'])}
            self.assertFalse(occupied & cells,'仪表盘组件重叠')
            occupied |= cells

    def test_auth_import_uses_typed_python_output(self):
        flow = install.prepare_template('auth')['steps']
        self.assertNotIn('next',flow['account'])
        self.assertEqual(flow['account_note']['next'],'account')
        scope={}; exec(flow['account_row']['data']['code'],scope)
        self.assertEqual(scope['main']({'row':'{"id":"90001","name":"示例"}'}),
                         {'account_id':'90001','account_name':'示例'})

    def test_auth_refresh_is_scheduled_keepalive_with_notify(self):
        flow = install.prepare_template('auth_refresh')
        start = flow['steps']['start']
        self.assertEqual(start['type'],'Scheduled')
        self.assertEqual(start['data']['mode'],'weekly')
        self.assertEqual(flow['steps']['authorize']['data']['code'],(ROOT/'scripts/runtime/auth.py').read_text())
        params = {p['name']:p for p in flow['steps']['authorize']['data']['params']}
        self.assertEqual(params['force']['value'],'no')
        self.assertEqual(params['enabled']['value'],'启用')
        self.assertEqual(flow['steps']['failed']['next'],'notify')
        self.assertEqual(flow['steps']['notify']['type'],'SendMessage')
        self.assertEqual(flow['steps']['notify']['data']['to']['users'],[{'ref':'$.system_node.ownerUserId'}])
        self.assertNotIn('checked_at',json.dumps(flow['steps']['save']['data']['values']))

    def test_embedded_runtime_matches_cli(self):
        import ast
        for name in ('query','bulk'):
            tree=ast.parse(install.prepare_template(name)['steps']['query']['data']['code'])
            call=next(n for n in ast.walk(tree) if isinstance(n,ast.Call) and isinstance(n.func,ast.Name) and n.func.id=='exec')
            self.assertEqual(call.args[0].value,(ROOT/'scripts/runtime/daily.py').read_text())

    def test_wrong_organization_refused(self):
        with tempfile.TemporaryDirectory() as folder:
            p=Path(folder)/'manifest.json';p.write_text('{"profile":"organization-a"}')
            with self.assertRaises(ValueError):install.Installer('organization-b',p)

    def test_resume_uses_id_despite_server_renaming(self):
        flows=[{'flowId':'TEST_FLOW','name':'查询1'}]
        self.assertEqual(install.find_workflow(flows,'查询','TEST_FLOW'),flows)
        with self.assertRaises(RuntimeError):install.find_workflow(flows,'查询','MISSING_FLOW')

    def test_date_bounds(self):
        self.assertEqual(len(local_ads.validate_dates('2020-01-01','2020-01-31')),31)
        for start,end in [('2020-01-01','2020-02-01'),('2020-01-02','2020-01-01'),('2999-01-01','2999-01-01')]:
            with self.assertRaises(ValueError):local_ads.validate_dates(start,end)

    def test_application_secret_is_not_authorization(self):
        r=auth.main({'enabled':'启用','app_id':'123','app_secret':'test-only'})
        self.assertEqual(r['ok'],'no')
        self.assertIn('授权',r['error'])
        self.assertNotIn('test-only',r['error'])

    def test_credentials_private_and_outside_repository(self):
        with tempfile.TemporaryDirectory() as folder:
            p=Path(folder)/'credentials.json';local_ads.save_private(p,{'test':True})
            if os.name=='posix':self.assertEqual(stat.S_IMODE(p.stat().st_mode),0o600)
        with self.assertRaises(ValueError):local_ads.save_private(ROOT/'credentials.json',{})

    def test_csv_formula_safety(self):
        output=local_ads.csv_bytes([{'x':'=1+1','y':'9000000000000000123'}],{'x':'名称','y':'ID'}).decode('utf-8-sig')
        rows=list(csv.reader(io.StringIO(output)))
        self.assertEqual(rows[1],["'=1+1",'9000000000000000123'])

    def test_export_keeps_zero_and_missing_distinct(self):
        dataset={'standard':[{'project_id':'9000000000000000123','cost':0,'show_count':None}],
                 'roi2':[], 'dashboard':[{'stat_date':'2020-01-01','local_account_id':'90001',
                     'account_name':'示例','data_type':'标准投放','subtype':'标准推广','cost':0,
                     'order_count':None,'order_amount':None,'show_count':None}], 'runs':[]}
        with tempfile.TemporaryDirectory() as folder:
            out=Path(folder)/'new'
            result=local_ads.export_bundle(out,dataset)
            rows=list(csv.DictReader((out/'汇总.csv').read_text(encoding='utf-8-sig').splitlines()))
            self.assertEqual(rows[0]['消耗'],'0');self.assertEqual(rows[0]['成交金额'],'')
            self.assertEqual(result['standard_rows'],1)
            detail=(out/'标准及权益明细.csv').read_text(encoding='utf-8-sig')
            self.assertIn('9000000000000000123',detail)
            self.assertNotIn('曝光次数',detail.splitlines()[0])
            with self.assertRaises(ValueError):local_ads.export_bundle(out,dataset)

    def test_promotion_types_are_not_guessed_from_name(self):
        self.assertEqual(daily._promotion_type('PRODUCT_PAY','LIVE'),'直播权益')
        self.assertEqual(daily._promotion_type('PURCHASE','VIDEO_IMAGE'),'短视频/图文权益')
        self.assertEqual(daily._promotion_type('CONTENT_HEAT','LIVE'),'标准推广')
        self.assertEqual(daily._promotion_type(None,None),'类型待确认')


class ApiTests(unittest.TestCase):
    @patch('runtime.api.time.sleep')
    def test_account_discovery_pagination_and_dedup(self,sleep):
        answers=[{'list':[{'account_id':'9','account_type':'CUSTOMER_ADMIN'},
                          {'account_id':'8','account_type':'PLATFORM_ROLE_LIFE'}]},
                 {'accounts':[{'account_id':'91','account_name':'A'}],'page_info':{'total_page':2}},
                 {'accounts':[{'account_id':'92','account_name':'B'}],'page_info':{'total_page':2}},
                 {'adv_list':[{'local_account_id':'91'},{'local_account_id':'93'}]}]
        with patch.object(api,'api_get',side_effect=answers) as get:
            r=api.discover('test-token')
        self.assertEqual(len(r['accounts']),3);self.assertTrue(r['complete'])
        self.assertEqual(get.call_args_list[2].args[2]['page'],2)

    def test_unsupported_account_type_is_explicit(self):
        with patch.object(api,'api_get',return_value={'list':[{'account_id':'9','account_type':'AGENT'}]}):
            r=api.discover('test-token')
        self.assertFalse(r['complete']);self.assertTrue(r['warnings'])

    @patch('runtime.api.time.sleep')
    def test_rate_limit_retries_are_bounded(self,sleep):
        with patch('urllib.request.urlopen',return_value=Response({'code':40100,'request_id':'test'})) as get:
            with self.assertRaises(RuntimeError):api.api_get('test-token','/readonly',{})
        self.assertEqual(get.call_count,4)
        self.assertEqual([c.args[0] for c in sleep.call_args_list],[2,4,8])

    def test_network_error_does_not_echo_secret(self):
        with patch('urllib.request.urlopen',side_effect=OSError('test-token')):
            with self.assertRaises(RuntimeError) as err:api.api_get('test-token','/readonly',{})
        self.assertNotIn('test-token',str(err.exception))

    @patch('time.sleep')
    def test_balance_batching_units_and_missing(self,sleep):
        from urllib.parse import urlparse,parse_qs
        batches=[]
        def fetch(req,**kwargs):
            ids=json.loads(parse_qs(urlparse(req.full_url).query)['account_ids'][0]);batches.append(ids)
            return Response({'code':0,'data':{'list':[{'account_id':x,'balance':1234} for x in ids if x!=42]}})
        with patch('urllib.request.urlopen',side_effect=fetch):
            result=balance.main({'access_token':'test-token','records':json.dumps([{'id':str(x)} for x in range(1,67)])})
        self.assertEqual([len(x) for x in batches],[20,20,20,6])
        rows=[json.loads(x) for x in result['rows']]
        self.assertEqual(next(x for x in rows if x['account_id']=='1')['balance'],12.34)
        self.assertIsNone(next(x for x in rows if x['account_id']=='42')['balance'])


class ReportTests(unittest.IsolatedAsyncioTestCase):
    async def test_report_pagination_and_missing_list(self):
        from unittest.mock import AsyncMock
        client=SimpleNamespace(report=AsyncMock(side_effect=[
            {'data':{'list':[{'id':1}],'page_info':{'total_page':2}}},
            {'data':{'list':[{'id':2}]}}]))
        service=daily.SyncService(client,SimpleNamespace(credential_ref=''))
        self.assertEqual(len(await service._fetch_pages('/readonly',{},'list')),2)
        client.report=AsyncMock(return_value={'data':{}})
        with self.assertRaises(daily.OceanEngineError):await service._fetch_pages('/readonly',{},'list')
        client.report=AsyncMock(return_value={'data':{'list':[],'page_info':{'total_page':1001}}})
        with self.assertRaises(daily.OceanEngineError):await service._fetch_pages('/readonly',{},'list')

    async def test_roi2_total_is_not_double_counted(self):
        from unittest.mock import AsyncMock
        rows=[{'gender':gender,'video_stat_cost_for_roi2':value,
               'video_oto_pay_order_count_for_roi2':1,'video_oto_pay_order_stat_amount_for_roi2':value*3}
              for gender,value in [('FEMALE',10),('MALE',20),('TOTAL',30)]]
        service=daily.SyncService(None,SimpleNamespace(credential_ref=''))
        service._fetch_pages=AsyncMock(return_value=rows)
        request=daily.SyncInput('test','test',90001,'示例',date(2020,1,1),date(2020,1,1),'ROI2',(),())
        result=await service._one_roi2_row(request,date(2020,1,1),'POI_ROI2',poi_id=None,aweme_id=None,run_id='test',sync_time='')
        self.assertEqual(result['cost'],30);self.assertEqual(result['pay_roi'],3)
        self.assertIsNone(result['show_count']);self.assertIsNone(result['backend_plan_id'])
        self.assertIsNone(result['redemption_order_count'])


if __name__=='__main__': unittest.main()
