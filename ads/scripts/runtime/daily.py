from __future__ import annotations

import json
import re
import uuid
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from typing import Any

class OceanEngineError(RuntimeError):
    pass


PROJECT_LIST_PATH = "/open_api/v3.0/local/project/list/"
PROJECT_REPORT_PATH = "/open_api/v3.0/local/report/project/get/"
AUDIENCE_REPORT_PATH = "/open_api/v3.0/local/report/audience/get/"
AWEME_AUTHORIZED_PATH = "/open_api/v3.0/local/aweme/authorized/get/"

STANDARD_METRICS = [
    "stat_cost",
    "show_cnt",
    "click_cnt",
    "oto_pay_order_count",
    "oto_pay_order_amount",
    "oto_pay_order_roi",
    "poi_recommend_count",
    "total_play",
]

ROI2_METRICS = {
    "LIVE_ROI2": [
        "live_stat_cost_for_roi2",
        "live_oto_pay_order_count_for_roi2",
        "live_oto_pay_order_stat_amount_for_roi2",
        "live_show_count_for_roi2",
        "live_watch_count_for_roi2",
        "live_cost_per_oto_pay_order_for_roi2_new",
    ],
    "POI_ROI2": [
        "video_stat_cost_for_roi2",
        "video_oto_pay_order_count_for_roi2",
        "video_oto_pay_order_stat_amount_for_roi2",
        "video_oto_pay_order_roi2_new",
        "video_cost_per_oto_pay_order_for_roi2_new",
    ],
}

SENSITIVE_KEYS = {
    "appsecret",
    "secret",
    "accesstoken",
    "refreshtoken",
    "oceanengineaccesstoken",
    "oceanenginerefreshtoken",
}


class SyncValidationError(ValueError):
    pass


@dataclass(frozen=True)
class SyncInput:
    merchant_id: str
    credential_ref: str
    local_account_id: int
    account_name: str
    start_date: date
    end_date: date
    scope: str
    poi_ids: tuple[int, ...]
    aweme_ids: tuple[str, ...]

    @classmethod
    def parse(cls, payload: Any) -> "SyncInput":
        if not isinstance(payload, dict):
            raise SyncValidationError("JSON body must be an object")
        if _contains_sensitive_key(payload):
            raise SyncValidationError("Secrets and OAuth tokens must not be sent to /api/sync")

        merchant_id = _required_text(payload, "merchant_id")
        credential_ref = _required_text(payload, "credential_ref")
        account_name = _required_text(payload, "account_name")
        account_text = _required_text(payload, "local_account_id")
        if not account_text.isdigit() or int(account_text) <= 0:
            raise SyncValidationError("local_account_id must be a positive integer")

        start_date = _parse_date(payload.get("start_date"), "start_date")
        end_date = _parse_date(payload.get("end_date"), "end_date")
        if end_date < start_date:
            raise SyncValidationError("end_date must not be earlier than start_date")
        if (end_date - start_date).days >= 31:
            raise SyncValidationError("date range must contain at most 31 days")

        scope_aliases = {
            "STANDARD": "STANDARD",
            "标准投放": "STANDARD",
            "ROI2": "ROI2",
            "全域投放": "ROI2",
            "BOTH": "BOTH",
            "全部": "BOTH",
        }
        raw_scope = str(payload.get("scope") or "BOTH").strip()
        scope = scope_aliases.get(raw_scope.upper(), scope_aliases.get(raw_scope))
        if scope is None:
            raise SyncValidationError("scope must be STANDARD, ROI2, or BOTH")

        return cls(
            merchant_id=merchant_id,
            credential_ref=credential_ref,
            local_account_id=int(account_text),
            account_name=account_name,
            start_date=start_date,
            end_date=end_date,
            scope=scope,
            poi_ids=tuple(_positive_int_list(payload.get("poi_ids"), "poi_ids")),
            aweme_ids=tuple(_text_list(payload.get("aweme_ids"), "aweme_ids")),
        )


