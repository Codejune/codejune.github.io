#!/usr/bin/env python3
"""부동산 매일 자동갱신 파이프라인 — realestate/data.json 생성.

  python3 scripts/update_realestate.py            # 전체 갱신 (뉴스 + 지수 + 시세)
  python3 scripts/update_realestate.py --no-news  # 지수만 (빠른 점검)
  python3 scripts/update_realestate.py --limit 8  # 앞 8개 지역만 (디버그)

데이터 출처
- 한국부동산원 R-ONE Open API (키 없이도 sample 모드로 최신 구간 조회)
  · 주간 아파트 매매가격지수  T244183132827305
  · 주간 아파트 전세가격지수  T247713133046872
  · 월간 아파트 매매 평균가   A_2024_00188  (만원/㎡)
  · 월간 아파트 전세 평균가   A_2024_00192  (만원/㎡)
- Google News RSS (지역별·전체 부동산 키워드, 최근 7일)
- 선택: DATA_GO_KR_API_KEY 가 있으면 국토교통부 아파트 실거래가로 시세 대체
        (apis.data.go.kr/1613000/RTMSDataSvcAptTradeDev, RTMSDataSvcAptRentDev)

산출물: realestate/data.json (updatedAt, source, summary, kpis, liveNews,
        regions[], rankings{}, stats{})
"""
import argparse
import email.utils
import json
import os
import re
import ssl
import sys
import time
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ANCHORS_PATH = os.path.join(ROOT, "scripts", "realestate_anchors.json")
GEO_PATH = os.path.join(ROOT, "realestate", "sigungu.geojson")
OUT_PATH = os.path.join(ROOT, "realestate", "data.json")

KST = timezone(timedelta(hours=9))
RONE = "https://www.reb.or.kr/r-one/openapi/SttsApiTblData.do"
SALE_IDX = "T244183132827305"
JEONSE_IDX = "T247713133046872"
SALE_PRICE = "A_2024_00188"
JEONSE_PRICE = "A_2024_00192"
UA = ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/124.0 Safari/537.36")

CTX = ssl.create_default_context()
if os.environ.get("REALESTATE_INSECURE_TLS") == "1":
    CTX.check_hostname = False
    CTX.verify_mode = ssl.CERT_NONE


# ---------------------------------------------------------------- helpers
def _get(url, timeout=25, retries=2):
    last = None
    for attempt in range(retries + 1):
        req = urllib.request.Request(url, headers={"User-Agent": UA,
                                                   "Accept-Language": "ko-KR,ko;q=0.9"})
        try:
            with urllib.request.urlopen(req, timeout=timeout, context=CTX) as res:
                return res.read()
        except Exception as exc:  # noqa: BLE001 - 네트워크는 재시도 후 포기
            last = exc
            time.sleep(0.6 * (attempt + 1))
    raise last


def week_id(dt):
    iso = dt.isocalendar()
    return f"{iso[0]}{iso[1]:02d}"


def week_shift(dt, weeks):
    return dt - timedelta(weeks=weeks)


def fmt_date(dt):
    return dt.strftime("%Y-%m-%d")


def rone(tbl, cycle, cls, start, end=None):
    params = {"STATBL_ID": tbl, "DTACYCLE_CD": cycle, "CLS_ID": cls,
              "START_WRTTIME": start, "Type": "json"}
    if end:
        params["END_WRTTIME"] = end
    url = RONE + "?" + urllib.parse.urlencode(params)
    raw = _get(url)
    data = json.loads(raw.decode("utf-8"))
    if "RESULT" in data:
        return []
    try:
        return data["SttsApiTblData"][1]["row"]
    except (KeyError, IndexError):
        return []


def anchor_value(entry, code, tbl, anchor_week):
    """기준 주(anchorWeek)의 지수 값 — 시계열에 있으면 재사용, 없으면 1회 조회."""
    for point in entry.get("series") or []:
        if point["week"] == anchor_week:
            return point["value"]
    try:
        rows = rone(tbl, "WK", code, anchor_week)
    except Exception:  # noqa: BLE001
        return None
    for row in rows:
        if row["WRTTIME_IDTFR_ID"] == anchor_week:
            return float(row["DTA_VAL"])
    return None


