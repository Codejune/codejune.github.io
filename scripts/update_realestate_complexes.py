#!/usr/bin/env python3
"""지역별 대표 아파트 단지(단지명·전용면적·최근 실거래가·전세/갭) 수집 스크립트.

국토교통부 실거래가를 가공해 공개하는 두 사이트에서 지역별 대표 단지를 고른다.
- 서울·경기(72개 지역): howmuchapt.com (단지 상세에 최근 거래·전세 실거래·갭·1년 등락 포함)
- 그 외 광역시·세종(50개 지역): apt-info.com (최근 거래·전세가율·평균 전세 보증금·전월세 내역)

결과: scripts/realestate_complexes_raw.json (좌표 없음)
그 다음 fetch_realestate_complex_coords.py 가 카카오 장소검색으로 좌표를 붙여
scripts/realestate_complexes.json 을 만든다.

실행:
  python3 scripts/update_realestate_complexes.py            # 전체 (캐시 사용)
  python3 scripts/update_realestate_complexes.py --force    # 캐시 무시하고 다시 받기
  python3 scripts/update_realestate_complexes.py --limit 5  # 앞 5개 지역만 (디버그)
"""
import argparse
import html
import json
import os
import re
import ssl
import sys
import time
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ANCHORS_PATH = os.path.join(ROOT, "scripts", "realestate_anchors.json")
OUT_PATH = os.path.join(ROOT, "scripts", "realestate_complexes_raw.json")
CACHE_DIR = os.environ.get("REALESTATE_COMPLEX_CACHE", "/workspace/tmp/complex_cache")
UA = ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/124.0 Safari/537.36")
KST = timezone(timedelta(hours=9))

CTX = ssl.create_default_context()
if os.environ.get("REALESTATE_INSECURE_TLS") == "1":
    CTX.check_hostname = False
    CTX.verify_mode = ssl.CERT_NONE


def fetch(url, force=False, cache_key=None):
    """GET with on-disk cache (tmp). Returns text."""
    os.makedirs(CACHE_DIR, exist_ok=True)
    key = cache_key or re.sub(r"[^A-Za-z0-9._-]+", "_", url)[-180:]
    path = os.path.join(CACHE_DIR, key)
    if os.path.exists(path) and not force:
        return open(path, encoding="utf-8").read()
    # 한글 경로는 퍼센트 인코딩해서 요청한다 (http.client는 비ASCII URL을 거부한다)
    safe_url = urllib.parse.quote(url, safe=":/?&=%#[]@!$'()*+,;~")
    last = None
    for attempt in range(3):
        try:
            req = urllib.request.Request(safe_url, headers={"User-Agent": UA,
                                                       "Accept-Language": "ko-KR,ko;q=0.9"})
            with urllib.request.urlopen(req, timeout=30, context=CTX) as res:
                text = res.read().decode("utf-8", "replace")
            with open(path, "w", encoding="utf-8") as fp:
                fp.write(text)
            time.sleep(0.25)
            return text
        except Exception as exc:  # noqa: BLE001
            last = exc
            time.sleep(0.8 * (attempt + 1))
    print(f"  ! fetch failed {url}: {last}", file=sys.stderr)
    return ""


def clean_text(s):
    s = re.sub(r"<script.*?</script>", "", s, flags=re.S)
    s = re.sub(r"<style.*?</style>", "", s, flags=re.S)
    s = re.sub(r"<[^>]+>", " | ", s)
    s = html.unescape(s)
    return re.sub(r"\s+", " ", s)


def parse_manwon(text):
    """'9억 5,000만원', '15.00억', '2,794만' -> 만원 int."""
    if not text:
        return None
    s = text.replace(",", "").replace("원", "").strip()
    if not re.search(r"억|만", s):
        return None
    total = 0.0
    m = re.search(r"([\d.]+)\s*억", s)
    if m:
        total += float(m.group(1)) * 10000
    m = re.search(r"([\d.]+)\s*만", s)
    if m:
        total += float(m.group(1))
    return int(round(total))


