#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
MoM 投研监控看板增量归档构建脚本 (mom/build/build_data.py)

增量归档模式：
  1. 读取 archive/YYYY-MM-DD.json 中已归档的历史日频原始快照；
  2. 扫描 raw/ 下新上传的 YYYYMMDD.xlsx (1号组合) 与 YYYYMMDD.hk2.xlsx (2号组合)，
     解析并按组合增量合并写入 archive/YYYY-MM-DD.json；
  3. 基于全部归档日期重新计算 9 家管理人合并业绩、GICS 一级行业、持仓重合度、
     逐日交易流水与历史日频风险指标，输出 mom/data.json 与 mom/data.js；
  4. 当传入 --cleanup-raw 时，自动清理 raw/ 下已归档的 .xlsx 文件（保留 .gitkeep）。
"""

import os
import re
import sys
import json
import math
from datetime import datetime, timezone, timedelta
import openpyxl

ROOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RAW_DIR = os.path.join(ROOT_DIR, "raw")
ARCHIVE_DIR = os.path.join(ROOT_DIR, "archive")
OUT_JS = os.path.join(ROOT_DIR, "data.js")
OUT_JSON = os.path.join(ROOT_DIR, "data.json")

MANAGER_CONFIG = {
    "p1": {
        "portfolio_name": "1号组合",
        "portfolio_code": "70B979",
        "managers": {
            "1": {"id": "p1_1", "name": "平安量化", "code": "70B979_1262", "color": "#2b5f8a"},
            "2": {"id": "p1_2", "name": "Invesco",  "code": "70B979_1287", "color": "#5b4a8a"},
            "3": {"id": "p1_3", "name": "BNP",      "code": "70B979_1319", "color": "#a9812f"},
            "4": {"id": "p1_4", "name": "富国",     "code": "70B979_1348", "color": "#c8322b"},
        },
    },
    "p2": {
        "portfolio_name": "2号组合",
        "portfolio_code": "70D215",
        "managers": {
            "1": {"id": "p2_1", "name": "平安资管", "code": "70D215_1377", "color": "#1f8a5f"},
            "2": {"id": "p2_2", "name": "CICC",     "code": "70D215_1378", "color": "#d97706"},
            "3": {"id": "p2_3", "name": "大成",     "code": "70D215_1384", "color": "#0284c7"},
            "4": {"id": "p2_4", "name": "汇添富",   "code": "70D215_1385", "color": "#9333ea"},
            "5": {"id": "p2_5", "name": "MSAM",     "code": "70D215_1427", "color": "#0f766e"},
        },
    },
}

MANAGER_ORDER = ["p1_1", "p1_2", "p1_3", "p1_4", "p2_1", "p2_2", "p2_3", "p2_4", "p2_5"]

SW_TO_GICS = {
    "电子": "信息技术",
    "计算机": "信息技术",
    "通信": "通信服务",
    "传媒": "通信服务",
    "银行": "金融",
    "非银金融": "金融",
    "医药生物": "医疗保健",
    "房地产": "房地产",
    "公用事业": "公用事业",
    "环保": "公用事业",
    "煤炭": "能源",
    "石油石化": "能源",
    "有色金属": "原材料",
    "基础化工": "原材料",
    "建筑材料": "原材料",
    "钢铁": "原材料",
    "交通运输": "工业",
    "机械设备": "工业",
    "电力设备": "工业",
    "建筑装饰": "工业",
    "国防军工": "工业",
    "综合": "工业",
    "汽车": "可选消费",
    "家用电器": "可选消费",
    "商贸零售": "可选消费",
    "社会服务": "可选消费",
    "纺织服饰": "可选消费",
    "轻工制造": "可选消费",
    "食品饮料": "日常消费",
    "农林牧渔": "日常消费",
    "美容护理": "日常消费",
}

GICS_STOCK_OVERRIDES = {
    "03308.HK": "信息技术",  # 中际旭创
    "06166.HK": "信息技术",  # 剑桥科技
    "01729.HK": "信息技术",  # 汇聚科技
    "03393.HK": "信息技术",  # 威胜控股
    "02338.HK": "工业",      # 潍柴动力
    "03808.HK": "工业",      # 中国重汽
    "06699.HK": "医疗保健",  # 时代天使
    "01768.HK": "日常消费",  # 鸣鸣很忙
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
    if isinstance(val, datetime):
        return val.strftime("%Y-%m-%d")
    if isinstance(val, str):
        s = val.strip()
        if re.match(r"^\d{8}$", s):
            return f"{s[:4]}-{s[4:6]}-{s[6:8]}"
        if re.match(r"^\d{4}-\d{2}-\d{2}", s):
            return s[:10]
    return None


def r6(v):
    return round(v, 6) if v is not None else None


def is_mmf(code, name, ind):
    c = str(code or "").strip().upper()
    n = str(name or "").strip()
    if c in ("存款", "现金", "CASH") or "存款" in c or "存款" in n or "活期" in n:
        return True
    if c.endswith(".OF") or "货币" in n or "添天盈" in n or "鑫管家" in n or "逆回购" in n:
        return True
    if (not ind or ind == "其他/货币") and not re.search(r"\.(HK|SH|SZ|BJ|US)$", c):
        return True
    return False


def map_to_gics(code, name, sw_ind, mmf_flag):
    if mmf_flag:
        return "现金/存款" if ("存款" in str(code) or "存款" in str(name)) else "货币基金"
    c = str(code or "").strip().upper()
    if c in GICS_STOCK_OVERRIDES:
        return GICS_STOCK_OVERRIDES[c]
    s = str(sw_ind or "").strip()
    if s in SW_TO_GICS:
        return SW_TO_GICS[s]
    return s or "其他"


def parse_excel_file(filepath, portfolio_key):
    wb = openpyxl.load_workbook(filepath, data_only=True)
    cfg = MANAGER_CONFIG[portfolio_key]

    ws_sum = wb["业绩汇总"]
    start_date = fmt_date(ws_sum["B2"].value)
    end_date = fmt_date(ws_sum["D2"].value)

    summary = {
        "portfolio_key": portfolio_key,
        "portfolio_name": cfg["portfolio_name"],
        "portfolio_code": cfg["portfolio_code"],
        "start_date": start_date,
        "end_date": end_date,
        "aum_end": safe_float(ws_sum["B4"].value),
        "aum_ytd_start": safe_float(ws_sum["C4"].value),
        "aum_mandate": safe_float(ws_sum["D4"].value),
        "equity_pos": safe_float(ws_sum["E4"].value),
        "ret_day": safe_float(ws_sum["B6"].value),
        "ret_mtd": safe_float(ws_sum["C6"].value),
        "ret_ytd": safe_float(ws_sum["D6"].value),
        "ret_itd": safe_float(ws_sum["E6"].value),
        "bench_day": safe_float(ws_sum["B7"].value),
        "bench_mtd": safe_float(ws_sum["C7"].value),
        "bench_ytd": safe_float(ws_sum["D7"].value),
        "bench_itd": safe_float(ws_sum["E7"].value),
        "excess_day": safe_float(ws_sum["B8"].value),
        "excess_mtd": safe_float(ws_sum["C8"].value),
        "excess_ytd": safe_float(ws_sum["D8"].value),
        "excess_itd": safe_float(ws_sum["E8"].value),
        "pnl_day_m": safe_float(ws_sum["B10"].value),
        "pnl_mtd_m": safe_float(ws_sum["C10"].value),
        "pnl_ytd_m": safe_float(ws_sum["D10"].value),
        "pnl_itd_m": safe_float(ws_sum["E10"].value),
        "te_ytd": safe_float(ws_sum["D11"].value),
        "te_itd": safe_float(ws_sum["E11"].value),
        "ir_ytd": safe_float(ws_sum["D12"].value),
        "ir_itd": safe_float(ws_sum["E12"].value),
    }

    ws_sub = wb["业绩分项统计"]
    top_rows = {}
    bot_header_row = None
    for r in range(1, ws_sub.max_row + 1):
        c1 = ws_sub.cell(r, 1).value
        c2 = ws_sub.cell(r, 2).value
        c3 = ws_sub.cell(r, 3).value
        if c1 == "组合代码" and c3 == "今年以来":
            bot_header_row = r
            break
        if r >= 3 and c1 is not None and c2 is not None:
            key = str(c2).strip()
            top_rows[key] = {
                "code": str(c1).strip(),
                "raw_name": key,
                "inception_date": fmt_date(c3),
                "aum_mandate": safe_float(ws_sub.cell(r, 4).value),
                "aum_ytd_start": safe_float(ws_sub.cell(r, 5).value),
                "aum_end": safe_float(ws_sub.cell(r, 6).value),
                "equity_pos": safe_float(ws_sub.cell(r, 7).value),
                "ret_day": safe_float(ws_sub.cell(r, 8).value),
                "bench_day": safe_float(ws_sub.cell(r, 9).value),
                "excess_day": safe_float(ws_sub.cell(r, 10).value),
                "ret_mtd": safe_float(ws_sub.cell(r, 11).value),
                "bench_mtd": safe_float(ws_sub.cell(r, 12).value),
                "excess_mtd": safe_float(ws_sub.cell(r, 13).value),
            }

    bot_rows = {}
    if bot_header_row is not None:
        sub_headers = [ws_sub.cell(bot_header_row + 1, c).value for c in range(1, ws_sub.max_column + 1)]
        has_mdd = "最大回撤" in sub_headers
        for r in range(bot_header_row + 2, ws_sub.max_row + 1):
            c1 = ws_sub.cell(r, 1).value
            c2 = ws_sub.cell(r, 2).value
            if c1 is None or c2 is None:
                continue
            key = str(c2).strip()
            if has_mdd:
                bot_rows[key] = {
                    "ret_ytd": safe_float(ws_sub.cell(r, 3).value),
                    "bench_ytd": safe_float(ws_sub.cell(r, 4).value),
                    "excess_ytd": safe_float(ws_sub.cell(r, 5).value),
                    "max_dd_ytd": safe_float(ws_sub.cell(r, 6).value),
                    "bench_max_dd_ytd": safe_float(ws_sub.cell(r, 7).value),
                    "ir_ytd": safe_float(ws_sub.cell(r, 8).value),
                    "pnl_ytd_m": safe_float(ws_sub.cell(r, 9).value),
                    "ret_itd": safe_float(ws_sub.cell(r, 10).value),
                    "bench_itd": safe_float(ws_sub.cell(r, 11).value),
                    "excess_itd": safe_float(ws_sub.cell(r, 12).value),
                    "ir_itd": safe_float(ws_sub.cell(r, 13).value),
                    "pnl_itd_m": safe_float(ws_sub.cell(r, 14).value),
                }
            else:
                bot_rows[key] = {
                    "ret_ytd": safe_float(ws_sub.cell(r, 3).value),
                    "bench_ytd": safe_float(ws_sub.cell(r, 4).value),
                    "excess_ytd": safe_float(ws_sub.cell(r, 5).value),
                    "max_dd_ytd": None,
                    "bench_max_dd_ytd": None,
                    "ir_ytd": safe_float(ws_sub.cell(r, 6).value),
                    "pnl_ytd_m": safe_float(ws_sub.cell(r, 7).value),
                    "ret_itd": safe_float(ws_sub.cell(r, 8).value),
                    "bench_itd": safe_float(ws_sub.cell(r, 9).value),
                    "excess_itd": safe_float(ws_sub.cell(r, 10).value),
                    "ir_itd": safe_float(ws_sub.cell(r, 11).value),
                    "pnl_itd_m": safe_float(ws_sub.cell(r, 12).value),
                }

    end_dt = datetime.strptime(end_date, "%Y-%m-%d")
    days_ytd = (end_dt - datetime(end_dt.year, 1, 1)).days + 1
    managers_data = {}

    for raw_k, mmeta in cfg["managers"].items():
        if raw_k not in top_rows:
            continue
        t = top_rows[raw_k]
        b = bot_rows.get(raw_k, {})
        m = {
            "id": mmeta["id"],
            "name": mmeta["name"],
            "code": t["code"],
            "portfolio_key": portfolio_key,
            "portfolio_name": cfg["portfolio_name"],
            "color": mmeta["color"],
            "inception_date": t["inception_date"],
            "aum_mandate": t["aum_mandate"],
            "aum_ytd_start": t["aum_ytd_start"],
            "aum_end": t["aum_end"],
            "equity_pos": t["equity_pos"],
            "ret_day": t["ret_day"],
            "bench_day": t["bench_day"],
            "excess_day": t["excess_day"],
            "ret_mtd": t["ret_mtd"],
            "bench_mtd": t["bench_mtd"],
            "excess_mtd": t["excess_mtd"],
            "ret_ytd": b.get("ret_ytd"),
            "bench_ytd": b.get("bench_ytd"),
            "excess_ytd": b.get("excess_ytd"),
            "max_dd_ytd": b.get("max_dd_ytd"),
            "bench_max_dd_ytd": b.get("bench_max_dd_ytd"),
            "ir_ytd": b.get("ir_ytd"),
            "pnl_ytd_m": b.get("pnl_ytd_m"),
            "ret_itd": b.get("ret_itd"),
            "bench_itd": b.get("bench_itd"),
            "excess_itd": b.get("excess_itd"),
            "ir_itd": b.get("ir_itd"),
            "pnl_itd_m": b.get("pnl_itd_m"),
        }

        if m["aum_end"] is not None and m["ret_day"] is not None:
            m["pnl_day_m"] = round((m["aum_end"] / (1.0 + m["ret_day"])) * m["ret_day"] * 100.0, 3)
        else:
            m["pnl_day_m"] = None

        if m["excess_ytd"] is not None and m["ir_ytd"] is not None and abs(m["ir_ytd"]) > 1e-4:
            ann_ex_ytd = m["excess_ytd"] * (365.0 / max(days_ytd, 1))
            m["implied_te_ytd"] = r6(abs(ann_ex_ytd / m["ir_ytd"]))
        else:
            m["implied_te_ytd"] = None

        if m["excess_itd"] is not None and m["ir_itd"] is not None and abs(m["ir_itd"]) > 1e-4 and m["inception_date"]:
            inc_dt = datetime.strptime(m["inception_date"], "%Y-%m-%d")
            days_itd = max((end_dt - inc_dt).days + 1, 1)
            ann_ex_itd = ((1.0 + m["excess_itd"]) ** (365.0 / days_itd) - 1.0) if (1.0 + m["excess_itd"]) > 0 else m["excess_itd"] * (365.0 / days_itd)
            m["implied_te_itd"] = r6(abs(ann_ex_itd / m["ir_itd"]))
        else:
            m["implied_te_itd"] = None

        if m["ret_ytd"] is not None and m["max_dd_ytd"] is not None and abs(m["max_dd_ytd"]) > 1e-6:
            m["calmar_ytd"] = round(m["ret_ytd"] / abs(m["max_dd_ytd"]), 4)
        else:
            m["calmar_ytd"] = None

        managers_data[mmeta["id"]] = m

    if "组合" in bot_rows:
        summary["max_dd_ytd"] = bot_rows["组合"].get("max_dd_ytd")
        summary["bench_max_dd_ytd"] = bot_rows["组合"].get("bench_max_dd_ytd")

    ws_hold = wb["持仓截面"]
    holdings_by_mgr = {mmeta["id"]: [] for mmeta in cfg["managers"].values()}
    for r in range(2, ws_hold.max_row + 1):
        raw_mgr = ws_hold.cell(r, 1).value
        code = ws_hold.cell(r, 2).value
        if raw_mgr is None or code is None:
            continue
        raw_mgr_s = str(raw_mgr).strip()
        if raw_mgr_s not in cfg["managers"]:
            continue
        mid = cfg["managers"][raw_mgr_s]["id"]
        name = str(ws_hold.cell(r, 3).value or "").strip()
        sw_ind = str(ws_hold.cell(r, 4).value or "").strip() or "其他/货币"
        qty = safe_float(ws_hold.cell(r, 5).value) or 0.0
        cost = safe_float(ws_hold.cell(r, 6).value) or 0.0
        cost_px = safe_float(ws_hold.cell(r, 7).value) or 0.0
        mv = safe_float(ws_hold.cell(r, 8).value) or 0.0
        close_px = safe_float(ws_hold.cell(r, 9).value) or 0.0
        impair = safe_float(ws_hold.cell(r, 10).value) or 0.0
        fpnl = safe_float(ws_hold.cell(r, 11).value) or 0.0
        fpnl_pct = safe_float(ws_hold.cell(r, 12).value) or 0.0
        mmf_flag = is_mmf(code, name, sw_ind)
        ind = map_to_gics(code, name, sw_ind, mmf_flag)

        holdings_by_mgr[mid].append({
            "code": str(code).strip(),
            "name": name,
            "sw_ind": sw_ind,
            "ind": ind,
            "qty": qty,
            "cost": round(cost, 2),
            "cost_px": round(cost_px, 4),
            "mv": round(mv, 2),
            "price": round(close_px, 4),
            "impair": round(impair, 2),
            "fpnl": round(fpnl, 2),
            "fpnl_pct": round(fpnl_pct, 6),
            "is_mmf": mmf_flag,
        })

    for mid, items in holdings_by_mgr.items():
        aum_yuan = (managers_data[mid]["aum_end"] or 0.0) * 1e8
        items.sort(key=lambda x: x["mv"], reverse=True)
        for it in items:
            it["weight"] = round(it["mv"] / aum_yuan, 6) if aum_yuan > 0 else 0.0

    wb.close()
    return end_date, summary, managers_data, holdings_by_mgr


def compute_holding_stats(items, aum_end_yi):
    eq_items = [x for x in items if not x["is_mmf"]]
    mmf_items = [x for x in items if x["is_mmf"]]
    eq_mv = sum(x["mv"] for x in eq_items)
    eq_cost = sum(x["cost"] for x in eq_items)
    eq_fpnl = sum(x["fpnl"] for x in eq_items)
    eq_impair = sum(x["impair"] for x in eq_items)
    mmf_mv = sum(x["mv"] for x in mmf_items)
    aum_yuan = (aum_end_yi or 0.0) * 1e8

    eq_sorted = sorted(eq_items, key=lambda x: x["mv"], reverse=True)
    cr1 = (eq_sorted[0]["mv"] / aum_yuan) if (eq_sorted and aum_yuan > 0) else 0.0
    cr5 = (sum(x["mv"] for x in eq_sorted[:5]) / aum_yuan) if aum_yuan > 0 else 0.0
    cr10 = (sum(x["mv"] for x in eq_sorted[:10]) / aum_yuan) if aum_yuan > 0 else 0.0
    hhi = sum(((x["mv"] / eq_mv) ** 2) for x in eq_items) * 10000.0 if eq_mv > 0 else 0.0

    ind_map = {}
    for x in eq_items:
        ind_map[x["ind"]] = ind_map.get(x["ind"], 0.0) + x["mv"]
    top_inds = sorted(
        [{"ind": k, "mv": round(v, 2), "weight": round(v / aum_yuan, 6) if aum_yuan > 0 else 0.0}
         for k, v in ind_map.items()],
        key=lambda x: x["mv"],
        reverse=True,
    )

    return {
        "stock_count": len(eq_items),
        "mmf_count": len(mmf_items),
        "eq_mv_m": round(eq_mv / 1e6, 3),
        "eq_cost_m": round(eq_cost / 1e6, 3),
        "eq_fpnl_m": round(eq_fpnl / 1e6, 3),
        "eq_fpnl_pct": round(eq_fpnl / eq_cost, 6) if eq_cost > 0 else 0.0,
        "eq_impair_m": round(eq_impair / 1e6, 3),
        "mmf_mv_m": round(mmf_mv / 1e6, 3),
        "cr1": round(cr1, 6),
        "cr5": round(cr5, 6),
        "cr10": round(cr10, 6),
        "hhi": round(hhi, 1),
        "industries": top_inds,
    }


def compute_overlap_matrix(holdings_by_mgr):
    mids = [m for m in MANAGER_ORDER if m in holdings_by_mgr]
    vec = {}
    for mid in mids:
        eq = [x for x in holdings_by_mgr[mid] if not x["is_mmf"] and x["mv"] > 0]
        tot = sum(x["mv"] for x in eq)
        vec[mid] = {x["code"]: (x["mv"] / tot if tot > 0 else 0.0) for x in eq}

    matrix = []
    for i, m1 in enumerate(mids):
        for j, m2 in enumerate(mids):
            v1, v2 = vec[m1], vec[m2]
            common = set(v1.keys()) & set(v2.keys())
            w_overlap = sum(min(v1[c], v2[c]) for c in common)
            matrix.append({
                "i": i,
                "j": j,
                "m1": m1,
                "m2": m2,
                "overlap": round(w_overlap, 4),
                "common_count": len(common),
            })
    return {"managers": mids, "cells": matrix}


def build_consolidated_holdings(holdings_by_mgr, managers_data, total_aum_yi):
    agg = {}
    total_aum_yuan = (total_aum_yi or 0.0) * 1e8
    for mid in MANAGER_ORDER:
        if mid not in holdings_by_mgr:
            continue
        mname = managers_data[mid]["name"]
        for it in holdings_by_mgr[mid]:
            if it["is_mmf"]:
                continue
            c = it["code"]
            if c not in agg:
                agg[c] = {
                    "code": c,
                    "name": it["name"],
                    "ind": it["ind"],
                    "qty": 0.0,
                    "cost": 0.0,
                    "mv": 0.0,
                    "price": it["price"],
                    "fpnl": 0.0,
                    "holders": [],
                }
            agg[c]["qty"] += it["qty"]
            agg[c]["cost"] += it["cost"]
            agg[c]["mv"] += it["mv"]
            agg[c]["fpnl"] += it["fpnl"]
            agg[c]["holders"].append({
                "id": mid,
                "name": mname,
                "mv_m": round(it["mv"] / 1e6, 2),
                "weight": it["weight"],
            })

    rows = []
    for c, v in agg.items():
        v["holders"].sort(key=lambda x: x["mv_m"], reverse=True)
        rows.append({
            "code": c,
            "name": v["name"],
            "ind": v["ind"],
            "qty": round(v["qty"], 2),
            "cost_m": round(v["cost"] / 1e6, 3),
            "mv_m": round(v["mv"] / 1e6, 3),
            "weight": round(v["mv"] / total_aum_yuan, 6) if total_aum_yuan > 0 else 0.0,
            "price": v["price"],
            "fpnl_m": round(v["fpnl"] / 1e6, 3),
            "fpnl_pct": round(v["fpnl"] / v["cost"], 6) if v["cost"] > 0 else 0.0,
            "holder_count": len(v["holders"]),
            "holders": v["holders"],
        })
    rows.sort(key=lambda x: x["mv_m"], reverse=True)
    return rows


def load_archive_store():
    """读取 archive/YYYY-MM-DD.json 中全部历史归档"""
    os.makedirs(ARCHIVE_DIR, exist_ok=True)
    store = {}
    for fn in sorted(os.listdir(ARCHIVE_DIR)):
        m = re.match(r"^(\d{4}-\d{2}-\d{2})\.json$", fn)
        if not m:
            continue
        d = m.group(1)
        with open(os.path.join(ARCHIVE_DIR, fn), "r", encoding="utf-8") as f:
            store[d] = json.load(f)
    return store


def ingest_raw_excels(store):
    """解析 raw/ 下新上传的 Excel，按日期与组合增量合入 archive"""
    os.makedirs(RAW_DIR, exist_ok=True)
    processed_files = []
    updated_dates = set()

    for fn in sorted(os.listdir(RAW_DIR)):
        if not fn.lower().endswith(".xlsx") or fn.startswith("~$"):
            continue
        m_p2 = re.match(r"^(\d{8})\.hk2\.xlsx$", fn, re.I)
        m_p1 = re.match(r"^(\d{8})\.xlsx$", fn, re.I)
        if m_p2:
            pkey = "p2"
            d_str = f"{m_p2.group(1)[:4]}-{m_p2.group(1)[4:6]}-{m_p2.group(1)[6:8]}"
        elif m_p1:
            pkey = "p1"
            d_str = f"{m_p1.group(1)[:4]}-{m_p1.group(1)[4:6]}-{m_p1.group(1)[6:8]}"
        else:
            continue

        full = os.path.join(RAW_DIR, fn)
        _, p_sum, p_mgrs, p_holds = parse_excel_file(full, pkey)

        day_obj = store.setdefault(d_str, {"date": d_str, "portfolios": {}, "managers": {}, "holdings": {}, "files": []})
        day_obj["portfolios"][pkey] = p_sum
        day_obj["managers"].update(p_mgrs)
        day_obj["holdings"].update(p_holds)
        if fn not in day_obj.get("files", []):
            day_obj.setdefault("files", []).append(fn)
            day_obj["files"].sort()

        updated_dates.add(d_str)
        processed_files.append(full)
        print(f"  Ingested {fn} -> archive/{d_str}.json ({pkey})")

    # 将有更新的日期持久化写入 archive/YYYY-MM-DD.json
    for d_str in sorted(updated_dates):
        out_path = os.path.join(ARCHIVE_DIR, f"{d_str}.json")
        with open(out_path, "w", encoding="utf-8") as f:
            json.dump(store[d_str], f, ensure_ascii=False, separators=(",", ":"), allow_nan=False)

    return processed_files


def main():
    cleanup_raw = "--cleanup-raw" in sys.argv
    store = load_archive_store()
    print(f"Loaded {len(store)} archived dates from archive/")

    processed_raw = ingest_raw_excels(store)
    dates = sorted(store.keys())
    if not dates:
        raise SystemExit("No data found in archive/ or raw/")

    print(f"Building unified dataset for {len(dates)} dates ({dates[0]} ~ {dates[-1]})...")

    snapshots = {}
    for d in dates:
        day_obj = store[d]
        portfolios = day_obj.get("portfolios", {})
        managers = day_obj.get("managers", {})
        holdings = day_obj.get("holdings", {})

        # 每次构建重新应用最新 GICS 映射（便于未来调整行业规则时历史自动同步）
        for mid, items in holdings.items():
            for it in items:
                sw = it.get("sw_ind", it.get("ind", ""))
                mmf_flag = is_mmf(it["code"], it["name"], sw)
                it["is_mmf"] = mmf_flag
                it["ind"] = map_to_gics(it["code"], it["name"], sw, mmf_flag)

        p1 = portfolios.get("p1")
        p2 = portfolios.get("p2")
        plist = [p for p in (p1, p2) if p is not None]
        is_partial = len(plist) < 2
        missing_portfolios = [k for k in ("p1", "p2") if k not in portfolios]

        total_aum_end = sum(p["aum_end"] or 0.0 for p in plist)
        total_aum_ytd_start = sum(p["aum_ytd_start"] or 0.0 for p in plist)
        total_aum_mandate = sum(p["aum_mandate"] or 0.0 for p in plist)

        def w_avg(field, weight_field="aum_end"):
            num, den = 0.0, 0.0
            for p in plist:
                val, w = p.get(field), p.get(weight_field)
                if val is not None and w is not None and w > 0:
                    num += val * w
                    den += w
            return (num / den) if den > 0 else None

        total_pnl_day_m = sum(p["pnl_day_m"] or 0.0 for p in plist)
        total_pnl_mtd_m = sum(p["pnl_mtd_m"] or 0.0 for p in plist)
        total_pnl_ytd_m = sum(p["pnl_ytd_m"] or 0.0 for p in plist)
        total_pnl_itd_m = sum(p["pnl_itd_m"] or 0.0 for p in plist)

        prev_aum_total = sum((p["aum_end"] / (1.0 + p["ret_day"])) for p in plist if p["aum_end"] and p["ret_day"] is not None)
        comb_ret_day = (total_pnl_day_m / (prev_aum_total * 100.0)) if prev_aum_total > 0 else w_avg("ret_day")
        comb_bench_day = plist[0]["bench_day"] if plist else None
        comb_excess_day = (comb_ret_day - comb_bench_day) if (comb_ret_day is not None and comb_bench_day is not None) else None

        comb_ret_mtd = w_avg("ret_mtd")
        comb_bench_mtd = plist[0]["bench_mtd"] if plist else None
        comb_excess_mtd = (comb_ret_mtd - comb_bench_mtd) if (comb_ret_mtd is not None and comb_bench_mtd is not None) else None

        comb_ret_ytd = w_avg("ret_ytd", "aum_ytd_start")
        comb_bench_ytd = plist[0]["bench_ytd"] if plist else None
        comb_excess_ytd = (comb_ret_ytd - comb_bench_ytd) if (comb_ret_ytd is not None and comb_bench_ytd is not None) else None

        comb_ret_itd = w_avg("ret_itd", "aum_mandate")
        comb_bench_itd = w_avg("bench_itd", "aum_mandate")
        comb_excess_itd = (comb_ret_itd - comb_bench_itd) if (comb_ret_itd is not None and comb_bench_itd is not None) else None

        combined = {
            "date": d,
            "is_partial": is_partial,
            "missing_portfolios": missing_portfolios,
            "aum_end": round(total_aum_end, 4),
            "aum_ytd_start": round(total_aum_ytd_start, 4),
            "aum_mandate": round(total_aum_mandate, 4),
            "equity_pos": r6(w_avg("equity_pos")),
            "ret_day": r6(comb_ret_day),
            "bench_day": r6(comb_bench_day),
            "excess_day": r6(comb_excess_day),
            "ret_mtd": r6(comb_ret_mtd),
            "bench_mtd": r6(comb_bench_mtd),
            "excess_mtd": r6(comb_excess_mtd),
            "ret_ytd": r6(comb_ret_ytd),
            "bench_ytd": r6(comb_bench_ytd),
            "excess_ytd": r6(comb_excess_ytd),
            "ret_itd": r6(comb_ret_itd),
            "bench_itd": r6(comb_bench_itd),
            "excess_itd": r6(comb_excess_itd),
            "pnl_day_m": round(total_pnl_day_m, 3),
            "pnl_mtd_m": round(total_pnl_mtd_m, 3),
            "pnl_ytd_m": round(total_pnl_ytd_m, 3),
            "pnl_itd_m": round(total_pnl_itd_m, 3),
            "te_ytd": r6(w_avg("te_ytd")),
            "ir_ytd": r6(w_avg("ir_ytd")),
            "te_itd": r6(w_avg("te_itd")),
            "ir_itd": r6(w_avg("ir_itd")),
            "manager_count": len(managers),
            "files": day_obj.get("files", []),
        }

        holding_stats = {mid: compute_holding_stats(items, managers[mid]["aum_end"]) for mid, items in holdings.items()}
        consolidated_holdings = build_consolidated_holdings(holdings, managers, total_aum_end)
        ind_agg = {}
        for h in consolidated_holdings:
            ind_agg[h["ind"]] = ind_agg.get(h["ind"], 0.0) + h["mv_m"]
        consolidated_industries = sorted(
            [{"ind": k, "mv_m": round(v, 2), "weight": round(v / (total_aum_end * 100.0), 6) if total_aum_end > 0 else 0.0}
             for k, v in ind_agg.items()],
            key=lambda x: x["mv_m"],
            reverse=True,
        )

        snapshots[d] = {
            "date": d,
            "combined": combined,
            "portfolios": portfolios,
            "managers": managers,
            "holding_stats": holding_stats,
            "holdings": holdings,
            "consolidated_holdings": consolidated_holdings,
            "consolidated_industries": consolidated_industries,
            "overlap": compute_overlap_matrix(holdings),
            "trades": {},
            "trade_summary": None,
        }

    # 跨日交易推断与连续交易日单日盈亏校准
    last_seen_date = {}
    all_trades_flat = []

    for d_curr in dates:
        s_curr = snapshots[d_curr]
        dt_curr = datetime.strptime(d_curr, "%Y-%m-%d")

        day_price_map = {}
        for mid, items in s_curr["holdings"].items():
            for it in items:
                if it["price"] > 0:
                    day_price_map[it["code"]] = it["price"]

        trades_by_mgr = {}
        stock_actions = {}
        tot_buy_m, tot_sell_m, tot_stock_trades, tot_mmf_trades = 0.0, 0.0, 0, 0
        prev_dates_used = set()

        for mid in MANAGER_ORDER:
            if mid not in s_curr["holdings"]:
                continue
            d_prev = last_seen_date.get(mid)
            last_seen_date[mid] = d_curr
            if not d_prev:
                continue

            dt_prev = datetime.strptime(d_prev, "%Y-%m-%d")
            is_gap = (dt_curr - dt_prev).days > 4
            s_prev = snapshots[d_prev]

            if not is_gap and mid in s_prev["managers"] and mid in s_curr["managers"]:
                p_prev = s_prev["managers"][mid].get("pnl_ytd_m")
                p_curr = s_curr["managers"][mid].get("pnl_ytd_m")
                if p_prev is not None and p_curr is not None:
                    s_curr["managers"][mid]["pnl_day_m"] = round(p_curr - p_prev, 3)

            mname = s_curr["managers"][mid]["name"]
            pname = s_curr["managers"][mid]["portfolio_name"]
            aum_yuan = (s_curr["managers"][mid]["aum_end"] or 0.0) * 1e8

            prev_map = {x["code"]: x for x in s_prev["holdings"][mid]}
            curr_map = {x["code"]: x for x in s_curr["holdings"][mid]}

            mgr_trades = []
            for code in sorted(set(prev_map.keys()) | set(curr_map.keys())):
                p_it, c_it = prev_map.get(code), curr_map.get(code)
                q1 = p_it["qty"] if p_it else 0.0
                q2 = c_it["qty"] if c_it else 0.0
                dq = q2 - q1
                if abs(dq) < 1e-4:
                    continue

                ref = c_it or p_it
                mmf_flag = ref["is_mmf"]
                est_px = (c_it["price"] if (c_it and c_it["price"] > 0)
                          else day_price_map.get(code, p_it["price"] if p_it else 0.0))
                est_amt = dq * est_px
                if mmf_flag and abs(est_amt) < 100.0:
                    continue

                if q1 == 0 and q2 > 0:
                    action, side = "新建仓", "buy"
                elif q2 == 0 and q1 > 0:
                    action, side = "清仓", "sell"
                elif dq > 0:
                    action, side = "加仓", "buy"
                else:
                    action, side = "减仓", "sell"

                dcost = (c_it["cost"] if c_it else 0.0) - (p_it["cost"] if p_it else 0.0)
                implied_px = (dcost / dq) if (side == "buy" and dq > 0 and dcost > 0) else est_px
                if est_px > 0 and abs(implied_px - est_px) / est_px > 0.30:
                    implied_px = est_px

                est_amt_m = round(est_amt / 1e6, 3)
                tr = {
                    "date": d_curr,
                    "prev_date": d_prev,
                    "is_multi_day_gap": is_gap,
                    "manager_id": mid,
                    "manager_name": mname,
                    "portfolio_name": pname,
                    "code": code,
                    "name": ref["name"],
                    "ind": ref["ind"],
                    "is_mmf": mmf_flag,
                    "action": action,
                    "side": side,
                    "qty_prev": round(q1, 2),
                    "qty_curr": round(q2, 2),
                    "qty_diff": round(dq, 2),
                    "est_price": round(implied_px, 4),
                    "close_price": round(est_px, 4),
                    "est_amt_m": est_amt_m,
                    "abs_amt_m": round(abs(est_amt_m), 3),
                    "cost_diff_m": round(dcost / 1e6, 3),
                    "weight_chg": round(est_amt / aum_yuan, 6) if aum_yuan > 0 else 0.0,
                }
                mgr_trades.append(tr)
                all_trades_flat.append(tr)

                if mmf_flag:
                    tot_mmf_trades += 1
                else:
                    tot_stock_trades += 1
                    if side == "buy":
                        tot_buy_m += abs(est_amt_m)
                    else:
                        tot_sell_m += abs(est_amt_m)
                    if not is_gap:
                        stock_actions.setdefault(code, []).append({
                            "code": code, "name": ref["name"], "ind": ref["ind"],
                            "manager_id": mid, "manager_name": mname,
                            "side": side, "action": action, "amt_m": est_amt_m,
                        })

            mgr_trades.sort(key=lambda x: x["abs_amt_m"], reverse=True)
            trades_by_mgr[mid] = mgr_trades
            prev_dates_used.add(d_prev)

        if trades_by_mgr:
            crossings, consensus = [], []
            for code, acts in stock_actions.items():
                if len(acts) < 2:
                    continue
                buys = [a for a in acts if a["side"] == "buy"]
                sells = [a for a in acts if a["side"] == "sell"]
                if buys and sells:
                    crossings.append({"code": code, "name": acts[0]["name"], "ind": acts[0]["ind"], "buys": buys, "sells": sells})
                else:
                    consensus.append({"code": code, "name": acts[0]["name"], "ind": acts[0]["ind"], "side": "buy" if buys else "sell", "actions": acts})

            total_aum_m = (s_curr["combined"]["aum_end"] or 0.0) * 100.0
            s_curr["trades"] = trades_by_mgr
            s_curr["trade_summary"] = {
                "prev_date": sorted(prev_dates_used)[-1] if prev_dates_used else None,
                "stock_trade_count": tot_stock_trades,
                "mmf_trade_count": tot_mmf_trades,
                "buy_m": round(tot_buy_m, 3),
                "sell_m": round(tot_sell_m, 3),
                "net_buy_m": round(tot_buy_m - tot_sell_m, 3),
                "turnover_pct": round((tot_buy_m + tot_sell_m) / total_aum_m, 6) if total_aum_m > 0 else 0.0,
                "crossings": crossings,
                "consensus": consensus,
            }

    all_trades_flat.sort(key=lambda x: (x["date"], x["abs_amt_m"]), reverse=True)

    series_combined = {
        "dates": dates,
        "is_partial": [snapshots[d]["combined"]["is_partial"] for d in dates],
        "aum_end": [None if snapshots[d]["combined"]["is_partial"] else snapshots[d]["combined"]["aum_end"] for d in dates],
        "equity_pos": [None if snapshots[d]["combined"]["is_partial"] else snapshots[d]["combined"]["equity_pos"] for d in dates],
        "ret_day": [None if snapshots[d]["combined"]["is_partial"] else snapshots[d]["combined"]["ret_day"] for d in dates],
        "bench_day": [snapshots[d]["combined"]["bench_day"] for d in dates],
        "excess_day": [None if snapshots[d]["combined"]["is_partial"] else snapshots[d]["combined"]["excess_day"] for d in dates],
        "pnl_day_m": [None if snapshots[d]["combined"]["is_partial"] else snapshots[d]["combined"]["pnl_day_m"] for d in dates],
        "ret_ytd": [None if snapshots[d]["combined"]["is_partial"] else snapshots[d]["combined"]["ret_ytd"] for d in dates],
        "excess_ytd": [None if snapshots[d]["combined"]["is_partial"] else snapshots[d]["combined"]["excess_ytd"] for d in dates],
        "ret_ytd": [None if snapshots[d]["combined"]["is_partial"] else snapshots[d]["combined"]["ret_ytd"] for d in dates],
    }

    series_managers = {}
    historical_risk = {}
    RF_ANNUAL = 0.02

    def calc_hist_risk(valid_rets, valid_exs):
        n = len(valid_rets)
        win_days = sum(1 for x in valid_exs if x > 0)
        obj = {
            "obs_days": n,
            "win_days": win_days,
            "win_rate": round(win_days / len(valid_exs), 4) if valid_exs else None,
            "ann_vol": None,
            "sharpe": None,
            "realized_te": None,
            "realized_ir": None,
        }
        if n >= 5:
            mean_r = sum(valid_rets) / n
            vol_ann = math.sqrt(sum((x - mean_r) ** 2 for x in valid_rets) / (n - 1)) * math.sqrt(252.0)
            obj["ann_vol"] = round(vol_ann, 6)
            obj["sharpe"] = round((mean_r * 252.0 - RF_ANNUAL) / vol_ann, 4) if vol_ann > 1e-8 else None
            ne = len(valid_exs)
            if ne >= 5:
                mean_e = sum(valid_exs) / ne
                te_ann = math.sqrt(sum((x - mean_e) ** 2 for x in valid_exs) / (ne - 1)) * math.sqrt(252.0)
                obj["realized_te"] = round(te_ann, 6)
                obj["realized_ir"] = round((mean_e * 252.0) / te_ann, 4) if te_ann > 1e-8 else None
        return obj

    for mid in MANAGER_ORDER:
        m_dates = [d for d in dates if mid in snapshots[d]["managers"]]
        rets = [snapshots[d]["managers"][mid]["ret_day"] for d in m_dates]
        exs = [snapshots[d]["managers"][mid]["excess_day"] for d in m_dates]
        series_managers[mid] = {
            "dates": m_dates,
            "ret_day": rets,
            "excess_day": exs,
            "aum_end": [snapshots[d]["managers"][mid]["aum_end"] for d in m_dates],
            "equity_pos": [snapshots[d]["managers"][mid]["equity_pos"] for d in m_dates],
            "pnl_day_m": [snapshots[d]["managers"][mid]["pnl_day_m"] for d in m_dates],
            "excess_ytd": [snapshots[d]["managers"][mid]["excess_ytd"] for d in m_dates],
            "ret_ytd": [snapshots[d]["managers"][mid]["ret_ytd"] for d in m_dates],
        }
        historical_risk[mid] = calc_hist_risk([x for x in rets if x is not None], [x for x in exs if x is not None])

    historical_risk["combined"] = calc_hist_risk(
        [r for r in series_combined["ret_day"] if r is not None],
        [e for e in series_combined["excess_day"] if e is not None],
    )

    hk_tz = timezone(timedelta(hours=8))
    now_str = datetime.now(hk_tz).strftime("%Y-%m-%d %H:%M:%S HKT")

    managers_meta = []
    for pkey in ("p1", "p2"):
        p_cfg = MANAGER_CONFIG[pkey]
        for raw_k, mmeta in p_cfg["managers"].items():
            managers_meta.append({
                "id": mmeta["id"], "name": mmeta["name"], "code": mmeta["code"],
                "portfolio_key": pkey, "portfolio_name": p_cfg["portfolio_name"],
                "raw_key": raw_k, "color": mmeta["color"],
            })

    full_dates = [d for d in dates if not snapshots[d]["combined"]["is_partial"]]
    payload = {
        "meta": {
            "generated_at": now_str,
            "latest_date": dates[-1],
            "latest_full_date": full_dates[-1] if full_dates else dates[-1],
            "dates": dates,
            "full_dates": full_dates,
            "date_count": len(dates),
            "full_date_count": len(full_dates),
            "manager_count": len(managers_meta),
            "total_trades_count": len(all_trades_flat),
            "rf_annual": RF_ANNUAL,
            "storage_mode": "incremental_archive",
        },
        "managers_meta": managers_meta,
        "series": {"combined": series_combined, "managers": series_managers},
        "historical_risk": historical_risk,
        "all_trades": all_trades_flat,
        "snapshots": snapshots,
    }

    # 注入自 2026-07-20 切换相对基准以来的精确相对收益（优先采用 Bloomberg 官方 HKCCMCN1 Index CNY 95% 日收益复利口径）
    anc_path = os.path.join(os.path.dirname(OUT_JSON), "data", "anchor_20260720.json")
    bbg_path = os.path.join(os.path.dirname(OUT_JSON), "data", "bm_bbg_hkccmcn1.json")
    bbg_cum95 = {}
    bbg_keys = []
    if os.path.exists(bbg_path):
        _bbg_obj = json.load(open(bbg_path, encoding="utf-8")) or {}
        # 自动将新归档日报中的官方基准日收益（95% HKCCMCN1 CNY）递推写入 bm_bbg_hkccmcn1.json
        _px_map = _bbg_obj.get("px_by_date") or {}
        _r100_map = _bbg_obj.get("daily_ret_100") or {}
        _r95_map = _bbg_obj.get("daily_ret_95") or {}
        _c100_map = _bbg_obj.get("cum_100") or {}
        _c95_map = _bbg_obj.get("cum_95_comp") or {}
        _base_px = float(_bbg_obj.get("base_px") or 1071.551)
        _bbg_changed = False
        for _dt in sorted(snapshots.keys()):
            if _dt <= "2026-07-20" or _dt in _c95_map:
                continue
            _sn = snapshots[_dt]
            _b95_day = (_sn.get("portfolios", {}).get("p1") or {}).get("bench_day")
            if _b95_day is None:
                _b95_day = (_sn.get("combined") or {}).get("bench_day")
            if _b95_day is None:
                continue
            _prev_ks = [k for k in sorted(_c95_map.keys()) if k < _dt]
            if not _prev_ks:
                continue
            _pk = _prev_ks[-1]
            _b95_day = float(_b95_day)
            _b100_day = _b95_day / 0.95
            _new_px = round(float(_px_map[_pk]) * (1.0 + _b100_day), 6)
            _new_c95 = round((1.0 + float(_c95_map[_pk])) * (1.0 + _b95_day) - 1.0, 8)
            _new_c100 = round(_new_px / _base_px - 1.0, 8)
            _px_map[_dt] = _new_px
            _r100_map[_dt] = round(_b100_day, 8)
            _r95_map[_dt] = round(_b95_day, 8)
            _c100_map[_dt] = _new_c100
            _c95_map[_dt] = _new_c95
            _bbg_obj["last_date"] = _dt
            _bbg_obj["last_px"] = _new_px
            _bbg_changed = True
            print(f"[build_data] Extended bm_bbg_hkccmcn1.json -> {_dt}: r95={_b95_day*100:+.4f}%, cum95={_new_c95*100:+.4f}%")
        if _bbg_changed:
            _bbg_obj["px_by_date"] = dict(sorted(_px_map.items()))
            _bbg_obj["daily_ret_100"] = dict(sorted(_r100_map.items()))
            _bbg_obj["daily_ret_95"] = dict(sorted(_r95_map.items()))
            _bbg_obj["cum_100"] = dict(sorted(_c100_map.items()))
            _bbg_obj["cum_95_comp"] = dict(sorted(_c95_map.items()))
            with open(bbg_path, "w", encoding="utf-8") as _bf:
                json.dump(_bbg_obj, _bf, ensure_ascii=False, indent=2, allow_nan=False)
        bbg_cum95 = _bbg_obj.get("cum_95_comp") or {}
        bbg_keys = sorted(bbg_cum95.keys())
    def _bbg_b95(dt_s):
        if not bbg_keys or dt_s < "2026-07-20":
            return None
        if dt_s in bbg_cum95:
            return round(float(bbg_cum95[dt_s]), 6)
        ks = [k for k in bbg_keys if k <= dt_s]
        if ks:
            return round(float(bbg_cum95[ks[-1]]), 6)
        return None
    if os.path.exists(anc_path):
        anc = json.load(open(anc_path, encoding="utf-8"))
        ap = anc.get("portfolios") or {}
        am = anc.get("managers") or {}
        def _seg(re_v, r0_v):
            if re_v is None or r0_v is None: return None
            return round((1.0 + re_v) / (1.0 + r0_v) - 1.0, 6)
        for dt, sn in snapshots.items():
            b95_ov = _bbg_b95(dt)
            p1s = sn["portfolios"].get("p1")
            p2s = sn["portfolios"].get("p2")
            p1_r = _seg(p1s["ret_itd"], ap["p1"]["ret_itd"]) if (p1s and "p1" in ap) else None
            p1_b = b95_ov if b95_ov is not None else (_seg(p1s["bench_itd"], ap["p1"]["bench_itd"]) if (p1s and "p1" in ap) else None)
            if p1s and p1_r is not None and p1_b is not None:
                p1s["ret_0720"] = p1_r
                p1s["bench_0720"] = p1_b
                p1s["excess_0720"] = round(p1_r - p1_b, 6)
                p1s["pnl_0720_m"] = round(p1s["pnl_itd_m"] - ap["p1"]["pnl_itd_m"], 4) if p1s.get("pnl_itd_m") is not None else None
            p2_r = _seg(p2s["ret_itd"], ap["p2"]["ret_itd"]) if (p2s and "p2" in ap) else None
            p2_b = b95_ov if b95_ov is not None else (_seg(p2s["bench_itd"], ap["p2"]["bench_itd"]) if (p2s and "p2" in ap) else None)
            if p2s and p2_r is not None and p2_b is not None:
                p2s["ret_0720"] = p2_r
                p2s["bench_0720"] = p2_b
                p2s["excess_0720"] = round(p2_r - p2_b, 6)
                p2s["pnl_0720_m"] = round(p2s["pnl_itd_m"] - ap["p2"]["pnl_itd_m"], 4) if p2s.get("pnl_itd_m") is not None else None

            cb = sn["combined"]
            if p1_r is not None and p2_r is not None:
                a1, a2 = ap["p1"]["aum"], ap["p2"]["aum"]
                cr = round((a1 * p1_r + a2 * p2_r) / (a1 + a2), 6)
                c_bm = b95_ov if b95_ov is not None else p1_b
                cb["ret_0720"] = cr
                cb["bench_0720"] = c_bm
                cb["excess_0720"] = round(cr - c_bm, 6)
                cb["pnl_0720_m"] = round((p1s.get("pnl_0720_m") or 0) + (p2s.get("pnl_0720_m") or 0), 4)
            elif p1_r is not None:
                cb["ret_0720"], cb["bench_0720"], cb["excess_0720"] = p1_r, p1_b, round(p1_r - p1_b, 6)
            elif p2_r is not None:
                cb["ret_0720"], cb["bench_0720"], cb["excess_0720"] = p2_r, p2_b, round(p2_r - p2_b, 6)

            for mid, mo in sn["managers"].items():
                if mid in am:
                    mr = _seg(mo.get("ret_itd"), am[mid].get("ret_itd"))
                    mb = b95_ov if b95_ov is not None else _seg(mo.get("bench_itd"), am[mid].get("bench_itd"))
                    if mr is not None and mb is not None:
                        mo["ret_0720"] = mr
                        mo["bench_0720"] = mb
                        mo["excess_0720"] = round(mr - mb, 6)
                        mo["pnl_0720_m"] = round(mo["pnl_itd_m"] - am[mid]["pnl_itd_m"], 4) if mo.get("pnl_itd_m") is not None else None

    # 计算已归档日频净值实测最大回撤 max_dd_arc（供未提供官方 YTD 最大回撤列的 2号组合与合并总项目展示）
    def _calc_mdd_from_rets(ret_list):
        nav, peak, mdd = 1.0, 1.0, 0.0
        has_obs = False
        for rv in ret_list:
            if rv is None:
                continue
            has_obs = True
            nav *= (1.0 + rv)
            if nav > peak:
                peak = nav
            dd = nav / peak - 1.0
            if dd < mdd:
                mdd = dd
        return round(mdd, 6) if has_obs else None

    for i_dt, dt in enumerate(dates):
        sn = snapshots[dt]
        # combined
        c_rets = [snapshots[d_prev]["combined"].get("ret_day") for d_prev in dates[:i_dt + 1]]
        sn["combined"]["max_dd_arc"] = _calc_mdd_from_rets(c_rets)
        # p1 & p2
        for pk in ("p1", "p2"):
            ps = sn["portfolios"].get(pk)
            if ps is not None:
                p_rets = [
                    (snapshots[d_prev]["portfolios"].get(pk) or {}).get("ret_day")
                    for d_prev in dates[:i_dt + 1]
                ]
                ps["max_dd_arc"] = _calc_mdd_from_rets(p_rets)
        # 9 managers
        for mid, mo in sn["managers"].items():
            m_rets = [
                (snapshots[d_prev]["managers"].get(mid) or {}).get("ret_day")
                for d_prev in dates[:i_dt + 1]
            ]
            mo["max_dd_arc"] = _calc_mdd_from_rets(m_rets)

    # 整合 HKCCMCN1 Index 每日权重漂移与相对收益/归因分析
    try:
        build_dir = os.path.dirname(os.path.abspath(__file__))
        if build_dir not in sys.path:
            sys.path.insert(0, build_dir)
        from build_benchmark import build_benchmark_data
        from build_relative import compute_relative_analytics
        bench_data = build_benchmark_data(write_files=True)
        try:
            from update_benchmark_daily import update_benchmark_daily
            update_benchmark_daily()
            bm_json_path = os.path.join(os.path.dirname(OUT_JSON), "data", "hkccmcn1_daily_weights.json")
            if os.path.exists(bm_json_path):
                bench_data = json.load(open(bm_json_path, encoding="utf-8"))
        except Exception as e_upd:
            print(f"Warning: daily benchmark drift extension skipped: {e_upd}")
        if bench_data:
            compute_relative_analytics(payload, bench_data)
            print(f"Integrated benchmark HKCCMCN1 ({bench_data['meta']['member_count']} members, {len(bench_data['meta']['dates'])} days)")
    except Exception as e:
        print(f"Warning: failed to integrate benchmark analytics: {e}")

    if "--write-legacy-bundle" in sys.argv:
        with open(OUT_JSON, "w", encoding="utf-8") as f:
            json.dump(payload, f, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
        with open(OUT_JS, "w", encoding="utf-8") as f:
            f.write("window.MOM_DATA = ")
            json.dump(payload, f, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
            f.write(";\n")
        print(f"Built legacy {OUT_JSON} ({os.path.getsize(OUT_JSON)/1024:.1f} KB)")

    # 生成轻量级首屏包 data_latest.json + 按日期懒加载分片 data/snaps/YYYY-MM-DD.json + data/ver.json
    import hashlib
    snaps_dir = os.path.join(os.path.dirname(OUT_JSON), "data", "snaps")
    os.makedirs(snaps_dir, exist_ok=True)
    bm_compact_all = (payload.get("benchmark") or {}).get("daily_weights_compact") or {}
    bm_latest_dt = sorted(bm_compact_all.keys())[-1] if bm_compact_all else None

    for dt in dates:
        snap_pack = {
            "date": dt,
            "snapshot": snapshots[dt],
            "bm_compact": bm_compact_all.get(dt),
        }
        with open(os.path.join(snaps_dir, f"{dt}.json"), "w", encoding="utf-8") as sf:
            json.dump(snap_pack, sf, ensure_ascii=False, separators=(",", ":"), allow_nan=False)

    latest_dt = payload["meta"]["latest_date"]
    light_snaps = {}
    for dt in dates:
        if dt == latest_dt:
            light_snaps[dt] = snapshots[dt]
        else:
            light_snaps[dt] = {
                "date": dt,
                "_stub": True,
                "combined": {"is_partial": snapshots[dt]["combined"]["is_partial"]},
            }

    light_bm = dict(payload.get("benchmark") or {})
    if bm_latest_dt:
        keep_bm = {}
        if latest_dt in bm_compact_all:
            keep_bm[latest_dt] = bm_compact_all[latest_dt]
        keep_bm[bm_latest_dt] = bm_compact_all[bm_latest_dt]
        light_bm["daily_weights_compact"] = keep_bm

    light_payload = dict(payload)
    light_payload["snapshots"] = light_snaps
    if light_bm:
        light_payload["benchmark"] = light_bm

    out_latest = os.path.join(os.path.dirname(OUT_JSON), "data_latest.json")
    raw_latest = json.dumps(light_payload, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode("utf-8")
    with open(out_latest, "wb") as lf:
        lf.write(raw_latest)

    ver_hash = hashlib.md5(raw_latest).hexdigest()[:8]
    ver_obj = {
        "v": f"{latest_dt}-{len(dates)}-{ver_hash}",
        "latest_date": latest_dt,
        "date_count": len(dates),
        "generated_at": now_str,
    }
    with open(os.path.join(os.path.dirname(OUT_JSON), "data", "ver.json"), "w", encoding="utf-8") as vf:
        json.dump(ver_obj, vf, ensure_ascii=False, separators=(",", ":"), allow_nan=False)

    print(f"Built {out_latest} ({len(raw_latest)/1024:.1f} KB) + {len(dates)} date snaps + data/ver.json (v={ver_obj['v']})")

    # 归档和主数据均成功落盘后，清理 raw/ 下已处理的 .xlsx（保留 .gitkeep）
    if cleanup_raw and processed_raw:
        gitkeep = os.path.join(RAW_DIR, ".gitkeep")
        if not os.path.exists(gitkeep):
            with open(gitkeep, "w", encoding="utf-8") as f:
                f.write("")
        for fp in processed_raw:
            try:
                os.remove(fp)
                print(f"  Cleaned raw excel: {os.path.basename(fp)}")
            except OSError as e:
                print(f"  Warning: failed to remove {fp}: {e}")


if __name__ == "__main__":
    main()
