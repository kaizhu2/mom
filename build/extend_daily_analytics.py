#!/usr/bin/env python3
"""增量扩展 data/sector_daily.json、data/brinson_daily.json、data/style_factors.json 至最新归档日。"""
import json
import os
import urllib.request
from concurrent.futures import ThreadPoolExecutor

import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA_DIR = os.path.join(ROOT, "data")
SNAPS_DIR = os.path.join(DATA_DIR, "snaps")
UA = "Mozilla/5.0 (compatible; Google-Agent; +https://developers.google.com/crawling/docs/crawlers-fetchers/google-agent)"


def load_json(path):
    with open(path, "r", encoding="utf-8") as f:
        return json.load(f)


def save_json(path, obj):
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    os.replace(tmp, path)


def fetch_kline_close(code, start_dt, end_dt):
    if not code.endswith(".HK"):
        return code, {}
    sym = "hk" + code.split(".")[0].zfill(5)
    url = f"https://web.ifzq.gtimg.cn/appstock/app/hkfqkline/get?param={sym},day,{start_dt},{end_dt},30,qfq"
    try:
        req = urllib.request.Request(url, headers={"User-Agent": UA})
        obj = json.loads(urllib.request.urlopen(req, timeout=8).read().decode("utf-8"))
        d = obj.get("data", {}).get(sym, {})
        bars = d.get("qfqday") or d.get("day") or []
        return code, {b[0]: float(b[2]) for b in bars if len(b) >= 3 and float(b[2]) > 0}
    except Exception:
        return code, {}


