import fs from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { pathToFileURL } from "node:url";
import { manualCommissionOverrides } from './work/manual_commission_overrides.mjs';

const execFileAsync = promisify(execFile);
const ROOT = "/Users/likai/Documents/Codex/2026-11-12/shi";
const OUTPUT_DIR = path.join(ROOT, "outputs", "01a1d061-b5b5-7da3-9776-4d5ef660e75c", "daily-linke-rights");
const DWS = "/Users/likai/.codex/skills/dingtalk-aitable-sql/runtime/dws";
const PROFILE = "ding10dfcbc0c7dabea235c2f4657eb6378f:11231702";
const BASE_ID = "mExel2BLV54XkBXoCLvPAEnzWgk9rpMq";
const SESSION = "linke-commission";
const BROWSER_PROFILE = process.env.OPENCLI_PROFILE || "w5kd4huu";
const ACCOUNT_ID = "1742753311221772";
const SKU_ORDER_ID = "7710294333962635298";
const ORDER_ID = "7710294333962618914";
const MERCHANT_ID = "7326816397294618687";
const DETAIL_URL = "https://www.life-partner.cn/vmok/order-detail?__pid__=7138317552123381775&dept_id=7296876630751004672&from_page=new_my_customer&lpBackPath=%2Fvmok%2Fcrm%2Fcustomer-list%3Ffrom_module%3Dmenu%26from_page%3Dworkbench_creator_find_creator&merchantId=7326816397294618687&orderId=7710294333962618914&queryScene=0&skuOrderId=7710294333962635298&tabName=ChargeSetting";
const MAX_CHANNELS = ["1001", "1002", "2001", "2002", "3001", "4000", "5000", "7100"];
const ZERO_CHANNELS = ["1003", "2003", "3002", "7000", "8000", "9000"];

const ELIGIBLE_SQL = `SELECT "商品ID" AS "主品ID", "商品名称" AS "主品名称", "售价(元)" FROM "抖音来客主链接在售商品数据" WHERE "商品类型" = '商场权益包' AND "状态" = '已上架' ORDER BY "商品ID" LIMIT 1000`;
const TOTAL_SQL = `SELECT COUNT(*) AS "记录数", COUNT(DISTINCT "商品ID") AS "商品数" FROM "抖音来客主链接在售商品数据" WHERE "商品类型" = '商场权益包' AND "状态" = '已上架'`;

function parseArgs() {
  const execute = process.argv.includes("--execute");
  const preparePageOnly = process.argv.includes("--prepare-page-only");
  const verifyIndex = process.argv.indexOf("--verify-report");
  const verifyReport = verifyIndex >= 0 ? process.argv[verifyIndex + 1] : null;
  const onlyIndex = process.argv.indexOf("--only-ids");
  const onlyIds = onlyIndex >= 0 ? process.argv[onlyIndex + 1] : null;
  if (execute && (verifyReport || preparePageOnly)) throw Error("页面恢复和回执核验模式只执行读取");
  if (onlyIndex >= 0 && (!execute || !/^\d+(,\d+)*$/.test(onlyIds ?? ""))) {
    throw Error("续跑须指定 --execute 和逗号分隔的主品ID");
  }
  return { execute, verifyReport, preparePageOnly, onlyIds: onlyIds ? new Set(onlyIds.split(",")) : null };
}

export function parsePsql(stdout) {
  const rows = [];
  let row, count;
  for (const line of stdout.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const footer = line.trim().match(/^\((\d+) rows?\)$/);
    if (footer) {
      if (count !== undefined) throw Error("DWS重复返回行数");
      count = Number(footer[1]);
      continue;
    }
    if (count !== undefined) throw Error("DWS行数之后存在未识别内容");
    const marker = line.trim().match(/^-\[ RECORD (\d+) \]-$/);
    if (marker) {
      if (Number(marker[1]) !== rows.length + 1) throw Error("DWS记录顺序不完整");
      row = {};
      rows.push(row);
      continue;
    }
    // Expanded output separates each field from its value only once, so a
    // literal pipe inside a product name cannot become another column.
    const separator = line.indexOf("|");
    const key = separator < 0 ? "" : line.slice(0, separator).trim();
    if (!row || !key || Object.hasOwn(row, key)) throw Error(`DWS纵向结果格式异常: ${line}`);
    row[key] = line.slice(separator + 1).replace(/^ /, "").trimEnd();
  }
  const keys = rows[0] && JSON.stringify(Object.keys(rows[0]));
  if (count !== rows.length || rows.some(value => !Object.keys(value).length || JSON.stringify(Object.keys(value)) !== keys)) {
    throw Error("DWS记录行数或字段不完整");
  }
  return rows;
}

