import { readFile } from 'node:fs/promises';
import { page, save } from './creator_scan_regions.mjs';

const prior = await readFile('work/heartbeat_scan_20261124.mjs','utf8');
const template = prior.split('const linkeSource = `')[1].split('`;')[0]
  .replace('credentials:"include",headers:', 'signal:AbortSignal.timeout(15000),credentials:"include",headers:')
  .replace('pageSize:50,follow_user:false,page_count:50', 'pageSize:100,follow_user:false,page_count:100')
  .replace('let page=1,', 'let scanMeta={};let page=1,')
  .replace('const users=payload.data?.user||[];', 'const rawUsers=payload.data?.user;if(!Array.isArray(rawUsers)&&!(rawUsers===undefined&&payload.data?.has_more===false))throw Error("林客列表结构变化");const users=rawUsers||[];scanMeta={raw_count:users.length,cur_page:payload.data.cur_page,cur_page_count:payload.data.cur_page_count};')
  .replace('candidates.push({talent_id:', 'candidates.push({page,metrics:item.author_indicator||{},profile_url:base.homepage_url||"",talent_id:')
  .replace('return {pages:page-1,','return {scan_meta:scanMeta,has_more:hasMore,pages:page-1,');
const output = {pages:0,total_count:0,scanned:0,complete:false,candidates:[],page_evidence:[],read_retries:[]};
const seen = new Set();
async function readPage(number, size = 100) {
  const source = template.replace('pageSize:100,follow_user:false,page_count:100', `pageSize:${size},follow_user:false,page_count:${size}`)
    .replace('let page=1,',`let page=${number},`)
    .replace('while(hasMore&&page<=100)',`while(hasMore&&page<=${number})`);
  return page('linke',source);
}
for(let number=1;number<=100;number++){
  let response;
  for(let attempt=0;attempt<3;attempt++){
    try {
      response=await readPage(number);
      const count=Number(response.scan_meta?.raw_count);
      const total=Number(response.total_count);
      if(!Number.isInteger(count)||!Number.isInteger(total)||total<output.total_count)throw Error('分页总量异常');
      if(number===1&&count===0&&total===0){
        const probe=await readPage(1,50);
        const visible=await page('linke','(()=>({hasCreators:[...document.querySelectorAll("table tbody tr")].some(row=>row.innerText.includes("抖音号"))}))()');
        if(probe.scan_meta?.raw_count||probe.total_count||probe.has_more||visible.hasCreators||attempt<2){
          throw Error('首屏临时空结果，需重新确认实际达人总量');
        }
      }
      if(response.has_more===false){
        const next=await readPage(number+1);
        if(next.scan_meta?.raw_count||next.has_more)throw Error('分页提前结束，下一页仍有数据');
        if(output.scanned+count<Math.max(total,output.total_count))throw Error('扫描行数小于接口总量');
        output.terminal_probe={page:number+1,raw_count:next.scan_meta?.raw_count,has_more:next.has_more};
      }
      break;
    } catch(error){
      output.read_retries.push({page:number,attempt:attempt+1,error:error.message});
      await save('linke-scan',output);
      if(attempt===2)throw error;
      await new Promise(resolve=>setTimeout(resolve,1000*(attempt+1)));
    }
  }
  for(const candidate of response.candidates){
    const key=candidate.talent_id||candidate.douyin_id;
    if(key&&!seen.has(key)){output.candidates.push(candidate);seen.add(key);}
  }
  output.pages=number;
  output.total_count=Math.max(output.total_count,Number(response.total_count));
  output.scanned+=response.scan_meta.raw_count;
  output.page_evidence.push({page:number,total_count:response.total_count,has_more:response.has_more,...response.scan_meta});
  output.candidate_count=output.candidates.length;
  output.complete=response.has_more===false;
  await save('linke-scan',output);
  if(number%6===0||output.complete)console.log(JSON.stringify({pages:number,candidates:output.candidate_count,complete:output.complete}));
  if(output.complete)break;
}
if(!output.complete)throw Error('林客列表未完整翻页');
