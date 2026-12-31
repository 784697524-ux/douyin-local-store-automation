ACCOUNT_ID_FIELD = "id"
"""Official LOCAL account balance; input/output contain no persisted credentials."""
def main(params: dict):
    import json
    import time
    import urllib.parse
    import urllib.request
    from decimal import Decimal

    records = json.loads(params.get("records") or "[]")
    ids = sorted({str(row.get(ACCOUNT_ID_FIELD) or "").strip() for row in records})
    if len(ids) > 500:
        return {"rows": [], "ok": "no", "error": "当前工作流每次最多处理500个账户，请缩小账号清单后再运行"}
    rows = []

    def fetch(batch):
        query = urllib.parse.urlencode({"account_type": "LOCAL", "account_ids": json.dumps([int(x) for x in batch])})
        req = urllib.request.Request("https://api.oceanengine.com/open_api/v3.0/account/fund/get/?" + query,
            headers={"Access-Token": params["access_token"]})
        try:
            with urllib.request.urlopen(req, timeout=25) as response:
                body = json.loads(response.read())
            if body.get("code") != 0:
                return {}, "巨量错误码：" + str(body.get("code")) + "；请求ID：" + str(body.get("request_id", ""))
            return {str(r["account_id"]): r for r in (body.get("data") or {}).get("list", [])}, ""
        except Exception as exc:
            return {}, "余额请求失败：" + type(exc).__name__

    valid = [x for x in ids if x.isdigit()]
    for account_id in ids:
        if not account_id.isdigit():
            rows.append({"account_id": account_id, "ok": "no", "balance": None, "error": "本地推账户ID为空或不是数字文本"})
    for offset in range(0, len(valid), 20):
        batch = valid[offset:offset + 20]
        data, error = fetch(batch)
        for account_id in batch:
            item = data.get(account_id)
            item_error = error
            if error and len(batch) > 1:
                time.sleep(1.1)
                one, item_error = fetch([account_id])
                item = one.get(account_id)
            value = item.get("balance") if item else None
            ok = value is not None
            rows.append({"account_id": account_id, "ok": "yes" if ok else "no",
                "balance": float(Decimal(str(value)) / 100) if ok else None,
                "error": "" if ok else item_error or "接口未返回该账户余额，请检查授权"})
        if offset + 20 < len(valid):
            time.sleep(1.1)
    return {"rows": [json.dumps(r, ensure_ascii=False) for r in rows], "ok": "yes", "error": ""}
