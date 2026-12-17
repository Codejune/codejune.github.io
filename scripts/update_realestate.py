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
import http.client
import json
import os
import random
import re
import ssl
import sys
import threading
import time
import urllib.parse
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ANCHORS_PATH = os.path.join(ROOT, "scripts", "realestate_anchors.json")
GEO_PATH = os.path.join(ROOT, "realestate", "sigungu.geojson")
OUT_PATH = os.path.join(ROOT, "realestate", "data.json")
LOCAL_PATH = os.path.join(ROOT, "scripts", "realestate_local.json")
COMPLEXES_PATH = os.path.join(ROOT, "scripts", "realestate_complexes.json")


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

DEFAULT_TIMEOUT = 10      # 요청 1건이 붙잡을 수 있는 최대 시간(초)

# ---------------------------------------------------------------- helpers
# R-ONE·구글뉴스 모두 호스트당 연결 하나를 스레드별로 재사용한다.
# 요청마다 TLS 핸드셰이크를 다시 하면 488건에서 수 분이 그냥 사라진다.
_TLS = threading.local()
_SKIP_AFTER = None        # 소프트 데드라인 (time.time()) — 넘으면 신규 요청을 건너뛴다
_SKIP_LOGGED = False


def set_deadline(seconds):
    """네트워크 단계 전체에 걸리는 소프트 데드라인. 넘으면 남은 요청은 즉시 포기한다."""
    global _SKIP_AFTER
    _SKIP_AFTER = time.time() + seconds if seconds and seconds > 0 else None


def out_of_time():
    """데드라인을 넘겼으면 True (한 번만 경고)."""
    global _SKIP_LOGGED
    if _SKIP_AFTER is None or time.time() < _SKIP_AFTER:
        return False
    if not _SKIP_LOGGED:
        print("  ! 소프트 데드라인 초과 — 남은 네트워크 요청은 건너뜁니다", file=sys.stderr, flush=True)
        _SKIP_LOGGED = True
    return True


def _conns():
    conns = getattr(_TLS, "conns", None)
    if conns is None:
        conns = _TLS.conns = {}
    return conns


def _drop(host):
    conn = _conns().pop(host, None)
    if conn is not None:
        try:
            conn.close()
        except Exception:  # noqa: BLE001
            pass


def _get(url, timeout=DEFAULT_TIMEOUT, retries=2, _redirects=3):
    """GET → bytes. 스레드별 keep-alive 연결 + 짧은 재시도(백오프)."""
    parts = urllib.parse.urlsplit(url)
    host = parts.netloc
    path = parts.path + (("?" + parts.query) if parts.query else "")
    headers = {"User-Agent": UA, "Accept-Language": "ko-KR,ko;q=0.9"}
    last = None
    for attempt in range(retries + 1):
        if out_of_time():
            raise TimeoutError("soft deadline")
        conn = _conns().get(host)
        try:
            if conn is None:
                conn = http.client.HTTPSConnection(host, timeout=timeout, context=CTX)
                _conns()[host] = conn
            else:
                conn.timeout = timeout
                if conn.sock is not None:
                    conn.sock.settimeout(timeout)
            conn.request("GET", path, headers=headers)
            res = conn.getresponse()
            body = res.read()
            if res.status in (301, 302, 303, 307, 308) and res.getheader("Location"):
                _drop(host)
                if _redirects <= 0:
                    raise IOError("too many redirects")
                return _get(urllib.parse.urljoin(url, res.getheader("Location")),
                            timeout=timeout, retries=retries, _redirects=_redirects - 1)
            if res.status >= 400:
                raise IOError(f"HTTP {res.status}")
            return body
        except Exception as exc:  # noqa: BLE001 - 네트워크는 재시도 후 포기
            last = exc
            _drop(host)
            if attempt < retries:
                time.sleep(0.2 * (attempt + 1) + random.random() * 0.2)
    raise last


