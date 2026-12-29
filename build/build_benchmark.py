#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
HKCCMCN1 Index 基准每日权重漂移与行业归因计算模块 (mom/build/build_benchmark.py)

支持多期 Rebalance 自动衔接：
  - 自动扫描 mom/data/ 下所有 hkccmcn1*.xlsx / benchmark*.xlsx；
  - 按 meta.as_of_date 升序排列，每个 Rebalance 日期自动重置初始权重；
  - 非 Rebalance 日按前一日收市漂移权重 × (1 + 个股日收益率) / Σ 滚动计算每日权重与变动 (bps)；
  - 输出:
      * mom/data/hkccmcn1_daily_weights.csv   (全量长表: 日期×成分股)
      * mom/data/hkccmcn1_daily_weights.json  (紧凑 JSON 供看板与下游分析复用)
"""

import csv
import glob
import json
import math
import os
import re
from datetime import datetime, timezone, timedelta
import openpyxl

ROOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA_DIR = os.path.join(ROOT_DIR, "data")
OUT_CSV = os.path.join(DATA_DIR, "hkccmcn1_daily_weights.csv")
OUT_JSON = os.path.join(DATA_DIR, "hkccmcn1_daily_weights.json")

GICS_EN_TO_CN = {
    "Communication Services": "通信服务",
    "Consumer Discretionary": "可选消费",
    "Consumer Staples": "日常消费",
    "Energy": "能源",
    "Financials": "金融",
    "Health Care": "医疗保健",
    "Industrials": "工业",
    "Information Technology": "信息技术",
    "Materials": "原材料",
    "Real Estate": "房地产",
    "Utilities": "公用事业",
}


def safe_float(val):
    if val is None or val == "":
        return None
    try:
        f = float(val)
        return None if (math.isnan(f) or math.isinf(f)) else f
    except Exception:
        return None


def fmt_date(val):
    if val is None:
        return None
    if isinstance(val, datetime):
        return val.strftime("%Y-%m-%d")
    s = str(val).strip()
    if re.match(r"^\d{8}$", s):
        return f"{s[:4]}-{s[4:6]}-{s[6:8]}"
    if re.match(r"^\d{4}-\d{2}-\d{2}", s):
        return s[:10]
    return None


def r6(v):
    return round(v, 6) if v is not None else None


def find_benchmark_files():
    patterns = [
        os.path.join(DATA_DIR, "hkccmcn1*.xlsx"),
        os.path.join(DATA_DIR, "benchmark*.xlsx"),
    ]
    found = set()
    for pat in patterns:
        for p in glob.glob(pat):
            if os.path.basename(p).endswith('_verify.xlsx'):
                continue
            if not os.path.basename(p).startswith("~$"):
                found.add(os.path.abspath(p))
    return sorted(found)


def parse_benchmark_xlsx(filepath):
    wb = openpyxl.load_workbook(filepath, data_only=True)

    def read_sheet(name):
        if name not in wb.sheetnames:
            return [], []
        rows = list(wb[name].iter_rows(values_only=True))
        if not rows:
            return [], []
        return list(rows[0]), rows[1:]

    _, meta_rows = read_sheet("meta")
    meta = {str(r[0]).strip(): r[1] for r in meta_rows if r and r[0] is not None}
    as_of_date = fmt_date(meta.get("as_of_date")) or fmt_date(meta.get("start_date"))

    idx_h, idx_r = read_sheet("index_daily")
    index_daily = {}
    for r in idx_r:
        dt = fmt_date(r[0]) if r else None
        if not dt:
            continue
        row_d = dict(zip(idx_h, r))
        index_daily[dt] = {
            "px_last": safe_float(row_d.get("PX_LAST")),
            "tr_index": safe_float(row_d.get("TOT_RETURN_INDEX_GROSS_DVDS")),
            "chg_pct_1d": safe_float(row_d.get("CHG_PCT_1D")),  # in %
            "tr_pct_1d": safe_float(row_d.get("DAY_TO_DAY_TOT_RETURN_GROSS_DVDS")),  # in %
        }

    w_h, w_r = read_sheet("weights")
    init_weights = {}
    for r in w_r:
        if not r:
            continue
        row_d = dict(zip(w_h, r))
        code = str(row_d.get("std_code") or "").strip().upper()
        w_pct = safe_float(row_d.get("weight_pct"))
        if code and w_pct is not None:
            init_weights[code] = w_pct / 100.0
    w_sum = sum(init_weights.values())
    if w_sum > 0:
        init_weights = {c: v / w_sum for c, v in init_weights.items()}

    m_h, m_r = read_sheet("members_meta")
    members_meta = {}
    for r in m_r:
        if not r:
            continue
        row_d = dict(zip(m_h, r))
        code = str(row_d.get("std_code") or "").strip().upper()
        if not code:
            continue
        gics_en = str(row_d.get("GICS_SECTOR_NAME") or "").strip()
        members_meta[code] = {
            "code": code,
            "bbg_ticker": str(row_d.get("bbg_ticker") or "").strip(),
            "name": str(row_d.get("NAME") or row_d.get("SECURITY_SHORT_DES") or code).strip(),
            "gics_en": gics_en,
            "ind": GICS_EN_TO_CN.get(gics_en, gics_en or "其他"),
            "industry_group": str(row_d.get("GICS_INDUSTRY_GROUP_NAME") or "").strip(),
            "crncy": str(row_d.get("CRNCY") or "HKD").strip(),
            "country": str(row_d.get("COUNTRY_ISO") or "").strip(),
            "mkt_cap": safe_float(row_d.get("CUR_MKT_CAP")),
        }

    ret_h, ret_r = read_sheet("member_ret")
    ret_cols = [str(c).strip().upper() for c in ret_h[1:]]
    member_ret = {}
    for r in ret_r:
        dt = fmt_date(r[0]) if r else None
        if not dt:
            continue
        d_map = {}
        for i, code in enumerate(ret_cols):
            val = safe_float(r[i + 1]) if (i + 1) < len(r) else None
            if val is not None:
                d_map[code] = val / 100.0  # decimal return
        member_ret[dt] = d_map

    px_h, px_r = read_sheet("member_px")
    px_cols = [str(c).strip().upper() for c in px_h[1:]]
    member_px = {}
    for r in px_r:
        dt = fmt_date(r[0]) if r else None
        if not dt:
            continue
        d_map = {}
        for i, code in enumerate(px_cols):
            val = safe_float(r[i + 1]) if (i + 1) < len(r) else None
            if val is not None:
                d_map[code] = val
        member_px[dt] = d_map

    return {
        "file": os.path.basename(filepath),
        "meta": meta,
        "as_of_date": as_of_date,
        "index_daily": index_daily,
        "init_weights": init_weights,
        "members_meta": members_meta,
        "member_ret": member_ret,
        "member_px": member_px,
    }


def build_benchmark_data(write_files=True):
    files = find_benchmark_files()
    if not files:
        print("No benchmark xlsx found in", DATA_DIR)
        return None

    parsed_list = [parse_benchmark_xlsx(fp) for fp in files]
    parsed_list.sort(key=lambda x: x["as_of_date"] or "")

    # Deduplicate by as_of_date (later file in sorted order wins if overwritten)
    by_rebal = {}
    for p in parsed_list:
        by_rebal[p["as_of_date"]] = p
    rebal_dates = sorted(by_rebal.keys())

    # Merge index_daily, members_meta, member_ret, member_px across all rebalance files
    all_index_daily = {}
    all_members_meta = {}
    all_member_ret = {}
    all_member_px = {}
    for rd in rebal_dates:
        p = by_rebal[rd]
        all_index_daily.update(p["index_daily"])
        all_members_meta.update(p["members_meta"])
        for dt, rm in p["member_ret"].items():
            all_member_ret.setdefault(dt, {}).update(rm)
        for dt, pm in p["member_px"].items():
            all_member_px.setdefault(dt, {}).update(pm)

    all_dates = sorted(set(all_member_ret.keys()) | set(all_index_daily.keys()))
    latest_meta = by_rebal[rebal_dates[-1]]["meta"]

    # Roll weights day by day, resetting on each rebalance date
    w_base = {}          # current rebalance base weights
    w_prev_eod = {}      # previous trading day EOD drifted weights
    cur_rebal_dt = None

    daily_weights = {}       # dt -> {code: eod_weight}
    daily_weights_beg = {}   # dt -> {code: beg_weight}
    daily_ret_used = {}      # dt -> {code: decimal_ret}
    daily_index_series = []  # chronological summary per date
    daily_sector_weights = {}  # dt -> {ind: {w_beg, w_eod, ret, count}}
    csv_rows = []

    for dt in all_dates:
        is_rebal = False
        if dt in by_rebal:
            cur_rebal_dt = dt
            w_base = dict(by_rebal[dt]["init_weights"])
            w_prev_eod = dict(w_base)
            is_rebal = True

        if not w_prev_eod:
            continue

        rm = all_member_ret.get(dt, {})
        pm = all_member_px.get(dt, {})
        idx_info = all_index_daily.get(dt, {})
        bbg_ret = (idx_info["chg_pct_1d"] / 100.0) if idx_info.get("chg_pct_1d") is not None else None
        bbg_tr_ret = (idx_info["tr_pct_1d"] / 100.0) if idx_info.get("tr_pct_1d") is not None else None

        w_beg = dict(w_prev_eod)
        recon_ret = 0.0
        unnorm = {}
        denom = 0.0
        ret_used = {}

        if is_rebal:
            # On the as_of_date itself, Bloomberg weight snapshot represents that day's official weight
            for c, wb in w_beg.items():
                rc = rm.get(c, 0.0)
                ret_used[c] = rc
                recon_ret += wb * rc
                unnorm[c] = wb
                denom += wb
        else:
            for c, wb in w_beg.items():
                rc = rm.get(c, 0.0)
                ret_used[c] = rc
                recon_ret += wb * rc
                val = wb * (1.0 + rc)
                unnorm[c] = max(0.0, val)
                denom += unnorm[c]

        w_eod = {c: (v / denom if denom > 0 else wb) for c, v in unnorm.items()}
        # Store
        daily_weights_beg[dt] = {c: r6(v) for c, v in w_beg.items()}
        daily_weights[dt] = {c: r6(v) for c, v in w_eod.items()}
        daily_ret_used[dt] = {c: r6(v) for c, v in ret_used.items()}

        # Sector aggregation
        sec_acc = {}
        for c, we in w_eod.items():
            wb = w_beg.get(c, 0.0)
            rc = ret_used.get(c, 0.0)
            ind = all_members_meta.get(c, {}).get("ind", "其他")
            if ind not in sec_acc:
                sec_acc[ind] = {"w_beg": 0.0, "w_eod": 0.0, "w_ret": 0.0, "count": 0}
            sec_acc[ind]["w_beg"] += wb
            sec_acc[ind]["w_eod"] += we
            sec_acc[ind]["w_ret"] += wb * rc
            sec_acc[ind]["count"] += 1

        sec_out = {}
        for ind, acc in sec_acc.items():
            s_ret = (acc["w_ret"] / acc["w_beg"]) if acc["w_beg"] > 1e-12 else 0.0
            sec_out[ind] = {
                "w_beg": r6(acc["w_beg"]),
                "w_eod": r6(acc["w_eod"]),
                "ret": r6(s_ret),
                "count": acc["count"],
            }
        daily_sector_weights[dt] = sec_out

        # Compute turnover (one-way drift change)
        one_way_drift = 0.5 * sum(abs(w_eod[c] - w_beg.get(c, 0.0)) for c in w_eod)
        fx_res = (bbg_ret - recon_ret) if (bbg_ret is not None and not is_rebal) else None

        daily_index_series.append({
            "date": dt,
            "is_rebalance": is_rebal,
            "rebal_base_date": cur_rebal_dt,
            "member_count": len(w_eod),
            "px_last": idx_info.get("px_last"),
            "tr_index": idx_info.get("tr_index"),
            "bbg_ret_day": r6(bbg_ret),
            "bbg_tr_ret_day": r6(bbg_tr_ret),
            "recon_ret_day": r6(recon_ret),
            "fx_div_residual": r6(fx_res),
            "drift_one_way": r6(one_way_drift),
            "weight_sum": round(sum(w_eod.values()), 6),
        })

        for c in sorted(w_eod.keys(), key=lambda x: -w_eod[x]):
            wb = w_beg.get(c, 0.0)
            we = w_eod[c]
            w0 = w_base.get(c, 0.0)
            meta_c = all_members_meta.get(c, {})
            csv_rows.append([
                dt,
                cur_rebal_dt,
                "Y" if is_rebal else "N",
                c,
                meta_c.get("name", c),
                meta_c.get("ind", "其他"),
                round(w0 * 100.0, 6),
                round(wb * 100.0, 6),
                round(we * 100.0, 6),
                round((we - wb) * 10000.0, 4),
                round((we - w0) * 10000.0, 4),
                round(ret_used.get(c, 0.0) * 100.0, 4),
                pm.get(c),
            ])

        w_prev_eod = w_eod

    # Build top-level compact JSON output
    hk_tz = timezone(timedelta(hours=8))
    now_str = datetime.now(hk_tz).strftime("%Y-%m-%d %H:%M:%S HKT")

    # Compute cumulative return per stock from latest rebalance date
    latest_dt = all_dates[-1]
    latest_rebal = by_rebal[rebal_dates[-1]]["as_of_date"]
    rebal_base_w = by_rebal[rebal_dates[-1]]["init_weights"]
    cum_ret_by_code = {}
    for c in rebal_base_w:
        prod = 1.0
        for dt in all_dates:
            if dt <= latest_rebal:
                continue
            prod *= (1.0 + daily_ret_used.get(dt, {}).get(c, 0.0))
        cum_ret_by_code[c] = r6(prod - 1.0)

    out_obj = {
        "meta": {
            "index_ticker": str(latest_meta.get("index_ticker") or "HKCCMCN1 Index"),
            "long_name": str(latest_meta.get("idx_LONG_COMP_NAME") or "HK Connect China Mainland Customized Net Total Return CNY Index"),
            "currency": str(latest_meta.get("idx_CRNCY") or "CNY"),
            "pe_ratio": safe_float(latest_meta.get("idx_PE_RATIO")),
            "pb_ratio": safe_float(latest_meta.get("idx_PX_TO_BOOK_RATIO")),
            "rebalance_dates": rebal_dates,
            "latest_rebalance_date": latest_rebal,
            "source_files": [os.path.basename(fp) for fp in files],
            "dates": all_dates,
            "member_count": len(rebal_base_w),
            "generated_at": now_str,
        },
        "index_series": daily_index_series,
        "members_meta": all_members_meta,
        "base_weights": {c: r6(v) for c, v in rebal_base_w.items()},
        "cum_ret_since_rebal": cum_ret_by_code,
        "daily_sector_weights": daily_sector_weights,
        "daily_weights": daily_weights,
        "daily_weights_beg": daily_weights_beg,
        "daily_ret": daily_ret_used,
    }

    if write_files:
        os.makedirs(DATA_DIR, exist_ok=True)
        with open(OUT_CSV, "w", encoding="utf-8-sig", newline="") as f:
            writer = csv.writer(f)
            writer.writerow([
                "date", "rebal_base_date", "is_rebalance", "std_code", "name", "gics_sector",
                "base_weight_pct", "beg_weight_pct", "eod_weight_pct",
                "chg_1d_bps", "chg_cum_bps", "ret_1d_pct", "close_px",
            ])
            writer.writerows(csv_rows)

        with open(OUT_JSON, "w", encoding="utf-8") as f:
            json.dump(out_obj, f, ensure_ascii=False, separators=(",", ":"), allow_nan=False)

        print(f"Built benchmark: {OUT_CSV} ({len(csv_rows)} rows), {OUT_JSON} ({os.path.getsize(OUT_JSON)/1024:.1f} KB)")

    return out_obj


if __name__ == "__main__":
    build_benchmark_data(write_files=True)
