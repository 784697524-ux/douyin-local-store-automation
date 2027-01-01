import {config} from './runtime_config.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {readPlans,laike,auditDir} from './laike_promotion_api.mjs';
import {fetchState,runSql} from './daily_linke_rights_commission.mjs';
import {manualCommissionOverrides} from './manual_commission_overrides.mjs';
import {targetMatches,laikeTargetBps} from './commission_feedback_core.mjs';

const out=path.resolve(process.argv[2]||'');
const execute=process.argv.includes('--execute');
const day=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai'}).format(new Date());
assert.ok(out.includes(day));assert.equal(path.resolve(auditDir),out);
const load=async n=>JSON.parse(await fs.readFile(path.join(out,n),'utf8'));
const [fix,template]=await Promise.all([load('平台修复计划.json'),load('来客开通接口模板.json')]);
assert.ok(Date.now()-Date.parse(fix.checkedAt)<15*60000,'计划超过15分钟，须重新采集');
assert.equal(template.path,'/life/alliance/v1/merchant/store/wide/task/save/');assert.equal(template.http,200);assert.equal(template.reply.status_code,0);assert.equal(template.request.auto_enable_new_product_commission,false);
const file=path.join(out,'来客同步执行回执.json');
const prior=await fs.readFile(file,'utf8').then(JSON.parse).catch(e=>{if(e.code==='ENOENT')return null;throw e;});
assert.ok(!prior?.batches?.length,'已有提交，必须按原商品ID只读对账，不得重放');
const index=plans=>new Map(Object.entries(plans).flatMap(([scope,g])=>g.rows.map(item=>[String(item.product_id),{scope,item}])));
const media=item=>item.is_only_live?[2]:[1,2];
const correct=(x,row)=>x?.scope==='active'&&Number(x.item.product_status)===1&&Number(x.item.commission_rate)===row.bps&&row.media.every(v=>x.item.media_type_list?.includes(v));
function classify(row,source,destination){
 assert.ok(source&&Number(source.product_commission_status)===1&&Number(source.product_detail?.product_status)===1,'林客尚未生效或已下架 '+row.id);
 const target=manualCommissionOverrides.get(row.id);
 if(target)assert.ok(Number(source.effective_commission_mode)===0&&targetMatches(source.effective_commission_config,target),'林客指定费率发生变化 '+row.id);
 const bps=laikeTargetBps(source,destination?.item,target);
 assert.ok(Number.isInteger(bps)&&bps===row.bps,'林客实际费率发生变化 '+row.id);
 if(correct(destination,row))return {result:'已按目标费率推广，无需重复提交',verified:true};
 const a=destination?.item;if(!a)return {result:'来客未匹配'};
 if(Number(a.product_status)!==1||a.disabled)return {result:'平台不允许提交',reason:a.disabled_reason||'商品未在售'};
 const r=a.product_commission_rate_range;
 if(!r||Number(r.from)>=Number(r.to)||bps<100||bps>8000||bps<Number(r.from)||bps>Number(r.to))return {result:'目标费率超出实时区间',reason:JSON.stringify(r)};
 if(destination.scope==='active')return {result:'需使用独立编辑入口核对佣金或带货形式'};
 assert.deepEqual(media(a),row.media,'商品可用带货形式变化');
 return {result:'可提交',range:r,beforeScope:destination.scope};
}
async function currentSaleIds(){
 const rows=await runSql('SELECT "商品ID" FROM "抖音来客主链接在售商品数据" WHERE "状态"=\'已上架\' LIMIT 1000');
 const counts=await runSql('SELECT COUNT(DISTINCT "商品ID") AS "数量" FROM "抖音来客主链接在售商品数据" WHERE "状态"=\'已上架\'',1);
 assert.ok(rows.length<1000&&new Set(rows.map(r=>r['商品ID'])).size===Number(counts[0]['数量']),'AI在售清单不完整');
 return new Set(rows.map(r=>r['商品ID']));
}
const allowedIds=await currentSaleIds();
const [source,plans]=await Promise.all([fetchState(),readPlans()]);
const sources=new Map(source.items.map(x=>[String(x.product_id),x])),destinations=index(plans);
const rows=fix.laike.filter(x=>allowedIds.has(x.id)).map(x=>({id:x.id,name:x.name,bps:x.desiredBps,media:x.desiredMedia}));
assert.equal(new Set(rows.map(x=>x.id)).size,rows.length);
for(const row of rows)Object.assign(row,classify(row,sources.get(row.id),destinations.get(row.id)));
const report={day,startedAt:new Date().toISOString(),execute,sourceCheckedAt:fix.checkedAt,rows,batches:[],status:'预检完成'};
const save=()=>fs.writeFile(file,JSON.stringify(report,null,2),{mode:0o600});await save();
const queue=rows.filter(x=>x.result==='可提交');console.log(JSON.stringify({file,execute,planned:queue.length,alreadyCorrect:rows.filter(x=>x.verified).length,restricted:rows.filter(x=>!x.verified&&x.result!=='可提交').length}));
if(execute)for(let n=0;n<queue.length;n+=20){
 const batch=queue.slice(n,n+20),[live,livePlans]=await Promise.all([fetchState(),readPlans()]);
 const freshAllowed=await currentSaleIds();
 const sourceMap=new Map(live.items.map(x=>[String(x.product_id),x])),destinationMap=index(livePlans),products=[];
 for(const row of batch){assert.ok(freshAllowed.has(row.id),'商品已离开AI在售范围');const current=classify(row,sourceMap.get(row.id),destinationMap.get(row.id));if(current.verified){Object.assign(row,current);continue;}assert.equal(current.result,'可提交','提交前状态变化 '+row.id);products.push({commission_rate:row.bps,media_type_list:row.media,product_id:row.id});}
 if(!products.length){await save();continue;}
 const receipt={ids:products.map(x=>x.product_id),request:{auto_enable_new_product_commission:false,product_list:products},status:'提交前已保存'};report.batches.push(receipt);await save();
 try{receipt.response=await laike(`(async()=>{const u=new URL(location.href);if(u.origin!=='https://life.douyin.com'||u.searchParams.get('groupid')!==${JSON.stringify(config.laikeGroup)}||!document.body.innerText.includes(${JSON.stringify(config.laikeLabel)}))throw Error('来客账户不匹配');const r=await fetch(${JSON.stringify(template.path+'?root_life_account_id='+config.laikeAccount)},{method:'POST',credentials:'include',headers:{'content-type':'application/json'},body:JSON.stringify(${JSON.stringify(receipt.request)})});const j=await r.json();return {http:r.status,statusCode:j.status_code,message:j.status_msg||'',successNum:j.success_num,body:j};})()`);}catch(e){receipt.error=e.message;}
 await save();let verified=false;
 for(let a=0;a<10;a++){if(a)await new Promise(r=>setTimeout(r,3000));const after=index(await readPlans(['active']));for(const row of batch)if(correct(after.get(row.id),row)){row.verified=true;row.result='推广中、费率及带货形式已核验';row.after=after.get(row.id).item;}if(batch.every(x=>x.verified)){verified=true;break;}}
 receipt.status=verified?'全部商品已独立核验':'结果待核对，禁止重放';await save();if(!verified)throw Error(receipt.status+' '+file);
 console.log(JSON.stringify({batch:report.batches.length,verified:batch.length}));
}
report.status=execute?'执行结束':'预检完成';report.finishedAt=new Date().toISOString();await save();
console.log(JSON.stringify({file,verified:rows.filter(x=>x.verified).length,submitted:report.batches.reduce((n,x)=>n+x.ids.length,0),restricted:rows.filter(x=>!x.verified&&x.result!=='可提交').length}));