export async function runSql(sql, limit = 1000) {
  const { stdout } = await execFileAsync(
    DWS,
    ["--profile", PROFILE, "aitable", "psql", "-d", BASE_ID, "--limit", String(limit), "--expanded", "-c", sql],
    { maxBuffer: 64 * 1024 * 1024 },
  );
  return parsePsql(stdout);
}

async function discoverTables() {
  const commands = [
    ["-l"],
    ["-t", "04pweW5"],
  ];
  const metadata = await Promise.all(commands.map(async args => {
    const { stdout } = await execFileAsync(DWS, ["--profile", PROFILE, "aitable", "psql", "-d", BASE_ID, ...args]);
    return stdout;
  }));
  if (!metadata[0].includes("抖音来客主链接在售商品数据")
      || !metadata[1].includes("商品ID") || !metadata[1].includes("商品名称")
      || !metadata[1].includes("商品类型") || !metadata[1].includes("状态") || !metadata[1].includes("售价(元)")) throw Error("AI表字段结构已变化");
  await Promise.all([
    runSql('SELECT "商品ID","商品名称","商品类型","状态","售价(元)" FROM "抖音来客主链接在售商品数据" LIMIT 3', 3),
  ]);
  const audits = await Promise.all([
    runSql(TOTAL_SQL, 1),
  ]);
  const rows = audits.map(result => result[0]);
  if (rows[0]["记录数"] !== rows[0]["商品数"]) throw Error("在售权益包主品ID重复，需核对AI表");
  return { metadata, audits };
}

export async function opencliEval(script) {
  return opencli(["browser", "eval", "--session", SESSION, script, "--window", "background"]);
}

async function opencli(args) {
  const { stdout } = await execFileAsync(
    "opencli",
    [...args, "--profile", BROWSER_PROFILE],
    { maxBuffer: 128 * 1024 * 1024, timeout: 120_000 },
  );
  const envelope = JSON.parse(stdout.trim());
  if (!envelope.ok) throw new Error(`OpenCLI失败: ${JSON.stringify(envelope.error)}`);
  return envelope.data;
}

export async function preparePage() {
  const sessionState = await opencli(["browser", "state", "--session", SESSION, "--window", "background"]).catch(() => null);
  const current = sessionState?.url ? new URL(sessionState.url) : null;
  if (current?.origin !== "https://www.life-partner.cn" || current?.pathname !== "/vmok/order-detail"
      || current?.searchParams.get("skuOrderId") !== SKU_ORDER_ID
      || current?.searchParams.get("orderId") !== ORDER_ID
      || current?.searchParams.get("merchantId") !== MERCHANT_ID
      || current?.searchParams.get("tabName") !== "ChargeSetting") {
    // Recover the dedicated background session without focusing or navigating a user's tab.
    await opencli(["browser", "unbind", "--session", SESSION]).catch(() => null);
    await opencli(["browser", "open", DETAIL_URL, "--session", SESSION, "--window", "background"]);
  }
  const observed = await opencliEval(`(async()=>{
    for(let attempt=0;attempt<25;attempt++){
      const u=new URL(location.href);
      const content=document.querySelector("#content_wrapper")?.innerText||"";
      if(u.pathname==="/vmok/order-detail"&&u.searchParams.get("skuOrderId")===${JSON.stringify(SKU_ORDER_ID)}
        &&u.searchParams.get("orderId")===${JSON.stringify(ORDER_ID)}
        &&u.searchParams.get("merchantId")===${JSON.stringify(MERCHANT_ID)}
        &&content.includes("合作详情")&&content.includes(${JSON.stringify(ORDER_ID)})&&content.includes("费用设置")
        &&content.includes("服务中")) return {url:location.href,verified:true};
      if(/验证码|扫码登录|登录失效|没有权限|不可见/.test(content)) throw Error("合作页面登录或权限需要处理");
      await new Promise(resolve=>setTimeout(resolve,400));
    }
    throw Error("合作费用页面未加载完成");
  })()`);
  return observed;
}

