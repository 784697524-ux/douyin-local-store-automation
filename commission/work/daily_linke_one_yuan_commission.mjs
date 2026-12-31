import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import path from "node:path";
import { manualCommissionOverrides } from './work/manual_commission_overrides.mjs';
import { fetchChangeDetail, fetchLimits, fetchState, opencliEval, preparePage, runSql } from "./daily_linke_rights_commission.mjs";

const execute=process.argv.includes("--execute");
const day=new Intl.DateTimeFormat("sv-SE",{timeZone:"Asia/Shanghai"}).format(new Date());
const outputRoot=path.resolve("outputs","01a1d061-b5b5-7da3-9776-4d5ef660e75c","daily-linke-rights");
const table='"抖音来客主链接在售商品数据"';
const where='"状态" = \'已上架\' AND "售价(元)" = 1';
const sku="7710294333962635298";
const account="1742753311221772";
const regular=["1001","1002","2001","2002","3001","4000","7100"];
const defaults=["1003","2003","3002","8000","9000"];
const unsplit=new Set(["1000","2000","3000"]);
const ratio=8000;

async function eligibleProducts(){
  const [records,counts]=await Promise.all([
    runSql('SELECT "商品ID","商品名称","商品类型","售价(元)" FROM '+table+" WHERE "+where+' ORDER BY "商品ID" LIMIT 1000'),
    runSql('SELECT COUNT(*) AS "记录数",COUNT(DISTINCT "商品ID") AS "商品数" FROM '+table+" WHERE "+where,1),
  ]);
  const count=Number(counts[0]?.["记录数"]);
  if(records.length!==count||count!==Number(counts[0]?.["商品数"])||
     new Set(records.map(row=>row["商品ID"])).size!==records.length||
     records.some(row=>!/^\d{10,25}$/.test(row["商品ID"])||Number(row["售价(元)"])!==1)){
    throw Error("AI表在售1元商品清单未通过总数、唯一性或价格核验");
  }
  return new Map(records.map(row=>[row["商品ID"],row]));
}

const indexState=state=>new Map(state.items.map(item=>[String(item.product_id),item]));
const statusOf=item=>Number(item?.product_commission_status);
const onSale=item=>Number(item?.product_detail?.product_status)===1;
const rateOf=(config,key)=>config?.[key]?.commission_ratio;
const regularKeys=config=>[...regular,...(config?.["5001"]||config?.["5002"]?["5001","5002"]:["5000"])];
const already80=(mode,config)=>Number(mode)===0&&regularKeys(config).every(key=>
  Number(config?.[key]?.commission_mode)===0&&Number(rateOf(config,key))===ratio);
const sameRates=(actual,expected)=>Object.entries(expected).every(([key,value])=>
  Number(actual?.[key]?.commission_mode)===value.commission_mode&&String(rateOf(actual,key))===value.commission_ratio);

function proposal(item,bounds){
  const ranges=bounds?.traffic_source_range_map;
  if(!ranges)throw Error("未返回实时费用比例区间");
  const current=statusOf(item)===1?item.effective_commission_config:null;
  if(current&&Number(item.effective_commission_mode)!==0)throw Error("原收费模式不是按销售额比例");
  if(statusOf(item)===1&&(!current||Object.keys(current).length===0))throw Error("原配置无法核对");
  const config=Object.fromEntries(Object.entries(current||{}).filter(([key])=>!unsplit.has(key)).map(([key,value])=>[key,{
    commission_mode:Number(value.commission_mode),commission_ratio:String(value.commission_ratio),
  }]));
  for(const key of defaults)config[key] ??= {commission_mode:0,commission_ratio:"0"};
  if(!["7001","7002","7003"].some(key=>config[key]))config["7000"] ??= {commission_mode:0,commission_ratio:"0"};
  for(const key of regularKeys(current))config[key]={commission_mode:0,commission_ratio:String(ratio)};
  for(const [key,setting] of Object.entries(config)){
    const bounds=ranges[key];
    const n=Number(setting.commission_ratio);
    if(!bounds||setting.commission_mode!==0||!Number.isInteger(n)||
      !Number.isFinite(Number(bounds.lower_boundary))||!Number.isFinite(Number(bounds.upper_boundary))||
      n<Number(bounds.lower_boundary)||n>Number(bounds.upper_boundary)){
      throw Error("林客渠道 "+key+" 当前允许区间不符合目标费率");
    }
  }
  return config;
}

async function submit(items){
  const script="(async()=>{const u=new URL(location.href);"+
    "if(u.origin!==\"https://www.life-partner.cn\"||u.searchParams.get(\"skuOrderId\")!=="+JSON.stringify(sku)+")throw Error(\"林客合作页面不匹配\");"+
    "const body="+JSON.stringify({sku_order_id:sku,product_item_list:items,agreement_scene_list:[],biz_common_param:{}})+";"+
    "const r=await fetch(\"/life/partner/v2/commission/product-commission/save/?ac_app=10159&accountId="+account+"\",{method:\"POST\",credentials:\"include\",headers:{\"content-type\":\"application/json\"},body:JSON.stringify(body)});"+
    "const j=await r.json();return{httpStatus:r.status,statusCode:j.status_code,message:j.status_msg||\"\",logId:j.log_id||\"\"};})()";
  return opencliEval(script);
}