class SyncService:
    def __init__(self, client: OceanEngineClient, settings: Settings):
        self.client = client
        self.settings = settings

    async def run(self, payload: Any, *, run_id: str | None = None) -> dict[str, Any]:
        request = payload if isinstance(payload, SyncInput) else SyncInput.parse(payload)
        if self.settings.credential_ref and request.credential_ref != self.settings.credential_ref:
            raise SyncValidationError("credential_ref is not configured on this service")

        run_id = run_id or str(uuid.uuid4())
        sync_time = datetime.now(timezone.utc).isoformat()
        warnings = [
            "The report APIs do not provide redemption order count or redemption amount; those fields are null."
        ]
        errors: list[str] = []
        standard_rows: list[dict[str, Any]] = []
        roi2_rows: list[dict[str, Any]] = []

        if request.scope in {"STANDARD", "BOTH"}:
            try:
                standard_rows, standard_warnings = await self._standard_rows(
                    request, run_id, sync_time
                )
                warnings.extend(standard_warnings)
            except OceanEngineError as exc:
                errors.append(f"STANDARD: {exc}")

        if request.scope in {"ROI2", "BOTH"}:
            roi2_rows, roi2_warnings, roi2_errors = await self._roi2_rows(
                request, run_id, sync_time
            )
            warnings.extend(roi2_warnings)
            errors.extend(roi2_errors)

        dashboard_rows = [
            *(_standard_dashboard_row(row) for row in standard_rows),
            *(_roi2_dashboard_row(row) for row in roi2_rows),
        ]
        if errors and (standard_rows or roi2_rows):
            status = "partial_success"
        elif errors:
            status = "failed"
        else:
            status = "success"
        warnings.extend(errors)
        return {
            "run_id": run_id,
            "status": status,
            "standard_rows": standard_rows,
            "roi2_rows": roi2_rows,
            "dashboard_rows": dashboard_rows,
            "counts": {
                "standard": len(standard_rows),
                "roi2": len(roi2_rows),
                "dashboard": len(dashboard_rows),
            },
            "warnings": _deduplicate(warnings),
        }

    async def _standard_rows(
        self, request: SyncInput, run_id: str, sync_time: str
    ) -> tuple[list[dict[str, Any]], list[str]]:
        warnings: list[str] = []
        metadata: dict[str, dict[str, Any]] = {}
        try:
            projects = await self._fetch_pages(
                PROJECT_LIST_PATH,
                {
                    "local_account_id": request.local_account_id,
                    "page_size": 100,
                },
                "project_list",
            )
            metadata = {
                str(project.get("project_id")): project
                for project in projects
                if project.get("project_id") is not None
            }
        except OceanEngineError as exc:
            warnings.append(f"Project metadata could not be loaded: {exc}")

        reports = await self._fetch_pages(
            PROJECT_REPORT_PATH,
            {
                "local_account_id": request.local_account_id,
                "time_granularity": "TIME_GRANULARITY_DAILY",
                "start_date": request.start_date.isoformat(),
                "end_date": request.end_date.isoformat(),
                "metrics": STANDARD_METRICS,
                "page_size": 100,
            },
            "project_list",
        )
        rows: list[dict[str, Any]] = []
        skipped = 0
        for report in reports:
            project_id = _text_or_none(report.get("project_id"))
            stat_date = _date_text_or_none(report.get("stat_time_day"))
            if not project_id or not stat_date:
                skipped += 1
                continue
            project = metadata.get(project_id, {})
            if not project.get("local_delivery_scene"):
                warnings.append("部分项目缺少投放场景，推广类型待确认")
            rows.append(
                _standard_row(request, project, report, stat_date, project_id, run_id, sync_time)
            )
        if skipped:
            warnings.append(f"Skipped {skipped} STANDARD rows without project_id or stat_time_day.")
        return rows, warnings

    async def _roi2_rows(
        self, request: SyncInput, run_id: str, sync_time: str
    ) -> tuple[list[dict[str, Any]], list[str], list[str]]:
        rows: list[dict[str, Any]] = []
        warnings: list[str] = []
        errors: list[str] = []
        aweme_targets = {aweme_id: None for aweme_id in request.aweme_ids}
        if not aweme_targets:
            try:
                aweme_targets = await self._discover_awemes(request.local_account_id)
            except OceanEngineError as exc:
                errors.append(f"LIVE_ROI2 authorized aweme discovery: {exc}")
            if not aweme_targets and not errors:
                warnings.append(
                    "LIVE_ROI2 was skipped because the account has no authorized eligible aweme_id."
                )

        current = request.start_date
        while current <= request.end_date:
            poi_targets: tuple[int | None, ...] = request.poi_ids or (None,)
            for poi_id in poi_targets:
                try:
                    row = await self._one_roi2_row(
                        request,
                        current,
                        "POI_ROI2",
                        poi_id=poi_id,
                        aweme_id=None,
                        run_id=run_id,
                        sync_time=sync_time,
                    )
                    if row:
                        rows.append(row)
                except OceanEngineError as exc:
                    errors.append(f"POI_ROI2 {current.isoformat()} {poi_id or 'account'}: {exc}")
            for aweme_id, aweme_name in aweme_targets.items():
                try:
                    row = await self._one_roi2_row(
                        request,
                        current,
                        "LIVE_ROI2",
                        poi_id=None,
                        aweme_id=aweme_id,
                        aweme_name=aweme_name,
                        run_id=run_id,
                        sync_time=sync_time,
                    )
                    if row:
                        rows.append(row)
                except OceanEngineError as exc:
                    errors.append(f"LIVE_ROI2 {current.isoformat()} {aweme_id}: {exc}")
            current += timedelta(days=1)
        return rows, warnings, errors

    async def _discover_awemes(self, local_account_id: int) -> dict[str, str | None]:
        candidates = await self._fetch_pages(
            AWEME_AUTHORIZED_PATH,
            {
                "local_account_id": local_account_id,
                "marketing_goal": "LIVE",
                "page_size": 100,
            },
            "aweme_id_list",
        )
        result: dict[str, str | None] = {}
        for item in candidates:
            aweme_id = _text_or_none(item.get("aweme_id"))
            if not aweme_id:
                continue
            has_roi2 = item.get("aweme_has_uni_prom")
            can_create = item.get("can_create_roi2_ad")
            if has_roi2 is False and can_create is False:
                continue
            result[aweme_id] = _text_or_none(item.get("aweme_name"))
        return result

    async def _one_roi2_row(
        self,
        request: SyncInput,
        stat_date: date,
        roi2_type: str,
        *,
        poi_id: int | None,
        aweme_id: str | None,
        aweme_name: str | None = None,
        run_id: str,
        sync_time: str,
    ) -> dict[str, Any] | None:
        fields = ROI2_METRICS[roi2_type]
        filtering: dict[str, Any] = {"roi2_type": roi2_type}
        if poi_id is not None:
            filtering["poi_ids"] = [poi_id]
        if aweme_id is not None:
            filtering["aweme_id"] = aweme_id
        audience_rows = await self._fetch_pages(
            AUDIENCE_REPORT_PATH,
            {
                "local_account_id": request.local_account_id,
                "start_date": stat_date.isoformat(),
                "end_date": stat_date.isoformat(),
                "audience_dimension": "GENDER",
                "data_dimension": "ROI2_PROMOTION",
                "fields": fields,
                "order_type": "DESC",
                "order_field": fields[0],
                "filtering": filtering,
                "page_size": 100,
            },
            "list",
        )
        if not audience_rows:
            return None
        gender_rows = [
            row for row in audience_rows if row.get("gender") in {"FEMALE", "MALE", "NONE"}
        ]
        if gender_rows:
            slice_rows = gender_rows
        elif len(audience_rows) == 1 and audience_rows[0].get("gender") == "TOTAL":
            slice_rows = audience_rows
        else:
            raise OceanEngineError("无法确认全域受众切片是否互斥，停止汇总以免重复计数")
        totals = {}
        for metric in fields:
            values = [_number(_roi2_metric(row, metric)) for row in slice_rows]
            totals[metric] = sum(v for v in values if v is not None) if any(v is not None for v in values) else None
        if roi2_type == "LIVE_ROI2":
            cost = totals["live_stat_cost_for_roi2"]
            orders = totals["live_oto_pay_order_count_for_roi2"]
            amount = totals["live_oto_pay_order_stat_amount_for_roi2"]
            show = totals["live_show_count_for_roi2"]
            watch = totals["live_watch_count_for_roi2"]
            grain_code = "AWEME"
            grain = "抖音号"
            object_id = aweme_id or ""
        else:
            cost = totals["video_stat_cost_for_roi2"]
            orders = totals["video_oto_pay_order_count_for_roi2"]
            amount = totals["video_oto_pay_order_stat_amount_for_roi2"]
            show = None
            watch = None
            grain_code = "POI" if poi_id is not None else "ACCOUNT"
            grain = "门店" if poi_id is not None else "账户汇总"
            object_id = str(poi_id) if poi_id is not None else str(request.local_account_id)
        object_name = (
            aweme_name or aweme_id
            if roi2_type == "LIVE_ROI2"
            else str(poi_id) if poi_id is not None else request.account_name
        )
        source_key = "|".join(
            [
                request.merchant_id,
                str(request.local_account_id),
                "ROI2",
                stat_date.isoformat(),
                roi2_type,
                grain_code,
                object_id,
            ]
        )
        return {
            "data_key": source_key,
            "stat_date": stat_date.isoformat(),
            "merchant_id": request.merchant_id,
            "local_account_id": str(request.local_account_id),
            "account_name": request.account_name,
            "roi2_type": "直播全域" if roi2_type == "LIVE_ROI2" else "门店全域",
            "data_grain": grain,
            "object_id": object_id,
            "object_name": object_name,
            "backend_plan_id": None,
            "backend_plan_name": None,
            "poi_id": str(poi_id) if poi_id is not None else None,
            "poi_name": None,
            "aweme_id": aweme_id,
            "aweme_name": aweme_name,
            "cost": cost,
            "show_count": _whole_number(show),
            "watch_count": _whole_number(watch),
            "order_count": _whole_number(orders),
            "order_amount": amount,
            "pay_roi": amount / cost if cost and amount is not None else None,
            "cost_per_order": cost / orders if orders and cost is not None else None,
            "redemption_order_count": None,
            "redemption_amount": None,
            "metric_availability": "部分字段可用",
            "run_id": run_id,
            "sync_time": sync_time,
            "source": "巨量引擎本地推全域投放受众报表",
            "scope_note": (
                "全域接口不支持按项目ID筛选；指标按性别受众切片（女、男、未知）求和，"
                "并保留接口真实的账户、门店或抖音号粒度。"
            ),
            "raw_json": _safe_json({"filtering": filtering, "rows": audience_rows}),
        }

    async def _fetch_pages(
        self, path: str, params: dict[str, Any], list_key: str
    ) -> list[dict[str, Any]]:
        rows: list[dict[str, Any]] = []
        page = 1
        total_page = 1
        while page <= total_page:
            body = await self.client.report(path, {**params, "page": page})
            data = body.get("data") or {}
            page_rows = data.get(list_key)
            if not isinstance(page_rows, list) and list_key != "list":
                page_rows = data.get("list")
            if not isinstance(page_rows, list):
                raise OceanEngineError("官方响应缺少报表列表，不能当作零数据")
            rows.extend(row for row in page_rows if isinstance(row, dict))
            page_info = data.get("page_info") or {}
            if page == 1:
                total_page = max(1, int(page_info.get("total_page") or 1))
                if total_page > 1000:
                    raise OceanEngineError("分页超过1000页；已停止，未静默截断")
            page += 1
        return rows