def week_id(dt):
    iso = dt.isocalendar()
    return f"{iso[0]}{iso[1]:02d}"


def week_shift(dt, weeks):
    return dt - timedelta(weeks=weeks)


def fmt_date(dt):
    return dt.strftime("%Y-%m-%d")


def rone(tbl, cycle, cls, start, end=None, timeout=DEFAULT_TIMEOUT, retries=2):
    params = {"STATBL_ID": tbl, "DTACYCLE_CD": cycle, "CLS_ID": cls,
              "START_WRTTIME": start, "Type": "json"}
    if end:
        params["END_WRTTIME"] = end
    url = RONE + "?" + urllib.parse.urlencode(params)
    raw = _get(url, timeout=timeout, retries=retries)
    data = json.loads(raw.decode("utf-8"))
    if "RESULT" in data:
        return []
    try:
        return data["SttsApiTblData"][1]["row"]
    except (KeyError, IndexError):
        return []



def pct_change(now, before):
    if not before:
        return None
    return round((now / before - 1) * 100, 3)


# ---------------------------------------------------------------- index
def anchor_of(series, code, tbl, anchor_week):
    """기준 주(anchorWeek)의 지수 값 — 받아 둔 시계열에 있으면 재사용, 없으면 1회 조회.

    이 조회는 지역별 워커(병렬) 안에서만 일어난다. 예전에는 data.json을 쓰는
    단일 루프에서 지역마다 2건씩 순차 요청을 날려 그것만으로도 수 분이 걸렸다.
    """
    if not anchor_week:
        return None
    for point in series:
        if point["week"] == anchor_week:
            return point["value"]
    if out_of_time():
        return None
    try:
        rows = rone(tbl, "WK", code, anchor_week, retries=1)
    except Exception:  # noqa: BLE001
        return None
    for row in rows:
        if row["WRTTIME_IDTFR_ID"] == anchor_week:
            return round(float(row["DTA_VAL"]), 4)
    return None


def load_index(region, today, anchor_week=None):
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
            print(f"  ! index {region['name']} {key}: {exc}", file=sys.stderr, flush=True)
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
            "anchorValue": anchor_of(series, code, tbl, anchor_week),
        }
        entry["yearChange"] = pct_change(latest["value"], entry["yearAgo"]) if entry["yearAgo"] else None
        if base and base["week"] == latest["week"]:
            entry["yearChange"] = None
        out[key] = entry
    return out


# ---------------------------------------------------------------- prices
def province_price_row(name, code, today):
    """시도 하나의 월간 아파트 평균가(만원/㎡) — 전세가율 KPI용."""
    start = f"{today.year}{max(today.month - 4, 1):02d}"
    row = {"sale": None, "jeonse": None, "asOf": None}
    for key, tbl in (("sale", SALE_PRICE), ("jeonse", JEONSE_PRICE)):
        try:
            rows = rone(tbl, "MM", code, start)
        except Exception as exc:  # noqa: BLE001
            print(f"  ! price {name} {key}: {exc}", file=sys.stderr, flush=True)
            rows = []
        if rows:
            last = rows[-1]
            row[key] = round(float(last["DTA_VAL"]), 2)
            row["asOf"] = last["WRTTIME_DESC"]
    if row["sale"] and row["jeonse"]:
        row["ratio"] = round(row["jeonse"] / row["sale"] * 100, 1)
    return name, row


def province_prices(today):
    """시도 월간 아파트 평균가(만원/㎡) — 전세가율 KPI용."""
    codes = {"전국": "500001", "서울": "500004", "경기": "500012", "인천": "500007"}
    return dict(province_price_row(name, code, today) for name, code in codes.items())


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
                data = json.loads(_get(url, retries=1).decode("utf-8"))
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
        raw = _get(url, timeout=DEFAULT_TIMEOUT, retries=1)
        root = ET.fromstring(raw)
    except Exception as exc:  # noqa: BLE001
        print(f"  ! news '{query}': {exc}", file=sys.stderr, flush=True)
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



