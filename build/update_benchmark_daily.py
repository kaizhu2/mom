#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
每日自动延展 HKCCMCN1 Index 成分股权重漂移与收盘价锚点 (mom/build/update_benchmark_daily.py)

功能：
1. 读取 data/hkccmcn1_daily_weights.json（由 Bloomberg 基准文件 build_benchmark.py 生成）。
2. 并行拉取 411 只港股成分股近期日线前复权收盘价（web.ifzq.gtimg.cn）与实时 HKDCNY 汇率（qt.gtimg.cn）。
3. 对晚于 hkccmcn1_daily_weights.json 末尾日期的每一个已完成港股交易日，逐日递推：
     w_eod[i] = w_beg[i] * (1 + r[i]) / sum_j(w_beg[j] * (1 + r[j]))
   并回写 data/hkccmcn1_daily_weights.json 与 data/hkccmcn1_daily_weights.csv。
4. 生成轻量级前端实时衔接文件 data/bm_daily_live.json：
   - 维护每日历史基准 HKD 收益率序列（用于任意 Excel 滞后天数下的精确复利叠加）
   - 维护最新两个交易日收盘漂移权重（用于实时业绩页当日开盘权重 -> 日内实时漂移）
   - 维护最近交易日及最新 Excel 截面日的 HKD 收盘价与汇率锚点