def _standard_row(
    request: SyncInput,
    project: dict[str, Any],
    report: dict[str, Any],
    stat_date: str,
    project_id: str,
    run_id: str,
    sync_time: str,
) -> dict[str, Any]:
    combined = {**project, **report}
    poi_info = combined.get("poi_info") if isinstance(combined.get("poi_info"), dict) else {}
    marketing_goal = _text_or_none(combined.get("marketing_goal"))
    delivery_scene = _text_or_none(combined.get("local_delivery_scene"))
    promotion_type = _promotion_type(delivery_scene, marketing_goal)
    data_key = "|".join(
        [request.merchant_id, str(request.local_account_id), "STANDARD", stat_date, project_id]
    )
    return {
        "data_key": data_key,
        "stat_date": stat_date,
        "merchant_id": request.merchant_id,
        "local_account_id": str(request.local_account_id),
        "account_name": request.account_name,
        "project_id": project_id,
        "project_name": _text_or_none(combined.get("project_name") or combined.get("name")),
        "promotion_type": promotion_type,
        "marketing_goal_raw": marketing_goal,
        "local_delivery_scene_raw": delivery_scene,
        "project_status": _text_or_none(combined.get("project_status_first")),
        "project_create_time": _text_or_none(combined.get("project_create_time")),
        "delivery_start_date": _date_text_or_none(combined.get("start_time")),
        "delivery_end_date": _date_text_or_none(combined.get("end_time")),
        "poi_id": _text_or_none(poi_info.get("poi_id")),
        "poi_name": _text_or_none(poi_info.get("poi_name")),
        "aweme_id": _text_or_none(combined.get("aweme_id")),
        "budget": _number(combined.get("project_budget")),
        "bid": _number(combined.get("project_bid")),
        "cost": _number(report.get("stat_cost")),
        "show_count": _whole_number(report.get("show_cnt")),
        "click_count": _whole_number(report.get("click_cnt")),
        "order_count": _whole_number(report.get("oto_pay_order_count")),
        "order_amount": _number(report.get("oto_pay_order_amount")),
        "pay_roi": _number(report.get("oto_pay_order_roi")),
        "redemption_order_count": None,
        "redemption_amount": None,
        "poi_recommend_count": _whole_number(report.get("poi_recommend_count")),
        "total_play": _whole_number(report.get("total_play")),
        "run_id": run_id,
        "sync_time": sync_time,
        "source": "巨量引擎本地推项目日报表",
        "raw_json": _safe_json({"project": project, "report": report}),
    }