def pct_change(now, before):
    if not before:
        return None
    return round((now / before - 1) * 100, 3)


# ---------------------------------------------------------------- index
def load_index(region, today):
    """지역 하나의 주간 매매·전세 지수 → 최근 두 주 변화와 1년 전 값."""
    code = region["rebCode"]
    start_recent = week_id(week_shift(today, 4))
    start_year = week_id(week_shift(today, 53))
    out = {"sale": {}, "jeonse": {}}
    for key, tbl in (("sale", SALE_IDX), ("jeonse", JEONSE_IDX)):
        try:
            recent = rone(tbl, "WK", code, start_recent)
            yearago = rone(tbl, "WK", code, start_year) if recent else []
            yearago = [{"week": r["WRTTIME_IDTFR_ID"], "date": r["WRTTIME_DESC"],
                        "value": round(float(r["DTA_VAL"]), 4)} for r in yearago]
        except Exception as exc:  # noqa: BLE001
            print(f"  ! index {region['name']} {key}: {exc}", file=sys.stderr)
            recent, yearago = [], []
        series = [{"week": r["WRTTIME_IDTFR_ID"], "date": r["WRTTIME_DESC"],
                   "value": round(float(r["DTA_VAL"]), 4)} for r in recent]
        if not series:
            continue
        latest = series[-1]
        prev = series[-2] if len(series) > 1 else None
        base = series[0] if len(yearago) >= 1 else None
        entry = {
            "series": series,
            "week": latest["week"],
            "date": latest["date"],
            "value": latest["value"],
            "weekChange": pct_change(latest["value"], prev["value"]) if prev else None,
            "yearAgo": yearago[0]["value"] if yearago else None,
            "yearAgoDate": yearago[0]["date"] if yearago else None,
        }
        entry["yearChange"] = pct_change(latest["value"], entry["yearAgo"]) if entry["yearAgo"] else None
        if base and base["week"] == latest["week"]:
            entry["yearChange"] = None
        out[key] = entry
    return out


# ---------------------------------------------------------------- prices
def province_prices(today):
    """시도 월간 아파트 평균가(만원/㎡) — 전세가율 KPI용."""
    codes = {"전국": "500001", "서울": "500004", "경기": "500012", "인천": "500007"}
    start = f"{today.year}{max(today.month - 4, 1):02d}"
    result = {}
    for name, code in codes.items():
        row = {"sale": None, "jeonse": None, "asOf": None}
        for key, tbl in (("sale", SALE_PRICE), ("jeonse", JEONSE_PRICE)):
            try:
                rows = rone(tbl, "MM", code, start)
            except Exception as exc:  # noqa: BLE001
                print(f"  ! price {name} {key}: {exc}", file=sys.stderr)
                rows = []
            if rows:
                last = rows[-1]
                row[key] = round(float(last["DTA_VAL"]), 2)
                row["asOf"] = last["WRTTIME_DESC"]
        if row["sale"] and row["jeonse"]:
            row["ratio"] = round(row["jeonse"] / row["sale"] * 100, 1)
        result[name] = row
    return result


