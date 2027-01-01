import {config} from './runtime_config.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {preparePage,fetchState,fetchLimits,fetchChangeList,fetchChangeDetail,opencliEval,equalConfig,runSql} from './daily_linke_rights_commission.mjs';
import {manualCommissionOverrides} from './manual_commission_overrides.mjs';
import {targetMatches} from './commission_feedback_core.mjs';
const daily=process.argv.includes('--daily'),outIndex=process.argv.indexOf('--out');
const out=path.resolve(outIndex>=0?process.argv[outIndex+1]:'outputs/manual-commissions/2026-12-25-138');
if(daily)assert.ok(outIndex>=0&&out.includes(new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai'}).format(new Date())),'每日运行须指定当天独立输出目录');
await fs.mkdir(out,{recursive:true});
assert.ok(daily,'仅支持 --daily --out');
let targets=[...manualCommissionOverrides].map(([id,t])=>({id,...t}));
async function currentSaleIds(){
 const rows=await runSql('SELECT "商品ID" FROM "抖音来客主链接在售商品数据" WHERE "状态"=\'已上架\' LIMIT 1000');
 const counts=await runSql('SELECT COUNT(DISTINCT "商品ID") AS "数量" FROM "抖音来客主链接在售商品数据" WHERE "状态"=\'已上架\'',1);
 assert.ok(rows.length<1000&&new Set(rows.map(r=>r['商品ID'])).size===Number(counts[0]['数量']),'AI在售清单不完整');
 return new Set(rows.map(r=>r['商品ID']));
}
if(daily){const ids=await currentSaleIds();targets=targets.filter(t=>ids.has(t.id));}

const normal=['1001','1002','2001','2002','3001','4000','5000','7100'],zero=['1003','2003','3002','7000','8000','9000'];
const file=path.join(out,'林客执行回执.json');
const execute=process.argv.includes('--execute');
const resume=process.argv.includes('--resume');
const prior=await fs.readFile(file,'utf8').then(JSON.parse).catch(e=>{if(e.code==='ENOENT')return null;throw e;});
if(prior?.batches?.length&&!resume)throw Error('本批已有写入记录，必须先按原回执对账');
function desired(target,item,ranges){
 assert.ok(ranges,'未取得实时渠道区间');
 const original=Number(item.product_commission_status)===1?item.effective_commission_config||{}:{};
 if(target.scope==='creator'){
  const config=Object.fromEntries(Object.entries(original).map(([k,v])=>[k,{commission_mode:Number(v.commission_mode),commission_ratio:String(v.commission_ratio)}]));
  if(!Object.keys(config).length)for(const k of [...normal,...zero])config[k]={commission_mode:0,commission_ratio:'0'};
  for(const [split,unsplit] of [['1002','1000'],['2002','2000']]){const k=config[split]||!config[unsplit]?split:unsplit;config[k]={commission_mode:0,commission_ratio:String(target.bps)};}
  for(const [k,v] of Object.entries(config)){const r=ranges[k],n=Number(v.commission_ratio);assert.ok(r&&v.commission_mode===0&&Number.isInteger(n)&&n>=Number(r.lower_boundary)&&n<=Number(r.upper_boundary),'达人渠道或原渠道费率不在允许区间 '+k);}
  return config;
 }
 const config=Object.fromEntries(Object.entries(original).filter(([k])=>!['1000','2000','3000'].includes(k)).map(([k,v])=>[k,{commission_mode:Number(v.commission_mode),commission_ratio:String(v.commission_ratio)}]));
 const regular=[...normal];if(original['5001']||original['5002']){regular.splice(regular.indexOf('5000'),1,'5001','5002');delete config['5000'];}
 for(const k of regular)config[k]={commission_mode:0,commission_ratio:String(target.bps)};
 for(const k of zero)config[k]??={commission_mode:0,commission_ratio:'0'};
 for(const [k,v] of Object.entries(config)){const r=ranges[k],n=Number(v.commission_ratio);assert.ok(r&&v.commission_mode===0&&Number.isInteger(n)&&n>=Number(r.lower_boundary)&&n<=Number(r.upper_boundary),`渠道${k}不允许${(n/100).toFixed(2)}%，实时上限${r?Number(r.upper_boundary)/100:'未知'}%`);}
 return config;
}
const same=(item,modeKey,configKey,config)=>Number(item?.[modeKey])===0&&equalConfig(item?.[configKey],config);
await preparePage();const before=await fetchState(),byId=new Map(before.items.map(x=>[String(x.product_id),x]));
const limits=await fetchLimits(targets.filter(x=>byId.has(x.id)).map(x=>x.id));
const rows=[];
for(const target of targets){const item=byId.get(target.id),row={...target,name:item?.product_detail?.product_name||'',beforeStatus:item?Number(item.product_commission_status):null,saleStatus:item?Number(item.product_detail?.product_status):null};rows.push(row);
 if(!item){row.result='林客未匹配，已发起商品同步等待平台';continue;}
 try{row.desired=desired(target,item,limits[target.id]?.traffic_source_range_map);}catch(e){row.result='平台费率区间不允许';row.reason=e.message;continue;}
 if(Number(item.product_commission_status)===1&&Number(item.effective_commission_mode)===0&&targetMatches(item.effective_commission_config,target)){row.result='已按指定费率生效';row.verified=true;row.recordId=String(item.commission_record_id||'');continue;}
 if(Number(item.product_commission_status)===201){const record=String(item.commission_record_id||'');const details=record?await fetchChangeDetail(record):[];const d=details.find(d=>String(d.product_detail?.product_id||d.product_id)===row.id);const exact=Number(d?.commission_mode_after)===0&&targetMatches(d?.commission_config_after,target);row.result=exact?'指定费率已待审批':'已有其他参数待审批，未覆盖';row.verified=exact;row.recordId=record;continue;}
 if(daily&&row.saleStatus!==1){row.result='商品已下架，重新在售后恢复指定费率';continue;}
 if(![0,1].includes(Number(item.product_commission_status))){row.result='当前费用状态不允许提交';continue;}
 row.result='待提交';
}
const planned=rows.filter(r=>r.result==='待提交'),summary=()=>rows.reduce((o,r)=>(o[r.result]=(o[r.result]||0)+1,o),{});
if(resume&&prior?.batches?.length){for(const b of prior.batches){for(const id of b.ids){const row=rows.find(r=>r.id===id),old=prior.rows.find(r=>r.id===id);assert.ok(row?.verified&&equalConfig(row.desired,old.desired),'原写入尚未通过审批号和费率对账 '+id);}b.status='按原审批号只读对账已核验';b.reconciledAt=new Date().toISOString();}}
const report={startedAt:prior?.batches?.length?prior.startedAt:new Date().toISOString(),execute,targets:targets.length,rows,limits,batches:resume?prior.batches:[],status:execute?'执行准备':'预检完成'};
const save=()=>fs.writeFile(file,JSON.stringify(report,null,2),{mode:0o600});await save();
console.log(JSON.stringify({file,execute,planned:planned.length,counts:summary()}));
if(!execute)process.exit(0);
const online=planned.filter(r=>r.saleStatus===1),offline=planned.filter(r=>r.saleStatus!==1),batches=[];
if(online.length){batches.push(online.slice(0,1));for(let i=1;i<online.length;i+=20)batches.push(online.slice(i,i+20));}
for(const row of offline)batches.push([row]);
for(const batch of batches){
 const ids=batch.map(r=>r.id),[live,range]=await Promise.all([fetchState(),fetchLimits(ids)]),liveMap=new Map(live.items.map(x=>[String(x.product_id),x]));
 const allowed=daily?await currentSaleIds():null;
 const items=[];
 for(const row of batch){const item=liveMap.get(row.id);assert.ok(!allowed||allowed.has(row.id),'商品已不在AI在售范围');assert.ok(item&&[0,1].includes(Number(item.product_commission_status)),'提交前费用状态发生变化 '+row.id);const config=desired(row,item,range[row.id]?.traffic_source_range_map);assert.ok(equalConfig(config,row.desired),'提交前原参数或区间变化 '+row.id);items.push({...item,commission_ratio:'',waiting_accept_commission_mode:0,waiting_accept_commission_config:config});}
 const receipt={ids,before:batch.map(r=>({id:r.id,status:liveMap.get(r.id).product_commission_status,recordId:String(liveMap.get(r.id).commission_record_id||'')})),ranges:range,status:'提交前已保存'};report.batches.push(receipt);await save();
 const payload={sku_order_id:config.sku,product_item_list:items,agreement_scene_list:[],biz_common_param:{}};
 try{receipt.response=await opencliEval(`(async()=>{const u=new URL(location.href);if(u.origin!=='https://www.life-partner.cn'||u.searchParams.get('skuOrderId')!==${JSON.stringify(config.sku)}||u.searchParams.get('merchantId')!==${JSON.stringify(config.merchant)})throw Error('合作不匹配');const r=await fetch('/life/partner/v2/commission/product-commission/save/?ac_app=10159&accountId='+${JSON.stringify(config.account)},{method:'POST',credentials:'include',headers:{'content-type':'application/json'},body:JSON.stringify(${JSON.stringify(payload)})});const j=await r.json();return {httpStatus:r.status,statusCode:j.status_code,message:j.status_msg||'',logId:j.log_id||''};})()`);}catch(e){receipt.requestError=e.message;}
 await save();let verified=false;
 for(let attempt=0;attempt<5;attempt++){
  if(attempt)await new Promise(r=>setTimeout(r,1000));
  const after=await fetchState(),map=new Map(after.items.map(x=>[String(x.product_id),x]));
  const candidates=batch.filter(row=>{const item=map.get(row.id);return [1,201].includes(Number(item?.product_commission_status))&&String(item?.commission_record_id||'');});
  if(candidates.length!==batch.length)continue;
  const changes=await fetchChangeList(),cache=new Map(),results=[];
  for(const row of batch){const item=map.get(row.id),record=String(item.commission_record_id||'');assert.ok(record&&changes.some(c=>String(c.id)===record),'审批号尚未进入变更列表');if(!cache.has(record))cache.set(record,await fetchChangeDetail(record));const details=cache.get(record).filter(d=>String(d.product_detail?.product_id||d.product_id)===row.id);assert.equal(details.length,1);assert.equal(Number(details[0].commission_mode_after),0);assert.ok(equalConfig(details[0].commission_config_after,row.desired),'审批全渠道配置不匹配 '+row.id);if(Number(item.product_commission_status)===1)assert.ok(same(item,'effective_commission_mode','effective_commission_config',row.desired),'生效费率不匹配');row.result=Number(item.product_commission_status)===1?'指定费率已生效':'已提交指定费率待审批';row.recordId=record;row.verified=true;results.push({id:row.id,status:row.result,recordId:record});}
  receipt.status='商品、审批号和全渠道费率已核验';receipt.verified=results;verified=true;await save();console.log(JSON.stringify({batch:report.batches.length,verified:results.length,offline:batch[0].saleStatus!==1,counts:summary()}));break;
 }
 if(!verified){
  const knownRejection=receipt.response&&Number(receipt.response.statusCode)!==0;
  if(knownRejection){receipt.status='平台拒绝，未重试';for(const row of batch){row.result='平台拒绝提交';row.reason=receipt.response.message||String(receipt.response.statusCode);}await save();continue;}
  receipt.status='结果待核对，停止后续写入';report.status=receipt.status;await save();throw Error('写入结果待核对，禁止重放 '+file);
 }
}
report.status='执行结束，已保留待审批和受限项';report.finishedAt=new Date().toISOString();await save();
console.log(JSON.stringify({file,status:report.status,counts:summary()}));