def _standard_dashboard_row(row: dict[str, Any]) -> dict[str, Any]:
    source_key = row["data_key"]
    return {
        "data_key": f"DASHBOARD|{source_key}",
        "stat_date": row["stat_date"],
        "merchant_id": row["merchant_id"],
        "local_account_id": row["local_account_id"],
        "account_name": row["account_name"],
        "data_type": "标准投放",
        "subtype": row["promotion_type"],
        "object_type": "项目",
        "object_id": row["project_id"],
        "object_name": row["project_name"],
        "cost": row["cost"],
        "show_count": row["show_count"],
        "click_count": row["click_count"],
        "order_count": row["order_count"],
        "order_amount": row["order_amount"],
        "pay_roi": row["pay_roi"],
        "redemption_order_count": None,
        "redemption_amount": None,
        "source_table": "标准投放日明细",
        "source_key": source_key,
        "run_id": row["run_id"],
        "sync_time": row["sync_time"],
    }


def _roi2_dashboard_row(row: dict[str, Any]) -> dict[str, Any]:
    source_key = row["data_key"]
    return {
        "data_key": f"DASHBOARD|{source_key}",
        "stat_date": row["stat_date"],
        "merchant_id": row["merchant_id"],
        "local_account_id": row["local_account_id"],
        "account_name": row["account_name"],
        "data_type": "全域投放",
        "subtype": row["roi2_type"],
        "object_type": row["data_grain"],
        "object_id": row["object_id"],
        "object_name": row["object_name"],
        "cost": row["cost"],
        "show_count": row["show_count"],
        "click_count": None,
        "order_count": row["order_count"],
        "order_amount": row["order_amount"],
        "pay_roi": row["pay_roi"],
        "redemption_order_count": None,
        "redemption_amount": None,
        "source_table": "全域投放日明细",
        "source_key": source_key,
        "run_id": row["run_id"],
        "sync_time": row["sync_time"],
    }


