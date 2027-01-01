export function rightsDecision({id,price,override,cost,otherUpper,couldUseTotal,protectedItem=false}){
 if(!override&&protectedItem)return {hold:'用户已手工调整，保留现状'};
 if(override)return {mode:0,bps:override.bps,reason:'用户指定'};
 if(Number(price)===1)return {mode:0,bps:8000,reason:'1元80%'};
 const complete=cost&&Number(cost.children)>0&&Number(cost.priced)===Number(cost.children);
 const positive=complete&&Number(cost.positive)===Number(cost.children);
 const freeRights=complete&&Number(cost.zero)>0&&Number(cost.positive)+Number(cost.zero)===Number(cost.children)
   &&Number(cost.zeroRights)===Number(cost.zero);
 const cap=typeof otherUpper==='number'&&Number.isFinite(otherUpper)?otherUpper:null;
 if(positive||freeRights||(cap!==null&&cap<8)){
  return couldUseTotal===true?{mode:1,bps:null,reason:positive?'全部子品采购价大于0':freeRights?'零价子品均为无需返款的非餐饮权益':'其他渠道上限小于8%'}
    :{hold:'平台不允许全部销售额，需确认固定比例'};
 }
 if(!complete||cap===null)return {hold:'子品采购价或渠道上限证据不完整'};
 if(cap>8)return {mode:0,bps:200,reason:'其他渠道上限大于8%，默认2%'};
 return {hold:'上限等于8%，需确认'};
}
export function otherChannelUpper(info){
 const text=(info?.tips_content||[]).map(x=>x.tips_content||'').join(' ');
 const m=text.match(/其他渠道费用比例上限\s*([\d.]+)\s*%/);
 return m?Number(m[1]):null;
}
