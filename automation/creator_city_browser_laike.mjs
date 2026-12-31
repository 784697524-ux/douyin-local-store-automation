import assert from 'node:assert/strict';
import {page,save} from './creator_scan_regions.mjs';
import {ensureMerchant} from './creator_switch_daily.mjs';
import {identityCheck,source} from './creator_daily_source.mjs';
export async function ensureLaikeCityPage(){
 return ensureMerchant(source('laike').key);
}
export async function prepareLaikeCitySearch(){
 const {merchant}=source('laike');
 const session=await ensureLaikeCityPage();
 assert.equal(session.root,merchant.root);
 const checkPage=identityCheck(merchant);
 await page('laike',`(()=>{${checkPage}return true})()`);
 let evidence;try{evidence=await page('laike',`(async()=>{
  const sleep=ms=>new Promise(r=>setTimeout(r,ms));
  if(location.origin!=='https://life.douyin.com'||new URL(location.href).searchParams.get('groupid')!=='${merchant.group}'||!document.body.innerText.includes('达人广场'))throw Error('来客页面或身份变化');
  if(!window.__creatorLaikeCityRestore){const f=window.fetch,o=XMLHttpRequest.prototype.open,s=XMLHttpRequest.prototype.send;window.__creatorLaikeCityRequests=[];
   const keep=(url,body)=>{if(!url||!String(url).includes('/talent_square/talent/search/')||!new URL(String(url),location.origin).pathname.endsWith('/talent_square/talent/search/'))return null;let value;try{value=JSON.parse(body)}catch{return null}const e={biz:Object.fromEntries([...new URL(String(url),location.origin).searchParams].filter(([k])=>['life_biz_view_id','life_account_biz_ids'].includes(k))),root:new URL(String(url),location.origin).searchParams.get('root_life_account_id'),path:new URL(String(url),location.origin).pathname,body:value,at:new Date().toISOString()};window.__creatorLaikeCityRequests.push(e);return e;};
   window.fetch=function(a,b){const e=keep(typeof a==='string'?a:a.url,b?.body),p=f.apply(this,arguments);if(e)p.then(r=>r.clone().json().then(j=>{e.responseKeys=Object.keys(j);e.status=j.status_code;e.frequency=j.contact_record_frequency})).catch(()=>{});return p;};
   XMLHttpRequest.prototype.open=function(m,url){this.__creatorLaikeCityUrl=url;return o.apply(this,arguments)};XMLHttpRequest.prototype.send=function(body){const e=keep(this.__creatorLaikeCityUrl,body);if(e)this.addEventListener('loadend',()=>{try{const j=JSON.parse(this.responseText);e.responseKeys=Object.keys(j);e.status=j.status_code;e.frequency=j.contact_record_frequency}catch{}},{once:true});return s.apply(this,arguments)};
   window.__creatorLaikeCityRestore=()=>{window.fetch=f;XMLHttpRequest.prototype.open=o;XMLHttpRequest.prototype.send=s;};}
  const e=[...document.querySelectorAll('.byted-cascader')].find(x=>x.innerText.includes('常驻城市'));if(!e)throw Error('常驻城市控件不存在');let f=e[Object.keys(e).find(k=>k.startsWith('__reactFiber'))],p;
  for(;f;f=f.return)if(Array.isArray(f.memoizedProps?.datasource)&&typeof f.memoizedProps.onValueChange==='function'){p=f.memoizedProps;break;}if(!p)throw Error('城市选项未核实');
  const cities=p.datasource.flatMap(parent=>(parent.children||[]).map(child=>({label:child.label,value:child.value,province:parent.label}))),city=cities.find(x=>x.label==='杭州市');if(!city)throw Error('实际城市选项没有杭州');
  const old=window.__creatorLaikeCityRequests.length;p.onValueChange([city.value]);await sleep(400);const b=[...document.querySelectorAll('button')].find(x=>x.innerText.trim()==='查询'&&!x.disabled);if(!b)throw Error('查询入口不存在');b.click();
  for(let n=0;n<60;n++){const r=window.__creatorLaikeCityRequests.slice(old).find(x=>JSON.stringify(x.body).includes(city.value.split('_').at(-1)));if(r?.frequency)return {url:location.href,cities,selectedCity:city,request:r};await sleep(200);}throw Error('未捕获真实城市请求');
 })()`);

} finally {await page('laike',"(()=>{window.__creatorLaikeCityRestore?.();delete window.__creatorLaikeCityRequests;delete window.__creatorLaikeCityRestore;return true})()");}
assert.equal(evidence.request.root,merchant.root);
assert.equal(evidence.request.status,0);
assert.equal(evidence.request.path,'/life/alliance/v1/merchant/talent_square/talent/search/');

 assert.ok(evidence.request.frequency?.daily_contact_limit>0);
 await save('laike-city-search-evidence',evidence);
 return evidence;
}
if(process.argv[1]?.endsWith('/creator_city_browser_laike.mjs')){
 const e=await prepareLaikeCitySearch();console.log(JSON.stringify({verified:true,cities:e.cities.length,root:e.request.root,quota:e.request.frequency}));
}