def parse_num(text):
    if text is None:
        return None
    m = re.search(r"-?[\d,.]+", str(text))
    if not m:
        return None
    try:
        return float(m.group(0).replace(",", ""))
    except ValueError:
        return None


# --------------------------------------------------------------- region maps
def howmuchapt_region_map(force=False):
    """{name: lawd_code} for 서울 25 + 경기 47 (howmuchapt)."""
    out = {}
    for slug in ("apt", "apt/gyeonggi"):
        s = fetch("https://howmuchapt.com/" + slug, force=force, cache_key=f"hma_{slug.replace('/', '_')}.html")
        for href, code, name in re.findall(r'href="(/r/(\d+))"[^>]*>([^<]+)<', s):
            out[html.unescape(name).strip()] = code
    return out


def aptinfo_region_map(force=False):
    """[{sido, name, slug}] from apt-info.com/region."""
    s = fetch("https://apt-info.com/region", force=force, cache_key="aptinfo_regions.html")
    body = re.sub(r"<script.*?</script>", "", s, flags=re.S)
    out, cur = [], None
    for m in re.finditer(r"<h[1-3][^>]*>([^<]+)</h[1-3]>|href=\"(/region/[a-z0-9-]+)\"[^>]*>\s*<span[^>]*>([^<]+)</span>", body):
        if m.group(1):
            cur = m.group(1).strip()
        else:
            out.append({"sido": cur, "slug": m.group(2).split("/")[-1],
                        "name": html.unescape(m.group(3)).strip()})
    return out


APTI_SIDO = {"인천": "인천광역시", "부산": "부산광역시", "대구": "대구광역시",
             "광주": "전남광주통합특별시", "대전": "대전광역시", "울산": "울산광역시",
             "세종": "세종특별자치시"}


def build_sources(anchors, hma, aptmap):
    """anchor.id -> {kind: 'hma'|'aptinfo', codes: [...]}"""
    out = {}
    for r in anchors:
        name, area = r["name"], r["area"]
        if area in ("서울", "경기"):
            if name in hma:
                out[r["id"]] = {"kind": "hma", "codes": [hma[name]]}
            else:
                sub = [code for nm, code in hma.items() if nm.startswith(name + " ")]
                if sub:
                    out[r["id"]] = {"kind": "hma", "codes": sub}
        else:
            sido = APTI_SIDO.get(area)
            nm = name.split(" ", 1)[1] if " " in name else name
            cands = [x for x in aptmap if x["sido"] == sido and (x["name"] == nm or x["name"] == nm + "시")]
            if not cands and name == area:
                cands = [x for x in aptmap if x["sido"] == sido]
            if not cands:
                cands = [x for x in aptmap if x["sido"] == sido and (nm in x["name"] or x["name"] in nm)]
            if cands:
                out[r["id"]] = {"kind": "aptinfo", "codes": [c["slug"] for c in cands]}
    return out