def _promotion_type(delivery_scene: str | None, marketing_goal: str | None) -> str:
    if not delivery_scene:
        return "类型待确认"
    if delivery_scene not in {"PRODUCT_PAY", "PURCHASE"}:
        return "标准推广"
    if marketing_goal == "LIVE":
        return "直播权益"
    return "短视频/图文权益" if marketing_goal == "VIDEO_IMAGE" else "权益推广（形式待确认）"


def _required_text(payload: dict[str, Any], key: str) -> str:
    value = payload.get(key)
    if value is None or isinstance(value, (dict, list, bool)):
        raise SyncValidationError(f"{key} is required")
    text = str(value).strip()
    if not text:
        raise SyncValidationError(f"{key} is required")
    return text


def _parse_date(value: Any, key: str) -> date:
    if isinstance(value, dict):
        value = value.get("timestamp", value.get("value"))
    if isinstance(value, (int, float)) or (isinstance(value, str) and value.strip().isdigit()):
        number = float(value)
        if number > 10_000_000_000:
            number /= 1000
        try:
            return datetime.fromtimestamp(number, tz=timezone(timedelta(hours=8))).date()
        except (OverflowError, OSError, ValueError) as exc:
            raise SyncValidationError(f"{key} is not a valid timestamp") from exc
    if not isinstance(value, str) or not value.strip():
        raise SyncValidationError(f"{key} is required")
    text = value.strip()
    try:
        if len(text) == 10:
            return date.fromisoformat(text)
        parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
        if parsed.tzinfo is not None:
            parsed = parsed.astimezone(timezone(timedelta(hours=8)))
        return parsed.date()
    except ValueError as exc:
        raise SyncValidationError(f"{key} must be a date, ISO datetime, or Unix timestamp") from exc


def _positive_int_list(value: Any, key: str) -> list[int]:
    if value in (None, "", []):
        return []
    if isinstance(value, str):
        value = [item for item in re.split(r"[,，\s]+", value) if item]
    if not isinstance(value, list):
        raise SyncValidationError(f"{key} must be a list or comma-separated string")
    result: list[int] = []
    for item in value:
        text = str(item).strip()
        if not text.isdigit() or int(text) <= 0:
            raise SyncValidationError(f"{key} must contain positive integer IDs")
        number = int(text)
        if number not in result:
            result.append(number)
    return result


def _text_list(value: Any, key: str) -> list[str]:
    if value in (None, "", []):
        return []
    if isinstance(value, str):
        value = [item for item in re.split(r"[,，\s]+", value) if item]
    if not isinstance(value, list):
        raise SyncValidationError(f"{key} must be a list or comma-separated string")
    result: list[str] = []
    for item in value:
        text = str(item).strip()
        if not text:
            raise SyncValidationError(f"{key} must not contain empty IDs")
        if text not in result:
            result.append(text)
    return result


def _number(value: Any) -> float | int | None:
    if value is None or value == "" or value == "--" or isinstance(value, bool):
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return int(number) if number.is_integer() else number


def _whole_number(value: Any) -> int | None:
    number = _number(value)
    return int(number) if number is not None else None


def _text_or_none(value: Any) -> str | None:
    if value is None or value == "":
        return None
    return str(value)


def _date_text_or_none(value: Any) -> str | None:
    if value is None or value == "":
        return None
    text = str(value)
    return text[:10] if len(text) >= 10 else text


def _safe_json(value: Any) -> str:
    def sanitize(item: Any) -> Any:
        if isinstance(item, dict):
            return {
                key: sanitize(child)
                for key, child in item.items()
                if re.sub(r"[^a-z0-9]", "", str(key).lower()) not in SENSITIVE_KEYS
            }
        if isinstance(item, list):
            return [sanitize(child) for child in item]
        return item

    return json.dumps(sanitize(value), ensure_ascii=False, separators=(",", ":"))


def _roi2_metric(row: dict[str, Any], metric: str) -> Any:
    if metric in row:
        return row.get(metric)
    nested = row.get("fields")
    return nested.get(metric) if isinstance(nested, dict) else None


