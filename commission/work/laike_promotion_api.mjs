import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
import { evaluate } from './laike_base_commission_review.mjs';
export const auditDir=process.env.PROMOTION_AUDIT_DIR||'/Users/likai/Documents/Codex/2026-11-12/shi/outputs/laike-base-commission/all-promotion-2026-12-24';
export const laike=script=>evaluate(process.env.LAIKE_PROFILE||'qqbmnh37',process.env.LAIKE_SESSION||'laike-latest-three',script);
export const linke=script=>evaluate(process.env.LINKE_PROFILE||'w5kd4huu',process.env.LINKE_SESSION||'linke-latest-three',script);
export async function readPlans(names=['active','paused','waiting']){
  const templates=JSON.parse(await fs.readFile(`${auditDir}/读取接口模板.json`,'utf8'));
  const result={};
  for(const name of names){
    const t=templates[name];assert.ok(t);let cursor=t.request.cursor,total;const rows=[],seen=new Set();
    while(true){
      assert.ok(!seen.has(String(cursor)));seen.add(String(cursor));
      const request={...t.request,cursor};
      const p=await laike(`(async()=>{const u=new URL(location.href);if(u.origin!=='https://life.douyin.com'||u.searchParams.get('groupid')!=='1748531528342532'||!document.body.innerText.includes('浙江银泰百货有限公司'))throw Error('来客账户不匹配');const r=await fetch(${JSON.stringify(t.path+'?root_life_account_id=7154217521283860521')},{method:'POST',credentials:'include',cache:'no-store',headers:{'content-type':'application/json'},body:JSON.stringify(${JSON.stringify(request)})});const j=await r.json();if(!r.ok||Number(j.status_code)!==0)throw Error(j.status_msg||'列表读取失败');return {cursor:j.cursor,rows:(j.data?.plan_list||[]).map(x=>Object.fromEntries(Object.entries(x).filter(([k])=>!/image|token|signature|url/i.test(k))))};})()`);
      total??=Number(p.cursor.Total);assert.equal(Number(p.cursor.Total),total);assert.equal(Number(p.cursor.Count),p.rows.length);rows.push(...p.rows);
      if(!p.cursor.HasMore)break;assert.ok(p.rows.length);cursor=p.cursor.NextCursor;
    }
    assert.equal(rows.length,total);assert.equal(new Set(rows.map(x=>String(x.product_id))).size,total);
    result[name]={total,rows};
  }
  return result;
}
export async function readLinke(){
  const items=[];let total;
  for(let page=1;total===undefined||items.length<total;page++){
    const p={ac_app:'10159',sku_order_id:'7710294333962635298',accountId:'1742753311221772',page_index:String(page),page_size:'1000',query_scene_list:'0',manage_perm_list:''};
    const data=await linke(`(async()=>{const u=new URL(location.href);if(u.origin!=='https://www.life-partner.cn'||u.searchParams.get('skuOrderId')!=='7710294333962635298'||u.searchParams.get('merchantId')!=='7326816397294618687')throw Error('林客合作不匹配');const r=await fetch('/life/partner/v2/commission/product-commission/list/?'+new URLSearchParams(${JSON.stringify(p)}),{credentials:'include',cache:'no-store'});const j=await r.json();if(!r.ok||Number(j.status_code)!==0)throw Error(j.status_msg||'林客列表读取失败');return {total:j.data.total,items:j.data.product_item_list.map(x=>({...x,product_detail:Object.fromEntries(Object.entries(x.product_detail||{}).filter(([k])=>!/image|img|token|signature|url/i.test(k)))}))};})()`);
    total??=Number(data.total);assert.equal(Number(data.total),total);assert.equal(data.items.length,Math.min(1000,total-items.length));items.push(...data.items);
  }
  assert.equal(new Set(items.map(x=>String(x.product_id))).size,total);return {total,items};
}
export function creatorRate(item){
  if(Number(item?.product_commission_status)!==1||Number(item?.product_detail?.product_status)!==1||Number(item?.effective_commission_mode)!==0)return null;
  const c=item.effective_commission_config||{},v=c['1002']??c['1000'],l=c['2002']??c['2000'];
  if([v,l].some(x=>Number(x?.commission_mode)!==0||!/^\d+$/.test(String(x?.commission_ratio))))return null;
  return Number(v.commission_ratio)===Number(l.commission_ratio)?Number(v.commission_ratio):null;
}
export async function savePromotion(products){
  assert.ok(products.length>0&&products.length<=20);assert.equal(new Set(products.map(x=>x.product_id)).size,products.length);
  for(const x of products){assert.match(x.product_id,/^\d{10,25}$/);assert.ok(Number.isInteger(x.commission_rate)&&x.commission_rate>=100&&x.commission_rate<=8000);}
  const t=JSON.parse(await fs.readFile(`${auditDir}/已验证恢复接口模板.json`,'utf8'));
  assert.equal(t.path,'/life/alliance/v1/merchant/store/wide/task/save/');assert.deepEqual(Object.keys(t.request),['product_list']);
  const payload={product_list:products};
  return laike(`(async()=>{const u=new URL(location.href);if(u.origin!=='https://life.douyin.com'||u.searchParams.get('groupid')!=='1748531528342532'||!document.body.innerText.includes('浙江银泰百货有限公司'))throw Error('来客账户不匹配');const r=await fetch(${JSON.stringify(t.path+'?root_life_account_id=7154217521283860521')},{method:'POST',credentials:'include',headers:{'content-type':'application/json'},body:JSON.stringify(${JSON.stringify(payload)})});return {http_status:r.status,body:await r.json()};})()`);
}