def molit_prices(region, today, api_key):
    """국토교통부 아파트 실거래가 (키가 있을 때만). 84㎡ 환산 중위가."""
    if not api_key or not region.get("lawdCd"):
        return None
    lawd = region["lawdCd"]
    months = [(today.replace(day=1) - timedelta(days=1))]  # 지난달
    out = {}
    for key, svc in (("deal", "RTMSDataSvcAptTradeDev"), ("jeonse", "RTMSDataSvcAptRentDev")):
        for dt in months:
            url = ("https://apis.data.go.kr/1613000/" + svc +
                   "?serviceKey=" + urllib.parse.quote(api_key) +
                   "&LAWD_CD=" + lawd + "&DEAL_YMD=" + dt.strftime("%Y%m") +
                   "&numOfRows=999&pageNo=1&_type=json")
            try:
                data = json.loads(_get(url).decode("utf-8"))
                items = data["response"]["body"]["items"]["item"]
            except Exception:  # noqa: BLE001
                continue
            if isinstance(items, dict):
                items = [items]
            prices = []
            for it in items:
                try:
                    area = float(it.get("전용면적") or it.get("excluUseAr") or 0)
                    amt = it.get("거래금액") or it.get("보증금액") or ""
                    amt = float(str(amt).replace(",", "").strip() or 0)
                except (TypeError, ValueError):
                    continue
                if area > 0 and amt > 0:
                    prices.append(amt * 84 / area)
            if prices:
                prices.sort()
                out[key] = round(prices[len(prices) // 2])
                out["asOf"] = dt.strftime("%Y-%m")
                break
    return out or None


# ---------------------------------------------------------------- news
GENERAL_QUERIES = [
    "수도권 아파트 시세", "서울 아파트 매매", "아파트 전세 시장",
    "부동산 재건축 재개발", "GTX 교통 호재 아파트", "아파트 분양 청약",
    "한국부동산원 주간 아파트가격", "부동산 대출 금리 규제",
]


def news_query(query, days=7):
    q = urllib.parse.quote(f"{query} when:{days}d")
    url = (f"https://news.google.com/rss/search?q={q}"
           "&hl=ko&gl=KR&ceid=KR:ko")
    try:
        raw = _get(url, timeout=20)
        root = ET.fromstring(raw)
    except Exception as exc:  # noqa: BLE001
        print(f"  ! news '{query}': {exc}", file=sys.stderr)
        return []
    items = []
    for node in root.iter("item"):
        title = (node.findtext("title") or "").strip()
        link = (node.findtext("link") or "").strip()
        src = (node.findtext("source") or "").strip()
        published = node.findtext("pubDate") or ""
        try:
            dt = email.utils.parsedate_to_datetime(published).astimezone(KST)
        except (TypeError, ValueError):
            dt = None
        if not title or not link:
            continue
        clean = re.sub(r"\s+-\s+[^-]+$", "", title)
        items.append({
            "title": clean or title,
            "link": link,
            "source": src or clean.rsplit(" - ", 1)[-1],
            "date": dt.strftime("%Y-%m-%d %H:%M") if dt else "",
            "ts": dt.timestamp() if dt else 0,
            "query": query,
        })
    return items


# 기사 제목에 이 단어가 없으면 부동산 기사로 보지 않는다
RELEVANT = ("아파트", "집값", "매매", "전세", "월세", "재건축", "재개발", "정비사업",
            "분양", "청약", "시세", "부동산", "주택", "공시지가", "입주", "매물",
            "호가", "분양가", "전셋값", "집주인", "임대", "공급", "토지", "땅값",
            "오피스텔", "빌라", "연립", "다세대", "주상복합", "조합", "이주", "철거")
# 지역별 '왜 뜨는지' 한 줄 이유로 쓰는 키워드
BOOST = ("GTX-A", "GTX-B", "GTX-C", "GTX", "신안산선", "신분당선", "8호선", "9호선",
         "3기 신도시", "신도시", "택지지구", "재건축", "재개발", "정비사업", "리모델링",
         "분양", "청약", "개통", "착공", "준공", "반도체", "클러스터", "산업단지",
         "토지거래허가", "투기과열", "규제지역", "금리", "대출", "공급", "집값",
         "전세난", "전세사기", "역세권", "수변", "호재", "특별법", "용적률")
PARTICLES = ("은", "는", "이", "가", "을", "를", "의", "에", "에서", "로", "으로",
             "와", "과", "도", "만", "부터", "까지", "청", "시장", "지역", "일대",
             "일원", "아파트", "주택", "부동산", "집값", "전세", "매매", "개발")


def region_pattern(region):
    """지역명이 다른 단어 안에 우연히 들어간 경우(직박구리)를 걸러내는 정규식."""
    name = region["name"].replace(" ", "")
    base = re.sub(r"(특별시|광역시|특별자치시|시|구|군)$", "", name)
    keys = sorted({name, base, name + "시"}, key=len, reverse=True)
    keys = [k for k in keys if len(k) >= 2]
    tail = "|".join(PARTICLES)
    parts = [re.escape(k) for k in keys]
    return re.compile(r"(?<![가-힣])(?:" + "|".join(parts) + r")(?=$|[^가-힣]|(?:" + tail + r"))")


def is_relevant(title):
    flat = title.replace(" ", "")
    return any(k in flat for k in RELEVANT)


def boost_tags(text):
    flat = text.replace(" ", "")
    return [b for b in BOOST if b.replace(" ", "") in flat]


def hot_score(news_items):
    """관심도 점수 = 기사 수 − 최신 기사 경과일×0.15 (최근 기사일수록 가점)."""
    if not news_items:
        return 0.0
    newest = max(n["ts"] for n in news_items)
    age_days = max((datetime.now(KST).timestamp() - newest) / 86400, 0)
    return round(len(news_items) - age_days * 0.15, 2)





# ---------------------------------------------------------------- build
def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--no-news", action="store_true")
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--workers", type=int, default=6)
    ap.add_argument("--out", default=OUT_PATH)
    ap.add_argument("--news-cache-hours", type=float, default=0,
                    help="이 시간 안에 받은 뉴스 캐시를 재사용 (기본 0=항상 새로)")
    args = ap.parse_args()

    started = time.time()
    today = datetime.now(KST)
    with open(ANCHORS_PATH, encoding="utf-8") as fp:
        anchor_meta = json.load(fp)
    anchors = anchor_meta["regions"]
    if args.limit:
        anchors = anchors[: args.limit]
    api_key = os.environ.get("DATA_GO_KR_API_KEY")

    # 경계 중심점 (폴리곤이 없는 상위 지역은 하위 지역 평균)
    centers = {}
    if os.path.exists(GEO_PATH):
        with open(GEO_PATH, encoding="utf-8") as fp:
            geo = json.load(fp)
        for feat in geo["features"]:
            props = feat["properties"]
            centers[props["code"]] = props["center"]

    print(f"[1/4] 주간 지수 {len(anchors)}개 지역 …")
    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        indexes = list(pool.map(lambda r: load_index(r, today), anchors))

    print("[2/4] 시도 평균가 …")
    try:
        provinces = province_prices(today)
    except Exception as exc:  # noqa: BLE001
        print(f"  ! province prices: {exc}", file=sys.stderr)
        provinces = {}

    metro_targets = [("서울", 50008), ("경기", 50016), ("인천", 50124),
                     ("부산", 50025), ("수도권", 50002)]
    metros = {}
    for name, code in metro_targets:
        try:
            idx = load_index({"name": name, "rebCode": code}, today)
        except Exception as exc:  # noqa: BLE001
            print(f"  ! metro {name}: {exc}", file=sys.stderr)
            continue
        sale, jeon = idx.get("sale", {}), idx.get("jeonse", {})
        metros[name] = {
            "week": sale.get("weekChange"),
            "weekJeonse": jeon.get("weekChange"),
            "year": sale.get("yearChange"),
            "indexDate": sale.get("date"),
        }

    if api_key:
        print("[2b] 국토부 실거래가 갱신 …")
        with ThreadPoolExecutor(max_workers=3) as pool:
            molit = list(pool.map(lambda r: molit_prices(r, today, api_key), anchors))
    else:
        molit = [None] * len(anchors)

    print("[3/4] 뉴스 수집 …")
    articles = []
    cache_path = os.path.join(ROOT, "scripts", ".cache", "news.json")
    cache_ok = False
    if args.news_cache_hours > 0 and os.path.exists(cache_path):
        age_h = (time.time() - os.path.getmtime(cache_path)) / 3600
        if age_h < args.news_cache_hours:
            with open(cache_path, encoding="utf-8") as fp:
                articles = json.load(fp)
            cache_ok = True
            print(f"  캐시 사용 ({age_h:.1f}h 전, {len(articles)}건)")
    if not args.no_news and not cache_ok:
        with ThreadPoolExecutor(max_workers=4) as pool:
            batches = list(pool.map(news_query, GENERAL_QUERIES))
        for batch in batches:
            articles.extend(batch)
        if args.limit == 0:
            region_queries = [f"{r['name']} 아파트" for r in anchors]
            with ThreadPoolExecutor(max_workers=4) as pool:
                batches = list(pool.map(news_query, region_queries))
            for batch in batches:
                articles.extend(batch)
        if articles:
            os.makedirs(os.path.dirname(cache_path), exist_ok=True)
            with open(cache_path, "w", encoding="utf-8") as fp:
                json.dump(articles, fp, ensure_ascii=False)

    seen = {}
    for art in articles:
        key = re.sub(r"[^가-힣A-Za-z0-9]", "", art["title"])[:60]
        if key and (key not in seen or art["ts"] > seen[key]["ts"]):
            seen[key] = art
    articles = sorted(seen.values(), key=lambda a: a["ts"], reverse=True)

    # 실시간 뉴스 피드에도 지역 뉴스와 같은 부동산 키워드 필터를 적용한다.
    # (야구·법원·지자체 행사처럼 지역명만 걸린 기사가 상단에 섞이던 문제)
    relevant_articles = [a for a in articles if is_relevant(a["title"])]
    print(f"  부동산 기사 {len(relevant_articles)}건 / 수집 {len(articles)}건")

    region_matchers = [(region_pattern(r), r) for r in anchors]
    region_news = {r["id"]: [] for r in anchors}
    for art in relevant_articles:
        for pattern, region in region_matchers:
            if not pattern.search(art["title"]):
                continue
            bucket = region_news[region["id"]]
            if len(bucket) < 6 and all(a["link"] != art["link"] for a in bucket):
                bucket.append({"title": art["title"], "link": art["link"],
                               "date": art["date"], "source": art["source"],
                               "ts": art["ts"],
                               "tags": boost_tags(art["title"])})

    print("[4/4] data.json 작성 …")
    regions_out = []
    for region, idx, mol in zip(anchors, indexes, molit):
        sale, jeonse = idx.get("sale", {}), idx.get("jeonse", {})
        deal = region["deal84"]
        jeon = region["jeonse84"]
        price_basis = "참고 시세 · 부동산원 주간지수 반영"

        # 기준 시점(anchorWeek) 대비 지수 변동을 가격에 반영
        if sale.get("value"):
            base_val = anchor_value(sale, region["rebCode"], SALE_IDX, anchor_meta["anchorWeek"])
            if base_val:
                deal = round(deal * sale["value"] / base_val / 100) * 100
                price_basis = (f"참고 시세 · {anchor_meta['anchorDate']} 기준값에 "
                               f"부동산원 주간지수 변동 반영")
        if jeonse.get("value"):
            base_val = anchor_value(jeonse, region["rebCode"], JEONSE_IDX, anchor_meta["anchorWeek"])
            if base_val:
                jeon = round(jeon * jeonse["value"] / base_val / 100) * 100

        if mol and mol.get("deal"):
            deal = mol["deal"]
            price_basis = f"국토부 실거래 {mol.get('asOf')} 84㎡ 환산 중위"
        if mol and mol.get("jeonse"):
            jeon = mol["jeonse"]

        week = sale.get("weekChange")
        year = sale.get("yearChange")
        ratio = round(jeon / deal * 100, 1) if deal else None
        flags = list(region.get("flags") or [])
        if week is not None and week >= 0.15 and "rise" not in flags:
            flags.append("rise")
        if week is not None and week <= -0.15 and "fall" not in flags:
            flags.append("fall")
        if ratio and ratio >= 80 and "danger" not in flags:
            flags.append("danger")

        news_items = region_news.get(region["id"], [])
        eok = f"{deal / 10000:.1f}".rstrip("0").rstrip(".")
        headline = (news_items[0]["title"] if news_items
                    else f"{region['name']} 84㎡ 매매 {eok}억 · 전세가율 {ratio}%")
        pros = region.get("note") or ""
        center = centers.get(region["rebCode"])
        regions_out.append({
            "id": region["id"],
            "name": region["name"],
            "area": region["area"],
            "rebCode": region["rebCode"],
            "lat": center[1] if center else None,
            "lng": center[0] if center else None,
            "deal84": deal,
            "jeonse84": jeon,
            "ratio": ratio,
            "week": week,
            "weekJeonse": jeonse.get("weekChange"),
            "year": year,
            "indexDate": sale.get("date"),
            "tags": flags,
            "headline": headline,
            "pros": pros,
            "priceBasis": price_basis,
            "newsCount": len(news_items),
            "hotScore": hot_score(news_items),
            "hotTags": [t for t in dict.fromkeys(t2 for n in news_items for t2 in n.get("tags", []))][:3],
            "news": [f"{n['date'][5:10].replace('-', '.')} {n['title']} ({n['source']})"
                     for n in news_items],
            "newsLinks": [{"title": n["title"], "link": n["link"],
                           "source": n["source"], "date": n["date"]} for n in news_items],
        })

    # 폴리곤 없는 상위 지역 중심점 보정
    for r in regions_out:
        if r["lat"] is not None:
            continue
        kids = [c for c in regions_out if c["area"] == r["area"] and
                c["name"].startswith(r["name"] + " ") and c["lat"] is not None]
        if kids:
            r["lat"] = round(sum(k["lat"] for k in kids) / len(kids), 5)
            r["lng"] = round(sum(k["lng"] for k in kids) / len(kids), 5)

    with_prices = [r for r in regions_out if r["deal84"]]

    def rank(items, key, reverse=True, n=10):
        rows = [r for r in items if key(r) is not None]
        rows.sort(key=key, reverse=reverse)
        return [{"id": r["id"], "name": r["name"], "area": r["area"],
                 "value": key(r), "deal84": r["deal84"], "jeonse84": r["jeonse84"],
                 "ratio": r["ratio"], "week": r["week"], "headline": r["headline"],
                 "newsCount": r["newsCount"]} for r in rows[:n]]

    rankings = {
        "rising": rank(with_prices, lambda r: r["week"]),
        "falling": rank(with_prices, lambda r: r["week"], reverse=False),
        "hot": rank([r for r in regions_out if r["newsCount"]],
                    lambda r: (r["hotScore"], r["newsCount"])),
        "jeonse": rank([r for r in with_prices if r["ratio"]],
                       lambda r: r["ratio"]),
        "indexUp": rank([r for r in regions_out if r["week"] is not None],
                        lambda r: r["week"]),
    }

    def region_by_name(name):
        for r in regions_out:
            if r["name"] == name:
                return r
        return None

    def median(values):
        values = sorted(v for v in values if v is not None)
        if not values:
            return None
        mid = len(values) // 2
        return values[mid] if len(values) % 2 else (values[mid - 1] + values[mid]) / 2

    kpis = []
    city_rows = [
        ("전국", None, "전국 아파트 매매"),
        ("서울", "서울", "서울 아파트 매매"),
        ("경기", "경기시", "경기 아파트 매매"),
        ("인천", "인천", "인천 아파트 매매"),
    ]
    natl_row = provinces.get("전국", {})
    if natl_row.get("sale"):
        kpis.append({"label": "전국 아파트 평균 매매가",
                     "value": f"{natl_row['sale'] * 84 / 10000:.1f}억",
                     "cls": "flat",
                     "sub": f"부동산원 {natl_row.get('asOf', '')} · 84㎡ 환산"})
    for name, _match, label in city_rows[1:]:
        row = metros.get(name) or {}
        if row.get("week") is not None:
            kpis.append({"label": label,
                         "value": f"{row['week']:+.2f}%",
                         "cls": "up" if row["week"] > 0.0001 else ("down" if row["week"] < -0.0001 else "flat"),
                         "sub": f"{row['indexDate']} 기준 · 전주 대비"})
        if name == "서울" and row.get("weekJeonse") is not None:
            kpis.append({"label": "서울 아파트 전세",
                         "value": f"{row['weekJeonse']:+.2f}%",
                         "cls": "up" if row["weekJeonse"] > 0.0001 else ("down" if row["weekJeonse"] < -0.0001 else "flat"),
                         "sub": f"{row['indexDate']} 기준 · 전주 대비"})
    seoul_median = median([r["ratio"] for r in regions_out if r["area"] == "서울"])
    metro_median = median([r["ratio"] for r in regions_out])
    if seoul_median:
        kpis.append({"label": "서울 25개구 전세가율 중위",
                     "value": f"{seoul_median:.1f}%",
                     "cls": "flat",
                     "sub": "지역별 전세가율 중위값"})
    if metro_median:
        kpis.append({"label": "표시 지역 전세가율 중위",
                     "value": f"{metro_median:.1f}%",
                     "cls": "flat",
                     "sub": f"{len(regions_out)}개 지역 중위값"})
    top_rise = rankings["rising"][0] if rankings["rising"] else None
    top_hot = rankings["hot"][0] if rankings["hot"] else None
    seoul_row = metros.get("서울") or {}
    gyeonggi_row = metros.get("경기") or {}
    summary_points = []
    if seoul_row.get("week") is not None:
        summary_points.append(
            f"서울 아파트 매매는 {seoul_row['indexDate']} 기준 전주 대비 "
            f"{seoul_row['week']:+.2f}%, 전세는 "
            f"{(seoul_row.get('weekJeonse') or 0):+.2f}% 변동했습니다.")
    if gyeonggi_row.get("week") is not None:
        summary_points.append(
            f"경기 매매는 {gyeonggi_row['week']:+.2f}%, 전세는 "
            f"{(gyeonggi_row.get('weekJeonse') or 0):+.2f}%입니다.")
    if top_rise:
        summary_points.append(
            f"이번 주 매매 상승률 1위는 {top_rise['name']} {top_rise['value']:+.2f}%입니다.")
    if top_hot:
        summary_points.append(
            f"최근 7일 기사가 가장 많이 나온 지역은 {top_hot['name']} "
            f"({top_hot['newsCount']}건)입니다.")
    payload_index_date = max((r["indexDate"] for r in regions_out if r.get("indexDate")),
                             default=fmt_date(today))
    summary = {
        "headline": (f"{len(regions_out)}개 지역 · 최근 7일 부동산 기사 {len(relevant_articles)}건 · "
                     f"주간지수 {payload_index_date} 기준"),
        "points": summary_points,
    }

    payload = {
        "updatedAt": today.isoformat(timespec="seconds"),
        "updatedAtKst": today.strftime("%Y-%m-%d %H:%M KST"),
        "indexAsOf": payload_index_date,
        "metros": metros,
        "priceAsOf": anchor_meta.get("anchorDate"),
        "generatedBy": "scripts/update_realestate.py",
        "source": [
            "한국부동산원 R-ONE Open API · 주간 아파트 매매/전세가격지수",
            "한국부동산원 R-ONE Open API · 월간 아파트 매매/전세 평균가",
            "Google News RSS (최근 7일 부동산·지역 키워드)",
        ] + (["국토교통부 아파트 실거래가 Open API"] if api_key else []),
        "summary": summary,
        "kpis": kpis[:6],
        "liveNews": [
            {"title": a["title"], "link": a["link"], "source": a["source"],
             "date": a["date"], "query": a["query"]}
            for a in relevant_articles[:36]
        ],
        "regions": regions_out,
        "rankings": rankings,
        "stats": {
            "regions": len(regions_out),
            "withPrice": len(with_prices),
            "articles": len(relevant_articles),
            "indexRegions": sum(1 for r in regions_out if r["week"] is not None),
            "elapsedSec": round(time.time() - started, 1),
        },
    }

    os.makedirs(os.path.dirname(args.out), exist_ok=True)
    with open(args.out, "w", encoding="utf-8") as fp:
        json.dump(payload, fp, ensure_ascii=False, indent=1)
    kb = os.path.getsize(args.out) / 1024
    print(f"✓ {args.out} ({kb:.0f}KB) 지역 {len(regions_out)} · 부동산 기사 {len(relevant_articles)} · "
          f"{payload['stats']['elapsedSec']}s")
    print("  " + " / ".join(summary_points))


if __name__ == "__main__":
    main()