def _contains_sensitive_key(value: Any) -> bool:
    if isinstance(value, dict):
        return any(
            re.sub(r"[^a-z0-9]", "", str(key).lower()) in SENSITIVE_KEYS
            or _contains_sensitive_key(child)
            for key, child in value.items()
        )
    if isinstance(value, list):
        return any(_contains_sensitive_key(child) for child in value)
    return False


def _deduplicate(items: list[str]) -> list[str]:
    return list(dict.fromkeys(item for item in items if item))


PROJECT_METRIC_LABELS = {'attribution_clue_confirm': '确认意向数（计费时间）', 'attribution_clue_confirm_cost': '确认意向成本（元，计费时间）', 'attribution_clue_high_intention': '预付定金数（计费时间）', 'attribution_clue_high_intention_cost': '预付定金成本（元，计费时间）', 'attribution_clue_message_cnt': '私信留资数（计费时间）', 'attribution_clue_pay_order_cnt': '团购线索数（计费时间）', 'attribution_conversion_class_cost': '正价课购买成本（元，计费时间）', 'attribution_conversion_class_count': '正价课购买数（计费时间）', 'attribution_conversion_rate': '转化率（计费时间）', 'attribution_convert_cnt': '转化数（计费时间）', 'attribution_convert_cost': '转化成本（元，计费时间）', 'attribution_form_cnt': '表单提交数（计费时间）', 'attribution_intention_form_cnt': '意向表单数（计费时间）', 'attribution_intention_message_clue_cnt': '意向咨询数（计费时间）', 'attribution_intention_message_clue_cost': '私信意向成本（元，计费时间）', 'attribution_intention_phone_cnt': '意向话单数（计费时间）', 'attribution_message_action_cnt': '私信咨询数（计费时间）', 'attribution_phone_confirm_cnt': '电话拨打数（计费时间）', 'attribution_phone_connect_cnt': '电话接通数（计费时间）', 'click_cnt': '点击次数', 'clue_message_count': '私信留资数', 'clue_pay_order_cnt': '团购线索数', 'conversion_cost': '转化成本（元）', 'conversion_rate': '转化率', 'convert_cnt': '转化数', 'cost_per_video_oto_pay_order_7d': '长效支付订单成本（元）', 'cpc_platform': '点击均价（元）', 'cpm_platform': '平均千次展示费用（元）', 'ctr': '点击率', 'dy_collect': '视频收藏次数', 'dy_comment': '视频评论次数', 'dy_follow': '新增粉丝数', 'dy_home_visited': '主页访问量', 'dy_like': '视频点赞次数', 'dy_like_rate': '视频点赞率', 'dy_share': '视频分享次数', 'form_cnt': '表单提交数', 'intention_form_cnt': '意向表单数', 'intention_message_clue_cnt': '意向咨询数', 'intention_phone_cnt': '意向话单数', 'live_groupon_product_click_count': '直播间商品点击次数', 'live_oto_pay_order_count': '直播间成交订单数', 'live_oto_pay_order_roi': '直播间支付ROI', 'live_oto_pay_order_stat_amount': '直播间成交金额（元）', 'live_watch_one_minute_count': '直播间超1分钟停留次数', 'luban_live_comment_cnt': '直播间评论次数', 'luban_live_enter_cnt': '直播间观看次数', 'luban_live_share_cnt': '直播间分享次数', 'message_action_cnt': '私信咨询数', 'oto_pay_order_amount': '总成交金额（元）', 'oto_pay_order_count': '总成交订单数', 'oto_pay_order_roi': '总支付ROI', 'phone_confirm_cnt': '电话拨打数', 'phone_connect_cnt': '电话接通数', 'play_25_feed_break': '视频25%进度播放次数', 'play_50_feed_break': '视频50%进度播放次数', 'play_75_feed_break': '视频75%进度播放次数', 'play_duration_3s': '视频3秒播放次数', 'play_duration_5s': '视频5秒播放次数', 'play_duration_5s_show_cnt_rate': '视频5秒播放率', 'play_over': '视频播放完成次数', 'play_over_rate': '视频完播率', 'poi_recommend_count': '浏览商户人数', 'show_cnt': '展示次数', 'stat_cost': '消耗（元）', 'total_play': '视频播放次数', 'video_oto_pay_order_count': '短视频成交订单数', 'video_oto_pay_order_count_7d': '长效支付订单数', 'video_oto_pay_order_roi': '短视频支付ROI', 'video_oto_pay_order_roi_7d': '长效支付ROI', 'video_oto_pay_order_stat_amount': '短视频成交金额（元）', 'video_oto_pay_order_stat_amount_7d': '长效支付订单金额（元）'}
# Metric labels are prepended by the compiler from project_metric_labels.json.
STANDARD_METRICS = list(PROJECT_METRIC_LABELS)