async function fetchProductSnapshot() {
  const pageSize = 1000;
  const items = [];
  const productIds = new Set();
  let total, unsetCount, pageUrl;

  for (let pageIndex = 1; total === undefined || items.length < total; pageIndex++) {
    const page = await opencliEval(`(async()=>{
      const url = new URL(location.href);
      const sku = ${JSON.stringify(SKU_ORDER_ID)};
      if (url.origin !== "https://www.life-partner.cn" || url.pathname !== "/vmok/order-detail" ||
          url.searchParams.get("skuOrderId") !== sku || !document.body.innerText.includes("服务中")) {
        throw Error("林客合作页面不匹配");
      }
      const params = new URLSearchParams({ac_app:"10159",sku_order_id:sku,query_scene_list:"0",manage_perm_list:"",
        page_index:${pageIndex},page_size:${pageSize},accountId:${JSON.stringify(ACCOUNT_ID)}});
      const response = await fetch("/life/partner/v2/commission/product-commission/list/?" + params, {credentials:"include"});
      const reply = await response.json();
      if (!response.ok || Number(reply.status_code) !== 0) throw Error(reply.status_msg || ("商品列表读取失败 HTTP " + response.status));
      const {total, unset_count, product_item_list} = reply.data || {};
      return {url:url.href, total, unsetCount:unset_count, items:product_item_list};
    })()`);
    const pageTotal = Number(page.total);
    const pageUnsetCount = Number(page.unsetCount ?? 0);
    if (page.total == null || !Number.isSafeInteger(pageTotal) || pageTotal < 0 ||
        !Number.isSafeInteger(pageUnsetCount) || pageUnsetCount < 0 || pageUnsetCount > pageTotal ||
        !Array.isArray(page.items)) throw Error("林客列表缺少有效总量或商品明细");
    total ??= pageTotal;
    unsetCount ??= pageUnsetCount;
    pageUrl ??= page.url;
    if (pageTotal !== total || pageUnsetCount !== unsetCount || page.url !== pageUrl ||
        page.items.length !== Math.min(pageSize, total - items.length)) {
      const error = Error(`林客列表第${pageIndex}页不完整或分页期间状态变化`);
      error.code = "LINKE_SNAPSHOT_CHANGED";
      throw error;
    }
    for (const item of page.items) {
      if (!item?.product_id || item.product_commission_status == null || !Number.isInteger(Number(item.product_commission_status))) {
        throw Error("林客商品ID或费用状态缺失");
      }
      const id = String(item.product_id);
      if (productIds.has(id)) throw Error(`林客列表存在重复商品ID ${id}`);
      productIds.add(id);
      items.push(item);
    }
  }
  return {page_url:pageUrl, page_sku:SKU_ORDER_ID, sku:SKU_ORDER_ID, total, unset_count:unsetCount,
    unique_count:productIds.size, items};
}

export async function fetchState() {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fetchProductSnapshot();
    } catch (error) {
      if (error.code !== "LINKE_SNAPSHOT_CHANGED" || attempt === 3) throw error;
      // The platform can update status counts between pages, especially after a submission.
      await new Promise(resolve => setTimeout(resolve, attempt * 1000));
    }
  }
}

export async function fetchLimits(ids) {
  const merged = {};
  for (let index = 0; index < ids.length; index += 100) {
    const batch = ids.slice(index, index + 100);
    const script = `(async()=>{const body={sku_order_id:${JSON.stringify(SKU_ORDER_ID)},product_id_list:${JSON.stringify(batch)},need_setting_info:true};const r=await fetch("/life/partner/v2/commission/commission-display-component/mget?ac_app=10159&accountId="+encodeURIComponent(${JSON.stringify(ACCOUNT_ID)}),{method:"POST",credentials:"include",headers:{"content-type":"application/json"},body:JSON.stringify(body)});const j=await r.json();if(!r.ok||Number(j.status_code)!==0)throw new Error(j.status_msg||("读取费用上限失败 HTTP "+r.status));return j.data?.commission_setting_info_map||{};})()`;
    Object.assign(merged, await opencliEval(script));
  }
  return merged;
}

function canonical(config = {}) {
  return Object.fromEntries(
    Object.entries(config || {})
      .sort(([a], [b]) => Number(a) - Number(b))
      .map(([code, value]) => [String(code), {
        commission_mode: Number(value?.commission_mode ?? 0),
        commission_ratio: String(value?.commission_ratio ?? ""),
      }]),
  );
}

export function equalConfig(left, right) {
  return JSON.stringify(canonical(left)) === JSON.stringify(canonical(right));
}

export function normalRangeInfo(info, id) {
  const map = info?.[id]?.traffic_source_range_map;
  const upperByChannel = {};
  for (const code of MAX_CHANNELS) {
    const upper = Number(map?.[code]?.upper_boundary);
    if (!Number.isFinite(upper) || !Number.isInteger(upper) || upper < 0) throw Error(`渠道${code}上限格式异常`);
    upperByChannel[code] = upper / 100;
  }
  const maximum = Math.max(...Object.values(upperByChannel));
  return { above_eight_percent: maximum > 8, max_normal_percent: maximum, normal_upper_percent_by_channel: upperByChannel };
}