# ------------------------------------------------------------ 청약·분양 공고
SUB_QUERIES = (
    "아파트 청약 분양 공고",
    "공공임대 행복주택 모집 공고",
    "구리 남양주 아파트 청약",
    "서울 아파트 청약 분양",
    "경기 아파트 분양 청약",
    "구리 아파트 청약 분양",
    "남양주 아파트 청약 분양",
    "인천 아파트 청약 분양",
)
SUB_RE = re.compile(r"청약|분양|모집|공공임대|행복주택|입주자모집|당첨|경쟁률|무순위|사전청약|공급")
PUBLIC_RE = re.compile(r"공공임대|행복주택|국민임대|LH|SH|매입임대|전세임대|청년주택")
TYPE_RULES = (
    ("공공임대", re.compile(r"공공임대|행복주택|국민임대|매입임대|전세임대|청년주택")),
    ("사전청약", re.compile(r"사전청약")),
    ("무순위", re.compile(r"무순위|줍줍")),
    ("분양", re.compile(r"분양|일반공급|특별공급")),
    ("청약", re.compile(r"청약|모집공고|입주자모집")),
)


def subscription_type(title):
    for name, rx in TYPE_RULES:
        if rx.search(title):
            return name
    return "청약"


def collect_subscriptions(anchors, days=21, items=None):
    """청약·분양·공공임대 공고를 구글뉴스 RSS에서 모아 지역·유형을 붙인다.

    items 를 주면 이미 받아 둔 기사 목록을 가공만 한다(중복 요청 금지).
    """
    if items is None:
        items = []
        with ThreadPoolExecutor(max_workers=len(SUB_QUERIES)) as pool:
            for batch in pool.map(lambda q: news_query(q, days=days), SUB_QUERIES):
                items.extend(batch)
    names = sorted({r["name"] for r in anchors}, key=len, reverse=True)
    area_of = {r["name"]: r.get("area", "") for r in anchors}
    # '청약 일정 총정리' 같은 자동 요약 글은 공고가 아니므로 뺀다.
    SKIP_RE = re.compile(r"정리|총정리|모아보기|한눈에|요약|브리핑|캘린더|일정표|계산기|방법|뜻|후기")
    AREA_RE = re.compile(r"서울|경기|인천|부산|대구|광주|대전|울산|세종|강원|충북|충남|전북|전남|경북|경남|제주")
    seen, out = set(), []
    for art in sorted(items, key=lambda a: a.get("ts", 0), reverse=True):
        title = art["title"]
        if not SUB_RE.search(title) or SKIP_RE.search(title):
            continue
        region_hit = next((n for n in names if n in title), "")
        key = re.sub(r"[^가-힣A-Za-z0-9]", "", title)[:70]
        if key in seen:
            continue
        # 지역명이나 '입주자모집공고'가 있는 실제 공고만 남긴다.
        if not region_hit and not re.search(r"모집공고|입주자모집|분양공고|청약공고", title):
            continue
        seen.add(key)
        area = area_of.get(region_hit, "")
        if not area:
            m = AREA_RE.search(title)
            area = m.group(0) if m else ""
        out.append({
            "id": key[:24],
            "title": title[:140],
            "link": art["link"],
            "source": art.get("source", ""),
            "date": art.get("date", ""),
            "region": region_hit,
            "area": area,
            "type": subscription_type(title),
            "public": bool(PUBLIC_RE.search(title)),
            "score": (2 if region_hit else 0) + (2 if re.search(r"모집공고|입주자모집", title) else 0)
                     + (1 if PUBLIC_RE.search(title) else 0) + (1 if area in ("서울", "경기", "인천") else 0),
        })
    out.sort(key=lambda x: (-x.get("score", 0), x.get("date", "")), reverse=False)
    out.sort(key=lambda x: (x.get("score", 0), x.get("date", "")), reverse=True)
    return out[:40]