const page=await preparePage();
const [eligible,initial]=await Promise.all([eligibleProducts(),fetchState()]);
const before=indexState(initial);
const needingBounds=[...eligible.keys()].filter(id=>{
  const item=before.get(id);
  return !manualCommissionOverrides.has(id)&&onSale(item)&&[0,1].includes(statusOf(item))&&!already80(item.effective_commission_mode,item.effective_commission_config);
});
const bounds=await fetchLimits(needingBounds);
const list=[];
const planned=[];
for(const [id,ai] of eligible){
  const live=before.get(id);
  const row={id,name:ai["商品名称"],type:ai["商品类型"],priceYuan:1,currentStatus:live?statusOf(live):null,
    currentShortVideo:rateOf(live?.effective_commission_config,"1002")??rateOf(live?.effective_commission_config,"1000")??null,
    currentLive:rateOf(live?.effective_commission_config,"2002")??rateOf(live?.effective_commission_config,"2000")??null};
  list.push(row);
  if(manualCommissionOverrides.has(id)){row.result='遵循用户指定费率，跳过1元80%规则';row.manualPercent=manualCommissionOverrides.get(id).percent;continue;}
  if(!live){row.result="林客当前合作未匹配";continue;}
  if(!onSale(live)){row.result="林客未在售";continue;}
  if(statusOf(live)===201){row.result="已有待审批费用";continue;}
  if(![0,1].includes(statusOf(live))){row.result="费用状态无法核对";continue;}
  if(already80(live.effective_commission_mode,live.effective_commission_config)){row.result="普通渠道已是80%";continue;}
  try{
    const desired=proposal(live,bounds[id]);
    row.result="可提交普通渠道80%";
    row.original=live.effective_commission_config||{};
    row.desired=desired;
    planned.push(row);
  }catch(error){row.result="待核对平台区间或原费率";row.reason=error.message;}
}

await mkdir(outputRoot,{recursive:true});
const folder=await mkdtemp(path.join(outputRoot,day+"-1元80%-"));
const file=path.join(folder,execute?"执行回执.json":"预检清单.json");
const report={day,execute,cooperation:page.url,productCount:list.length,plannedCount:planned.length,
  rows:list,page_limit_evidence:bounds,batches:[],verified:[],status:"已完成预检"};
const save=()=>writeFile(file,JSON.stringify(report,null,2)+"\n",{mode:0o600});
const counts=Object.fromEntries([...new Set(list.map(row=>row.result))].map(name=>[name,list.filter(row=>row.result===name).length]));
await save();
console.log(JSON.stringify({file,counts,planned:planned.length}));

async function verifyBatch(batch){
  const after=indexState(await fetchState());
  const result=[];
  const changeCache=new Map();
  for(const row of batch){
    const live=after.get(row.id);
    const id=String(live?.commission_record_id||"");
    if(!id||![1,201].includes(statusOf(live)))throw Error("平台尚无可核验记录 "+row.id);
    if(!changeCache.has(id))changeCache.set(id,await fetchChangeDetail(id));
    const detail=changeCache.get(id).find(item=>String(item.product_detail?.product_id||item.product_id)===row.id);
    if(Number(detail?.commission_mode_after)!==0||!sameRates(detail?.commission_config_after,row.desired)||
       (statusOf(live)===1&&(!already80(live.effective_commission_mode,live.effective_commission_config)||
         !sameRates(live.effective_commission_config,row.desired))))throw Error("审批记录中的产品或费率未核验 "+row.id);
    result.push({id:row.id,commissionRecordId:id,status:statusOf(live)===201?"待总部或商家审批":"已生效"});
  }
  return result;
}

if(execute){
  const batches=planned.length?[[planned[0]]]:[];
  for(let i=1;i<planned.length;i+=20)batches.push(planned.slice(i,i+20));
  for(const batch of batches){
    const ids=batch.map(row=>row.id);
    const [nowEligible,now,nowBounds]=await Promise.all([eligibleProducts(),fetchState(),fetchLimits(ids)]);
    const current=indexState(now);
    const items=batch.map(row=>{
      const item=current.get(row.id);
      if(!nowEligible.has(row.id)||!onSale(item)||statusOf(item)!==row.currentStatus||
        !sameRates(item.effective_commission_config,row.original)||
        Object.keys(item.effective_commission_config||{}).length!==Object.keys(row.original).length||
        !sameRates(proposal(item,nowBounds[row.id]),row.desired)){
        throw Error("提交前价格、平台区间或原佣金变化 "+row.id);
      }
      return {...item,commission_ratio:"",waiting_accept_commission_mode:0,waiting_accept_commission_config:row.desired};
    });
    const receipt={ids,page_limit_evidence:nowBounds,status:"提交前已保存"};
    report.batches.push(receipt);
    report.status="提交中";
    await save();
    try{receipt.response=await submit(items);}catch(error){receipt.requestError=String(error.message).split("\n")[0].slice(0,300);}
    await save();
    try {
      const verified=await verifyBatch(batch);
      report.verified.push(...verified);
      receipt.status="逐商品和审批号已核验";
      await save();
      console.log(JSON.stringify({verified}));
    }catch(error){
      receipt.status="提交结果待核对";
      receipt.error=error.message;
      report.status=receipt.status;
      await save();
      throw Error("批次未核验，已保留原回执 "+file+" "+error.message);
    }
  }
  report.status="完成";
  await save();
  console.log(JSON.stringify({file,submitted:report.verified.length,counts}));
}