# ------------------------------------------------------------ parse listings
def parse_hma_region(s, code=None):
    """howmuchapt 지역(/r/{code})·동(/d/{code}-{dong}) 목록 파싱.
    code 를 주면 그 지역 코드의 단지만, 주지 않으면(동 페이지) 전부 받는다."""
    rows = []
    for tr in re.findall(r"<tr[^>]*>.*?</tr>", s, flags=re.S):
        if "cx-name" not in tr:
            continue
        m = re.search(r'<a class="cx-name" href="/c/(\d+)-(\d+)">([^<]+)</a>', tr)
        if not m:
            continue
        if code and m.group(1) != code:
            continue
        lawd, cid, name = m.groups()
        sm = re.search(r'<div class="cx-sub">([^<]*)', tr)
        sub_txt = html.unescape(sm.group(1)).strip() if sm else ""
        parts = [p.strip() for p in sub_txt.split("·")]
        dong = parts[0] if parts else ""
        year = households = None
        for p in parts[1:]:
            ym = re.match(r"(\d{4})년", p)
            if ym:
                year = int(ym.group(1))
            hm = re.match(r"([\d,]+)세대", p)
            if hm:
                households = int(hm.group(1).replace(",", ""))
        cells = re.findall(r"<td[^>]*>(.*?)</td>", tr, flags=re.S)
        if len(cells) < 7:
            continue
        def cell_text(x):
            return html.unescape(re.sub(r"<[^>]+>", "", x)).strip()
        area_t, price_t, pyeong_t, ratio_t, vspeak_html, deals_t = [cell_text(c) for c in cells[1:7]]
        price = parse_manwon(price_t)
        if not name or not price:
            continue
        vspeak = parse_num(vspeak_html)
        is_peak = "최고가" in vspeak_html
        if is_peak and vspeak is None:
            vspeak = 0.0
        rows.append({
            "name": html.unescape(name).strip(),
            "dong": dong,
            "year": year,
            "households": households,
            "area": int(parse_num(area_t) or 0),
            "price": price,
            "pyeongPrice": int(parse_manwon(pyeong_t) or 0) if parse_manwon(pyeong_t) else None,
            "ratio": parse_num(ratio_t),
            "vsPeak": vspeak,
            "isPeak": is_peak,
            "yearDeals": int(parse_num(deals_t) or 0),
            "source": "howmuchapt",
            "sourceUrl": f"https://howmuchapt.com/c/{lawd}-{cid}",
            "ref": f"{lawd}-{cid}",
        })
    return rows


def parse_aptinfo_region(s, slug):
    rows = []
    for m in re.finditer(
            r'<a class="text-blue-700 hover:underline" href="(/apt/[^"]+)">([^<]+)</a></td>'
            r'<td[^>]*>([^<]+)</td><td[^>]*>([\d,]+)건</td><td[^>]*>([^<]+)</td>'
            r'<td[^>]*>(\d{4}-\d{2}-\d{2}) · ([\d.]+)㎡ · ([^<]+)</td>', s):
        href, name, dong, deals, pyeong_t, date, area_t, price_t = m.groups()
        price = parse_manwon(price_t)
        if not name or not price:
            continue
        rows.append({
            "name": html.unescape(name).strip(),
            "dong": html.unescape(dong).strip(),
            "year": None,
            "households": None,
            "area": int(float(area_t)),
            "price": price,
            "pyeongPrice": int(parse_manwon(pyeong_t.split("원")[0]) or 0) or None,
            "ratio": None,
            "vsPeak": None,
            "isPeak": False,
            "yearDeals": int(deals.replace(",", "")),
            "deals3m": int(deals.replace(",", "")),
            "dealDate": date,
            "source": "apt-info",
            "sourceUrl": "https://apt-info.com" + html.unescape(href),
            "ref": html.unescape(href),
        })
    return rows