def applyhome_api(api_key):
    """공공데이터포털 청약홈 분양정보 API(선택). 키가 없거나 실패하면 빈 목록."""
    if not api_key:
        return []
    url = ("https://api.odcloud.kr/api/ApplyhomeInfoDetailSvc/v1/getAPTLttotPblancDetail"
           f"?page=1&perPage=40&serviceKey={urllib.parse.quote(api_key)}")
    try:
        raw = _get(url, retries=1)
        data = json.loads(raw.decode("utf-8"))
        rows = data.get("data") or []
    except Exception as exc:  # noqa: BLE001
        print(f"  ! applyhome api: {exc}", file=sys.stderr, flush=True)
        return []
    out = []
    for row in rows:
        name = row.get("HOUSE_NM") or ""
        date = (row.get("RCRIT_PBLANC_DE") or "")[:10]
        area = row.get("SUBSCRPT_AREA_CODE_NM") or ""
        if not name:
            continue
        out.append({
            "id": re.sub(r"[^가-힣A-Za-z0-9]", "", name)[:24],
            "title": name + (" 입주자모집공고" if date else ""),
            "link": "https://www.applyhome.co.kr/",
            "source": "청약홈",
            "date": date,
            "region": "",
            "area": area,
            "type": "청약",
            "public": False,
        })
    return out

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

# ---------------------------------------------------- 대표 단지 · 주의 구역
def naver_land(name):
    return "https://m.land.naver.com/search/result/" + urllib.parse.quote(name)


def kakao_map(name):
    return "https://map.kakao.com/?q=" + urllib.parse.quote(name + " 아파트")


