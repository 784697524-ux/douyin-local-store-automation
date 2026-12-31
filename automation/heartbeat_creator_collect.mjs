import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

const candidateEnvelope = JSON.parse(fs.readFileSync('work/heartbeat_20261123_linke_candidates.json', 'utf8'));
const masterRows = fs.readFileSync('work/heartbeat_20261123_0700_master.ndjson', 'utf8')
  .trim().split(/\n+/).filter(Boolean).map(JSON.parse);
const existingUids = new Set(masterRows.map((row) => String(row.cells?.PKsHL6A || '').trim()).filter(Boolean));
const existingDouyin = new Set(masterRows.map((row) => String(row.cells?.GS9rQto || '').trim().toLowerCase()).filter(Boolean));
const seen = new Set();
const fresh = candidateEnvelope.candidates.filter((row) => {
  const uid = String(row.talent_id || '').trim();
  const douyin = String(row.douyin_id || '').trim().toLowerCase();
  const key = uid || `dy:${douyin}`;
  if (!key || seen.has(key)) return false;
  seen.add(key);
  return !existingUids.has(uid) && !existingDouyin.has(douyin);
});

function evalPage(source, timeout = 45_000) {
  const stdout = execFileSync(
    'opencli',
    ['browser', 'eval', source, '--session', 'linke-creators', '--window', 'background'],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout },
  );
  const line = stdout.split('\n').map((value) => value.trim()).find((value) => value.startsWith('{'));
  if (!line) throw new Error(stdout);
  const envelope = JSON.parse(line);
  if (!envelope.ok) throw new Error(JSON.stringify(envelope.error));
  return envelope.data;
}

evalPage(`(() => {
  window.__linkeDailyRun = {
    rootId: "7138317552123381775",
    candidates: ${JSON.stringify(fresh)},
    index: 0,
    results: [],
    errors: [],
    queryCount: 0,
    maxQueryCount: 100,
    done: false,
    startedAt: new Date().toISOString()
  };
  return { initialized: true, freshCandidates: window.__linkeDailyRun.candidates.length };
})()`);

const chunk = `(async () => {
  const run = window.__linkeDailyRun;
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  let attempts = 0;
  while (!run.done && attempts < 12 && run.index < run.candidates.length) {
    const item = run.candidates[run.index++];
    attempts += 1;
    try {
      const response = await fetch(
        "/api/partner/v1/alliance/broker/talent/contactinfo/?root_life_account_id=" + run.rootId,
        {
          method: "POST",
          credentials: "include",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ talent_id: item.talent_id, contact_ways: [1, 2] })
        }
      );
      const payload = await response.json();
      if (!response.ok || payload.status_code !== 0 || !payload.data) {
        run.errors.push({ ...item, status: response.status, payload, retrieved_at: new Date().toISOString() });
        if (/上限|次数|quota|limit/i.test(String(payload.status_msg || payload.message || ""))) run.done = true;
        await sleep(350);
        continue;
      }
      const data = payload.data;
      run.queryCount = Number(data.broker_query_count ?? run.queryCount);
      run.maxQueryCount = Number(data.broker_max_query_count ?? run.maxQueryCount);
      run.results.push({
        ...item,
        phone: data.broke_mark_phone || data.talent_secret_number || "",
        wechat: data.talent_wechat_id || "",
        virtual_phone: data.talent_secret_number || "",
        has_authorized: Boolean(data.has_authorized),
        query_count_after: run.queryCount,
        max_query_count: run.maxQueryCount,
        retrieved_at: new Date().toISOString()
      });
      if (run.queryCount >= run.maxQueryCount) run.done = true;
    } catch (error) {
      run.errors.push({ ...item, error: String(error), retrieved_at: new Date().toISOString() });
    }
    await sleep(350);
  }
  if (run.index >= run.candidates.length) run.done = true;
  return {
    attempts,
    index: run.index,
    stored: run.results.length,
    errors: run.errors.length,
    queryCount: run.queryCount,
    maxQueryCount: run.maxQueryCount,
    done: run.done
  };
})()`;

for (let iteration = 0; iteration < 12; iteration += 1) {
  const status = evalPage(chunk);
  process.stderr.write(`${JSON.stringify({ iteration: iteration + 1, ...status })}\n`);
  if (status.done) break;
}

const run = evalPage(`(() => {
  const run = window.__linkeDailyRun;
  run.finishedAt = new Date().toISOString();
  return run;
})()`);
fs.writeFileSync('work/heartbeat_20261123_linke_collected.json', `${JSON.stringify(run, null, 2)}\n`);
process.stdout.write(`${JSON.stringify({ freshCandidates: fresh.length, stored: run.results.length, errors: run.errors.length, queryCount: run.queryCount, maxQueryCount: run.maxQueryCount, done: run.done })}\n`);