PROJECT_ENUM_ZH = {
    "LIVE": "直播", "VIDEO_IMAGE": "短视频/图文",
    "CONTENT_HEAT": "内容加热", "PRODUCT_PAY": "团购成交",
    "POI_CUSTOMER": "门店引流", "CLUE": "线索收集",
    "PROJECT_STATUS_ENABLE": "启用中", "PROJECT_STATUS_DONE": "已完成",
    "PROJECT_STATUS_DISABLE": "未投放", "PROJECT_STATUS_DELETE": "已删除",
    "GENERAL": "通投", "SEARCHING": "搜索", "SMART": "智能出价", "MANUAL": "手动出价",
    "BUDGET_MODE_DAY": "日预算", "BUDGET_MODE_INFINITE": "不限预算",
    "POI": "门店", "PRODUCT": "商品", "PART": "部分门店", "ALL": "全部门店",
    "LIVE_ENGAGEMENT": "直播间互动", "LIVE_ENTER": "进入直播间",
    "VIDEO_PLAY": "视频播放", "FOLLOW": "新增粉丝", "POI_RECOMMEND": "门店浏览",
}


def chinese(value):
    if value is None or value == "":
        return None
    return PROJECT_ENUM_ZH.get(value, "未识别（" + str(value) + "）")


def enrich_standard(row):
    raw = json.loads(row["raw_json"])
    project, report = raw["project"], raw["report"]
    row["marketing_goal_raw"] = chinese(project.get("marketing_goal"))
    row["local_delivery_scene_raw"] = chinese(project.get("local_delivery_scene"))
    row["project_status"] = chinese(project.get("project_status_first"))
    for metric in STANDARD_METRICS:
        row["metric_" + metric] = _number(report.get(metric))
    for key in ("ad_type", "bid_type", "delivery_goal", "project_budget_mode", "external_action"):
        row["meta_" + key] = chinese(project.get(key))
    row["meta_project_modify_time"] = project.get("project_modify_time")
    row["meta_opt_status"] = project.get("opt_status")
    poi, product = project.get("poi_info") or {}, project.get("product_info") or {}
    row["meta_poi_scope"] = chinese(poi.get("all_poi_mode"))
    for key in ("product_id", "product_name", "product_image_url"):
        row["meta_" + key] = _text_or_none(product.get(key))
    return row


def single_merchant_keys(result):
    # A copied base is an isolation boundary; no user-maintained merchant key is needed.
    for kind in ("standard", "roi2"):
        for row in result[kind + "_rows"]:
            row["data_key"] = row["data_key"].split("|", 1)[1]
    for row in result["dashboard_rows"]:
        row["source_key"] = row["source_key"].split("|", 1)[1]
        row["data_key"] = "DASHBOARD|" + row["source_key"]
    return result

