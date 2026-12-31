import os
import json
#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
相对收益、Active Share、GICS 行业主动偏离与 Brinson-Fachler 归因计算模块
(mom/build/build_relative.py)

依赖 mom/build/build_benchmark.py 输出的 HKCCMCN1 Index 日频漂移权重。
"""

import math

ALL_GICS = [
    "信息技术", "可选消费", "通信服务", "医疗保健", "金融",
    "工业", "日常消费", "材料", "原材料", "能源", "公用事业", "房地产",
]


def r6(v):
    if v is None or (isinstance(v, float) and (math.isnan(v) or math.isinf(v))):
        return None
    return round(v, 6)


def r4(v):
    if v is None or (isinstance(v, float) and (math.isnan(v) or math.isinf(v))):
        return None
    return round(v, 4)


def _calc_relative_risk_stats(port_rets, bm_rets, ex_rets):
    """计算相对风险指标: Beta, Up/Down Capture, Realized TE/IR, Max Rel DD, Win Rate."""
    pairs = [(p, b) for p, b in zip(port_rets, bm_rets) if p is not None and b is not None]
    n = len(pairs)
    out = {
        "obs_days": n,
        "beta": None,
        "upside_capture": None,
        "downside_capture": None,
        "win_rate_bbg": None,
        "win_days_bbg": 0,
        "realized_te_bbg": None,
        "realized_ir_bbg": None,
        "cum_port": None,
        "cum_bm_bbg": None,
        "cum_rel_geo": None,
        "cum_ex_sum": None,
        "max_rel_dd": None,
    }
    if n == 0:
        return out

    ps = [x[0] for x in pairs]
    bs = [0.95 * x[1] for x in pairs]  # 政策基准 95% × HKCCMCN1（与 0720 以来相对基准严格对齐）
    exs = [p - b95 for p, b95 in zip(ps, bs)]

    cum_p = 1.0
    cum_b100 = 1.0
    cum_b = 1.0
    rel_nav = 1.0
    peak_rel = 1.0
    max_rel_dd = 0.0
    for p, b100 in pairs:
        b95 = 0.95 * b100
        cum_p *= (1.0 + p)
        cum_b100 *= (1.0 + b100)
        cum_b *= (1.0 + b95)
        rel_nav = cum_p / cum_b if cum_b > 1e-12 else 1.0
        if rel_nav > peak_rel:
            peak_rel = rel_nav
        dd = rel_nav / peak_rel - 1.0
        if dd < max_rel_dd:
            max_rel_dd = dd

    win_days = sum(1 for e in exs if e > 0)
    out["cum_port"] = r6(cum_p - 1.0)
    out["cum_bm_bbg"] = r6(cum_b100 - 1.0)
    out["cum_bm_policy95"] = r6(cum_b - 1.0)
    out["cum_rel_geo"] = r6((cum_p / cum_b) - 1.0 if cum_b > 1e-12 else 0.0)
    out["cum_ex_sum"] = r6(sum(exs))
    out["max_rel_dd"] = r6(max_rel_dd)
    out["win_days_bbg"] = win_days
    out["win_rate_bbg"] = r4(win_days / n)

    if n >= 5:
        mean_b = sum(bs) / n
        mean_p = sum(ps) / n
        var_b = sum((b - mean_b) ** 2 for b in bs) / (n - 1)
        cov_pb = sum((p - mean_p) * (b95 - mean_b) for p, b95 in zip(ps, bs)) / (n - 1)
        if var_b > 1e-12:
            out["beta"] = r4(cov_pb / var_b)

        mean_e = sum(exs) / n
        te_ann = math.sqrt(sum((e - mean_e) ** 2 for e in exs) / (n - 1)) * math.sqrt(252.0)
        out["realized_te_bbg"] = r6(te_ann)
        out["realized_ir_bbg"] = r4((mean_e * 252.0) / te_ann) if te_ann > 1e-8 else None

    up_pairs = [(p, b95) for p, b95 in zip(ps, bs) if b95 > 0]
    dn_pairs = [(p, b95) for p, b95 in zip(ps, bs) if b95 < 0]
    if up_pairs:
        sum_b = sum(b for _, b in up_pairs)
        sum_p = sum(p for p, _ in up_pairs)
        if abs(sum_b) > 1e-10:
            out["upside_capture"] = r4(sum_p / sum_b)
    if dn_pairs:
        sum_b = sum(b for _, b in dn_pairs)
        sum_p = sum(p for p, _ in dn_pairs)
        if abs(sum_b) > 1e-10:
            out["downside_capture"] = r4(sum_p / sum_b)

    return out


def _build_cum_series(dates, port_rets, bm_bbg_rets, excel_ex_rets):
    """构建累计净值、相对收益与相对回撤序列。"""
    cum_port = []
    cum_bm_bbg = []
    cum_bm_policy95 = []
    cum_rel_geo = []
    cum_ex_sum = []
    cum_ex_excel = []
    rel_dd = []
    excel_bm_gap = []

    cp = 1.0
    cb = 1.0
    cb95 = 1.0
    peak_rel = 1.0
    esum = 0.0
    e_excel_sum = 0.0

    for i, dt in enumerate(dates):
        p = port_rets[i]
        b = bm_bbg_rets[i]
        ex_xl = excel_ex_rets[i] if excel_ex_rets else None
        if p is not None and b is not None:
            b95 = 0.95 * b
            cp *= (1.0 + p)
            cb *= (1.0 + b)
            cb95 *= (1.0 + b95)
            rel_nav = cp / cb95 if cb95 > 1e-12 else 1.0
            if rel_nav > peak_rel:
                peak_rel = rel_nav
            esum += (p - b95)
            cum_port.append(r6(cp - 1.0))
            cum_bm_bbg.append(r6(cb - 1.0))
            cum_bm_policy95.append(r6(cb95 - 1.0))
            cum_rel_geo.append(r6(rel_nav - 1.0))
            cum_ex_sum.append(r6(esum))
            rel_dd.append(r6(rel_nav / peak_rel - 1.0))
            if ex_xl is not None:
                e_excel_sum += ex_xl
                cum_ex_excel.append(r6(e_excel_sum))
                implied_xl_bm = p - ex_xl
                excel_bm_gap.append(r6(implied_xl_bm - b95))
            else:
                cum_ex_excel.append(None)
                excel_bm_gap.append(None)
        else:
            cum_port.append(None)
            cum_bm_bbg.append(None)
            cum_bm_policy95.append(None)
            cum_rel_geo.append(None)
            cum_ex_sum.append(None)
            cum_ex_excel.append(None)
            rel_dd.append(None)
            excel_bm_gap.append(None)

    return {
        "dates": dates,
        "bm_day_bbg": [r6(b) for b in bm_bbg_rets],
        "bm_day_policy95": [r6(0.95 * b) if b is not None else None for b in bm_bbg_rets],
        "cum_port": cum_port,
        "cum_bm_bbg": cum_bm_bbg,
        "cum_bm_policy95": cum_bm_policy95,
        "cum_rel_geo": cum_rel_geo,
        "cum_ex_sum": cum_ex_sum,
        "cum_ex_excel": cum_ex_excel,
        "rel_dd": rel_dd,
        "excel_bm_gap": excel_bm_gap,
    }


def _compute_portfolio_relative(
    port_holdings,
    bm_w_eod,
    bm_w_beg,
    bm_ret_day,
    bm_meta,
    sec_bm_map,
    is_consolidated=False,
    total_aum_m=0.0,
):
    """
    计算单一截面下某组合(合并或单管理人)相对 HKCCMCN1 Index 的:
      - Active Share (AUM 口径 & 股票归一化口径)
      - 行业主动偏离 & Brinson-Fachler 单日归因 (股票底仓口径)
      - Top 15 超配 / Top 15 低配个股
    """
    # 整理组合股票权重 (total AUM basis)
    p_map = {}  # code -> {w_aum, name, ind, holder_count, mv_m}
    eq_w_sum = 0.0
    for h in port_holdings:
        if h.get("is_mmf"):
            continue
        c = str(h.get("code") or "").strip().upper()
        if not c:
            continue
        w = float(h.get("weight") or 0.0)
        if w <= 0:
            continue
        eq_w_sum += w
        mv_m = h.get("mv_m")
        if mv_m is None:
            mv_m = (h.get("mv") or 0.0) / 1e6
        p_map[c] = {
            "w_aum": w,
            "name": h.get("name") or c,
            "ind": h.get("ind") or "其他",
            "holder_count": h.get("holder_count", 1 if not is_consolidated else 0),
            "mv_m": mv_m,
        }

    # Active Share (AUM basis: include cash diff implicitly as non-bm)
    all_codes = set(p_map.keys()) | set(bm_w_eod.keys())
    diff_aum = sum(abs(p_map.get(c, {}).get("w_aum", 0.0) - bm_w_eod.get(c, 0.0)) for c in all_codes)
    cash_w = max(0.0, 1.0 - eq_w_sum)
    active_share_aum = 0.5 * (diff_aum + cash_w)

    # Active Share (Equity normalized to 100%)
    diff_eq = 0.0
    if eq_w_sum > 1e-8:
        for c in all_codes:
            wp_eq = p_map.get(c, {}).get("w_aum", 0.0) / eq_w_sum
            wb = bm_w_eod.get(c, 0.0)
            diff_eq += abs(wp_eq - wb)
    active_share_eq = 0.5 * diff_eq if eq_w_sum > 1e-8 else None

    # Overlap & off-benchmark
    bm_overlap_count = sum(1 for c in p_map if c in bm_w_eod)
    off_bm_codes = [c for c in p_map if c not in bm_w_eod]
    off_bm_weight = sum(p_map[c]["w_aum"] for c in off_bm_codes)

    # Stock-level active weights (AUM basis)
    active_rows = []
    for c in all_codes:
        pm = p_map.get(c)
        wp = pm["w_aum"] if pm else 0.0
        wb = bm_w_eod.get(c, 0.0)
        wb_prev = bm_w_beg.get(c, wb)
        act = wp - wb
        meta_c = bm_meta.get(c, {})
        name = (pm["name"] if pm else None) or meta_c.get("name") or c
        ind = (pm["ind"] if pm else None) or meta_c.get("ind") or "其他"
        active_rows.append({
            "code": c,
            "name": name,
            "ind": ind,
            "in_bm": c in bm_w_eod,
            "port_w": r6(wp),
            "bm_w": r6(wb),
            "active_w": r6(act),
            "bm_chg_1d_bps": round((wb - wb_prev) * 10000.0, 2) if c in bm_w_eod else None,
            "ret_1d": r6(bm_ret_day.get(c)) if c in bm_ret_day else None,
            "holder_count": pm["holder_count"] if pm else 0,
        })

    top_ow = sorted([x for x in active_rows if x["active_w"] > 0], key=lambda x: -x["active_w"])[:15]
    top_uw = sorted([x for x in active_rows if x["active_w"] < 0], key=lambda x: x["active_w"])[:15]

    # Sector aggregation & Brinson-Fachler single-day attribution (equity holdings basis)
    bm_eq_ret = sum(bm_w_beg.get(c, 0.0) * bm_ret_day.get(c, 0.0) for c in bm_w_beg)
    sec_port = {}  # ind -> {w_aum, w_eq, w_eq_ret, ret_cov_w}
    for c, pm in p_map.items():
        ind = pm["ind"]
        if ind not in sec_port:
            sec_port[ind] = {"w_aum": 0.0, "w_eq": 0.0, "w_eq_ret": 0.0, "ret_cov_w": 0.0}
        w_aum = pm["w_aum"]
        w_eq = (w_aum / eq_w_sum) if eq_w_sum > 1e-8 else 0.0
        sec_port[ind]["w_aum"] += w_aum
        sec_port[ind]["w_eq"] += w_eq
        if c in bm_ret_day:
            sec_port[ind]["w_eq_ret"] += w_eq * bm_ret_day[c]
            sec_port[ind]["ret_cov_w"] += w_eq

    sectors_seen = sorted(
        set(sec_port.keys()) | set(sec_bm_map.keys()),
        key=lambda s: -(sec_port.get(s, {}).get("w_aum", 0.0) + sec_bm_map.get(s, {}).get("w_eod", 0.0)),
    )

    sector_active = []
    tot_alloc = 0.0
    tot_select = 0.0
    tot_interact = 0.0
    port_eq_ret = 0.0
    for ind in sectors_seen:
        sp = sec_port.get(ind, {"w_aum": 0.0, "w_eq": 0.0, "w_eq_ret": 0.0, "ret_cov_w": 0.0})
        sb = sec_bm_map.get(ind, {"w_beg": 0.0, "w_eod": 0.0, "ret": 0.0, "count": 0})
        wp_aum = sp["w_aum"]
        wp_eq = sp["w_eq"]
        wb_eod = sb["w_eod"]
        wb_beg = sb["w_beg"]
        r_b = sb["ret"]
        # Use covered stock return inside sector; fallback to benchmark sector return for off-bm stocks lacking daily ret
        r_p = (sp["w_eq_ret"] / sp["ret_cov_w"]) if sp["ret_cov_w"] > 1e-8 else r_b
        port_eq_ret += wp_eq * r_p

        alloc = (wp_eq - wb_beg) * (r_b - bm_eq_ret)
        select = wb_beg * (r_p - r_b)
        interact = (wp_eq - wb_beg) * (r_p - r_b)
        tot_alloc += alloc
        tot_select += select
        tot_interact += interact

        sector_active.append({
            "ind": ind,
            "port_w": r6(wp_aum),
            "port_w_eq": r6(wp_eq),
            "bm_w": r6(wb_eod),
            "bm_w_beg": r6(wb_beg),
            "active_w": r6(wp_aum - wb_eod),
            "active_w_eq": r6(wp_eq - wb_eod),
            "bm_ret": r6(r_b),
            "port_ret": r6(r_p),
            "alloc": r6(alloc),
            "select": r6(select),
            "interact": r6(interact),
            "total": r6(alloc + select + interact),
        })

    return {
        "active_share_aum": r4(active_share_aum),
        "active_share_eq": r4(active_share_eq),
        "equity_pos": r4(eq_w_sum),
        "cash_w": r4(cash_w),
        "bm_overlap_count": bm_overlap_count,
        "off_bm_count": len(off_bm_codes),
        "off_bm_weight": r4(off_bm_weight),
        "sector_active": sector_active,
        "top_ow": top_ow,
        "top_uw": top_uw,
        "brinson_totals": {
            "alloc": r6(tot_alloc),
            "select": r6(tot_select),
            "interact": r6(tot_interact),
            "total": r6(tot_alloc + tot_select + tot_interact),
            "port_eq_ret": r6(port_eq_ret),
            "bm_eq_ret": r6(bm_eq_ret),
        },
    }


def compute_relative_analytics(payload, bench):
    """
    将 HKCCMCN1 基准数据与相对收益分析整合进 build_data.py 生成的 payload:
      - payload['benchmark']
      - payload['relative_series']
      - payload['relative_risk']
      - payload['brinson_cum']
      - payload['snapshots'][dt]['relative']
    """
    if not bench:
        return payload

    dates = payload["meta"]["dates"]
    manager_ids = [m["id"] for m in payload["managers_meta"]]
    idx_map = {row["date"]: row for row in bench["index_series"]}
    bm_dates = bench["meta"]["dates"]
    latest_rebal = bench["meta"]["latest_rebalance_date"]
    base_w = bench["base_weights"]
    bm_meta = bench["members_meta"]

    # 1. Build benchmark daily_weights compact map: dt -> {code: [w_eod, chg_1d_bps, chg_cum_bps, ret_1d]}
    # Only keep dates in payload['meta']['dates'] + any newer benchmark dates (e.g. 2026-12-21)
    compact_weights = {}
    for dt in bm_dates:
        w_eod = bench["daily_weights"].get(dt, {})
        w_beg = bench["daily_weights_beg"].get(dt, {})
        rm = bench["daily_ret"].get(dt, {})
        compact_weights[dt] = {
            c: [
                round(we, 6),
                round((we - w_beg.get(c, we)) * 10000.0, 2),
                round((we - base_w.get(c, we)) * 10000.0, 2),
                round(rm.get(c, 0.0) * 100.0, 3),
            ]
            for c, we in w_eod.items()
        }

    # Member display list (sorted by base weight desc)
    members_list = []
    for c in sorted(base_w.keys(), key=lambda x: -base_w[x]):
        mm = bm_meta.get(c, {})
        members_list.append({
            "code": c,
            "name": mm.get("name", c),
            "ind": mm.get("ind", "其他"),
            "base_w": r6(base_w[c]),
            "cum_ret": bench["cum_ret_since_rebal"].get(c),
        })

    payload["benchmark"] = {
        "meta": bench["meta"],
        "index_series": bench["index_series"],
        "daily_sector_weights": bench["daily_sector_weights"],
        "members": members_list,
        "daily_weights_compact": compact_weights,
    }

    # 2. Cumulative relative series & relative risk stats
    c_series = payload["series"]["combined"]
    # 优先使用彭博官方 HKCCMCN1 日收益 -> 成分股漂移重构收益；
    # 对 2026-07-20 之后、2026-12-01 之前的历史归档日，自动用 Excel 官方基准连续比值 (bench_itd[t]/bench_itd[t-1] - 1) / 0.95 无缝补齐全量 107 日相对曲线
    excel_bm_100 = {}
    snaps_all = payload.get("snapshots") or {}
    for idx_i in range(1, len(dates)):
        d_prev, d_cur = dates[idx_i - 1], dates[idx_i]
        if d_cur <= "2026-07-20":
            continue
        p_prev = (snaps_all.get(d_prev, {}).get("portfolios") or {}).get("p1") or (snaps_all.get(d_prev, {}).get("portfolios") or {}).get("p2")
        p_cur = (snaps_all.get(d_cur, {}).get("portfolios") or {}).get("p1") or (snaps_all.get(d_cur, {}).get("portfolios") or {}).get("p2")
        if p_prev and p_cur and p_prev.get("bench_itd") is not None and p_cur.get("bench_itd") is not None:
            b_step = (1.0 + p_cur["bench_itd"]) / (1.0 + p_prev["bench_itd"]) - 1.0
            excel_bm_100[d_cur] = r6(b_step / 0.95)
        else:
            cb_cur = snaps_all.get(d_cur, {}).get("combined") or {}
            if cb_cur.get("bench_day") is not None:
                excel_bm_100[d_cur] = r6(cb_cur["bench_day"] / 0.95)

    bbg_daily_100 = {}
    bbg_px = {}
    bbg_px_keys = []
    bbg_last_dt = ""
    bbg_path = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data", "bm_bbg_hkccmcn1.json")
    if os.path.exists(bbg_path):
        _bbg_obj = json.load(open(bbg_path, encoding="utf-8")) or {}
        bbg_daily_100 = _bbg_obj.get("daily_ret_100") or {}
        bbg_px = _bbg_obj.get("px_by_date") or {}
        bbg_px_keys = sorted(bbg_px.keys())
        bbg_last_dt = str(_bbg_obj.get("last_date") or "")

    def _bbg_px_on_or_before(dt_s):
        if not bbg_px_keys:
            return None
        if dt_s in bbg_px:
            return float(bbg_px[dt_s])
        sub = [k for k in bbg_px_keys if k <= dt_s]
        return float(bbg_px[sub[-1]]) if sub else None

    early_recon = {}
    early_path = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data", "bm_early_recon.json")
    if os.path.exists(early_path):
        early_recon = (json.load(open(early_path, encoding="utf-8")) or {}).get("daily_ret_100") or {}

    def _bm_ret_for_dt(dt, prev_dt=None):
        if dt <= "2026-07-20":
            return None
        # 当存在官方 Bloomberg 收盘点位且跨过 A股休市日（如 09-25 中秋、10-02~07 国庆）时，使用区间首尾点位比值，避免漏算港股休市日收益
        if bbg_px_keys and prev_dt and dt <= max(bbg_last_dt, "2026-12-25"):
            p0 = _bbg_px_on_or_before(prev_dt)
            p1 = _bbg_px_on_or_before(dt)
            if p0 and p1 and p0 > 0:
                return round(p1 / p0 - 1.0, 8)
        if bbg_last_dt and dt <= bbg_last_dt:
            return bbg_daily_100.get(dt, 0.0)
        if dt in bbg_daily_100:
            return bbg_daily_100[dt]
        if dt in early_recon:
            return early_recon[dt]
        row = idx_map.get(dt) or {}
        v = row.get("bbg_ret_day")
        if v is None:
            v = row.get("recon_ret_day")
        if v is None:
            v = excel_bm_100.get(dt)
        return v

    # 对 2026-07-20 之后使用无缺口官方 ret_itd 逐日比值（自动涵盖节假日跨日），确保累计相对曲线与 720 官方数据严格对齐
    comb_step_rets = [None]
    for idx_i in range(1, len(dates)):
        d_prev, d_cur = dates[idx_i - 1], dates[idx_i]
        p1_0 = (snaps_all.get(d_prev, {}).get("portfolios") or {}).get("p1")
        p1_1 = (snaps_all.get(d_cur, {}).get("portfolios") or {}).get("p1")
        p2_0 = (snaps_all.get(d_prev, {}).get("portfolios") or {}).get("p2")
        p2_1 = (snaps_all.get(d_cur, {}).get("portfolios") or {}).get("p2")
        if p1_0 and p1_1 and p2_0 and p2_1:
            a1, a2 = p1_0["aum_end"], p2_0["aum_end"]
            r1 = (1.0 + p1_1["ret_itd"]) / (1.0 + p1_0["ret_itd"]) - 1.0
            r2 = (1.0 + p2_1["ret_itd"]) / (1.0 + p2_0["ret_itd"]) - 1.0
            comb_step_rets.append(r6((a1 * r1 + a2 * r2) / (a1 + a2)))
        else:
            comb_step_rets.append(c_series["ret_day"][idx_i])

    bm_bbg_comb = [_bm_ret_for_dt(dt, dates[i - 1] if i > 0 else None) for i, dt in enumerate(dates)]
    rel_comb_series = _build_cum_series(dates, comb_step_rets, bm_bbg_comb, c_series["excess_day"])
    rel_risk = {
        "combined": _calc_relative_risk_stats(comb_step_rets, bm_bbg_comb, c_series["excess_day"])
    }
    rel_mgr_series = {}
    for mid in manager_ids:
        ms = payload["series"]["managers"][mid]
        m_dates = ms["dates"]
        m_bm = [_bm_ret_for_dt(dt, m_dates[i - 1] if i > 0 else None) for i, dt in enumerate(m_dates)]
        m_step = [None]
        for idx_i in range(1, len(m_dates)):
            m0 = (snaps_all.get(m_dates[idx_i - 1], {}).get("managers") or {}).get(mid)
            m1 = (snaps_all.get(m_dates[idx_i], {}).get("managers") or {}).get(mid)
            if m0 and m1 and m0.get("ret_itd") is not None and m1.get("ret_itd") is not None:
                m_step.append(r6((1.0 + m1["ret_itd"]) / (1.0 + m0["ret_itd"]) - 1.0))
            else:
                m_step.append(ms["ret_day"][idx_i])
        rel_mgr_series[mid] = _build_cum_series(m_dates, m_step, m_bm, ms["excess_day"])
        rel_risk[mid] = _calc_relative_risk_stats(m_step, m_bm, ms["excess_day"])

    payload["relative_series"] = {
        "combined": rel_comb_series,
        "managers": rel_mgr_series,
    }

    # 3. Per-snapshot active positioning & single-day Brinson-Fachler attribution
    brinson_cum_acc = {
        "combined": {"days": 0, "sectors": {}, "alloc": 0.0, "select": 0.0, "interact": 0.0, "port_eq_ret": 0.0, "bm_eq_ret": 0.0}
    }
    for mid in manager_ids:
        brinson_cum_acc[mid] = {"days": 0, "sectors": {}, "alloc": 0.0, "select": 0.0, "interact": 0.0, "port_eq_ret": 0.0, "bm_eq_ret": 0.0}

    def acc_brinson(key, rel_obj):
        acc = brinson_cum_acc[key]
        acc["days"] += 1
        bt = rel_obj["brinson_totals"]
        acc["alloc"] += bt["alloc"] or 0.0
        acc["select"] += bt["select"] or 0.0
        acc["interact"] += bt["interact"] or 0.0
        acc["port_eq_ret"] += bt["port_eq_ret"] or 0.0
        acc["bm_eq_ret"] += bt["bm_eq_ret"] or 0.0
        for s in rel_obj["sector_active"]:
            ind = s["ind"]
            if ind not in acc["sectors"]:
                acc["sectors"][ind] = {"ind": ind, "alloc": 0.0, "select": 0.0, "interact": 0.0, "days": 0, "port_w_last": 0.0, "bm_w_last": 0.0}
            sc = acc["sectors"][ind]
            sc["alloc"] += s["alloc"] or 0.0
            sc["select"] += s["select"] or 0.0
            sc["interact"] += s["interact"] or 0.0
            sc["days"] += 1
            sc["port_w_last"] = s["port_w"] or 0.0
            sc["bm_w_last"] = s["bm_w"] or 0.0

    bm_dates_sorted = sorted(bench["daily_weights"].keys())
    for dt in dates:
        snap = payload["snapshots"][dt]
        bm_dt = dt if dt in bench["daily_weights"] else None
        if bm_dt is None:
            priors = [d_b for d_b in bm_dates_sorted if d_b <= dt]
            if not priors:
                continue
            bm_dt = priors[-1]
        w_eod = bench["daily_weights"][bm_dt]
        w_beg = bench["daily_weights_beg"][bm_dt]
        rm = bench["daily_ret"].get(bm_dt, {})
        sec_bm = bench["daily_sector_weights"].get(bm_dt, {})
        is_holiday_carry = (bm_dt != dt)
        if is_holiday_carry and bm_dt in compact_weights and dt not in compact_weights:
            compact_weights[dt] = compact_weights[bm_dt]
        is_partial = snap["combined"].get("is_partial", False)

        rel_snap = {"combined": None, "managers": {}}
        if not is_partial:
            comb_rel = _compute_portfolio_relative(
                snap["consolidated_holdings"], w_eod, w_beg, rm, bm_meta, sec_bm,
                is_consolidated=True, total_aum_m=(snap["combined"]["aum_end"] or 0.0) * 100.0
            )
            comb_rel["brinson_date"] = bm_dt
            rel_snap["combined"] = comb_rel
            if not is_holiday_carry:
                acc_brinson("combined", comb_rel)

        for mid in manager_ids:
            if mid not in snap["holdings"]:
                continue
            m_rel = _compute_portfolio_relative(
                snap["holdings"][mid], w_eod, w_beg, rm, bm_meta, sec_bm,
                is_consolidated=False, total_aum_m=(snap["managers"][mid]["aum_end"] or 0.0) * 100.0
            )
            m_rel["brinson_date"] = bm_dt
            rel_snap["managers"][mid] = m_rel
            if not is_holiday_carry:
                acc_brinson(mid, m_rel)

        snap["relative"] = rel_snap

    # Attach latest Active Share into relative_risk
    latest_full_dt = payload["meta"]["latest_full_date"]
    latest_snap_rel = payload["snapshots"].get(latest_full_dt, {}).get("relative", {})
    if latest_snap_rel.get("combined"):
        rel_risk["combined"]["active_share_aum"] = latest_snap_rel["combined"]["active_share_aum"]
        rel_risk["combined"]["active_share_eq"] = latest_snap_rel["combined"]["active_share_eq"]
        rel_risk["combined"]["bm_overlap_count"] = latest_snap_rel["combined"]["bm_overlap_count"]
        rel_risk["combined"]["off_bm_count"] = latest_snap_rel["combined"]["off_bm_count"]
    for mid in manager_ids:
        mr = latest_snap_rel.get("managers", {}).get(mid)
        if mr:
            rel_risk[mid]["active_share_aum"] = mr["active_share_aum"]
            rel_risk[mid]["active_share_eq"] = mr["active_share_eq"]
            rel_risk[mid]["bm_overlap_count"] = mr["bm_overlap_count"]
            rel_risk[mid]["off_bm_count"] = mr["off_bm_count"]

    payload["relative_risk"] = rel_risk

    # Format brinson_cum
    brinson_cum_out = {}
    for k, acc in brinson_cum_acc.items():
        secs = sorted(
            [
                {
                    "ind": sc["ind"],
                    "alloc": r6(sc["alloc"]),
                    "select": r6(sc["select"]),
                    "interact": r6(sc["interact"]),
                    "total": r6(sc["alloc"] + sc["select"] + sc["interact"]),
                    "port_w": r6(sc["port_w_last"]),
                    "bm_w": r6(sc["bm_w_last"]),
                }
                for sc in acc["sectors"].values()
            ],
            key=lambda x: -(abs(x["total"] or 0.0)),
        )
        brinson_cum_out[k] = {
            "days": acc["days"],
            "alloc": r6(acc["alloc"]),
            "select": r6(acc["select"]),
            "interact": r6(acc["interact"]),
            "total": r6(acc["alloc"] + acc["select"] + acc["interact"]),
            "port_eq_ret": r6(acc["port_eq_ret"]),
            "bm_eq_ret": r6(acc["bm_eq_ret"]),
            "sectors": secs,
        }
    payload["brinson_cum"] = brinson_cum_out
    return payload
