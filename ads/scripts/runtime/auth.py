def main(params: dict):
    import json
    import time
    import urllib.request
    from datetime import datetime

    result = {
        "ok": "no", "error": "", "access_token": "", "refresh_token": "",
        "expires_at": 0, "checked_at": int(time.time() * 1000),
    }
    try:
        if params.get("enabled") != "启用":
            raise ValueError("开发配置未启用")
        token = str(params.get("access_token") or "").strip()
        expiry = params.get("expires_at") or 0
        if isinstance(expiry, str) and not expiry.isdigit():
            expiry = datetime.fromisoformat(expiry.replace("Z", "+00:00")).timestamp() * 1000
        if token and float(expiry) > (time.time() + 300) * 1000 and params.get("force") != "yes":
            result.update(ok="yes", access_token=token,
                          refresh_token=params.get("refresh_token") or "", expires_at=int(float(expiry)))
            return result
        app_id = str(params.get("app_id") or "").strip()
        secret = str(params.get("app_secret") or "").strip()
        if not app_id.isdigit() or not secret:
            raise ValueError("请管理员填写应用ID、应用密钥，并提供首次授权码或有效刷新令牌")
        payload = {"app_id": int(app_id), "secret": secret}
        auth_code = str(params.get("auth_code") or "").strip()
        if auth_code:
            payload["auth_code"] = auth_code
            endpoint = "access_token"
        elif params.get("refresh_token"):
            payload["refresh_token"] = params["refresh_token"]
            endpoint = "refresh_token"
        else:
            raise ValueError("请先完成巨量账户授权，填写首次授权码；应用密钥本身不代表账户授权")
        req = urllib.request.Request(
            "https://api.oceanengine.com/open_api/oauth2/" + endpoint + "/",
            data=json.dumps(payload).encode(), headers={"Content-Type": "application/json"}, method="POST")
        with urllib.request.urlopen(req, timeout=20) as response:
            body = json.loads(response.read())
        if body.get("code") != 0:
            raise ValueError("巨量授权失败，错误码：" + str(body.get("code")) + "；请求ID：" + str(body.get("request_id", "")))
        data = body.get("data") or {}
        if not data.get("access_token") or not data.get("expires_in"):
            raise ValueError("巨量授权响应缺少令牌或有效期")
        result.update(ok="yes", access_token=data["access_token"],
                      refresh_token=data.get("refresh_token") or params.get("refresh_token") or "",
                      expires_at=int((time.time() + float(data["expires_in"])) * 1000))
    except ValueError as exc:
        result["error"] = str(exc)
    except Exception as exc:
        result["error"] = "授权请求失败：" + type(exc).__name__
    return result