# The build script prepends the existing tested sync module with a stdlib HTTP adapter.
def main(params: dict):
    import asyncio
    import base64
    import zlib
    import time
    import urllib.parse
    import urllib.request
    from types import SimpleNamespace

    class CloudClient:
        def __init__(self):
            self.lock = asyncio.Lock()
            self.last_request = 0

        async def report(self, path, query):
            encoded = {k: json.dumps(v, ensure_ascii=False) if isinstance(v, (list, dict)) else v
                       for k, v in query.items() if v is not None}
            request = urllib.request.Request(
                "https://api.oceanengine.com" + path + "?" + urllib.parse.urlencode(encoded),
                headers={"Access-Token": params["access_token"]})

            def get():
                for attempt in range(4):
                    try:
                        with urllib.request.urlopen(request, timeout=20) as response:
                            body = json.loads(response.read())
                    except Exception as exc:
                        raise OceanEngineError("官方接口请求失败：" + type(exc).__name__)
                    # Bulk queries can meet shared application limits even when paced.
                    # Retry only the explicit read-only rate-limit response, at most 3 times.
                    if body.get("code") == 40100 and attempt < 3:
                        time.sleep(2 ** (attempt + 1))
                        continue
                    break
                if body.get("code") != 0:
                    raise OceanEngineError("官方接口错误码：" + str(body.get("code")) + "；请求ID：" + str(body.get("request_id", "")))
                if int((body.get("data", {}).get("page_info") or {}).get("total_page") or 1) > 1000:
                    raise OceanEngineError("分页超过1000页；已停止，未静默截断")
                return body
            async with self.lock:
                await asyncio.sleep(max(0, 1.1 - (time.monotonic() - self.last_request)))
                self.last_request = time.monotonic()
                return await asyncio.to_thread(get)

    class CloudSync(SyncService):
        async def _standard_rows(self, request, run_id, sync_time):
            rows, warnings = await super()._standard_rows(request, run_id, sync_time)
            return [enrich_standard(row) for row in rows], warnings

        async def _roi2_rows(self, request, run_id, sync_time):
            targets = {x: None for x in request.aweme_ids}
            errors, rows = [], []
            if not targets:
                try:
                    targets = await self._discover_awemes(request.local_account_id)
                except OceanEngineError as exc:
                    errors.append("直播全域账户发现失败：" + str(exc))
            semaphore = asyncio.Semaphore(4)

            async def one(kind, poi_id=None, aweme_id=None, aweme_name=None):
                async with semaphore:
                    try:
                        row = await self._one_roi2_row(request, request.start_date, kind,
                            poi_id=poi_id, aweme_id=aweme_id, aweme_name=aweme_name,
                            run_id=run_id, sync_time=sync_time)
                        if row:
                            rows.append(row)
                    except OceanEngineError as exc:
                        errors.append(kind + " " + str(poi_id or aweme_id or "账户") + "：" + str(exc))
            await asyncio.gather(
                *(one("POI_ROI2", poi_id=x) for x in (request.poi_ids or (None,))),
                *(one("LIVE_ROI2", aweme_id=x, aweme_name=y) for x, y in targets.items()))
            return rows, [], errors

    run_id = params["batch_id"] + "|" + params["day"]
    output = {"run_id": run_id, "status": "失败", "error": "", "standard": 0, "roi2": 0, "jobs": [],
              "standard_batches": [], "roi2_batches": [], "dashboard_batches": [],
              "finished_at": int(time.time() * 1000)}
    try:
        request = SyncInput.parse({
            "merchant_id": params["merchant_id"], "credential_ref": "native-cloud",
            "local_account_id": params["local_account_id"], "account_name": params["account_name"],
            "start_date": params["day"], "end_date": params["day"], "scope": params["scope"],
            "poi_ids": params.get("poi_ids") or "", "aweme_ids": params.get("aweme_ids") or ""})
        result = single_merchant_keys(asyncio.run(CloudSync(CloudClient(), SimpleNamespace(credential_ref="native-cloud")).run(request, run_id=run_id)))
        output["status"] = {"success": "成功", "partial_success": "部分成功", "failed": "失败"}[result["status"]]
        # Keep completeness errors visible; do not present missing project metadata as verified classification.
        issues = [w for w in result["warnings"] if not w.startswith("The report APIs")]
        if issues and output["status"] == "成功":
            output["status"] = "部分成功"
        output["error"] = "；".join(issues)[:3000]
        for kind in ("standard", "roi2", "dashboard"):
            rows = result[kind + "_rows"]
            if len(rows) > 10000:
                raise ValueError("单日数据超过10000条，请缩小查询范围；未静默截断")
            output[kind + "_batches"] = [{"rows": rows[i:i+100]} for i in range(0, len(rows), 100)]
        output["standard"] = result["counts"]["standard"]
        output["roi2"] = result["counts"]["roi2"]
    except Exception as exc:
        output.update(status="失败", error=type(exc).__name__ + "：" + str(exc)[:500],
                      standard_batches=[], roi2_batches=[], dashboard_batches=[], standard=0, roi2=0)
    output["finished_at"] = int(time.time() * 1000)
    # Small text payloads keep native record writes below per-cell size limits.
    def packed(rows):
        return "b64z:" + base64.b64encode(zlib.compress(json.dumps(rows, ensure_ascii=False).encode())).decode()
    for kind in ("standard", "roi2", "dashboard"):
        batches, chunk = [], []
        for batch in output[kind + "_batches"]:
            for row in batch["rows"]:
                if len(packed([row])) > 7300:
                    raise ValueError("单条完整记录超过云端写入阈值，本日未写入；需拆分原始字段后重试")
                if chunk and (len(chunk) >= 100 or len(packed(chunk + [row])) > 7300):
                    batches.append(chunk)
                    chunk = []
                chunk.append(row)
        batches.append(chunk)
        for index, rows in enumerate(batches):
            payload = packed(rows)
            output["jobs"].append({"kind": kind, "payload": payload,
                "run_id": run_id + "|" + kind + "|" + str(index), "group": params["day"] + ":" + kind,
                "read_code": "" if output["status"] == "成功" else "API_FAILED" if output["status"] == "失败" else "API_PARTIAL",
                "standard": len(rows) if kind == "standard" else 0, "roi2": len(rows) if kind == "roi2" else 0})
    if len(output["jobs"]) > 500:
        output["error"] = "单日写入任务超过钉钉500条循环限制，请缩小门店或抖音号范围"
        output.update(status="失败", standard=0, roi2=0)
        output["jobs"] = [{"kind": k, "payload": "b64:W10=", "run_id": run_id + "|" + k + "|LIMIT",
            "group": params["day"] + ":" + k, "read_code": "API_FAILED", "standard": 0, "roi2": 0}
            for k in ("standard", "roi2", "dashboard")]
    output["jobs"] = [json.dumps(job, ensure_ascii=False) for job in output["jobs"]]
    for key in ("standard_batches", "roi2_batches", "dashboard_batches"):
        output.pop(key, None)
    return output
