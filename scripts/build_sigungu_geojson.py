#!/usr/bin/env python3
"""시군구 경계 GeoJSON 빌드 — 한국부동산원 지역 목록(realestate_anchors.json)과 1:1로 맞춘 경량 경계 파일을 만든다.

  python3 scripts/build_sigungu_geojson.py

- 원본: southkorea/southkorea-maps (KOSTAT 2013 시군구 경계, simplified)
- 출력: realestate/sigungu.geojson
  각 feature 의 properties = { code: 부동산원 지역코드, name, area, center: [lng, lat] }
- 좌표는 소수점 5자리로 줄이고, 점 4개 미만 링은 버려 용량을 줄인다.
"""
import json
import os
import sys
import urllib.request

RAW_URL = ("https://raw.githubusercontent.com/southkorea/southkorea-maps/master/"
           "kostat/2013/json/skorea_municipalities_geo_simple.json")
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ANCHORS = os.path.join(ROOT, "scripts", "realestate_anchors.json")
OUT = os.path.join(ROOT, "realestate", "sigungu.geojson")
CACHE = os.path.join(ROOT, "scripts", ".cache", "sigungu_raw.json")

# KOSTAT 2013 시도 접두어 → 행정구역
PREFIX = {
    "11": "서울", "21": "부산", "22": "대구", "23": "인천", "24": "광주",
    "25": "대전", "26": "울산", "29": "세종", "31": "경기",
}
# 부동산원 지역명 접두어(인천·부산 등) 제거용
AREA_PREFIXES = ("서울", "부산", "대구", "인천", "광주", "대전", "울산", "세종")


def load_raw():
    if os.path.exists(CACHE):
        with open(CACHE, encoding="utf-8") as fp:
            return json.load(fp)
    with urllib.request.urlopen(RAW_URL, timeout=60) as res:
        data = json.load(res)
    os.makedirs(os.path.dirname(CACHE), exist_ok=True)
    with open(CACHE, "w", encoding="utf-8") as fp:
        json.dump(data, fp)
    return data


ALIAS = {"세종": "세종특별자치시"}


def geo_name(region_name, area):
    """부동산원 지역명 → KOSTAT 지오존 이름 ('성남시 분당구' -> '성남시분당구')."""
    name = region_name.replace(" ", "")
    if area != "경기" and name.startswith(area):
        name = name[len(area):]
    return ALIAS.get(name, name)


def ring_area(ring):
    s = 0.0
    for i in range(len(ring) - 1):
        x1, y1 = ring[i]
        x2, y2 = ring[i + 1]
        s += x1 * y2 - x2 * y1
    return abs(s) / 2.0


def polygon_centroid(ring):
    """링의 면적 중심. 퇴화한 경우 꼭짓점 평균."""
    a = cx = cy = 0.0
    for i in range(len(ring) - 1):
        x1, y1 = ring[i]
        x2, y2 = ring[i + 1]
        cross = x1 * y2 - x2 * y1
        a += cross
        cx += (x1 + x2) * cross
        cy += (y1 + y2) * cross
    if abs(a) < 1e-12:
        xs = [p[0] for p in ring]
        ys = [p[1] for p in ring]
        return [sum(xs) / len(xs), sum(ys) / len(ys)]
    a *= 0.5
    return [cx / (6 * a), cy / (6 * a)]


def clean_rm(ring, nd=5):
    out = []
    for pt in ring:
        p = [round(pt[0], nd), round(pt[1], nd)]
        if not out or out[-1] != p:
            out.append(p)
    if out and out[0] != out[-1]:
        out.append(out[0])
    return out


def main():
    with open(ANCHORS, encoding="utf-8") as fp:
        anchors = json.load(fp)["regions"]
    raw = load_raw()

    index = {}
    for feat in raw["features"]:
        props = feat["properties"]
        prefix = props["code"][:2]
        area = PREFIX.get(prefix)
        if not area:
            continue
        index[(area, props["name"])] = props["code"]

    features = []
    unmatched = []
    for region in anchors:
        key = (region["area"], geo_name(region["name"], region["area"]))
        code = index.get(key)
        if code is None:
            unmatched.append(region["name"])
            continue
        feat = next(f for f in raw["features"] if f["properties"]["code"] == code)
        geom = feat["geometry"]
        if geom["type"] == "Polygon":
            polys = [geom["coordinates"]]
        else:
            polys = geom["coordinates"]
        new_polys = []
        best = None
        for poly in polys:
            rings = []
            for ring in poly:
                c = clean_rm(ring)
                if len(c) >= 4:
                    rings.append(c)
            if rings:
                new_polys.append(rings)
                if best is None or ring_area(rings[0]) > ring_area(best):
                    best = rings[0]
        if not new_polys or best is None:
            unmatched.append(region["name"])
            continue
        center = [round(v, 5) for v in polygon_centroid(best)]
        features.append({
            "type": "Feature",
            "properties": {
                "code": region["rebCode"],
                "name": region["name"],
                "area": region["area"],
                "center": center,
            },
            "geometry": {"type": "MultiPolygon", "coordinates": new_polys},
        })

    out = {"type": "FeatureCollection", "features": features}
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w", encoding="utf-8") as fp:
        json.dump(out, fp, ensure_ascii=False, separators=(",", ":"))

    size = os.path.getsize(OUT) / 1024
    print(f"features={len(features)} size={size:.0f}KB out={OUT}")
    if unmatched:
        print("경계 없음:", ", ".join(unmatched), file=sys.stderr)


if __name__ == "__main__":
    main()