export function buildDesired(info, id) {
  const map = info?.[id]?.traffic_source_range_map;
  if (!map) throw new Error("页面未返回费用比例范围");
  const desired = {};
  for (const code of MAX_CHANNELS) {
    if (!map[code]) throw new Error(`页面缺少渠道${code}`);
    desired[code] = { commission_mode: 0, commission_ratio: String(map[code].upper_boundary) };
  }
  for (const code of ZERO_CHANNELS) {
    if (!map[code]) throw new Error(`页面缺少渠道${code}`);
    desired[code] = { commission_mode: 0, commission_ratio: "0" };
  }
  for (const [code, setting] of Object.entries(desired)) {
    const range = map[code];
    const value = Number(setting.commission_ratio);
    if (MAX_CHANNELS.includes(code) && value > 800) throw Error("普通渠道上限大于8%，仅列清单，不提交");
    const lower = Number(range.lower_boundary), upper = Number(range.upper_boundary);
    if (!Number.isInteger(value) || !Number.isFinite(lower) || !Number.isFinite(upper)
        || lower > upper || value < lower || value > upper) {
      throw new Error(`渠道${code}=${value}超出${range.lower_boundary}-${range.upper_boundary}`);
    }
  }
  return canonical(desired);
}

async function writeHighLimitFiles(report, reportPath) {
  const high = report.rows.filter(row => row.above_eight_percent);
  const unset = high.filter(row => Number(row.product_commission_status) === 0);
  const stem = reportPath.replace(/\.json$/, "");
  const idsFile = `${stem}-普通上限大于8%-主品ID.txt`;
  const detailFile = `${stem}-普通上限大于8%-明细.md`;
  const unsetIdsFile = `${stem}-未配置且上限大于8%-主品ID.txt`;
  const submitted = new Map((report.submitted_rows || []).map(row => [row.product_id, row]));
  const cell = value => String(value ?? "").replace(/\|/g, "\\|").replace(/[\r\n]+/g, " ");
  const lines = high.map(row => {
    const receipt = report.execute ? submitted.get(row.product_id) : null;
    const status = ({0:"未设置",1:"已生效",201:"待审批"})[row.product_commission_status] || (row.product_commission_status === undefined ? row.result : `已有费用状态${row.product_commission_status}`);
    const record = receipt?.commission_record_id || (row.product_commission_status === 0 ? "" : row.commission_record_id);
    return `| ${cell(row.product_id)} | ${cell(row.product_name)} | ${row.max_normal_percent.toFixed(2)}% | ${cell(status)} | ${cell(receipt?.verified_result || "仅列清单，不提交")} | ${cell(record)} |`;
  });
  await fs.writeFile(idsFile, high.map(row => row.product_id).join("\n") + (high.length ? "\n" : ""), "utf8");
  await fs.writeFile(unsetIdsFile, unset.map(row => row.product_id).join("\n") + (unset.length ? "\n" : ""), "utf8");
  await fs.writeFile(detailFile, `普通渠道上限严格大于8%的在售权益包：${high.length}个，其中后台未设置${unset.length}个。\n\n最新规则：这些商品仅列清单，不提交；已有费用保留原配置。\n\n| 主品ID | 商品名称 | 普通渠道最高上限 | 当前费用状态 | 本次操作 | 审批记录 |\n| --- | --- | --- | --- | --- | --- |\n${lines.join("\n")}\n`, "utf8");
  return { high_limit_count: high.length, high_limit_ids: high.map(row => row.product_id), high_limit_ids_file: idsFile, high_limit_detail_file: detailFile,
    high_limit_unset_count: unset.length, high_limit_unset_ids_file: unsetIdsFile };
}

function exactEffective(item, desired) {
  return Number(item?.product_commission_status) === 1 && Number(item?.effective_commission_mode) === 0 && equalConfig(item?.effective_commission_config, desired);
}

function exactPending(item, desired) {
  return Number(item?.product_commission_status) === 201 && Number(item?.waiting_accept_commission_mode) === 0 && equalConfig(item?.waiting_accept_commission_config, desired);
}

