import assert from 'node:assert/strict';
import {manualCommissionOverrides} from './manual_commission_overrides.mjs';
export const fieldSpec={
 id:['商品ID','text'],name:['商品名称','text'],sale:['状态','singleSelect'],
 linke:['林客推广状态','singleSelect'],linkeRate:['林客佣金比例','text'],
 laikeState:['来客推广状态','singleSelect'],laikeRate:['来客佣金(%)','text']};
export const syncFieldKeys=['linke','linkeRate','laikeState','laikeRate'];
export const textValue=v=>v==null?'':typeof v==='object'?Array.isArray(v)?v.map(textValue).join(','):String(v.name??v.text??v.value??''):String(v);
export function fieldsFrom(metadata){const all=metadata.data?.fields;assert.ok(Array.isArray(all),'缺少完整字段定义');const required=new Set(['id','sale',...syncFieldKeys]),result={};for(const [key,[name,type]] of Object.entries(fieldSpec)){const matches=all.filter(x=>x.fieldName===name);if(required.has(key)){assert.equal(matches.length,1,'字段不唯一 '+name);assert.equal(matches[0].type,type,'字段类型不符 '+name);}if(matches.length===1&&matches[0].type===type)result[key]=matches[0].fieldId;}return result;}
export const shanghaiMinute=s=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(s));
const labels={'1000':'视频','1001':'商家视频','1002':'达人视频','1003':'职人视频','2000':'直播','2001':'商家直播','2002':'达人直播','2003':'职人直播','3000':'线下扫码','3001':'直接下单','3002':'职人码','4000':'搜索/商城','5000':'获客卡','5001':'门店卡/到店卡','5002':'商品卡','7000':'增量宝内容成交','7001':'商家内容','7002':'达人内容','7003':'职人内容','7100':'增量宝非内容成交','8000':'抖省省','9000':'豆包'};
const channelBps=v=>Number(v?.commission_mode)===0&&/^\d+$/.test(String(v?.commission_ratio))?Number(v.commission_ratio):null;
export function creatorRates(config){return {video:channelBps(config?.['1002']??config?.['1000']),live:channelBps(config?.['2002']??config?.['2000'])};}
export function targetMatches(config,target){
 const r=creatorRates(config);if(r.video!==target.bps||r.live!==target.bps)return false;
 if(target.scope!=='ordinary')return true;
 const ordinary=[...(config?.['1001']||config?.['1002']?['1001','1002']:['1000']),...(config?.['2001']||config?.['2002']?['2001','2002']:['2000']),...(config?.['3001']?['3001']:['3000']),'4000',...(config?.['5001']||config?.['5002']?['5001','5002']:['5000']),'7100'];
 return ordinary.every(k=>channelBps(config?.[k])===target.bps);
}
export function linkeFacts(item){
 if(!item)return {tag:'未设置',state:'未匹配',sale:'未匹配',actualPercent:null,videoBps:null,liveBps:null,channels:'',status:null};
 const status=Number(item.product_commission_status),config=item.effective_commission_config||{},rates=creatorRates(config);
 const valid=Number(item.effective_commission_mode)===0;
 const channels=Object.entries(config).map(([key,value])=>{const bps=channelBps(value);return (labels[key]||`其他渠道${key}`)+'：'+(bps==null?`收费模式${value?.commission_mode}`:bps/100+'%');}).join('；');
 return {tag:status===1?'已设置':'未设置',state:({0:'未设置',1:'已生效',201:'待审批'})[status]||'需核对',sale:({1:'销售中',2:'已下架'})[Number(item.product_detail?.product_status)]||'未知',actualPercent:valid&&rates.video!==null&&rates.video===rates.live?rates.video/100:null,videoBps:valid?rates.video:null,liveBps:valid?rates.live:null,channels,status};
}
export function linkeDisplay(item){
 if(!item||Number(item.product_commission_status)!==1)return '未设置';
 if(Number(item.effective_commission_mode)===1)return '全部销售额';
 if(Number(item.effective_commission_mode)!==0)return '未设置';
 const c=item.effective_commission_config||{},r=creatorRates(c);
 const fmt=n=>n===null?'未设置':n/100+'%';
 if(r.video===null&&r.live===null)return '未设置';
 if(r.video!==r.live)return '达人视频'+fmt(r.video)+'，达人直播'+fmt(r.live);
 const merchantVideo=channelBps(c['1001']),merchantLive=channelBps(c['2001']);
 if(merchantVideo!==null&&merchantVideo===merchantLive&&merchantVideo!==r.video)
  return '商家视频/直播'+fmt(merchantVideo)+'，达人视频/直播'+fmt(r.video);
 return fmt(r.video);
}
export function laikeDisplay(laike){
 const scope=laike?.scope,raw=laike?.item?.commission_rate;
 const valid=['active','paused'].includes(scope)&&raw!==null&&raw!==undefined&&/^\d+$/.test(String(raw));
 return {state:scope==='active'?'已推广':'未推广',rate:valid?Number(raw)/100+'%':'未设置'};
}
export function laikeTargetBps(item,actual,target){
 if(!item||Number(item.product_commission_status)!==1)return null;
 if(target)return target.bps;
 if(Number(item.effective_commission_mode)===1){
  const r=actual?.product_commission_rate_range,lo=Number(r?.from),hi=Number(r?.to);
  if(!r||!Number.isInteger(lo)||!Number.isInteger(hi)||lo>=hi||hi>8000||hi<100)return null;
  const existing=Number(actual?.commission_rate);
  if(existing>=Math.max(lo,100)&&existing<=hi)return existing;
  return hi;
 }
 const rates=creatorRates(item.effective_commission_config);
 return Number(item.effective_commission_mode)===0&&rates.video!==null&&rates.video===rates.live?rates.video:null;
}
export function planRow({record,item,laike,fields,pendingDetail}){
 const id=textValue(record.cells[fields.id]),target=manualCommissionOverrides.get(id),source=linkeFacts(item),actual=laike?.item,scope=laike?.scope;
 const display=laikeDisplay(laike),actualPercent=display.rate==='未设置'?null:Number(actual.commission_rate)/100;
 const desiredBps=laikeTargetBps(item,actual,target);
 let sourceAction='无需修改';
 if(target){
  if(!item)sourceAction='林客未匹配';
  else if(source.status===201)sourceAction=Number(pendingDetail?.commission_mode_after)===0&&targetMatches(pendingDetail.commission_config_after,target)?'指定费率相同，待审批不重复提交':'已有待审批参数，保留并报告';
  else if(source.status===1&&Number(item.effective_commission_mode)===0&&targetMatches(item.effective_commission_config,target))sourceAction='指定费率已生效';
  else if(source.sale!=='销售中')sourceAction='下架商品，重新在售后恢复指定费率';
  else if([0,1].includes(source.status))sourceAction='需按指定费率配置林客';
  else sourceAction='林客状态需核对';
 }
 const media=actual?.is_only_live?[2]:[1,2];let promotionAction='无需修改';
 if(!item||source.sale!=='销售中')promotionAction='林客未匹配或商品下架，不恢复推广';
 else if(source.status!==1)promotionAction='林客尚未生效，不开通推广';
 else if(!actual)promotionAction='来客未匹配';
 else if(Number(actual.product_status)!==1)promotionAction='来客商品已下架，不恢复推广';
 else if(desiredBps===null)promotionAction='全部销售额或渠道比例不同，核对来客允许区间';
 else if(scope==='active'&&Number(actual.commission_rate)===desiredBps&&media.every(x=>actual.media_type_list?.includes(x)))promotionAction='指定比例及推广状态正确';
 else if(actual.disabled)promotionAction=actual.disabled_reason||'平台禁止推广';
 else if(!actual.product_commission_rate_range||desiredBps<Number(actual.product_commission_rate_range.from)||desiredBps>Number(actual.product_commission_rate_range.to)||desiredBps<100||desiredBps>8000)promotionAction='目标比例超出来客允许区间，不截断或抬高';
 else promotionAction=scope==='active'?'需恢复来客指定比例或带货形式':scope==='paused'?'可按目标比例恢复推广':'可按目标比例开通推广';
 const cells={[fields.linke]:source.tag,[fields.linkeRate]:linkeDisplay(item),[fields.laikeState]:display.state,[fields.laikeRate]:display.rate};
 assert.equal(Object.keys(cells).length,4,'回写只能包含红框4个字段');
 assert.ok(Object.keys(cells).every(id=>syncFieldKeys.some(key=>fields[key]===id)),'回写包含红框外字段');
 return {id,name:textValue(record.cells[fields.name])||item?.product_detail?.product_name||actual?.product_name||'',recordId:record.recordId,manualTargetPercent:target?.percent??null,source,sourceAction,promotionAction,desiredBps,desiredMedia:media,laikeState:display.state,laikeActualPercent:actualPercent,update:{recordId:record.recordId,cells}};
}
export function verifyRecords(updates,records,fields){
 const byId=new Map(records.map(x=>[x.recordId,x]));assert.equal(byId.size,records.length,'回读记录重复');const missing=[],mismatches=[];
 const numbers=new Set(),dates=new Set();
 for(const u of updates){const record=byId.get(u.recordId);if(!record){missing.push(u.recordId);continue;}for(const [key,value] of Object.entries(u.cells)){const a=record.cells[key],t=textValue(a);let equal;if(dates.has(key))equal=t.replace('T',' ').slice(0,16)===value;else if(numbers.has(key))equal=value===null||value===''?t==='':t!==''&&Number(t)===value;else equal=t===textValue(value);if(!equal)mismatches.push({recordId:u.recordId,fieldId:key,expected:value,actual:a});}}
 return {expected:updates.length,readback:records.length,missing,mismatches,verified:missing.length===0&&mismatches.length===0&&records.length===updates.length};
}
