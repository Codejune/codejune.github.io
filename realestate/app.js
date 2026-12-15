/* 부동산 지도 · 지역 랭킹 — 화면 동작
   데이터: realestate/data.json (매일 07:00 KST 자동 갱신, data.js 는 fallback)
   지도: 카카오 지도 SDK (행정구역 경계 폴리곤 + 가격 배지)
   계산기는 브라우저 안에서만 동작하며 어떤 값도 외부로 보내지 않습니다. */
(function () {
  "use strict";

  var CONVERT_RATE = 6.5; /* HUG 보증금 환산·시장 관행 6.5% */
  var LEGAL_CAP = 5.25;   /* 기준금리 3.25% + 2%p */
  var KAKAO_KEY = "d0538b78613af39a75d9ea4a3cd07540";
  var GEOJSON_URL = "sigungu.geojson";
  var CAT = {
    rise: { label: "상승", color: "#c9302c", cls: "tag-rise" },
    fall: { label: "조정", color: "#1a5fb4", cls: "tag-fall" },
    emerging: { label: "호재", color: "#b26a00", cls: "tag-emerging" },
    school: { label: "학군지", color: "#0b6e63", cls: "tag-school" },
    biz: { label: "상업·업무", color: "#5b4b9c", cls: "tag-biz" },
    danger: { label: "전세가율 80%+", color: "#8e1b1b", cls: "tag-danger" }
  };

  var state = {
    filter: "all",
    q: "",
    selected: null,
    rank: "hot",
    regions: [],
    byId: {},
    data: null,
    source: "loading"
  };

  /* ---------- 숫자 도우미 ---------- */
  function fmt(manwon) {
    if (manwon === null || manwon === undefined || !isFinite(manwon)) return "—";
    var v = Math.round(manwon);
    var neg = v < 0;
    v = Math.abs(v);
    var eok = Math.floor(v / 10000);
    var man = v % 10000;
    var out;
    if (eok && man) out = eok + "억 " + man.toLocaleString("ko-KR") + "만";
    else if (eok) out = eok + "억";
    else out = man.toLocaleString("ko-KR") + "만";
    return (neg ? "-" : "") + out;
  }
  function pct(v, digits) {
    if (v === null || v === undefined || !isFinite(v)) return "—";
    var d = digits === undefined ? 2 : digits;
    return (v > 0 ? "+" : "") + v.toFixed(d) + "%";
  }
  function cls(v) {
    if (v === null || v === undefined || !isFinite(v)) return "flat";
    return v > 0.0001 ? "up" : (v < -0.0001 ? "down" : "flat");
  }
  function ratio(r) {
    if (!r || !r.deal84 || !r.jeonse84) return null;
    return r.jeonse84 / r.deal84 * 100;
  }
  function monthly(r) {
    var dep = Math.round(r.jeonse84 * 0.3 / 100) * 100;
    var rent = Math.round((r.jeonse84 - dep) * CONVERT_RATE / 100 / 12);
    return { dep: dep, rent: rent };
  }
  function tagsHtml(r) {
    return (r.tags || []).map(function (t) {
      if (!CAT[t]) return "";
      if (t === "danger" && (ratio(r) || 0) < 80) return "";
      return '<span class="tag ' + CAT[t].cls + '">' + CAT[t].label + "</span>";
    }).join("");
  }
  function findRegion(id) { return state.byId[id] || null; }

  function match(r) {
    var f = state.filter;
    if (f === "danger") {
      if (!ratio(r) || ratio(r) < 65) return false;
    } else if (f !== "all") {
      if ((r.tags || []).indexOf(f) === -1) return false;
    }
    if (state.q) {
      var hay = (r.name + " " + r.area + " " + (r.headline || "") + " " + (r.pros || "")).toLowerCase();
      if (hay.indexOf(state.q.toLowerCase()) === -1) return false;
    }
    return true;
  }
  function visible() { return state.regions.filter(match); }

  /* ---------- 색 ---------- */
  function colorFor(r) {
    var w = r.week;
    if (state.filter === "danger") {
      var rt = ratio(r) || 0;
      if (rt >= 80) return "#8e1b1b";
      if (rt >= 70) return "#c0392b";
      if (rt >= 65) return "#d98880";
      return "#d7dde6";
    }
    if (state.filter !== "all") {
      if ((r.tags || []).indexOf(state.filter) === -1) return "#d7dde6";
      return CAT[state.filter].color;
    }
    if (w === null || w === undefined || !isFinite(w)) return "#9aa7b8";
    /* 변동률이 작아도 경계가 보이도록 최소 채도를 준다 */
    var strength = 0.38 + Math.min(Math.abs(w) / 0.3, 1) * 0.62;
    if (w > 0) return mix("#f0a49c", "#a31812", strength);
    if (w < 0) return mix("#a3bce6", "#14488f", strength);
    return "#9aa7b8";
  }
  function mix(a, b, t) {
    function hex(c) { return [parseInt(c.substr(1, 2), 16), parseInt(c.substr(3, 2), 16), parseInt(c.substr(5, 2), 16)]; }
    var A = hex(a), B = hex(b);
    var out = A.map(function (v, i) { return Math.round(v + (B[i] - v) * t); });
    return "rgb(" + out.join(",") + ")";
  }

  /* ---------- 데이터 로드 ---------- */
  function legacyToRegions() {
    var rows = window.REGIONS || [];
    return rows.map(function (r) {
      var c = { id: r.id, name: r.name, area: r.area, lat: r.lat, lng: r.lng,
        deal84: r.deal84, jeonse84: r.jeonse84, week: r.week, year: r.year,
        weekJeonse: null, indexDate: (window.REALESTATE_META || {}).asOf,
        tags: r.tags || [], headline: r.headline, pros: r.pros,
        news: r.news || [], newsLinks: [], newsCount: 0, hotTags: [],
        priceBasis: "data.js 정적 요약", ratio: r.deal84 ? r.jeonse84 / r.deal84 * 100 : null };
      c.rebCode = null;
      return c;
    });
  }

  function loadData() {
    var url = "data.json?t=" + Date.now();
    return fetch(url, { cache: "no-store" })
      .then(function (res) {
        if (!res.ok) throw new Error("HTTP " + res.status);
        return res.json();
      })
      .then(function (data) {
        state.source = "live";
        return data;
      })
      .catch(function (err) {
        console.warn("[realestate] data.json 로드 실패 → data.js fallback:", err.message);
        state.source = "fallback";
        return {
          updatedAtKst: (window.REALESTATE_META || {}).updated || null,
          indexAsOf: (window.REALESTATE_META || {}).asOf || null,
          summary: { headline: "정적 요약 데이터입니다", points: [] },
          kpis: (window.REALESTATE_META || {}).kpis || [],
          liveNews: [],
          regions: legacyToRegions(),
          rankings: {},
          metros: {}
        };
      });
  }

  /* ---------- 상단 배지·KPI ---------- */
  function renderHead(data) {
    var upd = document.getElementById("updated-at");
    var note = document.getElementById("updated-note");
    if (upd) {
      upd.textContent = data.updatedAtKst
        ? "데이터 갱신 " + data.updatedAtKst
        : "정적 데이터 (data.js)";
    }
    if (note) {
      var bits = [];
      if (data.source !== "fallback" && state.source === "live") bits.push("매일 07:00 자동 갱신");
      if (data.indexAsOf) bits.push("주간지수 " + data.indexAsOf + " 기준");
      if (data.stats && data.stats.articles) bits.push("기사 " + data.stats.articles.toLocaleString("ko-KR") + "건 분석");
      if (state.source === "fallback") bits.push("data.json을 불러오지 못해 정적 데이터 표시 중");
      note.textContent = bits.join(" · ");
    }
    var metaRegions = document.getElementById("meta-regions");
    if (metaRegions) metaRegions.textContent = state.regions.length + "개 지역 · 행정구역 경계";
    var metaIndex = document.getElementById("meta-index");
    if (metaIndex) metaIndex.textContent = data.indexAsOf
      ? "한국부동산원 주간지수 " + data.indexAsOf
      : "한국부동산원 통계";

    var kpiBox = document.getElementById("kpis");
    if (kpiBox) {
      kpiBox.innerHTML = (data.kpis || []).map(function (k) {
        return '<dl class="kpi"><dt>' + k.label + '</dt><dd class="' + (k.cls || "flat") + '">' +
          k.value + '<span class="sub">' + (k.sub || "") + "</span></dd></dl>";
      }).join("");
    }
    var points = document.getElementById("summary-points");
    if (points) {
      points.innerHTML = ((data.summary && data.summary.points) || []).map(function (p) {
        return "<li>" + p + "</li>";
      }).join("");
    }
    var footer = document.getElementById("footer-basis");
    if (footer && data.updatedAtKst) {
      footer.textContent = "자료: 한국부동산원 R-ONE · 구글뉴스 · " + data.updatedAtKst +
        " 갱신 · 입력값은 브라우저에만 남습니다.";
    }
    var cap = document.getElementById("table-caption");
    if (cap) {
      cap.textContent = "84㎡ 참고 시세 · 월세는 6.5% 환산값 · 단위 만원 · 주간지수 " +
        (data.indexAsOf || "—") + " 기준";
    }
  }

  /* ---------- 랭킹 ---------- */
  var RANK_META = {
    hot: { title: "요즘 뜨는 지역", note: "최근 7일 부동산 기사 수와 최신성으로 계산한 관심도입니다." },
    rising: { title: "주간 상승률 TOP", note: "한국부동산원 주간 아파트 매매가격지수의 전주 대비 변동률입니다." },
    falling: { title: "조정 폭 TOP", note: "같은 주간지수에서 하락 폭이 큰 순서입니다." },
    jeonse: { title: "전세가율 주의", note: "참고 시세 기준 전세가율이 높은 순서입니다. 80% 이상은 보증보험 가입이 어려울 수 있습니다." }
  };

  function renderRank() {
    var list = document.getElementById("rank-list");
    var note = document.getElementById("rank-note");
    if (!list) return;
    var rows = ((state.data && state.data.rankings) || {})[state.rank] || [];
    if (!rows.length) {
      list.innerHTML = '<li class="rank-empty">랭킹 데이터가 없습니다. 다음 갱신을 기다려 주세요.</li>';
      if (note) note.textContent = "";
      return;
    }
    list.innerHTML = rows.slice(0, 10).map(function (row, i) {
      var r = findRegion(row.id) || row;
      var value = "";
      if (state.rank === "hot") {
        value = (row.newsCount || r.newsCount || 0) + "건";
      } else if (state.rank === "jeonse") {
        value = (row.value !== undefined ? row.value : ratio(r)) !== null
          ? (row.value !== undefined ? row.value : ratio(r)).toFixed(1) + "%" : "—";
      } else {
        value = pct(row.value !== undefined ? row.value : r.week);
      }
      var sub = [];
      if (state.rank === "hot") {
        if ((r.hotTags || []).length) sub.push(r.hotTags.join(" · "));
        if (r.week !== null && r.week !== undefined) sub.push("매매 " + pct(r.week));
      } else if (state.rank === "jeonse") {
        sub.push("84㎡ " + fmt(r.deal84) + " / 전세 " + fmt(r.jeonse84));
      } else {
        sub.push("84㎡ " + fmt(r.deal84));
        if (r.ratio) sub.push("전세가율 " + r.ratio.toFixed(1) + "%");
      }
      var reason = row.headline || r.headline || "";
      return '<li class="rank-item">' +
        '<button type="button" class="rank-btn" data-id="' + r.id + '">' +
        '<span class="rk">' + (i + 1) + "</span>" +
        '<span class="nm">' + r.name +
        '<em class="area">' + (r.area || "") + "</em>" +
        '<span class="why">' + reason + "</span>" +
        "</span>" +
        '<span class="val ' + cls(row.value !== undefined && state.rank !== "jeonse" ? row.value : null) + '">' + value + "</span>" +
        '<span class="sub">' + sub.join(" · ") + "</span>" +
        "</button></li>";
    }).join("");
    if (note) note.textContent = (RANK_META[state.rank] || {}).note || "";
  }

  function bindRankTabs() {
    var tabs = document.querySelectorAll("[data-rank]");
    tabs.forEach(function (tab) {
      tab.addEventListener("click", function () {
        state.rank = tab.getAttribute("data-rank");
        tabs.forEach(function (t) { t.setAttribute("aria-selected", t === tab ? "true" : "false"); });
        renderRank();
      });
    });
    var list = document.getElementById("rank-list");
    if (list) {
      list.addEventListener("click", function (e) {
        var btn = e.target.closest ? e.target.closest(".rank-btn") : null;
        if (!btn) return;
        selectRegion(btn.getAttribute("data-id"), true);
        var mapSec = document.getElementById("map");
        if (mapSec) mapSec.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    }
  }

  /* ---------- 뉴스 피드 ---------- */
  function renderNews(data) {
    var feed = document.getElementById("news-feed");
    if (!feed) return;
    var items = data.liveNews || [];
    if (!items.length) {
      feed.innerHTML = '<li class="rank-empty">뉴스를 불러오지 못했습니다. 잠시 후 새로고침해 주세요.</li>';
      return;
    }
    feed.innerHTML = items.slice(0, 24).map(function (n) {
      var when = (n.date || "").slice(5, 16).replace(/-/g, ".");
      return '<li class="news-item"><a href="' + n.link + '" target="_blank" rel="noopener noreferrer">' +
        '<span class="t">' + n.title + "</span>" +
        '<span class="m">' + (n.source || "") + " · " + when + "</span></a></li>";
    }).join("");
  }

  /* ---------- 목록·상세 ---------- */
  var listEl, countEl, detailEl;

  function renderList() {
    if (!listEl) return;
    var rows = visible().slice().sort(function (a, b) {
      var wa = a.week === null || a.week === undefined ? -99 : a.week;
      var wb = b.week === null || b.week === undefined ? -99 : b.week;
      return wb - wa;
    });
    if (countEl) countEl.textContent = rows.length + "개 지역";
    if (!rows.length) {
      listEl.innerHTML = '<li style="padding:14px;color:var(--text-3);font-size:.88rem;">조건에 맞는 지역이 없습니다. 검색어나 필터를 바꿔 보세요.</li>';
      return;
    }
    listEl.innerHTML = rows.map(function (r) {
      var rt = ratio(r);
      return '<li><button class="region-btn" type="button" data-id="' + r.id + '" aria-current="' +
        (state.selected === r.id ? "true" : "false") + '">' +
        '<span class="nm">' + r.name + tagsHtml(r) + "</span>" +
        '<span class="pct ' + cls(r.week) + '">' + pct(r.week) + "</span>" +
        '<span class="meta">84㎡ ' + fmt(r.deal84) + " · 전세가율 " + (rt ? rt.toFixed(1) : "—") + "%</span>" +
        "</button></li>";
    }).join("");
  }

  function renderDetail() {
    if (!detailEl) return;
    var r = findRegion(state.selected);
    if (!r) {
      detailEl.innerHTML = '<p class="detail-empty">지도에서 지역을 클릭하거나 아래 목록에서 골라 주세요. 매매·전세 시세와 전세가율, 최근 이슈를 한 화면에서 볼 수 있습니다.</p>';
      return;
    }
    var rt = ratio(r), m = monthly(r);
    var barCls = rt >= 80 ? "danger" : rt >= 70 ? "warn" : "";
    var yearly = r.year === null || r.year === undefined ? "—" : pct(r.year, 1);
    var news = r.newsLinks && r.newsLinks.length
      ? '<ul class="news">' + r.newsLinks.slice(0, 3).map(function (n) {
          return '<li><a href="' + n.link + '" target="_blank" rel="noopener noreferrer">' + n.title + "</a>" +
            '<span class="src">' + (n.source || "") + " " + (n.date || "").slice(5, 10).replace(/-/g, ".") + "</span></li>";
        }).join("") + "</ul>"
      : '<ul class="news">' + (r.news || []).map(function (n) { return "<li>" + n + "</li>"; }).join("") + "</ul>";

    detailEl.innerHTML =
      "<h3>" + r.name + tagsHtml(r) + "</h3>" +
      '<p class="sub">' + (r.area || "") + (r.indexDate ? " · 주간지수 " + r.indexDate : "") +
      (r.headline ? " · " + r.headline : "") + "</p>" +
      '<div class="price-grid">' +
      "<div><span>84㎡ 매매</span><b>" + fmt(r.deal84) + "</b></div>" +
      "<div><span>84㎡ 전세</span><b>" + fmt(r.jeonse84) + "</b></div>" +
      "<div><span>84㎡ 월세(환산)</span><b>" + (r.jeonse84 ? fmt(m.dep) + " / " + m.rent + "만" : "—") + "</b></div>" +
      "</div>" +
      '<div class="price-grid">' +
      "<div><span>59㎡ 매매</span><b>" + (r.deal84 ? fmt(r.deal84 * 0.76) : "—") + "</b></div>" +
      "<div><span>59㎡ 전세</span><b>" + (r.jeonse84 ? fmt(r.jeonse84 * 0.78) : "—") + "</b></div>" +
      "<div><span>평당(전용)</span><b>" + (r.deal84 ? Math.round(r.deal84 / 25.41).toLocaleString("ko-KR") + "만" : "—") + "</b></div>" +
      "</div>" +
      (rt ? '<div><span style="font-size:.76rem;color:var(--text-3);">전세가율 ' + rt.toFixed(1) + '%</span>' +
        '<div class="ratio-bar" role="img" aria-label="전세가율 ' + rt.toFixed(1) + '퍼센트"><i class="' + barCls +
        '" style="width:' + Math.min(rt, 100) + '%"></i></div></div>' : "") +
      "<dl>" +
      '<dt>1주 변동</dt><dd class="' + cls(r.week) + '">' + pct(r.week) + "</dd>" +
      "<dt>1년 변동</dt><dd class=\"" + (r.year === null || r.year === undefined ? "flat" : cls(r.year)) + "\">" + yearly + "</dd>" +
      '<dt>매매−전세 갭</dt><dd>' + (r.deal84 ? fmt(r.deal84 - r.jeonse84) : "—") + "</dd>" +
      "</dl>" +
      ((r.hotTags || []).length ? '<p class="chips-line">' + r.hotTags.map(function (t) {
        return '<span class="mini-chip">' + t + "</span>";
      }).join("") + "</p>" : "") +
      news +
      (r.pros ? '<p class="sub" style="margin-top:10px;">' + r.pros + "</p>" : "") +
      '<a class="more-link" href="https://rt.molit.go.kr/" target="_blank" rel="noopener">국토부 실거래가에서 실제 거래 확인 →</a>';
  }

  /* ---------- 표 ---------- */
  function buildTable() {
    var tbody = document.getElementById("region-tbody");
    if (!tbody) return;
    var rows = state.regions.slice().sort(function (a, b) { return (ratio(b) || 0) - (ratio(a) || 0); });
    tbody.innerHTML = rows.map(function (r) {
      var rt = ratio(r), m = r.jeonse84 ? monthly(r) : null;
      return "<tr>" +
        '<td class="nm"><button type="button" class="link-btn" data-id="' + r.id + '">' + r.name + "</button></td>" +
        "<td>" + fmt(r.deal84) + "</td>" +
        "<td>" + fmt(r.jeonse84) + "</td>" +
        "<td>" + (m ? fmt(m.dep) + " / " + m.rent + "만" : "—") + "</td>" +
        "<td>" + (rt ? rt.toFixed(1) + "%" : "—") + "</td>" +
        '<td class="' + cls(r.week) + '">' + pct(r.week) + "</td>" +
        '<td class="' + (r.year === null || r.year === undefined ? "flat" : cls(r.year)) + '">' +
        (r.year === null || r.year === undefined ? "—" : pct(r.year, 1)) + "</td>" +
        '<td class="tags">' + tagsHtml(r) + "</td>" +
        "</tr>";
    }).join("");
    tbody.addEventListener("click", function (e) {
      var btn = e.target.closest ? e.target.closest(".link-btn") : null;
      if (!btn) return;
      selectRegion(btn.getAttribute("data-id"), true);
      var mapSec = document.getElementById("map");
      if (mapSec) mapSec.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  }

  /* ================= 카카오 지도 ================= */
  var MapView = {
    map: null,
    polygons: {},
    badges: {},
    tempMarker: null,
    centers: {},
    ready: false
  };

  function initMap() {
    var el = document.getElementById("map-canvas");
    if (!el) return;
    if (!(window.kakao && window.kakao.maps)) {
      mapFallback(el, "카카오 지도 SDK를 불러오지 못했습니다.");
      return;
    }
    try {
      kakao.maps.load(function () {
        MapView.map = new kakao.maps.Map(el, {
          center: new kakao.maps.LatLng(37.52, 127.05),
          level: 9
        });
        MapView.places = new kakao.maps.services.Places();
        MapView.geocoder = new kakao.maps.services.Geocoder();
        MapView.ready = true;
        loadGeoJson();
        kakao.maps.event.addListener(MapView.map, "zoom_changed", toggleBadges);
        kakao.maps.event.addListener(MapView.map, "click", function () {
          /* 빈 곳 클릭: 선택 유지 */
        });
      });
    } catch (err) {
      mapFallback(el, "카카오 지도를 초기화하지 못했습니다. (" + err.message + ")");
    }
  }

  function mapFallback(el, msg) {
    el.innerHTML = '<div class="map-fallback">' + msg +
      '<br>아래 목록·랭킹·표에서 지역별 시세를 확인할 수 있습니다.</div>';
    el.classList.add("is-fallback");
    var hint = document.getElementById("map-hint");
    if (hint) hint.hidden = true;
  }

  function loadGeoJson() {
    fetch(GEOJSON_URL, { cache: "force-cache" })
      .then(function (r) { return r.json(); })
      .then(function (geo) {
        MapView.geo = geo;
        geo.features.forEach(function (f) {
          var code = String(f.properties.code);
          MapView.centers[code] = f.properties.center;
        });
        drawPolygons();
      })
      .catch(function (err) {
        console.warn("[realestate] geojson 로드 실패", err);
        mapFallback(document.getElementById("map-canvas"), "행정구역 경계를 불러오지 못했습니다.");
      });
  }

  function pathsOf(feature) {
    var polys = feature.geometry.type === "Polygon" ? [feature.geometry.coordinates] : feature.geometry.coordinates;
    return polys.map(function (poly) {
      return poly.map(function (ring) {
        return ring.map(function (pt) { return new kakao.maps.LatLng(pt[1], pt[0]); });
      });
    }).reduce(function (acc, cur) { return acc.concat(cur); }, []);
  }

  /* 경계선을 흰색으로 두면 카카오 지도 밝은 배경 위에서 구역이 사라져 보인다.
     그래서 테두리는 변동 방향별 진한 색, 채우기는 지도 도로가 비칠 만큼만 옅게 준다. */
  var POLY = {
    weight: 2.2, hoverWeight: 3.2, selectedWeight: 3.8,
    fill: 0.42, fillHover: 0.55, fillSelected: 0.60
  };

  function strokeFor(r) {
    if (state.filter === "danger") return "#7f1d1d";
    if (state.filter !== "all" && CAT[state.filter]) return CAT[state.filter].color;
    var w = r.week;
    if (w === null || w === undefined || !isFinite(w)) return "#0f766e";
    if (w > 0.0001) return "#dc2626";
    if (w < -0.0001) return "#2563eb";
    return "#0f766e";
  }

  function paintPolygon(r) {
    var poly = MapView.polygons[r.id];
    if (!poly) return;
    var shown = match(r);
    if (!shown) {
      poly.setMap(null);
      return;
    }
    poly.setMap(MapView.map);
    if (r.id === state.selected) {
      poly.setOptions({
        strokeColor: "#111827", strokeWeight: POLY.selectedWeight, strokeOpacity: 1,
        fillColor: colorFor(r), fillOpacity: POLY.fillSelected
      });
      poly.setZIndex(5);
    } else {
      poly.setOptions({
        strokeColor: strokeFor(r), strokeWeight: POLY.weight, strokeOpacity: 0.92,
        fillColor: colorFor(r), fillOpacity: POLY.fill
      });
      poly.setZIndex(1);
    }
  }

  function drawPolygons() {
    if (!MapView.ready || !MapView.geo) return;
    MapView.geo.features.forEach(function (f) {
      var code = String(f.properties.code);
      var region = state.regions.filter(function (r) { return String(r.rebCode) === code; })[0];
      if (!region) return;
      var path = pathsOf(f);
      var polygon = new kakao.maps.Polygon({
        map: null,
        path: path,
        strokeWeight: POLY.weight,
        strokeColor: strokeFor(region),
        strokeOpacity: 0.92,
        fillColor: colorFor(region),
        fillOpacity: POLY.fill
      });
      polygon.__regionId = region.id;
      kakao.maps.event.addListener(polygon, "mouseover", function () {
        if (!match(region)) return;
        polygon.setOptions({ fillOpacity: POLY.fillHover, strokeWeight: POLY.hoverWeight, strokeOpacity: 1 });
      });
      kakao.maps.event.addListener(polygon, "mouseout", function () {
        paintPolygon(region);
      });
      kakao.maps.event.addListener(polygon, "click", function () {
        selectRegion(region.id, false);
      });
      MapView.polygons[region.id] = polygon;
    });
    recolorPolygons();
  }

  function recolorPolygons() {
    state.regions.forEach(paintPolygon);
    highlightSelected();
    toggleBadges();
  }

  function badgeHtml(r) {
    var v = state.filter === "danger" ? (ratio(r) ? ratio(r).toFixed(1) + "%" : "—")
      : pct(r.week);
    return '<button type="button" class="map-badge ' + cls(r.week) + '" data-id="' + r.id + '">' +
      "<b>" + r.name.replace(/시$/, "") + "</b><span>" + v + "</span></button>";
  }

  function badgePriority(a, b) {
    return Math.abs(b.week || 0) - Math.abs(a.week || 0);
  }

  function toggleBadges() {
    if (!MapView.ready) return;
    var level = MapView.map.getLevel();
    /* 줌아웃 상태에서 배지가 겹치지 않도록 단계별로 개수를 줄인다 */
    var limit = level >= 11 ? 0 : level === 10 ? 8 : level === 9 ? 18 : level === 8 ? 45 : 999;
    var focus = MsgFocus();
    var pool = state.regions.filter(match).slice().sort(badgePriority);
    var allowed = {};
    pool.slice(0, limit).forEach(function (r) { allowed[r.id] = true; });
    state.regions.forEach(function (r) {
      var center = MapView.centers[String(r.rebCode)] || (r.lat && r.lng ? [r.lng, r.lat] : null);
      if (!center) return;
      var badge = MapView.badges[r.id];
      var want = allowed[r.id] || r.id === focus;
      if (want && !badge) {
        var content = document.createElement("div");
        content.className = "map-badge-wrap";
        content.innerHTML = badgeHtml(r);
        content.addEventListener("click", function (e) {
          var btn = e.target.closest(".map-badge");
          if (btn) selectRegion(btn.getAttribute("data-id"), false);
        });
        badge = new kakao.maps.CustomOverlay({
          position: new kakao.maps.LatLng(center[1], center[0]),
          content: content,
          yAnchor: 0.5,
          xAnchor: 0.5,
          zIndex: 3
        });
        MapView.badges[r.id] = badge;
        if (want) badge.setMap(MapView.map);
      } else if (badge) {
        badge.setMap(want ? MapView.map : null);
      }
    });
  }
  function MsgFocus() { return state.selected; }

  function ensureVisible(region) {
    if (!MapView.ready) return false;
    var poly = MapView.polygons[region.id];
    if (poly) {
      var bounds = poly.getBounds();
      if (bounds) MapView.map.setBounds(bounds);
      return true;
    }
    var center = MapView.centers[String(region.rebCode)];
    if (center) {
      MapView.map.setCenter(new kakao.maps.LatLng(center[1], center[0]));
      MapView.map.setLevel(7);
      return true;
    }
    if (region.lat && region.lng) {
      MapView.map.setCenter(new kakao.maps.LatLng(region.lat, region.lng));
      MapView.map.setLevel(7);
      return true;
    }
    return false;
  }

  function highlightSelected() {
    state.regions.forEach(paintPolygon);
  }

  function selectRegion(id, pan) {
    state.selected = id;
    var r = findRegion(id);
    renderList();
    renderDetail();
    if (MapView.ready && r) {
      if (pan) ensureVisible(r);
      highlightSelected();
      toggleBadges();
    }
    var d = document.getElementById("detail-panel");
    if (pan && d && window.matchMedia("(max-width: 900px)").matches) {
      d.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }

  /* ---------- 검색 (지역 + 카카오 장소/주소) ---------- */
  function bindSearch() {
    var input = document.getElementById("region-search");
    if (!input) return;
    var hint = document.getElementById("map-hint");

    input.addEventListener("input", function () {
      state.q = input.value.trim();
      renderList();
      recolorPolygons();
    });

    input.addEventListener("keydown", function (e) {
      if (e.key !== "Enter") return;
      e.preventDefault();
      var q = input.value.trim();
      if (!q) return;
      var target = findInRegions(q);
      if (target) {
        selectRegion(target.id, true);
        if (hint) hint.textContent = "‘" + target.name + "’ 지역을 열었습니다.";
        return;
      }
      searchOutside(q);
    });
  }

  function findInRegions(q) {
    var flat = q.replace(/\s/g, "");
    if (!flat) return null;
    var exact = state.regions.filter(function (r) { return r.name.replace(/\s/g, "") === flat; })[0];
    if (exact) return exact;
    var loose = state.regions.filter(function (r) {
      return r.name.replace(/\s/g, "").indexOf(flat) !== -1;
    });
    if (loose.length === 1) return loose[0];
    if (loose.length > 1) {
      loose.sort(function (a, b) { return a.name.length - b.name.length; });
      return loose[0];
    }
    // "인창동"처럼 하위 행정동 이름이 지역명에 포함된 경우 (예: 구리시 인창동)
    return null;
  }

  function searchOutside(q) {
    var hint = document.getElementById("map-hint");
    if (!MapView.ready) {
      if (hint) hint.textContent = "지도가 준비되지 않아 ‘" + q + "’ 위치를 찾을 수 없습니다.";
      return;
    }
    MapView.places.keywordSearch(q, function (data, status) {
      if (status === kakao.maps.services.Status.OK && data.length) {
        var place = data[0];
        moveTo(parseFloat(place.y), parseFloat(place.x), place.place_name);
        return;
      }
      MapView.geocoder.addressSearch(q, function (result, st) {
        if (st === kakao.maps.services.Status.OK && result.length) {
          moveTo(parseFloat(result[0].y), parseFloat(result[0].x), q);
        } else if (hint) {
          hint.textContent = "‘" + q + "’ 위치를 찾지 못했습니다. 동·역·단지 이름으로 다시 검색해 보세요.";
        }
      });
    }, { size: 1 });
  }

  function moveTo(lat, lng, label) {
    var pos = new kakao.maps.LatLng(lat, lng);
    MapView.map.setCenter(pos);
    if (MapView.map.getLevel() > 6) MapView.map.setLevel(5);
    if (MapView.tempMarker) MapView.tempMarker.setMap(null);
    var content = document.createElement("div");
    content.className = "map-pin";
    content.textContent = label;
    MapView.tempMarker = new kakao.maps.CustomOverlay({
      position: pos, content: content, yAnchor: 1, zIndex: 5
    });
    MapView.tempMarker.setMap(MapView.map);
    var hint = document.getElementById("map-hint");
    /* 동·역·단지로 이동해도 그 지점이 속한 행정구역 경계를 바로 강조한다 */
    var inside = regionAt(lat, lng);
    if (inside) {
      selectRegion(inside.id, false);
      if (hint) hint.textContent = "‘" + label + "’은(는) " + inside.name + " 안에 있습니다 · 경계를 강조했습니다.";
      return;
    }
    if (hint) hint.textContent = "‘" + label + "’ 위치로 이동했습니다. (지역 데이터 없음)";
  }

  /* 지도 좌표가 어느 폴리곤 안에 있는지 (레이·캐스팅) */
  function ringContains(ring, x, y) {
    var inside = false;
    for (var i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      var xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1];
      if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }

  function regionAt(lat, lng) {
    if (!MapView.geo) return null;
    var code = null;
    MapView.geo.features.some(function (f) {
      var polys = f.geometry.type === "Polygon" ? [f.geometry.coordinates] : f.geometry.coordinates;
      var hit = polys.some(function (rings) {
        if (!ringContains(rings[0], lng, lat)) return false;
        return !rings.slice(1).some(function (hole) { return ringContains(hole, lng, lat); });
      });
      if (hit) code = String(f.properties.code);
      return hit;
    });
    if (!code) return null;
    return state.regions.filter(function (r) { return String(r.rebCode) === code; })[0] || null;
  }

  function fillDatalist() {
    var dl = document.getElementById("region-options");
    if (!dl) return;
    dl.innerHTML = state.regions.map(function (r) {
      return '<option value="' + r.name + '"></option>';
    }).join("");
  }

  /* ================= 계산기 (기존 로직 유지) ================= */
  var jc = {
    price: document.getElementById("j-price"),
    gongsi: document.getElementById("j-gongsi"),
    deposit: document.getElementById("j-deposit"),
    prior: document.getElementById("j-prior"),
    type: document.getElementById("j-type"),
    region: document.getElementById("j-region"),
    insurance: document.getElementById("j-insurance"),
    landlord: document.getElementById("j-landlord"),
    out: document.getElementById("j-result")
  };

  function numInput(el, fallback) {
    if (!el) return fallback || 0;
    var v = parseFloat(String(el.value).replace(/,/g, ""));
    return isFinite(v) && v >= 0 ? v : (fallback || 0);
  }
  function updateHints() {
    var map = { "j-price-hint": jc.price, "j-gongsi-hint": jc.gongsi, "j-deposit-hint": jc.deposit, "j-prior-hint": jc.prior };
    Object.keys(map).forEach(function (id) {
      var el = document.getElementById(id);
      if (el && map[id]) el.textContent = "= " + fmt(numInput(map[id], 0));
    });
  }

  function calcJeonse() {
    if (!jc.out) return;
    var basis = document.querySelector('input[name="j-basis"]:checked');
    var isGongsi = basis && basis.value === "gongsi";
    var price = numInput(jc.price, 0);
    var gongsi = numInput(jc.gongsi, 0);
    var deposit = numInput(jc.deposit, 0);
    var prior = numInput(jc.prior, 0);
    var type = jc.type ? jc.type.value : "apt";
    var region = jc.region ? jc.region.value : "metro";
    var insurance = jc.insurance ? jc.insurance.value : "none";
    var landlord = jc.landlord ? jc.landlord.checked : false;

    if (deposit <= 0) {
      jc.out.innerHTML = '<p class="detail-empty">전세보증금을 입력하면 위험도를 계산합니다. 입력한 값은 브라우저 밖으로 전송되지 않습니다.</p>';
      return;
    }
    var housingPrice = isGongsi ? gongsi * 1.4 : price;
    if (!housingPrice) {
      jc.out.innerHTML = '<p class="detail-empty">매매시세 또는 공시가격을 입력해 주세요.</p>';
      return;
    }
    var housingValue = housingPrice * 0.9;
    var limit = housingValue - prior;
    var priorCap = housingValue * 0.6;
    var depositLimit = region === "metro" ? 70000 : 50000;
    var combined = deposit + prior;
    var hugRatio = combined / housingPrice * 100;
    var jeonseRatio = deposit / housingPrice * 100;
    var line126 = (isGongsi && gongsi > 0) ? gongsi * 1.26 : null;

    var reasons = [];
    var score = 0;
    if (hugRatio >= 100) { score += 55; reasons.push("보증금과 선순위 채권의 합이 주택가격을 넘습니다. 남는 담보가 없어 보증금 회수가 어려운 구조입니다."); }
    else if (hugRatio >= 90) { score += 40; reasons.push("보증금+선순위가 주택가격의 90%를 넘어 HUG·HF 보증보험 가입이 되지 않습니다."); }
    else if (hugRatio >= 80) { score += 25; reasons.push("보증금+선순위가 주택가격의 80%를 넘습니다. 집값이 10%만 내려도 위험 구간에 들어갑니다."); }
    else if (hugRatio >= 70) { score += 10; reasons.push("보증금+선순위가 주택가격의 70%를 넘습니다. 시세 하락 시 여유가 크지 않습니다."); }

    if (prior > priorCap) { score += 20; reasons.push("선순위 근저당이 주택가액(주택가격×90%)의 60%를 넘어 보증보험 가입이 불가능합니다."); }
    if (deposit > limit) { score += 15; reasons.push("보증금이 보증한도(" + fmt(limit) + ")를 " + fmt(deposit - limit) + " 초과합니다."); }
    if (insurance === "none") { score += 12; reasons.push("보증보험에 가입하지 않은 상태입니다. HUG·HF·SGI 가입 가능 여부를 먼저 확인하세요."); }
    if (type === "villa") { score += 6; reasons.push("연립·다세대는 공시가격×140%가 기준이라 시세와 차이가 큰 경우가 많습니다."); }
    if (type === "office") { score += 4; reasons.push("주거용 오피스텔은 시세 하한가·기준시가로 평가돼 한도가 낮게 나올 수 있습니다."); }
    if (type === "single") { score += 5; reasons.push("단독·다가구는 다른 세입자의 선순위 보증금까지 합산해 심사합니다."); }
    if (landlord) { score += 20; reasons.push("임대인 체납·보증금 미반환 이력이 있으면 보증보험 가입이 거절됩니다."); }
    if (deposit > depositLimit) { score += 10; reasons.push("보증금이 " + (region === "metro" ? "수도권 7억" : "수도권 외 5억") + "을 넘어 보증보험 대상이 아닙니다."); }

    score = Math.min(score, 100);
    var level = score >= 55 ? "danger" : score >= 25 ? "warn" : "safe";
    var levelText = level === "danger" ? "위험" : level === "warn" ? "주의" : "안전";
    var levelMsg = level === "danger"
      ? "지금 조건은 보증금을 돌려받지 못할 위험이 큰 편입니다. 계약 전에 반드시 재검토하세요."
      : level === "warn"
        ? "위험 신호가 일부 있습니다. 등기부등본과 보증보험 가입 가능 여부를 확인한 뒤 진행하세요."
        : "수치상 위험도가 낮습니다. 다만 서류 확인과 보증보험 가입은 별도로 챙기세요.";

    var eligible = (deposit <= limit) && (prior <= priorCap) && (deposit <= depositLimit);
    var ratioCls = jeonseRatio >= 80 ? "danger" : jeonseRatio >= 70 ? "warn" : "";

    jc.out.innerHTML =
      '<div class="verdict ' + level + '"><div class="lvl">' + levelText + '<small>위험도 ' + score + "/100</small></div><p>\"" + levelMsg + "\"</p></div>" +
      '<div class="res-grid">' +
      "<div><span>" + (isGongsi ? "전세가율(공시가×140% 기준)" : "전세가율(시세 기준)") + "</span><b>" + jeonseRatio.toFixed(1) + "%</b></div>" +
      "<div><span>선순위 포함 비율</span><b>" + hugRatio.toFixed(1) + "%</b></div>" +
      "<div><span>HUG 예상 보증한도</span><b>" + fmt(Math.max(limit, 0)) + "</b></div>" +
      "<div><span>보증보험 가입</span><b class=\"" + (eligible ? "badge-ok" : "badge-no") + "\">" + (eligible ? "가능" : "불가") + "</b></div>" +
      (line126 !== null ? "<div><span>126% 룰 기준선</span><b>" + fmt(line126) + "</b></div>" : "") +
      "<div><span>매매−전세 갭</span><b>" + fmt(Math.max(price - deposit, 0)) + "</b></div>" +
      "</div>" +
      '<div class="ratio-bar" role="img" aria-label="전세가율 ' + jeonseRatio.toFixed(1) + '퍼센트"><i class="' + ratioCls + '" style="width:' + Math.min(jeonseRatio, 100) + '%"></i></div>' +
      (reasons.length ? '<ul class="reasons">' + reasons.map(function (x) { return "<li>" + x + "</li>"; }).join("") + "</ul>"
        : '<p class="note-line">걸리는 항목이 없습니다. 등기부등본 갑구(권리침해)·을구(근저당), 건축물대장, 임대인 체납은 서류로 확인하세요.</p>') +
      (isGongsi ? '<p class="note-line">공시가격 기준: 공시가격 × 140% = 주택가격, × 90% = 보증한도(공시가격의 126%). 아파트는 KB시세가 먼저 적용됩니다.</p>' : "");
    updateHints();
  }

  function calcConvert() {
    var mode = document.querySelector('input[name="c-mode"]:checked');
    var toMonthly = !mode || mode.value === "toMonthly";
    var jeonse = numInput(document.getElementById("c-jeonse"), 0);
    var mdep = numInput(document.getElementById("c-deposit"), 0);
    var rent = numInput(document.getElementById("c-rent"), 0);
    var rate = numInput(document.getElementById("c-rate"), CONVERT_RATE);
    var out = document.getElementById("c-result");
    if (!out) return;

    var html = "";
    if (rate > LEGAL_CAP) {
      html += '<p class="note-line" style="color:var(--hope);font-weight:600;">입력한 전환율 ' + rate.toFixed(2) + "%는 법정 상한(기준금리 3.25% + 2%p = " + LEGAL_CAP.toFixed(2) + "%)을 넘습니다. 초과분은 임차인이 거절할 수 있습니다.</p>";
    }
    if (toMonthly) {
      if (jeonse <= 0) { out.innerHTML = '<p class="detail-empty">전세보증금을 입력해 주세요.</p>'; return; }
      var base = jeonse - mdep;
      var monthly = base * rate / 100 / 12;
      html += '<div class="res-grid">' +
        "<div><span>환산 월세</span><b>" + Math.round(monthly).toLocaleString("ko-KR") + "만원</b></div>" +
        "<div><span>보증금 차액</span><b>" + fmt(base) + "</b></div>" +
        "<div><span>연 환산</span><b>" + fmt(monthly * 12) + "</b></div>" +
        "<div><span>적용 전환율</span><b>" + rate.toFixed(2) + "%</b></div>" +
        "</div>" +
        '<p class="note-line">월세 = (전세보증금 − 월세보증금) × 전환율 ÷ 12. 실제 계약에서는 관리비·수선비 부담을 따로 확인하세요.</p>';
    } else {
      if (rent <= 0) { out.innerHTML = '<p class="detail-empty">월세를 입력해 주세요.</p>'; return; }
      var converted = mdep + rent * 12 / rate * 100;
      html += '<div class="res-grid">' +
        "<div><span>전세 환산 보증금</span><b>" + fmt(converted) + "</b></div>" +
        "<div><span>월세 연 환산</span><b>" + fmt(rent * 12) + "</b></div>" +
        "<div><span>적용 전환율</span><b>" + rate.toFixed(2) + "%</b></div>" +
        "<div><span>월세보증금</span><b>" + fmt(mdep) + "</b></div>" +
        "</div>" +
        '<p class="note-line">전세 환산 = 월세보증금 + 월세 × 12 ÷ 전환율. 보증보험 가입 한도도 같은 방식으로 환산합니다.</p>';
    }
    out.innerHTML = html;
  }

  function calcYield() {
    var price = numInput(document.getElementById("y-price"), 0);
    var deposit = numInput(document.getElementById("y-deposit"), 0);
    var rent = numInput(document.getElementById("y-rent"), 0);
    var loan = numInput(document.getElementById("y-loan"), 0);
    var rate = numInput(document.getElementById("y-rate"), 4.0);
    var costPct = numInput(document.getElementById("y-cost"), 1.5);
    var out = document.getElementById("y-result");
    if (!out) return;
    if (price <= 0) { out.innerHTML = '<p class="detail-empty">매매가를 입력해 주세요.</p>'; return; }

    var annualRent = rent * 12;
    var annualInterest = loan * rate / 100;
    var gross = annualRent / price * 100;
    var equity = price - deposit - loan + price * costPct / 100;
    var net = annualRent - annualInterest;
    var netYield = equity > 0 ? net / equity * 100 : 0;
    var cash = rent - annualInterest / 12;
    var jr = deposit / price * 100;

    out.innerHTML =
      '<div class="res-grid">' +
      "<div><span>표면 임대수익률</span><b>" + gross.toFixed(2) + "%</b></div>" +
      "<div><span>실투자금</span><b>" + fmt(equity) + "</b></div>" +
      "<div><span>레버리지 수익률</span><b>" + netYield.toFixed(2) + "%</b></div>" +
      "<div><span>월 현금흐름</span><b class=\"" + (cash >= 0 ? "up" : "down") + "\">" + fmt(cash) + "</b></div>" +
      "<div><span>연 이자</span><b>" + fmt(annualInterest) + "</b></div>" +
      "<div><span>전세가율</span><b>" + jr.toFixed(1) + "%</b></div>" +
      "</div>" +
      '<p class="note-line">표면 수익률 = 월세×12 ÷ 매매가, 레버리지 수익률 = (월세×12 − 이자) ÷ 실투자금. 취득세·중개보수 ' + costPct.toFixed(1) + "%와 공실·수선비는 반영하지 않았습니다.</p>" +
      (jr >= 80 ? '<p class="note-line" style="color:var(--rise);">전세가율이 80%를 넘습니다. 보증금 반환 위험과 담보 여력을 함께 보세요.</p>' : "");
  }

  function bindCalculators() {
    ["input", "change"].forEach(function (ev) {
      document.querySelectorAll("#jeonse-form input, #jeonse-form select").forEach(function (el) {
        el.addEventListener(ev, calcJeonse);
      });
      document.querySelectorAll("#convert-form input").forEach(function (el) { el.addEventListener(ev, calcConvert); });
      document.querySelectorAll("#yield-form input").forEach(function (el) { el.addEventListener(ev, calcYield); });
    });
    document.querySelectorAll(".check-list input").forEach(function (el) {
      el.addEventListener("change", function () {
        var all = document.querySelectorAll(".check-list input");
        var done = document.querySelectorAll(".check-list input:checked").length;
        var p = document.getElementById("check-progress");
        if (p) p.textContent = done + " / " + all.length + " 항목 확인";
      });
    });
    document.querySelectorAll("[data-tab]").forEach(function (tab) {
      tab.addEventListener("click", function () {
        var id = tab.getAttribute("data-tab");
        document.querySelectorAll("[data-tab]").forEach(function (t) {
          var on = t === tab;
          t.setAttribute("aria-selected", on ? "true" : "false");
          var panel = document.getElementById(t.getAttribute("aria-controls"));
          if (panel) panel.hidden = !on;
        });
        if (id === "panel-convert") calcConvert();
        if (id === "panel-yield") calcYield();
      });
    });
    document.querySelectorAll('input[name="j-basis"]').forEach(function (el) {
      el.addEventListener("change", function () {
        var isG = el.value === "gongsi";
        var pw = document.getElementById("j-price-wrap");
        var gw = document.getElementById("j-gongsi-wrap");
        if (pw) pw.hidden = isG;
        if (gw) gw.hidden = !isG;
      });
    });
  }

  /* ================= 부트 ================= */
  function bindFilters() {
    document.querySelectorAll("[data-filter]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        state.filter = btn.getAttribute("data-filter");
        document.querySelectorAll("[data-filter]").forEach(function (b) {
          b.setAttribute("aria-pressed", b === btn ? "true" : "false");
        });
        renderList();
        recolorPolygons();
        highlightSelected();
      });
    });
  }

  function boot(data) {
    state.data = data;
    state.regions = (data.regions || []).slice();
    state.byId = {};
    state.regions.forEach(function (r) {
      state.byId[r.id] = r;
      if (r.ratio === undefined || r.ratio === null) r.ratio = ratio(r);
    });
    listEl = document.getElementById("region-list");
    countEl = document.getElementById("region-count");
    detailEl = document.getElementById("detail");

    renderHead(data);
    renderRank();
    renderNews(data);
    renderList();
    renderDetail();
    buildTable();
    fillDatalist();
    bindRankTabs();
    bindFilters();
    bindSearch();
    bindCalculators();
    initMap();

    if (listEl) {
      listEl.addEventListener("click", function (e) {
        var btn = e.target.closest ? e.target.closest(".region-btn") : null;
        if (!btn) return;
        selectRegion(btn.getAttribute("data-id"), true);
      });
    }
    var first = state.regions.filter(function (r) { return r.week !== null && r.week !== undefined; })
      .sort(function (a, b) { return Math.abs(b.week) - Math.abs(a.week); })[0];
    if (first) selectRegion(first.id, false);
    updateHints();
    calcJeonse();
    calcConvert();
    calcYield();
  }

  function start() {
    loadData().then(boot).catch(function (err) {
      console.error("[realestate] 초기화 실패", err);
      var d = document.getElementById("detail");
      if (d) d.innerHTML = '<p class="detail-empty">데이터를 불러오지 못했습니다. 새로고침해 주세요.</p>';
    });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