async function saveBatch(items) {
  const [current,refreshedLimits,aiRows] = await Promise.all([
    fetchState(),fetchLimits(items.map(item => String(item.product_id))),runSql(ELIGIBLE_SQL),
  ]);
  const priceById = new Map(aiRows.map(row=>[row["主品ID"],row["售价(元)"]]));
  for (const item of items) {
    const id = String(item.product_id);
    if (!priceById.has(id) || Number(priceById.get(id))===1) throw Error(`商品${id}已离开普通权益包规则的范围`);
    const live = current.items.find(row => String(row.product_id) === id);
    if (Number(live?.product_commission_status) !== 0) throw Error(`商品${id}已设置或待审批，停止本批`);
    if (Number(live.product_detail?.product_status) !== 1 || Number(live.product_detail?.product_sub_type) !== 101) throw Error(`商品${id}不再是销售中权益包，停止本批`);
    if (normalRangeInfo(refreshedLimits, id).above_eight_percent || !equalConfig(buildDesired(refreshedLimits, id), item.waiting_accept_commission_config)) {
      throw Error(`商品${id}页面上限已变化，停止本批`);
    }
  }
  for (const item of items) for (const code of MAX_CHANNELS) {
    const value = Number(item.waiting_accept_commission_config?.[code]?.commission_ratio);
    if (!Number.isInteger(value) || value > 800) throw Error("提交前拦截：普通渠道费用必须不超过8%");
  }
  const script = `(async()=>{const payload={sku_order_id:${JSON.stringify(SKU_ORDER_ID)},product_item_list:${JSON.stringify(items)},agreement_scene_list:[],biz_common_param:{}};const r=await fetch("/life/partner/v2/commission/product-commission/save/?ac_app=10159&accountId="+encodeURIComponent(${JSON.stringify(ACCOUNT_ID)}),{method:"POST",credentials:"include",headers:{"content-type":"application/json"},body:JSON.stringify(payload)});const j=await r.json();return{http_status:r.status,body:j};})()`;
  return opencliEval(script);
}

export async function fetchChangeDetail(recordId) {
  const script = `(async()=>{const p=new URLSearchParams({ac_app:"10159",sku_order_id:${JSON.stringify(SKU_ORDER_ID)},accountId:${JSON.stringify(ACCOUNT_ID)},commission_record_id:${JSON.stringify(recordId)}});const r=await fetch("/life/partner/v2/commission/product-commission/change/detail/?"+p,{credentials:"include"});const j=await r.json();if(!r.ok||Number(j.status_code)!==0)throw new Error(j.status_msg||("费用变更详情读取失败 HTTP "+r.status));return j.data?.commission_change_detail||[];})()`;
  return opencliEval(script);
}

export async function fetchChangeList() {
  return opencliEval(`(async()=>{
    const p=new URLSearchParams({ac_app:"10159",sku_order_id:${JSON.stringify(SKU_ORDER_ID)},accountId:${JSON.stringify(ACCOUNT_ID)},page_index:"1",page_size:"100"});
    const response=await fetch("/life/partner/v2/commission/product-commission/change/list/?"+p,{credentials:"include"});
    const json=await response.json();
    if(!response.ok||Number(json.status_code)!==0)throw Error("费用变更记录读取失败");
    return json.data?.commission_record_list||[];
  })()`);
}

function exactChangeDetail(detail, desired) {
  return Number(detail?.commission_mode_after) === 0 && equalConfig(detail?.commission_config_after, desired);
}