def main():
    latest_data = load_json(os.path.join(ROOT, "data_latest.json"))
    all_dates = [d for d in latest_data["meta"]["dates"] if d >= "2026-07-20"]
    mgrs = latest_data["managers_meta"]
    p1_ids = [m["id"] for m in mgrs if m["portfolio_key"] == "p1"]
    p2_ids = [m["id"] for m in mgrs if m["portfolio_key"] == "p2"]
    all_ids = p1_ids + p2_ids

    bm_dw = load_json(os.path.join(DATA_DIR, "hkccmcn1_daily_weights.json"))
    dw_map = bm_dw.get("daily_weights") or {}
    sd_path = os.path.join(DATA_DIR, "sector_daily.json")
    bd_path = os.path.join(DATA_DIR, "brinson_daily.json")
    sf_path = os.path.join(DATA_DIR, "style_factors.json")

    sd = load_json(sd_path)
    bd = load_json(bd_path)
    sf = load_json(sf_path)

    miss_sd = [d for d in all_dates if d not in sd.get("by_date", {})]
    miss_bd = [d for d in all_dates[1:] if d not in bd.get("by_date", {})]
    miss_sf = [d for d in all_dates if d not in sf.get("daily_factor_rets", {})]

    if not miss_sd and not miss_bd and not miss_sf:
        print(f"[extend_daily_analytics] All 3 analytics datasets already synced through {all_dates[-1]}.")
        return

    print(f"[extend_daily_analytics] Missing dates -> sector:{miss_sd}, brinson:{miss_bd}, style:{miss_sf}")

    ind_map = {}
    for m in (latest_data.get("benchmark", {}).get("members") or []):
        if m.get("code") and m.get("ind"):
            ind_map[m["code"].upper()] = m["ind"]

    def get_snap(dt):
        p = os.path.join(SNAPS_DIR, f"{dt}.json")
        return load_json(p)["snapshot"]

    def get_bm_w_on_or_before(dt):
        ks = [k for k in sorted(dw_map.keys()) if k <= dt]
        raw = dw_map[ks[-1]] if ks else {}
        out = {}
        for c, v in raw.items():
            w = float(v[0]) if isinstance(v, list) else (float(v["w"]) if isinstance(v, dict) else float(v))
            if w > 0:
                out[c.upper()] = w
        tot = sum(out.values())
        return {c: w / tot for c, w in out.items()} if tot > 1e-9 else {}

    # 1. Extend sector_daily.json
    if miss_sd:
        for dt in miss_sd:
            sn = get_snap(dt)
            for mid, hs in sn.get("holdings", {}).items():
                for h in hs:
                    if h.get("code") and h.get("ind") and h["code"].upper() not in ind_map:
                        ind_map[h["code"].upper()] = h["ind"]
            bm_w = get_bm_w_on_or_before(dt)
            bm_sec = {}
            for c, w in bm_w.items():
                ind = ind_map.get(c, "其他")
                bm_sec[ind] = bm_sec.get(ind, 0.0) + w
            bm_sec = {k: round(v, 5) for k, v in bm_sec.items() if v > 1e-6}

            def agg_grp(mids, aum_yi):
                acc = {}
                denom = float(aum_yi) * 1e8
                if denom <= 0:
                    return acc
                for mid in mids:
                    for h in sn.get("holdings", {}).get(mid, []):
                        if h.get("is_mmf") or not h.get("code"):
                            continue
                        mv = float(h.get("mv") or 0)
                        if mv <= 0:
                            continue
                        ind = h.get("ind") or ind_map.get(h["code"].upper(), "其他")
                        acc[ind] = acc.get(ind, 0.0) + mv / denom
                return {k: round(v, 5) for k, v in acc.items() if v > 1e-6}

            entry = {
                "bm": bm_sec,
                "all": agg_grp(all_ids, sn["combined"]["aum_end"]),
                "p1": agg_grp(p1_ids, sn["portfolios"]["p1"]["aum_end"]),
                "p2": agg_grp(p2_ids, sn["portfolios"]["p2"]["aum_end"]),
            }
            for mid in all_ids:
                acc = {}
                for h in sn.get("holdings", {}).get(mid, []):
                    if h.get("is_mmf") or not h.get("code"):
                        continue
                    w = float(h.get("weight") or 0)
                    if w <= 0:
                        continue
                    ind = h.get("ind") or ind_map.get(h["code"].upper(), "其他")
                    acc[ind] = acc.get(ind, 0.0) + w
                entry[mid] = {k: round(v, 5) for k, v in acc.items() if v > 1e-6}
            sd["by_date"][dt] = entry
        sd["dates"] = sorted(sd["by_date"].keys())
        save_json(sd_path, sd)
        print(f"[extend_daily_analytics] Updated sector_daily.json ({len(sd['dates'])} dates)")

    # Fetch closes once for missing brinson / style dates
    need_ret_dates = sorted(set(miss_bd) | set(miss_sf))
    if not need_ret_dates:
        return

    all_codes = set(sf.get("z_scores", {}).keys())
    for dt in need_ret_dates:
        idx = all_dates.index(dt)
        prev_dt = all_dates[idx - 1] if idx > 0 else dt
        sn_prev = get_snap(prev_dt)
        for mid, hs in sn_prev.get("holdings", {}).items():
            for h in hs:
                if not h.get("is_mmf") and h.get("code"):
                    all_codes.add(h["code"].upper())
        for c in get_bm_w_on_or_before(prev_dt):
            all_codes.add(c)

    start_fetch = all_dates[max(0, all_dates.index(need_ret_dates[0]) - 5)]
    end_fetch = need_ret_dates[-1]
    px_map = {}
    with ThreadPoolExecutor(max_workers=16) as ex:
        futs = [ex.submit(fetch_kline_close, c, start_fetch, end_fetch) for c in sorted(all_codes)]
        for f in futs:
            c, m = f.result()
            if m:
                px_map[c] = m

    def get_day_rets(dt, prev_dt):
        out = {}
        for c, pm in px_map.items():
            p1 = pm.get(dt)
            p0 = pm.get(prev_dt)
            if p1 and p0 and p0 > 0:
                out[c] = p1 / p0 - 1.0
        return out

    # 2. Extend brinson_daily.json
    if miss_bd:
        for dt in miss_bd:
            idx = all_dates.index(dt)
            prev_dt = all_dates[idx - 1]
            rets = get_day_rets(dt, prev_dt)
            if len(rets) < 100:
                print(f"[extend_daily_analytics] Skipping brinson {dt} (only {len(rets)} HK returns — likely HK holiday)")
                continue
            bm_w = get_bm_w_on_or_before(prev_dt)
            bm_sw, bm_swr, bm_rt = {}, {}, 0.0
            for c, w in bm_w.items():
                r = rets.get(c, 0.0)
                ind = ind_map.get(c, "其他")
                bm_sw[ind] = bm_sw.get(ind, 0.0) + w
                bm_swr[ind] = bm_swr.get(ind, 0.0) + w * r
                bm_rt += w * r
            bm_sr = {ind: (bm_swr[ind] / bm_sw[ind] if bm_sw[ind] > 1e-9 else 0.0) for ind in bm_sw}
            sn_prev = get_snap(prev_dt)

            def port_w(mids):
                m = {}
                for mid in mids:
                    for h in sn_prev.get("holdings", {}).get(mid, []):
                        if h.get("is_mmf") or not h.get("code"):
                            continue
                        mv = float(h.get("mv") or 0)
                        if mv > 0:
                            c = h["code"].upper()
                            m[c] = m.get(c, 0.0) + mv
                return m

            def brinson_one(pw_map):
                tot = sum(pw_map.values())
                if tot <= 1e-9:
                    return {"a": 0, "s": 0, "i": 0, "t": 0, "secs": []}
                psw, pswr = {}, {}
                for c, v in pw_map.items():
                    w = v / tot
                    r = rets.get(c, 0.0)
                    ind = ind_map.get(c, "其他")
                    psw[ind] = psw.get(ind, 0.0) + w
                    pswr[ind] = pswr.get(ind, 0.0) + w * r
                secs, ta, ts, ti = [], 0.0, 0.0, 0.0
                for ind in sorted(set(psw.keys()) | set(bm_sw.keys())):
                    wp = psw.get(ind, 0.0)
                    wb = bm_sw.get(ind, 0.0)
                    rb = bm_sr.get(ind, bm_rt)
                    rp = (pswr[ind] / wp) if wp > 1e-9 else rb
                    al = (wp - wb) * (rb - bm_rt)
                    se = wb * (rp - rb)
                    it = (wp - wb) * (rp - rb)
                    ta += al
                    ts += se
                    ti += it
                    secs.append([ind, round(al, 6), round(se, 6), round(it, 6)])
                return {"a": round(ta, 6), "s": round(ts, 6), "i": round(ti, 6), "t": round(ta + ts + ti, 6), "secs": secs}

            entry = {
                "combined": brinson_one(port_w(all_ids)),
                "p1": brinson_one(port_w(p1_ids)),
                "p2": brinson_one(port_w(p2_ids)),
            }
            for mid in all_ids:
                entry[mid] = brinson_one(port_w([mid]))
            bd["by_date"][dt] = entry
        bd["dates"] = sorted(bd["by_date"].keys())
        save_json(bd_path, bd)
        print(f"[extend_daily_analytics] Updated brinson_daily.json ({len(bd['dates'])} dates)")

    # 3. Extend style_factors.json
    if miss_sf:
        n_f = len(sf["factors"])
        for dt in miss_sf:
            idx = all_dates.index(dt)
            if idx == 0:
                continue
            prev_dt = all_dates[idx - 1]
            rets = get_day_rets(dt, prev_dt)
            if len(rets) < 100:
                continue
            X_rows, y_rows, w_rows = [], [], []
            for c, zvec in sf["z_scores"].items():
                if c in rets and len(zvec) == n_f:
                    r = max(-0.20, min(0.20, rets[c]))
                    bw = float(sf["bm_w"].get(c, 0.0005))
                    X_rows.append([1.0] + [float(x) for x in zvec])
                    y_rows.append(r)
                    w_rows.append(max(bw, 0.0005) ** 0.5)
            if len(X_rows) >= n_f + 20:
                X = np.array(X_rows)
                y = np.array(y_rows)
                W = np.array(w_rows)
                beta, *_ = np.linalg.lstsq(X * W[:, None], y * W, rcond=None)
                sf["daily_factor_rets"][dt] = [round(float(x), 6) for x in beta[1:]]
        sf["daily_factor_rets"] = dict(sorted(sf["daily_factor_rets"].items()))
        save_json(sf_path, sf)
        print(f"[extend_daily_analytics] Updated style_factors.json ({len(sf['daily_factor_rets'])} dates)")


if __name__ == "__main__":
    main()