# ------------------------------------------------------------ parse detail
def parse_hma_detail(s, row):
    t = clean_text(s)
    out = dict(row)
    m = re.search(r"가장 최근 거래는 \| (\d{4})년 (\d{1,2})월 (\d{1,2})일 \| 전용 ([\d.]+)㎡\(약 \d+평\) (\d+)층, \| ([^|]+?) \|", t)
    if m:
        y, mo, d, area, floor, price_t = m.groups()
        out["dealDate"] = f"{y}-{int(mo):02d}-{int(d):02d}"
        out["area"] = int(float(area))
        out["floor"] = int(floor)
        out["price"] = parse_manwon(price_t) or out.get("price")
    m = re.search(r"최근 1년 동안 ([\d,]+)건이 거래", t)
    if m:
        out["yearDeals"] = int(m.group(1).replace(",", ""))
    m = re.search(r"전세 실거래가는 ([^|]+?)이고 매매가의 (\d+)%이며, 차이\(갭\)는 ([^|]+?)입니다", t)
    if m:
        out["jeonse"] = parse_manwon(m.group(1))
        out["ratio"] = float(m.group(2))
        out["gap"] = parse_manwon(m.group(3))
    m = re.search(r"전용 \d+㎡ 기준 가장 높은 거래가는 (\d{4})년 (\d{1,2})월 (\d{1,2})일의 ([^|]+?)이고, 최근 거래가는 그보다 ([\d.]+)%", t)
    if m:
        y, mo, d, peak_t, diff = m.groups()
        out["peak"] = parse_manwon(peak_t)
        out["peakDate"] = f"{y}-{int(mo):02d}-{int(d):02d}"
        out["vsPeak"] = -abs(float(diff)) if out.get("price") and out["price"] < (out.get("peak") or 0) else 0.0
    m = re.search(r"실거래 최고가 \| \| ([^|]+?) \| (\d\d)\.(\d\d)\.(\d\d) 계약", t)
    if m and out.get("peak") is None:
        out["peak"] = parse_manwon(m.group(1))
        out["peakDate"] = "20" + m.group(2) + "-" + m.group(3) + "-" + m.group(4)
    m = re.search(r"1년 등락\s*(?:\|\s*)+([+-]?[\d.]+)%", t)
    if m:
        out["yearChange"] = float(m.group(1))
    m = re.search(r"전고점 대비 \| \| \| ([+-]?[\d.]+)%", t)
    if m:
        out["vsPeak"] = float(m.group(1))
    if "전고점 대비" in t and "최고가" in t:
        # '전고점 대비 | 최고가' 형태: 최근 거래가 최고가 갱신
        seg = t[t.find("전고점 대비"): t.find("전고점 대비") + 120]
        if "최고가" in seg and (out.get("vsPeak") is None or out["vsPeak"] >= -0.05):
            out["isPeak"] = True
            out["vsPeak"] = 0.0
    m = re.search(r"3\.3㎡\(평\)당 \| \| ([^|]+?) \|", t)
    if m:
        out["pyeongPrice"] = int(parse_manwon(m.group(1)) or 0) or out.get("pyeongPrice")
    m = re.search(r"전세 실거래가 \| \| ([\d.]+억) \| \| 전세가율 (\d+)%", t)
    if m and out.get("jeonse") is None:
        out["jeonse"] = parse_manwon(m.group(1))
        out["ratio"] = float(m.group(2))
    m = re.search(r"매매-전세 갭 \| \| ([\d.]+억) \|", t)
    if m and out.get("gap") is None:
        out["gap"] = parse_manwon(m.group(1))
    if out.get("gap") is None and out.get("jeonse") and out.get("price"):
        out["gap"] = out["price"] - out["jeonse"]
    # 평형별 표 (전용면적 | 최근 실거래가 | 날짜 | 평당가 | 최고가 날짜 | 거래)
    units = []
    for m in re.finditer(
            r"(\d+)㎡ \| \| 약 \d+평 \| \| \| \| ([\d.]+억) \| (\d\d\.\d\d\.\d\d) \| \| ([\d,]+만) \| ([\d.]+억) (\d\d\.\d\d\.\d\d) \| \| (\d+)건", t):
        units.append({"area": int(m.group(1)), "price": parse_manwon(m.group(2)) * 1,
                      "date": "20" + m.group(3).replace(".", "-"),
                      "peak": parse_manwon(m.group(5)), "deals": int(m.group(7))})
    if units:
        out["units"] = units[:6]
    return out