async function verifySavedReport(file) {
  const saved = JSON.parse(await fs.readFile(file, "utf8"));
  let items = saved.planned_items || [];
  const fromSavedRecord = !items.length;
  const summaries = saved.submitted_rows || [];
  if (saved.page?.url !== DETAIL_URL || (fromSavedRecord && (!saved.execute
      || !summaries.length || saved.submitted_count !== summaries.length
      || summaries.some(row => !row.commission_record_id || !["待审批", "已生效"].includes(row.verified_result))))) {
    throw Error("原计划或已核验提交回执缺失，或合作入口不匹配");
  }
  const state = await fetchState();
  const changes = await fetchChangeList();
  const detailCache = new Map();
  async function recordedDetails(recordId) {
    if (!detailCache.has(recordId)) {
      if (!changes.some(change => String(change.id) === recordId)) throw Error("变更列表未找到原商品记录");
      detailCache.set(recordId, await fetchChangeDetail(recordId));
    }
    return detailCache.get(recordId);
  }
  if (fromSavedRecord) {
    // 旧版最终报告未保留完整计划，只能按原审批号读取实际提交的配置。
    const recovered = [];
    for (const row of summaries) {
      const details = await recordedDetails(String(row.commission_record_id));
      const matching = details.filter(detail => String(detail.product_detail?.product_id || detail.product_id || "") === String(row.product_id));
      const detail = matching[0];
      const desired = detail?.commission_config_after;
      if (matching.length !== 1 || Number(detail.commission_mode_after) !== 0 || !desired?.["1001"]
          || `${(Number(desired["1001"].commission_ratio) / 100).toFixed(2)}%` !== row.normal_percent) {
        throw Error("原审批号、商品或已保存费率无法核对");
      }
      recovered.push({ product_id: String(row.product_id), product_detail: { product_name: row.product_name },
        waiting_accept_commission_config: desired, submitted_record_id: String(row.commission_record_id) });
    }
    items = recovered;
  }
  const currentById = new Map(state.items.map(item => [String(item.product_id), item]));
  const detailById = new Map();
  const recordIds = [...new Set(items.map(item => String(currentById.get(String(item.product_id))?.commission_record_id || "")).filter(Boolean))];
  for (const id of recordIds) {
    for (const detail of await recordedDetails(id)) {
      detailById.set(String(detail.product_detail?.product_id || detail.product_id || ""), detail);
    }
  }
  const rows = items.map(item => {
    const id = String(item.product_id);
    const current = currentById.get(id);
    const desired = item.waiting_accept_commission_config;
    const verified = [1,201].includes(Number(current?.product_commission_status))
      && exactChangeDetail(detailById.get(id), desired)
      && (Number(current.product_commission_status) === 201 || exactEffective(current, desired));
    return {
      product_id: id, product_name: item.product_detail?.product_name || "",
      normal_percent: `${(Number(desired["1001"].commission_ratio)/100).toFixed(2)}%`,
      commission_record_id: String(current?.commission_record_id || ""),
      submitted_record_id: item.submitted_record_id,
      status: current?.product_commission_status,
      verified, result: !verified ? "未确认" : Number(current?.product_commission_status) === 201 ? "待商家或总部审批" : "已生效",
    };
  });
  const result = {verified_at: new Date().toISOString(), source_report: file,
    expected_config_source: fromSavedRecord ? "已保存审批号的变更详情" : "原始提交计划",
    submitted_count: items.length, verified_exact_count: rows.filter(row => row.verified).length, rows};
  const target = file.replace(/\.json$/, "-verified.json");
  await fs.writeFile(target, JSON.stringify(result, null, 2));
  console.log(JSON.stringify({report_path: target, ...result}, null, 2));
  if (result.verified_exact_count !== items.length) throw Error("部分商品提交结果待核对");
}