def insight_for(region, ratio_value, week, year, news_items, local_map):
    """수기 메모(local)가 있으면 그대로, 없으면 시세·뉴스 지표로 만든다."""
    name = region["name"]
    memo = (local_map.get("regions") or {}).get(name) or {}
    watch = []
    for item in (memo.get("hot") or []):
        watch.append({
            "name": item["name"],
            "why": item["why"],
            "tags": item.get("tags", []),
            "naver": naver_land(name + " " + item["name"]),
            "kakao": kakao_map(name + " " + item["name"]),
        })
    caution = []
    for item in (memo.get("caution") or []):
        caution.append({"name": item["name"], "why": item["why"], "basis": item.get("basis", "local")})

    # 데이터에서 자동으로 붙는 주의 신호
    if ratio_value and ratio_value >= 80:
        caution.append({
            "name": "전세가율 " + f"{ratio_value:.1f}%" + " 구간",
            "why": "전세가가 매매가의 80%를 넘습니다. 보증금을 돌려줄 여력(역전세)과 보증보험 가능 여부를 먼저 확인하세요.",
            "basis": "data",
        })
    if week is not None and week >= 0.35:
        caution.append({
            "name": "이번 주 급등 구간",
            "why": "주간 상승률이 " + f"{week:+.2f}%" + "로 단기 급등했습니다. 호가와 실거래가 차이를 확인하고 추격 매수는 신중히.",
            "basis": "data",
        })
    if year is not None and year <= -3:
        caution.append({
            "name": "1년 하락 지역",
            "why": "1년 변동 " + f"{year:+.2f}%" + ". 매도 시 회전이 느릴 수 있어 보유 기간을 길게 잡아야 합니다.",
            "basis": "data",
        })

    if not watch:
        tags = []
        if week is not None and week > 0:
            tags.append("상승")
        if ratio_value and ratio_value >= 70:
            tags.append("전세수요")
        if news_items:
            tags.append("뉴스 " + str(len(news_items)) + "건")
        watch.append({
            "name": name + " 중심 생활권",
            "why": "이 지역의 대표 단지·생활권은 네이버부동산과 카카오맵에서 바로 확인할 수 있습니다. "
                   + (f"이번 주 매매 {week:+.2f}% · " if week is not None else "")
                   + (f"전세가율 {ratio_value:.1f}% · " if ratio_value else "")
                   + "실거래가는 국토부에서 확인하세요.",
            "tags": tags,
            "naver": naver_land(name + " 아파트"),
            "kakao": kakao_map(name),
        })
    if not caution:
        caution.append({
            "name": "개별 단지·층·향 차이",
            "why": "지역 평균은 참고값입니다. 같은 구 안에서도 단지·층·향에 따라 가격과 전세가율이 크게 다르니 계약 전 등기부등본과 실거래를 확인하세요.",
            "basis": "data",
        })
    return watch[:3], caution[:4]

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--no-news", action="store_true")
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--workers", type=int, default=16,
                    help="지수·시세 병렬 워커 (기본 16, 8~16 권장)")
    ap.add_argument("--news-workers", type=int, default=8,
                    help="뉴스 RSS 병렬 워커 (구글 쪽 과부하 방지를 위해 낮게)")
    ap.add_argument("--deadline", type=float, default=240,
                    help="네트워크 단계 소프트 데드라인(초). 넘으면 남은 요청은 건너뛴다")
    ap.add_argument("--allow-partial", action="store_true",
                    help="지수 확보가 반도 안 돼도 data.json을 갱신(기본은 기존 파일 보존)")
    ap.add_argument("--out", default=OUT_PATH)
    ap.add_argument("--news-cache-hours", type=float, default=0,
                    help="이 시간 안에 받은 뉴스 캐시를 재사용 (기본 0=항상 새로)")
    args = ap.parse_args()

    started = time.time()
    today = datetime.now(KST)
    set_deadline(args.deadline)
    with open(ANCHORS_PATH, encoding="utf-8") as fp:
        anchor_meta = json.load(fp)
    local_map = {}
    if os.path.exists(LOCAL_PATH):
        with open(LOCAL_PATH, encoding="utf-8") as fp:
            local_map = json.load(fp)
    complexes_meta = {}
    complex_map = {}
    if os.path.exists(COMPLEXES_PATH):
        with open(COMPLEXES_PATH, encoding="utf-8") as fp:
            complexes_meta = json.load(fp)
        complex_map = complexes_meta.get("regions") or {}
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

    # [1~2] 모든 R-ONE 조회(지역 지수 · 기준주 값 · 시도 평균가 · 광역 지수)를
    # 한 번에 병렬로 던진다. 예전에는 지역→시도→광역을 차례로 돌면서
    # 수백 건을 사실상 순차로 기다렸다.
    anchor_week = anchor_meta.get("anchorWeek")
    metro_targets = [("서울", 50008), ("경기", 50016), ("인천", 50124),
                     ("부산", 50025), ("수도권", 50002)]
    province_codes = {"전국": "500001", "서울": "500004", "경기": "500012", "인천": "500007"}

    print(f"[1/4] 주간 지수 {len(anchors)}개 지역 + 시도 평균가 (워커 {args.workers}) …", flush=True)
    phase = time.time()
    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        index_futs = [pool.submit(load_index, r, today, anchor_week) for r in anchors]
        province_futs = {pool.submit(province_price_row, name, code, today)
                         for name, code in province_codes.items()}
        metro_futs = {name: pool.submit(load_index, {"name": name, "rebCode": code}, today, None)
                      for name, code in metro_targets}
        indexes = [f.result() for f in index_futs]
        provinces = {}
        for fut in province_futs:
            try:
                name, row = fut.result()
                provinces[name] = row
            except Exception as exc:  # noqa: BLE001
                print(f"  ! province prices: {exc}", file=sys.stderr, flush=True)
        metros = {}
        for name, fut in metro_futs.items():
            try:
                idx = fut.result()
            except Exception as exc:  # noqa: BLE001
                print(f"  ! metro {name}: {exc}", file=sys.stderr, flush=True)
                continue
            sale, jeon = idx.get("sale", {}), idx.get("jeonse", {})
            metros[name] = {
                "week": sale.get("weekChange"),
                "weekJeonse": jeon.get("weekChange"),
                "year": sale.get("yearChange"),
                "indexDate": sale.get("date"),
            }
    index_ok = sum(1 for idx in indexes if idx.get("sale", {}).get("week") is not None)
    print(f"[2/4] 지수 {index_ok}/{len(anchors)}개 지역 확보 · {time.time() - phase:.1f}s", flush=True)

    if api_key:
        print("[2b] 국토부 실거래가 갱신 …", flush=True)
        phase = time.time()
        with ThreadPoolExecutor(max_workers=args.workers) as pool:
            molit = list(pool.map(lambda r: molit_prices(r, today, api_key), anchors))
        print(f"  국토부 완료 · {time.time() - phase:.1f}s", flush=True)
    else:
        molit = [None] * len(anchors)

    print("[3/4] 뉴스 수집 …", flush=True)
    phase = time.time()
    articles = []
    cache_path = os.path.join(ROOT, "scripts", ".cache", "news.json")
    cache_ok = False
    if args.news_cache_hours > 0 and os.path.exists(cache_path):
        age_h = (time.time() - os.path.getmtime(cache_path)) / 3600
        if age_h < args.news_cache_hours:
            with open(cache_path, encoding="utf-8") as fp:
                articles = json.load(fp)
            cache_ok = True
            print(f"  캐시 사용 ({age_h:.1f}h 전, {len(articles)}건)", flush=True)
    sub_items = []
    if not args.no_news:
        # 일반 키워드 · 지역별 · 청약/분양 쿼리를 한 풀에서 한 번만 받는다
        # (예전에는 청약 쿼리를 별도로 다시 8건 순차 요청했다).
        jobs = []
        if not cache_ok:
            jobs += [("general", q) for q in GENERAL_QUERIES]
            if args.limit == 0:
                jobs += [("region", f"{r['name']} 아파트") for r in anchors]
        jobs += [("sub", q) for q in SUB_QUERIES]
        with ThreadPoolExecutor(max_workers=args.news_workers) as pool:
            batches = list(pool.map(lambda job: (job[0], news_query(job[1], days=21 if job[0] == "sub" else 7)),
                                    jobs))
        for kind, batch in batches:
            if kind == "sub":
                sub_items.extend(batch)
            elif not cache_ok:
                articles.extend(batch)
        if articles and not cache_ok:
            os.makedirs(os.path.dirname(cache_path), exist_ok=True)
            with open(cache_path, "w", encoding="utf-8") as fp:
                json.dump(articles, fp, ensure_ascii=False)
    print(f"  RSS {len(articles)}건 · {time.time() - phase:.1f}s", flush=True)

    seen = {}
    for art in articles:
        key = re.sub(r"[^가-힣A-Za-z0-9]", "", art["title"])[:60]
        if key and (key not in seen or art["ts"] > seen[key]["ts"]):
            seen[key] = art
    articles = sorted(seen.values(), key=lambda a: a["ts"], reverse=True)

    # 실시간 뉴스 피드에도 지역 뉴스와 같은 부동산 키워드 필터를 적용한다.
    # (야구·법원·지자체 행사처럼 지역명만 걸린 기사가 상단에 섞이던 문제)
    relevant_articles = [a for a in articles if is_relevant(a["title"])]
    print(f"  부동산 기사 {len(relevant_articles)}건 / 수집 {len(articles)}건", flush=True)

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

    print("[3b/4] 청약·분양 공고 수집 …", flush=True)
    phase = time.time()
    subscriptions = []
    if not args.no_news:
        try:
            subscriptions = applyhome_api(os.environ.get("DATA_GO_KR_API_KEY"))
        except Exception as exc:  # noqa: BLE001
            print(f"  ! applyhome: {exc}", file=sys.stderr, flush=True)
            subscriptions = []
        try:
            subscriptions += collect_subscriptions(anchors, items=sub_items)
        except Exception as exc:  # noqa: BLE001
            print(f"  ! subscriptions: {exc}", file=sys.stderr, flush=True)
        # id 중복 제거
        seen_sub = set()
        subscriptions = [x for x in subscriptions if not (x["id"] in seen_sub or seen_sub.add(x["id"]))][:40]
        print(f"  청약·분양 {len(subscriptions)}건 · {time.time() - phase:.1f}s", flush=True)

    print("[4/4] data.json 작성 …", flush=True)
    phase = time.time()
    regions_out = []
    for region, idx, mol in zip(anchors, indexes, molit):
        sale, jeonse = idx.get("sale", {}), idx.get("jeonse", {})
        deal = region["deal84"]
        jeon = region["jeonse84"]
        price_basis = "참고 시세 · 부동산원 주간지수 반영"

        # 기준 시점(anchorWeek) 대비 지수 변동을 가격에 반영
        # (기준주 값은 지수 수집 단계에서 지역별로 미리 받아 두었다 — 추가 요청 없음)
        if sale.get("value"):
            base_val = sale.get("anchorValue")
            if base_val:
                deal = round(deal * sale["value"] / base_val / 100) * 100
                price_basis = (f"참고 시세 · {anchor_meta['anchorDate']} 기준값에 "
                               f"부동산원 주간지수 변동 반영")
        if jeonse.get("value"):
            base_val = jeonse.get("anchorValue")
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
        hot_list, caution_list = insight_for(region, ratio, week, year, news_items, local_map)
        regions_out[-1]["hotComplexes"] = hot_list
        regions_out[-1]["cautionZones"] = caution_list
        regions_out[-1]["complexes"] = complex_map.get(region["id"], [])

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
        "complexesMeta": {
            "updatedAt": complexes_meta.get("updatedAt"),
            "note": complexes_meta.get("note"),
            "sources": complexes_meta.get("sources") or [],
        },
        "subscriptions": subscriptions,
        "subscriptionMeta": {
            "updatedAt": today.strftime("%Y-%m-%d %H:%M"),
            "queries": list(SUB_QUERIES),
            "source": "Google News RSS (청약·분양·공공임대 키워드)" + (" + 청약홈 Open API" if api_key else ""),
            "note": "개별 단지의 실시간 경쟁률·자격은 청약홈에서 확인해야 합니다. 이 목록은 기사 제목 기준 참고용입니다.",
        },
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
    # 서버가 통째로 죽은 날에 직전 정상본을 반쪽짜리로 덮어쓰지 않는다.
    coverage = payload["stats"]["indexRegions"] / max(len(regions_out), 1)
    if len(regions_out) >= 20 and coverage < 0.5 and not args.allow_partial:
        print(f"! 지수 확보 {payload['stats']['indexRegions']}/{len(regions_out)} "
              f"({coverage:.0%}) — 절반 미만이라 {args.out} 을 그대로 둡니다 "
              f"(--allow-partial 로 강제 갱신)", file=sys.stderr, flush=True)
        sys.exit(1)
    with open(args.out, "w", encoding="utf-8") as fp:
        # 브라우저가 바로 내려받는 파일이라 공백 없이 저장한다 (2.0MB → 1.5MB)
        json.dump(payload, fp, ensure_ascii=False, separators=(",", ":"))
    kb = os.path.getsize(args.out) / 1024
    print(f"✓ {args.out} ({kb:.0f}KB) 지역 {len(regions_out)} · 부동산 기사 {len(relevant_articles)} · "
          f"{payload['stats']['elapsedSec']}s", flush=True)
    print("  " + " / ".join(summary_points), flush=True)


if __name__ == "__main__":
    main()