def parse_aptinfo_detail(s, row):
    t = clean_text(s)
    out = dict(row)
    m = re.search(r"가장 최근 실거래는 (\d{4}-\d{2}-\d{2})에 전용면적 ([\d.]+)㎡\((\d+)층\)가 ([^|]+?)에 거래되었습니다", t)
    if m:
        out["dealDate"], out["area"], out["floor"], price_t = m.groups()
        out["area"] = int(float(out["area"]))
        out["floor"] = int(out["floor"])
        out["price"] = parse_manwon(price_t) or out.get("price")
    m = re.search(r"전세가율은 약 ([\d.]+)%", t)
    if m:
        out["ratio"] = float(m.group(1))
    m = re.search(r"평균 전세 보증금 \| ([^|]+?) \|", t)
    if m:
        out["jeonseAvg"] = parse_manwon(m.group(1))
    m = re.search(r"전세가율 \(최근 3개월\) \| \| ([\d.]+) \| %", t)
    if m:
        out["ratio"] = float(m.group(1))
    m = re.search(r"최근 3개월 평균 평당가\s*(?:\|\s*)+([^|]+?)\s*(?:\|\s*)+거래\s*(?:\|\s*)+(\d+)\s*(?:\|\s*)+건", t)
    if m:
        out["pyeongPrice"] = int(parse_manwon(m.group(1).split("원")[0]) or 0) or out.get("pyeongPrice")
        out["deals3m"] = int(m.group(2))
    m = re.search(r"최근 12개월 평균 평당가\s*(?:\|\s*)+([^|]+?)\s*(?:\|\s*)+거래\s*(?:\|\s*)+(\d+)\s*(?:\|\s*)+건", t)
    if m:
        out["pyeong12"] = int(parse_manwon(m.group(1).split("원")[0]) or 0)
        out["yearDeals"] = int(m.group(2))
    m = re.search(r"12개월 평균\(([^)]+)\) 대비 ([\d.]+)% (상승|하락)", t)
    if m:
        v = float(m.group(2))
        out["pyeongChange3m"] = v if m.group(3) == "상승" else -v
    # 매매 최근 실거래 (최신순)
    deals = []
    for m in re.finditer(r"(\d{4}-\d{2}-\d{2}) \| \| ([\d.]+) \| ㎡ \| \| (\d+) \| 층 \| \| ([^|]+?) \| \| [^|]+? \| \| (중개거래|직거래)", t):
        if m.group(5) != "중개거래":
            continue
        price = parse_manwon(m.group(4))
        if price:
            deals.append({"date": m.group(1), "area": float(m.group(2)),
                          "floor": int(m.group(3)), "price": price})
    if deals:
        out["dealDate"] = deals[0]["date"]
        out["area"] = int(deals[0]["area"])
        out["floor"] = deals[0]["floor"]
        out["price"] = deals[0]["price"]
    # 전세 최근 내역
    rents = []
    for m in re.finditer(r"(\d{4}-\d{2}-\d{2}) \| \| ([\d.]+) \| ㎡ \| \| (\d+) \| 층 \| \| ([^|]+?) \| \| ([^|]+?) \| \| (전세|월세)", t):
        if m.group(6) != "전세":
            continue
        dep = parse_manwon(m.group(4))
        if dep:
            rents.append({"date": m.group(1), "area": float(m.group(2)), "deposit": dep})
    target_area = out.get("area") or 0
    same = [x for x in rents if abs(x["area"] - target_area) <= max(3.0, target_area * 0.05)]
    if same:
        same.sort(key=lambda x: x["date"], reverse=True)
        out["jeonse"] = same[0]["deposit"]
        out["jeonseDate"] = same[0]["date"]
        out["jeonseArea"] = same[0]["area"]
    elif out.get("jeonseAvg"):
        out["jeonse"] = out["jeonseAvg"]
        out["jeonseApprox"] = True
    if out.get("jeonse") and out.get("price"):
        out["gap"] = out["price"] - out["jeonse"]
        if not out.get("ratio"):
            out["ratio"] = round(out["jeonse"] / out["price"] * 100, 1)
    if out.get("pyeong12") and out.get("pyeongPrice") and "pyeongChange3m" not in out:
        out["pyeongChange3m"] = round((out["pyeongPrice"] / out["pyeong12"] - 1) * 100, 1)
    return out


# ------------------------------------------------------------ selection
def pick_many(rows, limit=20):
    """거래가 많은 순서(동점이면 가격 높은 순)로 지역당 최대 limit 곳.
    지도에서 확대했을 때 그 지역 단지를 촘촘히 보여주기 위해 3곳 제한을 풀었다."""
    if not rows:
        return []
    rows = [r for r in rows if r.get("price") and r.get("name")]
    uniq, seen = [], set()
    for r in rows:
        k = (r["name"], r.get("dong"))
        if k in seen:
            continue
        seen.add(k)
        uniq.append(r)
    if not uniq:
        return []
    ranked = sorted(uniq, key=lambda r: (-(r.get("yearDeals") or 0), -r["price"]))
    return ranked[:limit]