async function main() {
  const options = parseArgs();
  await fs.mkdir(OUTPUT_DIR, { recursive: true });
  const page = await preparePage();
  if (options.preparePageOnly) {
    const state = await fetchState();
    console.log(JSON.stringify({ page, permission_verified: true, product_count: state.total, unset_count: state.unset_count }));
    return;
  }
  if (options.verifyReport) {
    await verifySavedReport(options.verifyReport);
    return;
  }
  const discovery = await discoverTables();
  const [eligibleRaw, totalRaw, before] = await Promise.all([
    runSql(ELIGIBLE_SQL),
    runSql(TOTAL_SQL, 10),
    fetchState(),
  ]);
  const aiTotal = Number(totalRaw[0]?.["商品数"] || 0);
  const eligible = eligibleRaw.map((row) => ({
    product_id: String(row["主品ID"]),
    product_name: row["主品名称"] || "",
    sale_price_yuan: row["售价(元)"],
  }));
  if (new Set(eligible.map((row) => row.product_id)).size !== eligible.length) throw new Error("AI表合格主品ID出现重复");
  if (eligible.length >= 1000) throw new Error("合格清单达到SQL上限，需完整分页");
  if (eligible.length !== aiTotal) throw Error("在售权益包清单与独立总量不一致");
  const beforeById = new Map(before.items.map((item) => [String(item.product_id), item]));
  const matchedEligible = eligible.filter((row) => beforeById.has(row.product_id));
  const relevantIds = matchedEligible
    .filter((row) => Number(row.sale_price_yuan)!==1)
    .filter((row) => Number(beforeById.get(row.product_id)?.product_detail?.product_status) === 1)
    .filter((row) => Number(beforeById.get(row.product_id)?.product_detail?.product_sub_type) === 101)
    .map((row) => row.product_id);
  const limits = await fetchLimits(relevantIds);
  const pendingDetails = new Map();
  const pendingRecordIds = [...new Set(matchedEligible
    .map(row => beforeById.get(row.product_id))
    .filter(item => Number(item.product_commission_status) === 201)
    .map(item => String(item.commission_record_id || "")).filter(Boolean))];
  for (const recordId of pendingRecordIds) {
    for (const detail of await fetchChangeDetail(recordId)) {
      pendingDetails.set(String(detail.product_detail?.product_id || detail.product_id || ""), detail);
    }
  }

  const rows = [];
  const submitItems = [];
  const desiredById = new Map();
  for (const baseRow of eligible) {
    let row = { ...baseRow };
    const item = beforeById.get(row.product_id);
    if(Number(row.sale_price_yuan)===1){
      rows.push({...row,result:"由1元80%规则单独处理",product_commission_status:item?.product_commission_status});
      continue;
    }
    if (!item) {
      rows.push({ ...row, result: "林客未找到" });
      continue;
    }
    if (Number(item.product_detail?.product_status) !== 1) {
      rows.push({ ...row, result: "林客非销售中" });
      continue;
    }
    if (Number(item.product_detail?.product_sub_type) !== 101) {
      rows.push({ ...row, result: "林客非权益包101" });
      continue;
    }
    let desired;
    try {
      row = { ...row, ...normalRangeInfo(limits, row.product_id) };
      if (row.above_eight_percent) {
        rows.push({ ...row, result: "上限大于8%，仅列清单", commission_record_id: String(item.commission_record_id || ""),
          product_commission_status: item.product_commission_status });
        continue;
      }
      if (manualCommissionOverrides.has(row.product_id)) {
        rows.push({...row,result:'遵循用户指定费率，跳过普通权益包规则',manual_percent:manualCommissionOverrides.get(row.product_id).percent,
          product_commission_status:item.product_commission_status,commission_record_id:String(item.commission_record_id||'')});
        continue;
      }
      desired = buildDesired(limits, row.product_id);
      desiredById.set(row.product_id, desired);
    } catch (error) {
      rows.push({ ...row, result: "页面范围异常", detail: error.message });
      continue;
    }
    const normalPercent = `${(Number(desired["1001"].commission_ratio) / 100).toFixed(2)}%`;
    if (exactEffective(item, desired)) {
      rows.push({ ...row, result: "已正确设置", normal_percent: normalPercent, commission_record_id: String(item.commission_record_id || "") });
      continue;
    }
    if (exactPending(item, desired) || (Number(item.product_commission_status) === 201
      && exactChangeDetail(pendingDetails.get(row.product_id), desired))) {
      rows.push({ ...row, result: "相同参数待审批", normal_percent: normalPercent, commission_record_id: String(item.commission_record_id || "") });
      continue;
    }
    if (Number(item.product_commission_status) !== 0) {
      rows.push({ ...row, result: "冲突费用状态", detail: String(item.product_commission_status), normal_percent: normalPercent, commission_record_id: String(item.commission_record_id || "") });
      continue;
    }
    if (options.onlyIds && !options.onlyIds.has(row.product_id)) {
      rows.push({ ...row, result: "本次续跑未选中", normal_percent: normalPercent });
      continue;
    }
    rows.push({ ...row, result: "待提交", normal_percent: normalPercent });
    submitItems.push({
      ...item,
      commission_ratio: "",
      waiting_accept_commission_mode: 0,
      waiting_accept_commission_config: desired,
    });
  }

  const writeResults = [];
  const runTime = new Date().toISOString().replaceAll(":", "-");
  const reportPath = path.join(OUTPUT_DIR, `${runTime}-${options.execute ? "execution" : "precheck"}.json`);
  const highLimitFiles = await writeHighLimitFiles({ rows, execute: false }, reportPath);
  const progressEvidence = {
    checked_at: new Date().toISOString(), execute: options.execute, page, discovery,
    rule_version: "2026-11-28-no-child-purchase-filter-upper-at-most-8",
    planned_items: submitItems, rows, page_limit_evidence: limits, ...highLimitFiles,
  };
  const writeProgress = status => fs.writeFile(reportPath, JSON.stringify({ ...progressEvidence, write_results: writeResults, status }, null, 2));
  await writeProgress("预检完成");
  if (options.execute) {
    for (let index = 0; index < submitItems.length; index += 20) {
      const batch = submitItems.slice(index, index + 20);
      writeResults.push({product_ids: batch.map(item => String(item.product_id)), outcome: "提交前已保存"});
      await writeProgress("提交中");
      const response = await saveBatch(batch);
      const statusCode = Number(response?.body?.status_code);
      const receipt = writeResults.at(-1);
      receipt.response = response;
      receipt.outcome = "已收到回执";
      await writeProgress("回读中");
      if (response.http_status < 200 || response.http_status >= 300 || statusCode !== 0) {
        throw new Error(`保存失败，已停止后续批次: HTTP ${response.http_status}, status_code=${statusCode}`);
      }
      const afterBatch = await fetchState();
      const afterById = new Map(afterBatch.items.map((item) => [String(item.product_id), item]));
      const detailById = new Map();
      const recordIds = [...new Set(batch
        .map((item) => String(afterById.get(String(item.product_id))?.commission_record_id || ""))
        .filter(Boolean))];
      const changes = await fetchChangeList();
      if (!recordIds.length || recordIds.some(id => !changes.some(record => String(record.id) === id))) {
        throw Error("写后费用变更记录未确认，需按保存的商品清单只读对账");
      }
      for (const recordId of recordIds) {
        const details = await fetchChangeDetail(recordId);
        for (const detail of details) {
          detailById.set(String(detail.product_detail?.product_id || detail.product_id || ""), detail);
        }
      }
      const unmatched = batch.filter((item) => {
        const id = String(item.product_id);
        const current = afterById.get(id);
        const desired = desiredById.get(id);
        return ![1,201].includes(Number(current?.product_commission_status))
          || !exactChangeDetail(detailById.get(id), desired)
          || (Number(current.product_commission_status) === 1 && !exactEffective(current, desired));
      });
      if (unmatched.length) throw new Error(`写后回读有${unmatched.length}个未确认，已停止且不重放`);
      receipt.outcome = "商品状态和费用变更记录逐项核验";
      receipt.record_ids = recordIds;
      await writeProgress("本批核验完成");
    }
  }

  const after = options.execute && submitItems.length ? await fetchState() : before;
  const afterById = new Map(after.items.map((item) => [String(item.product_id), item]));
  const finalDetailById = new Map();
  if (options.execute && submitItems.length) {
    const recordIds = [...new Set(submitItems
      .map((item) => String(afterById.get(String(item.product_id))?.commission_record_id || ""))
      .filter(Boolean))];
    for (const recordId of recordIds) {
      const details = await fetchChangeDetail(recordId);
      for (const detail of details) {
        finalDetailById.set(String(detail.product_detail?.product_id || detail.product_id || ""), detail);
      }
    }
  }
  const submittedRows = submitItems.map((item) => {
    const id = String(item.product_id);
    const current = afterById.get(id);
    const desired = desiredById.get(id);
    const detail = finalDetailById.get(id);
    return {
      product_id: id,
      product_name: item.product_detail?.product_name || "",
      normal_percent: `${(Number(desired["1001"].commission_ratio) / 100).toFixed(2)}%`,
      verified_result: exactEffective(current, desired)
        ? "已生效"
        : (exactPending(current, desired) || exactChangeDetail(detail, desired))
          ? "待审批"
          : "未确认",
      commission_record_id: String(current?.commission_record_id || ""),
    };
  });
  const counts = Object.fromEntries([...new Set(rows.map((row) => row.result))].map((result) => [result, rows.filter((row) => row.result === result).length]));
  const report = {
    checked_at: new Date().toISOString(),
    execute: options.execute,
    rule_version: "2026-11-28-no-child-purchase-filter-upper-at-most-8",
    eligibility_rule: "在售商场权益包主品；不按子品采购价或关联完整性排除",
    submission_rule: "仅后台未设置且普通渠道全部页面上限小于等于8%；大于8%只列清单",
    sku_order_id: SKU_ORDER_ID,
    ai_in_sale_rights: aiTotal,
    ai_eligible_rights: eligible.length,
    ai_excluded_or_abnormal: aiTotal - eligible.length,
    linke_total: before.total,
    linke_matched_eligible: matchedEligible.length,
    counts,
    planned_submit_count: submitItems.length,
    planned_items: submitItems,
    submitted_count: options.execute ? submitItems.length : 0,
    submitted_rows: submittedRows,
    write_results: writeResults,
    rows,
    page,
    discovery,
    page_limit_evidence: limits,
  };
  Object.assign(report, await writeHighLimitFiles(report, reportPath));
  report.high_limit_submitted_count = submittedRows.filter(row => options.execute && ["待审批", "已生效"].includes(row.verified_result)
    && rows.find(source => source.product_id === row.product_id)?.above_eight_percent).length;
  await fs.writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  console.log(JSON.stringify({ report_path: reportPath, ...report, rows: undefined, discovery: undefined, planned_items: undefined, high_limit_ids: undefined, page_limit_evidence: undefined }, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main().catch((error) => {
  console.error(error.stack || error.message);
  process.exitCode = 1;
});
