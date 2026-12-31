import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {preparePage,fetchState,fetchChangeDetail} from '../daily_linke_rights_commission.mjs';
import {readPlans,auditDir} from './laike_promotion_api.mjs';
import {manualCommissionOverrides} from './manual_commission_overrides.mjs';
import {fieldSpec,syncFieldKeys,fieldsFrom,planRow,shanghaiMinute,textValue,verifyRecords} from './commission_feedback_core.mjs';
const stage=process.argv[2],out=path.resolve(process.argv[3]||'');
assert.ok(['snapshot','plan','verify'].includes(stage),'阶段须为snapshot、plan或verify');
const day=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai'}).format(new Date());assert.ok(out.includes(day),'必须使用当天独立目录');await fs.mkdir(out,{recursive:true});
const write=(name,value)=>fs.writeFile(path.join(out,name),JSON.stringify(value,null,2),{mode:0o600});
const load=async name=>JSON.parse(await fs.readFile(path.join(out,name),'utf8'));
if(stage==='snapshot'){
 assert.equal(path.resolve(auditDir),out,'PROMOTION_AUDIT_DIR必须与输出目录一致');
 for(const file of ['读取接口模板.json','已验证恢复接口模板.json','来客开通接口模板.json']){const target=path.join(out,file);if(await fs.access(target).then(()=>false,()=>true))await fs.copyFile(path.resolve('outputs/manual-commissions/2026-12-25-138',file),target);}
 const exec=promisify(execFile),session=process.env.LAIKE_SESSION||'laike-commission',profile=process.env.LAIKE_PROFILE||'qqbmnh37';
 const page='https://life.douyin.com/p/liteapp/alliance_merchant/merchant/store_wide/manage?enter_from=commerce_home&enter_source=&groupid=1748531528342532';
 await preparePage();
 let current;try{const r=await exec('opencli',['browser','eval','({url:location.href,ready:document.body.innerText.includes("浙江银泰百货有限公司")})','--session',session,'--profile',profile,'--window','background'],{maxBuffer:1024*1024});const j=JSON.parse(r.stdout.split('\n').find(x=>x.startsWith('{')));if(j.ok)current=j.data;}catch{}
 if(!current?.ready||!current?.url?.startsWith('https://life.douyin.com/p/liteapp/alliance_merchant/merchant/store_wide/manage'))await exec('opencli',['browser','open',page,'--session',session,'--profile',profile,'--window','background'],{maxBuffer:4*1024*1024});
 async function retryRead(fn){for(let a=1;;a++){try{return await fn();}catch(e){if(a===3||!/服务异常|timed out|timeout|ECONNRESET|未加载|未匹配/.test(String(e.stdout||'')+e.message))throw e;await new Promise(r=>setTimeout(r,a*1500));}}}
 const [linke,laike]=await Promise.all([retryRead(fetchState),retryRead(()=>readPlans())]);
 const detail={},cache=new Map();
 for(const item of linke.items.filter(x=>manualCommissionOverrides.has(String(x.product_id))&&Number(x.product_commission_status)===201)){const rid=String(item.commission_record_id||'');if(!rid)continue;if(!cache.has(rid))cache.set(rid,await fetchChangeDetail(rid));detail[String(item.product_id)]=cache.get(rid).find(x=>String(x.product_detail?.product_id||x.product_id)===String(item.product_id));}
 await write('平台快照.json',{day,checkedAt:new Date().toISOString(),linke,laike,pendingDetails:detail});console.log(JSON.stringify({out,stage,linkeTotal:linke.total,laikeTotals:Object.fromEntries(Object.entries(laike).map(([k,v])=>[k,v.total]))}));
}
if(stage==='plan'){
 const [metadata,snapshot]=await Promise.all([load('字段定义.json'),load('平台快照.json')]),fields=fieldsFrom(metadata);assert.equal(snapshot.day,day);assert.ok(Date.now()-new Date(snapshot.checkedAt).getTime()<15*60000,'平台快照已超过15分钟，请重新采集');
 const records=new Map(),productIds=new Map();
 for(const name of (await fs.readdir(out)).filter(x=>/^AI输入.*\.json$/.test(x))){const data=(await load(name)).data;assert.ok(data?.records&&data.hasMore!==true&&!data.nextCursor,'AI输入分页未结束 '+name);for(const r of data.records){const id=textValue(r.cells[fields.id]);assert.ok(id&&r.recordId,'AI缺少真实商品ID或recordId');if(productIds.has(id))assert.equal(productIds.get(id),r.recordId,'AI重复商品ID');productIds.set(id,r.recordId);if(records.has(r.recordId))assert.equal(textValue(records.get(r.recordId).cells[fields.id]),id);records.set(r.recordId,r);}}
 assert.ok(records.size,'AI输入为空');
 const linke=new Map(snapshot.linke.items.map(x=>[String(x.product_id),x])),laike=new Map();for(const [scope,g] of Object.entries(snapshot.laike))for(const item of g.rows){assert.ok(!laike.has(item.product_id),'来客跨列表重复');laike.set(item.product_id,{scope,item});}
 const rows=[];for(const record of records.values()){const id=textValue(record.cells[fields.id]),aiStatus=textValue(record.cells[fields.sale]);rows.push({...planRow({record,item:linke.get(id),laike:laike.get(id),fields,checkedAt:shanghaiMinute(snapshot.checkedAt),pendingDetail:snapshot.pendingDetails?.[id]}),aiStatus,maintenanceEligible:aiStatus==='已上架'||manualCommissionOverrides.has(id)});}
 const updates=rows.map(x=>x.update),missingManual=[...manualCommissionOverrides.keys()].filter(id=>!productIds.has(id));
 const writeFieldIds=syncFieldKeys.map(key=>fields[key]);
 for(const update of updates){assert.equal(Object.keys(update.cells).length,7);assert.ok(Object.keys(update.cells).every(id=>writeFieldIds.includes(id)),'计划包含红框外字段');}
 const report={day,checkedAt:snapshot.checkedAt,fields,writeFieldIds,writeFieldNames:syncFieldKeys.map(key=>fieldSpec[key][0]),scope:'AI表全表所有有商品ID的记录（含历史和下架），仅回写截图红框7个字段',count:rows.length,missingManual,rows,updates};await write('回写计划.json',report);
 const commands=[];for(let n=0;n<updates.length;n+=100){const file=path.join(out,`AI更新批次${n/100+1}.json`);await fs.writeFile(file,JSON.stringify(updates.slice(n,n+100),null,2),{mode:0o600});commands.push({writeFile:file,recordIds:updates.slice(n,n+100).map(x=>x.recordId),fieldIds:[fields.id,...Object.keys(updates[n]?.cells||{})],readbackFile:`AI回读批次${n/100+1}.json`});}
 await write('批次命令参数.json',commands);
 const maintenanceRows=rows.filter(x=>x.maintenanceEligible);
 await write('平台修复计划.json',{checkedAt:snapshot.checkedAt,manualTargets:manualCommissionOverrides.size,linke:maintenanceRows.filter(x=>x.sourceAction==='需按指定费率配置林客'),laike:maintenanceRows.filter(x=>['需恢复来客指定比例或带货形式','可按目标比例恢复推广','可按目标比例开通推广'].includes(x.promotionAction)),exceptions:rows.filter(x=>x.promotionAction!=='指定比例及推广状态正确'&&x.promotionAction!=='无需修改')});
 console.log(JSON.stringify({out,stage,records:rows.length,writeFieldNames:report.writeFieldNames,manualTargets:manualCommissionOverrides.size,manualMissingInAI:missingManual,batches:commands.length,linkeChanges:maintenanceRows.filter(x=>x.sourceAction==='需按指定费率配置林客').length,laikeChanges:maintenanceRows.filter(x=>['需恢复来客指定比例或带货形式','可按目标比例恢复推广','可按目标比例开通推广'].includes(x.promotionAction)).length}));
}
if(stage==='verify'){
 const plan=await load('回写计划.json'),records=[];for(const name of (await fs.readdir(out)).filter(x=>/^AI回读批次\d+\.json$/.test(x))){const j=await load(name);assert.ok(Array.isArray(j.data?.records),'回读缺少records');records.push(...j.data.records);}
 const check=verifyRecords(plan.updates,records,plan.fields),expectedIds=new Map(plan.rows.map(x=>[x.recordId,x.id]));for(const r of records)if(textValue(r.cells[plan.fields.id])!==expectedIds.get(r.recordId))check.mismatches.push({recordId:r.recordId,field:'商品ID',reason:'业务键不符'});
 check.verified=check.verified&&check.mismatches.length===0;check.checkedAt=new Date().toISOString();check.sourceCheckedAt=plan.checkedAt;check.writeFieldNames=plan.writeFieldNames;check.writeFieldCount=plan.writeFieldIds?.length;await write('回写核验结果.json',check);console.log(JSON.stringify({out,stage,...check}));if(!check.verified)process.exitCode=1;
}