"""

import csv
import json
import math
import os
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone, timedelta

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA_DIR = os.path.join(ROOT, "data")
BM_JSON = os.path.join(DATA_DIR, "hkccmcn1_daily_weights.json")
BM_CSV = os.path.join(DATA_DIR, "hkccmcn1_daily_weights.csv")
LIVE_BM_JSON = os.path.join(DATA_DIR, "bm_daily_live.json")
ARCHIVE_DIR = os.path.join(ROOT, "archive")

UA = "Mozilla/5.0 (compatible; Google-Agent; +https://developers.google.com/crawling/docs/crawlers-fetchers/google-agent)"


def r6(v):
    if v is None or (isinstance(v, float) and (math.isnan(v) or math.isinf(v))):
        return None
    return round(v, 6)


def fetch_stock_kline(code, days=25):
    sym = "hk" + code.split(".")[0].zfill(5)
    url = f"https://web.ifzq.gtimg.cn/appstock/app/hkfqkline/get?param={sym},day,,,{days},qfq"
    try:
        req = urllib.request.Request(url, headers={"User-Agent": UA})
        with urllib.request.urlopen(req, timeout=12) as r:
            obj = json.loads(r.read().decode("utf-8"))
            node = obj.get("data", {}).get(sym, {})
            rows = node.get("qfqday") or node.get("day") or []
            return code, {row[0]: float(row[2]) for row in rows if len(row) >= 3 and float(row[2]) > 0}
    except Exception:
        return code, {}


def fetch_live_fx():
    """返回 (fx_live, fx_prev)，解析腾讯 whHKDCNY 的 p[3](现价) 与 p[6](昨收)。"""
    try:
        req = urllib.request.Request("https://qt.gtimg.cn/q=whHKDCNY", headers={"User-Agent": UA})
        txt = urllib.request.urlopen(req, timeout=8).read().decode("gbk", errors="replace")
        if '="' in txt:
            p = txt.split('="', 1)[1].split("~")
            fx_live = float(p[3]) if len(p) > 3 else 0.0
            fx_prev = float(p[6]) if len(p) > 6 else 0.0
            return (
                round(fx_live, 6) if 0.5 < fx_live < 1.5 else None,
                round(fx_prev, 6) if 0.5 < fx_prev < 1.5 else None,
            )
    except Exception:
        pass
    return None, None


def infer_fx_for_excel_dates(px_by_code):
    """从 archive/*.json 中的 Excel 持仓人民币价格反推对应日期的精确 HKD/CNY 汇率。"""
    fx_map = {}
    if not os.path.isdir(ARCHIVE_DIR):
        return fx_map
    try:
        for fn in sorted(os.listdir(ARCHIVE_DIR)):
            if not fn.endswith(".json"):
                continue
            dt = fn[:-5]
            with open(os.path.join(ARCHIVE_DIR, fn), encoding="utf-8") as af:
                snap = json.load(af)
            ratios = []
            for hl in (snap.get("holdings") or {}).values():
                for h in hl:
                    if h.get("is_mmf") or not h.get("code") or not h.get("price"):
                        continue
                    c = str(h["code"]).upper()
                    px_hkd = px_by_code.get(c, {}).get(dt)
                    if px_hkd and px_hkd > 0 and h["price"] > 0:
                        r = float(h["price"]) / float(px_hkd)
                        if 0.7 < r < 1.1:
                            ratios.append(r)
            if len(ratios) >= 5:
                ratios.sort()
                fx_map[dt] = round(ratios[len(ratios) // 2], 6)
    except Exception:
        pass
    return fx_map


def update_benchmark_daily():
    if not os.path.exists(BM_JSON):
        print(f"[update_benchmark_daily] Missing {BM_JSON}, skip.")
        return False

    bm = json.load(open(BM_JSON, encoding="utf-8"))
    existing_dates = sorted(bm["meta"]["dates"])
    last_bm_date = existing_dates[-1]
    members_meta = bm.get("members_meta", {})
    base_weights = bm.get("base_weights", {})
    codes = sorted(bm["daily_weights"][last_bm_date].keys())
    print(f"[update_benchmark_daily] Last benchmark date: {last_bm_date}, members: {len(codes)}")

    # 1. 并行拉取全部成分股近 25 天日线收盘价
    px_by_code = {}
    with ThreadPoolExecutor(max_workers=24) as ex:
        for code, mp in ex.map(lambda c: fetch_stock_kline(c, 60), codes):
            if mp:
                px_by_code[code] = mp

    # 统计有效交易日（至少 70% 成分股有成交收盘价）
    date_counts = {}
    for mp in px_by_code.values():
        for dt in mp:
            date_counts[dt] = date_counts.get(dt, 0) + 1
    valid_kline_dates = sorted(dt for dt, cnt in date_counts.items() if cnt >= len(codes) * 0.7)
    new_dates = [dt for dt in valid_kline_dates if dt > last_bm_date]
    print(f"[update_benchmark_daily] Valid kline dates: {valid_kline_dates[-8:]}, new dates to drift: {new_dates}")

    # 2. 对每个新增交易日逐日漂移权重
    w_prev_eod = dict(bm["daily_weights"][last_bm_date])
    latest_rebal = bm["meta"].get("latest_rebalance_date", existing_dates[0])
    csv_append_rows = []

    for dt in new_dates:
        # 找前一个有效 kline 日期
        idx = valid_kline_dates.index(dt)
        prev_dt = valid_kline_dates[idx - 1] if idx > 0 else last_bm_date

        w_beg = dict(w_prev_eod)
        ret_day = {}
        numer = {}
        for c, wb in w_beg.items():
            p0 = px_by_code.get(c, {}).get(prev_dt)
            p1 = px_by_code.get(c, {}).get(dt)
            r = (p1 / p0 - 1.0) if (p0 and p1 and p0 > 0) else 0.0
            ret_day[c] = r
            numer[c] = wb * (1.0 + r)

        denom = sum(numer.values())
        w_eod = {c: (numer[c] / denom if denom > 1e-12 else w_beg[c]) for c in w_beg}
        recon_ret = denom - 1.0
        one_way_drift = 0.5 * sum(abs(w_eod[c] - w_beg[c]) for c in w_eod)

        # 按 GICS 一级行业汇总
        sec_acc = {}
        for c, wb in w_beg.items():
            ind = (members_meta.get(c) or {}).get("ind") or "其他"
            if ind not in sec_acc:
                sec_acc[ind] = {"w_beg": 0.0, "w_eod": 0.0, "w_ret": 0.0, "count": 0}
            sec_acc[ind]["w_beg"] += wb
            sec_acc[ind]["w_eod"] += w_eod[c]
            sec_acc[ind]["w_ret"] += wb * ret_day[c]
            sec_acc[ind]["count"] += 1
        sec_summary = {
            ind: {
                "w_beg": r6(v["w_beg"]),
                "w_eod": r6(v["w_eod"]),
                "ret": r6(v["w_ret"] / v["w_beg"]) if v["w_beg"] > 1e-10 else 0.0,
                "count": v["count"],
            }
            for ind, v in sec_acc.items()
        }

        bm["daily_weights_beg"][dt] = {c: r6(v) for c, v in w_beg.items()}
        bm["daily_weights"][dt] = {c: r6(v) for c, v in w_eod.items()}
        bm["daily_ret"][dt] = {c: r6(v) for c, v in ret_day.items()}
        bm["daily_sector_weights"][dt] = sec_summary
        bm["index_series"].append({
            "date": dt,
            "is_rebalance": False,
            "rebal_base_date": latest_rebal,
            "member_count": len(w_eod),
            "px_last": None,
            "tr_index": None,
            "bbg_ret_day": None,
            "bbg_tr_ret_day": None,
            "recon_ret_day": r6(recon_ret),
            "fx_div_residual": None,
            "drift_one_way": r6(one_way_drift),
            "weight_sum": round(sum(w_eod.values()), 6),
        })
        existing_dates.append(dt)

        for c in sorted(w_eod.keys(), key=lambda x: -w_eod[x]):
            meta_c = members_meta.get(c, {})
            w0 = base_weights.get(c, 0.0)
            csv_append_rows.append([
                dt, latest_rebal, "N", c,
                meta_c.get("name", c), meta_c.get("ind", "其他"),
                round(w0 * 100.0, 6), round(w_beg[c] * 100.0, 6), round(w_eod[c] * 100.0, 6),
                round((w_eod[c] - w_beg[c]) * 10000.0, 4),
                round((w_eod[c] - w0) * 10000.0, 4),
                round(ret_day[c] * 100.0, 4),
                px_by_code.get(c, {}).get(dt),
            ])

        w_prev_eod = w_eod
        print(f"  + Drifted {dt}: recon_ret={recon_ret*100:+.3f}%, one_way_drift={one_way_drift*10000:.1f} bps")

    # 重算 cum_ret_since_rebal 与元数据
    hk_tz = timezone(timedelta(hours=8))
    now_str = datetime.now(hk_tz).strftime("%Y-%m-%d %H:%M:%S HKT")
    bm["meta"]["dates"] = sorted(set(existing_dates))
    bm["meta"]["generated_at"] = now_str
    cum_ret = {}
    for c in base_weights:
        prod = 1.0
        for dt in bm["meta"]["dates"]:
            if dt <= latest_rebal:
                continue
            prod *= (1.0 + (bm["daily_ret"].get(dt, {}).get(c) or 0.0))
        cum_ret[c] = r6(prod - 1.0)
    bm["cum_ret_since_rebal"] = cum_ret

    if new_dates:
        with open(BM_JSON, "w", encoding="utf-8") as f:
            json.dump(bm, f, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
        if os.path.exists(BM_CSV) and csv_append_rows:
            with open(BM_CSV, "a", encoding="utf-8-sig", newline="") as f:
                csv.writer(f).writerows(csv_append_rows)
        print(f"[update_benchmark_daily] Updated {BM_JSON} through {bm['meta']['dates'][-1]}")

    # 3. 生成前端专用轻量级实时衔接文件 data/bm_daily_live.json
    all_bm_dates = bm["meta"]["dates"]
    recent_dates = all_bm_dates[-30:]
    daily_ret_hkd = {}
    for row in bm.get("index_series", []):
        dt = row.get("date")
        if dt in recent_dates:
            r = row.get("recon_ret_day")
            if r is None:
                r = row.get("bbg_ret_day")
            if r is not None:
                daily_ret_hkd[dt] = r6(r)

    # 保留最近 2 个已完成交易日的收盘漂移权重（供 live.js 精准选取当日开盘基准权重）
    tail2 = all_bm_dates[-2:] if len(all_bm_dates) >= 2 else all_bm_dates[-1:]
    weights_eod = {dt: bm["daily_weights"][dt] for dt in tail2 if dt in bm["daily_weights"]}

    # 汇总汇率映射（保留已有历史汇率 + Excel 反推覆盖 + whHKDCNY 昨收/现价补全）
    fx_by_date = {}
    if os.path.exists(LIVE_BM_JSON):
        try:
            prev_payload = json.load(open(LIVE_BM_JSON, encoding="utf-8")) or {}
            for k, v in (prev_payload.get("fx_by_date") or {}).items():
                if v and 0.5 < float(v) < 1.5:
                    fx_by_date[k] = round(float(v), 6)
        except Exception:
            pass
    fx_by_date.update(infer_fx_for_excel_dates(px_by_code))
    fx_live, fx_prev = fetch_live_fx()
    if fx_prev and len(all_bm_dates) >= 2 and all_bm_dates[-2] not in fx_by_date:
        fx_by_date[all_bm_dates[-2]] = fx_prev
    if fx_live and all_bm_dates:
        fx_by_date[all_bm_dates[-1]] = fx_live
    fx_by_date = dict(sorted(fx_by_date.items()))

    live_payload = {
        "generated_at": now_str,
        "latest_date": all_bm_dates[-1],
        "prev_date": all_bm_dates[-2] if len(all_bm_dates) >= 2 else all_bm_dates[-1],
        "dates": recent_dates,
        "daily_ret_hkd": daily_ret_hkd,
        "fx_by_date": fx_by_date,
        "weights_eod": weights_eod,
    }
    with open(LIVE_BM_JSON, "w", encoding="utf-8") as f:
        json.dump(live_payload, f, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    print(f"[update_benchmark_daily] Wrote {LIVE_BM_JSON} ({os.path.getsize(LIVE_BM_JSON)/1024:.1f} KB), latest={live_payload['latest_date']}")
    return bool(new_dates)


if __name__ == "__main__":
    update_benchmark_daily()