def pick_three(rows):
    """(예전 기본값) 지역당 3곳."""
    return pick_many(rows, 3)


def enrich_flags(c):
    """급등/신고가/추천 여부 — 근거가 되는 값이 있을 때만 True."""
    tags = []
    record = bool(c.get("isPeak")) or (c.get("vsPeak") is not None and c["vsPeak"] >= -0.5)
    if record:
        tags.append("신고가권")
    yc = c.get("yearChange")
    p3 = c.get("pyeongChange3m")
    surge = (yc is not None and yc >= 10) or (p3 is not None and p3 >= 5)
    if surge:
        tags.append("급등")
    ratio = c.get("ratio")
    deals = c.get("yearDeals") or 0
    recommend = bool(deals >= 20 and (ratio is None or ratio <= 70) and not (yc is not None and yc < -5))
    if recommend:
        tags.append("추천")
    if ratio is not None and ratio >= 80:
        tags.append("전세가율 주의")
    c["record"] = record
    c["surge"] = surge
    c["recommend"] = recommend
    c["tags"] = tags
    return c


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--force", action="store_true", help="캐시 무시하고 다시 받기")
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--top", type=int, default=20,
                    help="지역당 수집할 단지 수 (기본 20, 최대 40)")
    ap.add_argument("--workers", type=int, default=6)
    ap.add_argument("--out", default=OUT_PATH)
    args = ap.parse_args()

    with open(ANCHORS_PATH, encoding="utf-8") as fp:
        anchors = json.load(fp)["regions"]
    if args.limit:
        anchors = anchors[: args.limit]

    print("[1/4] 소스 지역 목록 …")
    hma = howmuchapt_region_map(args.force)
    aptmap = aptinfo_region_map(args.force)
    sources = build_sources(anchors, hma, aptmap)
    missing = [r["id"] for r in anchors if r["id"] not in sources]
    print(f"  매핑 {len(sources)}/{len(anchors)} · 미매핑: {missing[:10]}")

    # 지역 페이지 수집
    hma_codes = sorted({c for s in sources.values() if s["kind"] == "hma" for c in s["codes"]})
    apt_slugs = sorted({c for s in sources.values() if s["kind"] == "aptinfo" for c in s["codes"]})
    print(f"[2/4] 지역 페이지 {len(hma_codes)} + {len(apt_slugs)} …")

    def get_hma(code):
        return code, fetch(f"https://howmuchapt.com/r/{code}", force=args.force, cache_key=f"hma_r_{code}.html")

    def get_apt(slug):
        return slug, fetch(f"https://apt-info.com/region/{slug}", force=args.force, cache_key=f"aptinfo_r_{slug}.html")

    hma_pages, apt_pages = {}, {}
    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        for code, text in pool.map(get_hma, hma_codes):
            hma_pages[code] = text
        for slug, text in pool.map(get_apt, apt_slugs):
            apt_pages[slug] = text

    # 지역별 후보 선정 (지역당 --top 곳)
    top_n = max(1, min(40, args.top))
    chosen = {}  # anchor id -> list of row dicts
    for r in anchors:
        src = sources.get(r["id"])
        if not src:
            continue
        rows = []
        if src["kind"] == "hma":
            for code in src["codes"]:
                rows.extend(parse_hma_region(hma_pages.get(code, ""), code))
            if len(rows) < 5:
                # 일부 지역(예: 화성시)은 지역 페이지가 동 목록만 보여준다.
                # 그때는 단지 수가 많은 동 페이지(/d/{code}-{dong})를 따른다.
                dongs = []
                for code in src["codes"]:
                    page = hma_pages.get(code, "")
                    for m in re.finditer(r'href="/d/(' + code + r')-([^"#]+)"[^>]*>[^<]*</a></td><td>(\d+)개', page):
                        dongs.append((int(m.group(3)), m.group(1) + "-" + m.group(2)))
                dongs.sort(reverse=True)
                for _, slug in dongs[:10]:
                    text = fetch("https://howmuchapt.com/d/" + slug, cache_key="hma_d_" + slug + ".html")
                    if text:
                        rows.extend(parse_hma_region(text))
        else:
            for slug in src["codes"]:
                rows.extend(parse_aptinfo_region(apt_pages.get(slug, ""), slug))
        chosen[r["id"]] = pick_many(rows, top_n)
    print("  선정 단지:", sum(len(v) for v in chosen.values()), "곳 /", sum(1 for v in chosen.values() if v), "지역")

    # 단지 상세 페이지
    print("[3/4] 단지 상세 …")
    jobs = []
    for rid, rows in chosen.items():
        for i, row in enumerate(rows):
            jobs.append((rid, i, row))

    def get_detail(job):
        rid, i, row = job
        if row["source"] == "howmuchapt":
            text = fetch(row["sourceUrl"], force=args.force, cache_key="c_" + row["ref"] + ".html")
            return rid, i, parse_hma_detail(text, row) if text else row
        text = fetch(row["sourceUrl"], force=args.force, cache_key="a_" + re.sub(r"[^A-Za-z0-9._-]+", "_", row["ref"])[-120:] + ".html")
        return rid, i, parse_aptinfo_detail(text, row) if text else row

    detailed = {rid: list(rows) for rid, rows in chosen.items()}
    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        for rid, i, full in pool.map(get_detail, jobs):
            detailed[rid][i] = full

    # 정리
    out_regions = {}
    for r in anchors:
        items = []
        for c in detailed.get(r["id"], []):
            d = {
                "name": c.get("name"),
                "dong": c.get("dong"),
                "area": c.get("area"),
                "floor": c.get("floor"),
                "price": c.get("price"),
                "dealDate": c.get("dealDate"),
                "jeonse": c.get("jeonse"),
                "jeonseApprox": bool(c.get("jeonseApprox")),
                "ratio": c.get("ratio"),
                "gap": c.get("gap"),
                "peak": c.get("peak"),
                "peakDate": c.get("peakDate"),
                "vsPeak": c.get("vsPeak"),
                "yearChange": c.get("yearChange"),
                "pyeongChange3m": c.get("pyeongChange3m"),
                "yearDeals": c.get("yearDeals"),
                "deals3m": c.get("deals3m"),
                "pyeongPrice": c.get("pyeongPrice"),
                "households": c.get("households"),
                "year": c.get("year"),
                "source": c.get("source"),
                "sourceUrl": c.get("sourceUrl"),
            }
            if c.get("units"):
                d["units"] = c["units"]
            items.append(enrich_flags({k: v for k, v in d.items() if v is not None}))
        out_regions[r["id"]] = items

    payload = {
        "updatedAt": datetime.now(KST).strftime("%Y-%m-%d"),
        "note": "국토교통부 실거래가 공개시스템 자료를 가공한 howmuchapt.com(서울·경기)과 apt-info.com(그 외)에서 "
                "지역별 거래가 많은 단지를 최대 " + str(top_n) + "곳까지 고른 참고 데이터. 최근 거래·전세가는 단지 대표 평형 기준 실거래이며 투자 권유가 아닙니다.",
        "sources": ["https://howmuchapt.com", "https://apt-info.com", "국토교통부 실거래가 공개시스템"],
        "regions": out_regions,
    }
    os.makedirs(os.path.dirname(args.out), exist_ok=True)
    with open(args.out, "w", encoding="utf-8") as fp:
        json.dump(payload, fp, ensure_ascii=False, indent=1)
    print("[4/4] 저장", args.out, "지역", len(out_regions), "단지", sum(len(v) for v in out_regions.values()))


if __name__ == "__main__":
    main()
