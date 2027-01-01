import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {config,requireConfig} from './runtime_config.mjs';
const exec=promisify(execFile);
export const auditDir=process.env.PROMOTION_AUDIT_DIR;
async function evaluate(profile,session,source){
 const {stdout}=await exec('opencli',['browser','eval',source,'--session',session,'--profile',profile,'--window','background'],{maxBuffer:30e6,timeout:150000});
 const r=JSON.parse(stdout.split(/\r?\n/).find(x=>x.startsWith('{')));if(!r.ok)throw Error(r.error?.message||'OpenCLI失败');return r.data;
}
export const laike=source=>{requireConfig(['laikeProfile','laikeGroup','laikeAccount','laikeLabel']);return evaluate(config.laikeProfile,config.laikeSession,source);};
const guard=()=>`const u=new URL(location.href);if(u.origin!=='https://life.douyin.com'||u.searchParams.get('groupid')!==${JSON.stringify(config.laikeGroup)}||!document.body.innerText.includes(${JSON.stringify(config.laikeLabel)}))throw Error('来客账户不匹配');`;
export async function readPlans(names=['active','paused','waiting']){
 assert.ok(auditDir,'需设置PROMOTION_AUDIT_DIR');const templates=JSON.parse(await fs.readFile(auditDir+'/读取接口模板.json','utf8')),result={};
 for(const name of names){const t=templates[name];assert.ok(t);let cursor=t.request.cursor,total;const rows=[],seen=new Set();
  while(true){assert.ok(!seen.has(String(cursor)));seen.add(String(cursor));const request={...t.request,cursor};
   const p=await laike(`(async()=>{${guard()}const r=await fetch(${JSON.stringify(t.path+'?root_life_account_id='+config.laikeAccount)},{method:'POST',credentials:'include',cache:'no-store',headers:{'content-type':'application/json'},body:JSON.stringify(${JSON.stringify(request)})});const j=await r.json();if(!r.ok||Number(j.status_code)!==0)throw Error(j.status_msg||'列表读取失败');return {cursor:j.cursor,rows:(j.data?.plan_list||[]).map(x=>Object.fromEntries(Object.entries(x).filter(([k])=>!/image|token|signature|url/i.test(k))))};})()`);
   total??=Number(p.cursor.Total);assert.equal(Number(p.cursor.Total),total);assert.equal(Number(p.cursor.Count),p.rows.length);rows.push(...p.rows);if(!p.cursor.HasMore)break;assert.ok(p.rows.length);cursor=p.cursor.NextCursor;
  }assert.equal(rows.length,total);assert.equal(new Set(rows.map(x=>String(x.product_id))).size,total);result[name]={total,rows};
 }return result;
}
