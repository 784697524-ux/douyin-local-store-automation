import test from 'node:test';
import assert from 'node:assert/strict';
import {rightsDecision,otherChannelUpper} from '../work/commission_policy.mjs';
import {linkeDisplay,laikeDisplay,laikeTargetBps,syncFieldKeys} from '../work/commission_feedback_core.mjs';
const positive={children:2,priced:2,positive:2,zero:0,zeroRights:0};
const free={children:2,priced:2,positive:1,zero:1,zeroRights:1};
const food={...free,zeroRights:0};
test('全采购价与非餐饮零价权益可选全部销售额',()=>{
 for(const cost of [positive,free])assert.equal(rightsDecision({cost,otherUpper:20,couldUseTotal:true}).mode,1);
});
test('渠道上限和不确定情况',()=>{
 assert.equal(rightsDecision({cost:food,otherUpper:7,couldUseTotal:true}).mode,1);
 assert.equal(rightsDecision({cost:food,otherUpper:9,couldUseTotal:true}).bps,200);
 assert.ok(rightsDecision({cost:food,otherUpper:8,couldUseTotal:true}).hold);
 assert.ok(rightsDecision({cost:{...positive,priced:1},otherUpper:9,couldUseTotal:true}).hold);
 assert.ok(rightsDecision({cost:positive,otherUpper:9,couldUseTotal:false}).hold);
});
test('明确指定优先于价格',()=>{
 assert.equal(rightsDecision({price:1,override:{bps:300}}).bps,300);
 assert.equal(rightsDecision({price:1}).bps,8000);
 assert.equal(otherChannelUpper({tips_content:[{tips_content:'其他渠道费用比例上限 8.01%'}]}),8.01);
});
test('只回写四列，区分待审批和实际状态',()=>{
 assert.equal(syncFieldKeys.length,4);
 assert.equal(linkeDisplay({product_commission_status:201}),'未设置');
 assert.equal(linkeDisplay({product_commission_status:1,effective_commission_mode:1}),'全部销售额');
 assert.deepEqual(laikeDisplay({scope:'active',item:{commission_rate:200}}),{state:'已推广',rate:'2%'});
 assert.deepEqual(laikeDisplay({scope:'paused',item:{commission_rate:300}}),{state:'未推广',rate:'3%'});
 assert.deepEqual(laikeDisplay({scope:'waiting',item:{commission_rate:0}}),{state:'未推广',rate:'未设置'});
});
test('全部销售额仅用来客允许区间',()=>{
 const item={product_commission_status:1,effective_commission_mode:1};
 assert.equal(laikeTargetBps(item,{commission_rate:0,product_commission_rate_range:{from:100,to:500}},null),500);
 assert.equal(laikeTargetBps(item,{commission_rate:200,product_commission_rate_range:{from:100,to:500}},null),200);
 assert.equal(laikeTargetBps(item,{product_commission_rate_range:{from:100,to:50}},null),null);
 assert.equal(laikeTargetBps({...item,product_commission_status:201},{},null),null);
});
import {targetMatches,verifyRecords} from '../work/commission_feedback_core.mjs';
test('旧合并渠道与分渠道的同一比例不重复提交',()=>{
 const c=Object.fromEntries(['1000','2000','3000','4000','5000','7100'].map(k=>[k,{commission_mode:0,commission_ratio:'100'}]));
 assert.equal(targetMatches(c,{scope:'ordinary',bps:100}),true);
 assert.equal(targetMatches(c,{scope:'ordinary',bps:200}),false);
});
test('佣金文本回读保留百分号和全部销售额',()=>{
 const updates=[{recordId:'a',cells:{rate:'2%',other:'全部销售额'}}];
 assert.equal(verifyRecords(updates,[{recordId:'a',cells:{rate:'2%',other:'全部销售额'}}],{linkeRate:'rate',laikeRate:'other'}).verified,true);
 assert.equal(verifyRecords(updates,[{recordId:'a',cells:{rate:'2',other:'全部销售额'}}],{linkeRate:'rate',laikeRate:'other'}).verified,false);
});
