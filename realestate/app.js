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
  var ZOOM_MIN = 1;   /* 카카오 지도 최대 확대 */
  var ZOOM_MAX = 13;  /* 카카오 지도 최대 축소 */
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
    source: "loading",
    tab: "map",
    tableAll: false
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
    if (budgetActive()) {
      var bm = budgetFitOf(r);
      if (!bm || !bm.fit) return false;
    }
    return true;
  }
  function visible() { return state.regions.filter(match); }

  /* ---------- 색 ---------- */
  function colorFor(r) {
    var w = r.week;
    if (budgetActive()) {
      var bm = budgetFitOf(r);
      if (!bm || !bm.fit) return "#cbd5e1";
      return bm.level === "easy" ? "#0f766e" : bm.level === "ok" ? "#b45309" : "#b91c1c";
    }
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
    var lh = document.getElementById("list-hint");
    if (lh) lh.textContent = budgetActive() ? "자금 조건 적용 중" : "지도 클릭과 연동";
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
    var bm = budgetActive() ? budgetFitOf(r) : null;
    var budgetBlock = bm
      ? '<div class="b-detail ' + bm.level + '">내 자금 기준(' + bm.area + "㎡ · " +
        (B.mode === "invest" ? "갭투자" : "실거주 LTV " + Math.round(B.ltv * 100) + "%") + ") · 필요 현금 <b>" +
        fmt(bm.need) + "</b> · " +
        (bm.fit
          ? "예산의 " + Math.round(bm.usage * 100) + "% 사용 (" + LEVEL[bm.level] + ")"
          : fmt(-bm.headroom) + " 초과") +
        (B.mode === "invest" ? " · 갭 " + fmt(bm.gap) : " · 월 원리금 " + Math.round(bm.monthly).toLocaleString("ko-KR") + "만") +
        "</div>"
      : "";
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
      budgetBlock +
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
      '<a class="more-link" href="https://rt.molit.go.kr/" target="_blank" rel="noopener">국토부 실거래가에서 실제 거래 확인 →</a>' +
      (window.REInsight ? REInsight.detailHtml(r) : "");
    if (window.REInsight) REInsight.sync();
  }

  /* ---------- 표 ---------- */
  var TABLE_LIMIT = 20;
  function buildTable() {
    var tbody = document.getElementById("region-tbody");
    if (!tbody) return;
    var rows = state.regions.slice().sort(function (a, b) { return (ratio(b) || 0) - (ratio(a) || 0); });
    var more = document.getElementById("table-more");
    var shown = state.tableAll ? rows : rows.slice(0, TABLE_LIMIT);
    if (more) {
      more.hidden = rows.length <= TABLE_LIMIT;
      more.textContent = state.tableAll ? "접기" : "지역 " + rows.length + "곳 전체 보기";
      if (!more.__bound) {
        more.__bound = true;
        more.addEventListener("click", function () {
          state.tableAll = !state.tableAll;
          buildTable();
        });
      }
    }
    tbody.innerHTML = shown.map(function (r) {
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
    if (!tbody.__bound) {
      tbody.__bound = true;
      tbody.addEventListener("click", function (e) {
        var btn = e.target.closest ? e.target.closest(".link-btn") : null;
        if (!btn) return;
        selectRegion(btn.getAttribute("data-id"), true);
        var mapSec = document.getElementById("map");
        if (mapSec) mapSec.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    }
  }

  /* ================= 카카오 지도 ================= */
  var MapView = {
    map: null,
    polygons: {},
    badges: {},
    clusters: {},
    apts: {},
    aptPop: null,
    bounds: {},
    paintLevel: null,
    tempMarker: null,
    centers: {},
    pendingZoom: false,
    aptCompact: null,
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
        bindZoom();
        kakao.maps.event.addListener(MapView.map, "zoom_changed", toggleBadges);
        kakao.maps.event.addListener(MapView.map, "zoom_changed", syncZoomButtons);
        kakao.maps.event.addListener(MapView.map, "idle", function () {
          /* setBounds 뒤 실제 경계가 잡힌 시점에 배지·아파트 핀을 다시 계산한다 */
          if (MapView.pendingZoom) {
            MapView.pendingZoom = false;
            toggleBadges();
          } else {
            renderApartments();
          }
        });
        kakao.maps.event.addListener(MapView.map, "click", function () {
          /* 빈 곳 클릭: 선택 유지, 열린 단지 상세만 닫는다 */
          closeAptPop();
        });
      });
    } catch (err) {
      mapFallback(el, "카카오 지도를 초기화하지 못했습니다. (" + err.message + ")");
    }
  }

  /* ── 지도 확대·축소 버튼 ──
     휠·핀치를 모르는 사용자도 쓸 수 있게 우측하단에 +/- 컨트롤을 둔다.
     레벨 한 단계는 확대(-1)·축소(+1)이고, 바뀐 뒤 zoom_changed→idle 리스너가
     권역 클러스터·구역 배지·아파트 핀을 다시 그린다. */
  function bindZoom() {
    var zin = document.getElementById("map-zoom-in");
    var zout = document.getElementById("map-zoom-out");
    if (!zin || !zout || !MapView.map) return;
    function step(delta) {
      if (!MapView.map) return;
      var cur = MapView.map.getLevel();
      var next = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, cur + delta));
      if (next === cur) { syncZoomButtons(); return; }
      try {
        MapView.map.setLevel(next, { animate: true });
      } catch (e) {
        MapView.map.setLevel(next);
      }
      syncZoomButtons();
    }
    if (!zin.__zoomBound) {
      zin.addEventListener("click", function (e) {
        if (e && e.stopPropagation) e.stopPropagation();
        step(-1);
      });
      zout.addEventListener("click", function (e) {
        if (e && e.stopPropagation) e.stopPropagation();
        step(1);
      });
      zin.__zoomBound = true;
    }
    syncZoomButtons();
  }

  function syncZoomButtons() {
    var zin = document.getElementById("map-zoom-in");
    var zout = document.getElementById("map-zoom-out");
    if (!zin || !zout || !MapView.map) return;
    var lv = MapView.map.getLevel();
    zin.disabled = lv <= ZOOM_MIN;
    zout.disabled = lv >= ZOOM_MAX;
  }

  function mapFallback(el, msg) {
    el.innerHTML = '<div class="map-fallback">' + msg +
      '<br>아래 목록·랭킹·표에서 지역별 시세를 확인할 수 있습니다.</div>';
    el.classList.add("is-fallback");
    var hint = document.getElementById("map-hint");
    if (hint) hint.hidden = true;
    var zoom = document.getElementById("map-zoom");
    if (zoom) zoom.hidden = true;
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

  function bboxOf(feature) {
    var minLat = 90, maxLat = -90, minLng = 180, maxLng = -180;
    var polys = feature.geometry.type === "Polygon" ? [feature.geometry.coordinates] : feature.geometry.coordinates;
    polys.forEach(function (rings) {
      rings.forEach(function (ring) {
        ring.forEach(function (pt) {
          if (pt[1] < minLat) minLat = pt[1];
          if (pt[1] > maxLat) maxLat = pt[1];
          if (pt[0] < minLng) minLng = pt[0];
          if (pt[0] > maxLng) maxLng = pt[0];
        });
      });
    });
    if (minLat > maxLat) return null;
    return { sw: [minLat, minLng], ne: [maxLat, maxLng] };
  }

  /* 경계선을 흰색으로 두면 카카오 지도 밝은 배경 위에서 구역이 사라져 보인다.
     그래서 테두리는 변동 방향별 진한 색, 채우기는 지도 도로가 비칠 만큼만 옅게 준다. */
  var POLY = {
    weight: 2.2, hoverWeight: 3.2, selectedWeight: 3.8,
    fill: 0.42, fillHover: 0.55, fillSelected: 0.60
  };

  function strokeFor(r) {
    if (budgetActive()) {
      var bm = budgetFitOf(r);
      if (!bm || !bm.fit) return "#94a3b8";
      return bm.level === "easy" ? "#115e59" : bm.level === "ok" ? "#92400e" : "#7f1d1d";
    }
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
    var dim = !shown && budgetActive();
    if (!shown && !dim) {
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
      return;
    }
    if (dim) {
      poly.setOptions({
        strokeColor: "#94a3b8", strokeWeight: 1, strokeOpacity: 0.5,
        fillColor: "#cbd5e1", fillOpacity: 0.12
      });
      poly.setZIndex(1);
      return;
    }
    /* 멀리서 볼수록 구역이 작아져 채색이 뭉개지므로, 줌아웃 단계에서는 더 옅게 채운다 */
    var zoomedOut = MapView.map && MapView.map.getLevel() >= 11;
    poly.setOptions({
      strokeColor: strokeFor(r), strokeWeight: POLY.weight, strokeOpacity: 0.92,
      fillColor: colorFor(r), fillOpacity: zoomedOut ? 0.2 : POLY.fill
    });
    poly.setZIndex(1);
  }

  function drawPolygons() {
    if (!MapView.ready || !MapView.geo) return;
    MapView.geo.features.forEach(function (f) {
      var code = String(f.properties.code);
      var region = state.regions.filter(function (r) { return String(r.rebCode) === code; })[0];
      if (!region) return;
      var path = pathsOf(f);
      MapView.bounds[region.id] = bboxOf(f);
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

  /* ── 권역(시도·경기 남북부) 클러스터 ──
     줌아웃 상태에서 구역 배지를 숨기면 지도가 비어 보이므로,
     지금 필터/자금 조건을 만족하는 지역 수를 권역별로 묶어 보여준다. */
  var GG_NORTH = ["고양시", "구리시", "남양주시", "동두천시", "양주시", "의정부시", "파주시", "포천시", "연천군", "가평군"];
  function isGgNorth(name) {
    return GG_NORTH.some(function (n) { return name === n || name.indexOf(n + " ") === 0; });
  }
  var CLUSTERS = [
    { id: "seoul", name: "서울", level: 8, test: function (r) { return r.area === "서울"; } },
    { id: "ggn", name: "경기 북부", level: 8, test: function (r) { return r.area === "경기" && isGgNorth(r.name); } },
    { id: "ggs", name: "경기 남부", level: 8, test: function (r) { return r.area === "경기" && !isGgNorth(r.name); } },
    { id: "icn", name: "인천", level: 8, test: function (r) { return r.area === "인천"; } },
    { id: "busan", name: "부산", level: 8, test: function (r) { return r.area === "부산"; } },
    { id: "daegu", name: "대구", level: 9, test: function (r) { return r.area === "대구"; } },
    { id: "gwangju", name: "광주", level: 9, test: function (r) { return r.area === "광주"; } },
    { id: "daejeon", name: "대전", level: 9, test: function (r) { return r.area === "대전"; } },
    { id: "ulsan", name: "울산", level: 9, test: function (r) { return r.area === "울산"; } },
    { id: "sejong", name: "세종", level: 7, test: function (r) { return r.area === "세종"; } }
  ];
  /* 전국이 한 화면에 들어오는 단계에서는 배지가 서로 겹치므로 수도권/지방으로만 묶는다 */
  var COARSE = [
    { id: "cap", name: "수도권", level: 8, test: function (r) { return r.area === "서울" || r.area === "경기" || r.area === "인천"; } },
    { id: "local", name: "지방", level: 8, test: function (r) { return ["부산", "대구", "광주", "대전", "울산", "세종"].indexOf(r.area) >= 0; } }
  ];
  function clusterSetFor(level) { return level >= 13 ? COARSE : CLUSTERS; }

  function clusterHtml(c) {
    return '<button type="button" class="map-cluster ' + cls(c.avg) + '" data-cluster="' + c.id + '">' +
      "<b>" + c.name + "</b><span>" + c.count + "곳</span>" +
      (c.avg === null ? "" : "<em>" + pct(c.avg) + "</em>") + "</button>";
  }

  function clusterBounds(c) {
    var minLat = 90, maxLat = -90, minLng = 180, maxLng = -180, n = 0;
    state.regions.filter(match).forEach(function (r) {
      if (!c.test(r)) return;
      var b = MapView.bounds[r.id];
      if (!b) return;
      if (b.sw[0] < minLat) minLat = b.sw[0];
      if (b.ne[0] > maxLat) maxLat = b.ne[0];
      if (b.sw[1] < minLng) minLng = b.sw[1];
      if (b.ne[1] > maxLng) maxLng = b.ne[1];
      n++;
    });
    if (!n) return null;
    return { sw: [minLat, minLng], ne: [maxLat, maxLng] };
  }

  function zoomCluster(c) {
    closeAptPop();
    MapView.pendingZoom = true;
    MapView.clusterFocus = c.id;
    MapView.clusterTest = c.test;
    var b = clusterBounds(c);
    if (b && window.kakao && kakao.maps.LatLngBounds && MapView.map.setBounds) {
      /* 권역에 속한 지역들의 경계를 모두 담도록 이동한다.
         다만 배지 모드는 9단계 이하에서만 켜지므로, 너무 넓게 잡혀 10단계 이상이 되면 9단계로 맞춘다. */
      MapView.map.setBounds(new kakao.maps.LatLngBounds(
        new kakao.maps.LatLng(b.sw[0], b.sw[1]),
        new kakao.maps.LatLng(b.ne[0], b.ne[1])));
      var lv = MapView.map.getLevel();
      if (lv >= 10) MapView.map.setLevel(9);
    } else {
      MapView.map.setCenter(new kakao.maps.LatLng(c.lat, c.lng));
      MapView.map.setLevel(c.level);
    }
    var hint = document.getElementById("map-hint");
    if (hint) hint.textContent = c.name + " " + c.count + "곳으로 확대했습니다 · 지역 배지를 누르면 더 확대됩니다";
  }

  function renderClusters(pool, level) {
    if (!MapView.clusters) MapView.clusters = {};
    Object.keys(MapView.clusters).forEach(function (id) {
      MapView.clusters[id].setMap(null);
      delete MapView.clusters[id];
    });
    if (!pool || !pool.length) return;
    var set = clusterSetFor(level);
    set.forEach(function (c) {
      var members = pool.filter(c.test);
      if (!members.length) return;
      var lat = 0, lng = 0, n = 0, sumW = 0, nW = 0;
      members.forEach(function (r) {
        var center = MapView.centers[String(r.rebCode)] || (r.lat && r.lng ? [r.lng, r.lat] : null);
        if (center) { lng += center[0]; lat += center[1]; n++; }
        if (r.week !== null && r.week !== undefined && isFinite(r.week)) { sumW += r.week; nW++; }
      });
      if (!n) return;
      c.lat = lat / n;
      c.lng = lng / n;
      c.count = members.length;
      c.avg = nW ? sumW / nW : null;
      var content = document.createElement("div");
      content.className = "map-cluster-wrap";
      content.setAttribute("data-c", c.id);
      content.innerHTML = clusterHtml(c);
      content.addEventListener("click", function (e) {
        if (e && e.stopPropagation) e.stopPropagation();
        zoomCluster(c);
      });
      MapView.clusters[c.id] = new kakao.maps.CustomOverlay({
        position: new kakao.maps.LatLng(c.lat, c.lng),
        content: content,
        yAnchor: 0.5,
        xAnchor: 0.5,
        zIndex: 10 + members.length,
        clickable: true
      });
      MapView.clusters[c.id].setMap(MapView.map);
    });
  }

  function toggleBadges() {
    if (!MapView.ready) return;
    var level = MapView.map.getLevel();
    if (level !== MapView.paintLevel) {
      MapView.paintLevel = level;
      state.regions.forEach(paintPolygon);
    }
    var pool = state.regions.filter(match);
    var clusterMode = level >= 10;
    /* 구역 배지: 확대할수록 더 많이, 줌아웃(clusterMode)에서는 권역 배지로 대신한다 */
    var limit = clusterMode ? 0 : level === 9 ? 18 : level === 8 ? 45 : 999;
    var focus = MsgFocus();
    var ranked = pool.slice().sort(badgePriority);
    /* 화면 안에 들어온 지역을 우선 보여준다 — 권역 배지로 확대했을 때 그 권역의 지역 배지가 바로 보이도록.
       화면 밖이라도 방금 누른 권역의 나머지 지역을 그다음 순위로 둔다. */
    var inside = [], outside = [];
    ranked.forEach(function (r) {
      var center = centerOf(r);
      (center && inViewCenter(center) ? inside : outside).push(r);
    });
    var insideIds = {};
    inside.forEach(function (r) { insideIds[r.id] = 1; });
    var focus = [], rest = [];
    var ctest = clusterMode ? null : MapView.clusterTest;
    outside.forEach(function (r) {
      ((ctest && ctest(r)) ? focus : rest).push(r);
    });
    var allowed = {};
    inside.concat(focus, rest).slice(0, limit).forEach(function (r) { allowed[r.id] = true; });
    state.regions.forEach(function (r) {
      var center = centerOf(r);
      if (!center) return;
      var badge = MapView.badges[r.id];
      var want = (allowed[r.id] || (!clusterMode && r.id === focus)) && match(r);
      if (want && !badge) {
        var content = document.createElement("div");
        content.className = "map-badge-wrap";
        content.innerHTML = badgeHtml(r);
        content.addEventListener("click", function (e) {
          var btn = e.target.closest ? e.target.closest(".map-badge") : null;
          if (!btn) return;
          if (e && e.stopPropagation) e.stopPropagation();
          selectRegion(btn.getAttribute("data-id"), true);
        });
        badge = new kakao.maps.CustomOverlay({
          position: new kakao.maps.LatLng(center[1], center[0]),
          content: content,
          yAnchor: 0.5,
          xAnchor: 0.5,
          zIndex: 3,
          clickable: true
        });
        MapView.badges[r.id] = badge;
        if (want) badge.setMap(MapView.map);
      } else if (badge) {
        badge.setMap(want ? MapView.map : null);
      }
    });
    renderClusters(clusterMode ? pool : null, level);
    renderApartments();
  }
  function MsgFocus() { return state.selected; }

  /* ── 단지별 아파트 가격 핀 ──
     data.json의 regions[].complexes (국토교통부 실거래가 기반)를 지도 위에 "단지명 + 가격" 말풍선으로 띄운다.
     선택한 지역의 단지는 항상, 더 확대하면 화면 안 다른 지역의 대표 단지도 보여준다. */
  function escHtml(s) {
    return String(s === null || s === undefined ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '\"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function shortEok(manwon) {
    if (manwon === null || manwon === undefined || !isFinite(manwon) || !manwon) return "—";
    var eok = manwon / 10000;
    if (eok >= 10) return (Math.round(eok * 10) / 10).toString().replace(/\.0$/, "") + "억";
    if (eok >= 1) return (Math.round(eok * 100) / 100).toString().replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "") + "억";
    return Math.round(manwon).toLocaleString("ko-KR") + "만";
  }
  function centerOf(r) {
    return MapView.centers[String(r.rebCode)] || (r.lat && r.lng ? [r.lng, r.lat] : null);
  }
  function inViewCenter(center) {
    if (!MapView.map || !center) return false;
    try {
      var b = MapView.map.getBounds();
      if (!b) return false;
      var sw = b.getSouthWest(), ne = b.getNorthEast();
      var lat = center[1], lng = center[0];
      return lat >= sw.getLat() - 0.015 && lat <= ne.getLat() + 0.015 &&
        lng >= sw.getLng() - 0.015 && lng <= ne.getLng() + 0.015;
    } catch (e) { return false; }
  }
  function aptPinHtml(r, c, compact) {
    var tags = c.tags || [];
    var extra = tags.indexOf("급등") >= 0 ? " is-up" : (tags.indexOf("추천") >= 0 ? " is-pick" : "");
    /* 가까이 확대했을 때는 단지명을 줄이고 가격만 남겨, 좁은 화면에도 많은 단지가 겹치지 않게 보인다 */
    if (compact) {
      return '<button type="button" class="map-apt is-compact' + extra + '" title="' + escHtml(c.name) + " " +
        shortEok(c.price) + ' 시세 보기"><span>' + shortEok(c.price) + "</span></button>";
    }
    return '<button type="button" class="map-apt' + extra + '" title="' + escHtml(c.name) + ' 시세 보기">' +
      "<b>" + escHtml(c.name) + "</b><span>" + shortEok(c.price) + "</span></button>";
  }
  function aptDetailHtml(region, c) {
    var tags = (c.tags || []).map(function (t) {
      var k = t === "급등" ? " up" : (t === "전세가율 주의" ? " warn" : (t === "추천" ? " ok" : ""));
      return '<span class="apt-tag' + k + '">' + escHtml(t) + "</span>";
    }).join("");
    var change = "—";
    if (c.yearChange !== null && c.yearChange !== undefined) change = "1년 " + pct(c.yearChange, 1);
    else if (c.pyeongChange3m !== null && c.pyeongChange3m !== undefined) change = "3개월 평당 " + pct(c.pyeongChange3m, 1);
    var vsPeak = "—";
    if (c.vsPeak !== null && c.vsPeak !== undefined) {
      vsPeak = (c.vsPeak >= -0.05 || c.record) ? "최고가권" : pct(c.vsPeak, 1);
    }
    var meta = [region.name, c.dong, c.households ? c.households.toLocaleString("ko-KR") + "세대" : ""]
      .filter(function (x) { return !!x; }).map(escHtml).join(" · ");
    var dateText = c.dealDate ? String(c.dealDate).slice(2).replace(/-/g, ".") + " 거래" : "최근 거래";
    var srcName = c.source === "howmuchapt" ? "아파트 얼마" : "아파트정보";
    return '<div class="map-apt-card" role="dialog" aria-label="' + escHtml(c.name) + ' 시세">' +
      '<button type="button" class="apt-close" aria-label="닫기">×</button>' +
      '<div class="apt-head"><b>' + escHtml(c.name) + "</b><span>" + meta + "</span></div>" +
      '<div class="apt-main"><strong>' + shortEok(c.price) + "</strong><span>전용 " +
      (c.area || "—") + "㎡ · " + dateText + (c.floor ? " · " + c.floor + "층" : "") + "</span></div>" +
      '<dl class="apt-grid">' +
      "<div><dt>최근 거래가</dt><dd>" + fmt(c.price) + "</dd></div>" +
      "<div><dt>전세가</dt><dd>" + (c.jeonse ? fmt(c.jeonse) + (c.ratio ? " (" + c.ratio + "%)" : "") : "—") + "</dd></div>" +
      "<div><dt>매매-전세 갭</dt><dd>" + (c.gap ? fmt(c.gap) : "—") + "</dd></div>" +
      "<div><dt>전고점 대비</dt><dd>" + vsPeak + "</dd></div>" +
      "<div><dt>흐름</dt><dd>" + change + "</dd></div>" +
      "<div><dt>평당가</dt><dd>" + (c.pyeongPrice ? "평 " + Math.round(c.pyeongPrice).toLocaleString("ko-KR") + "만" : "—") + "</dd></div>" +
      "</dl>" +
      '<div class="apt-flags">' + tags +
      '<span class="apt-flag-line">급등 ' + (c.surge ? "예" : "아니오") + " · 추천 " + (c.recommend ? "예" : "아니오") + "</span></div>" +
      '<p class="apt-src">국토교통부 실거래가 기준 · ' + srcName +
      (c.jeonseApprox ? " · 전세는 단지 평균 보증금" : "") + "</p>" +
      '<a class="apt-link" href="' + escHtml(c.sourceUrl || "#") + '" target="_blank" rel="noopener noreferrer">단지 상세 보기 ↗</a>' +
      "</div>";
  }
  function closeAptPop() {
    if (MapView.aptPop) { MapView.aptPop.setMap(null); MapView.aptPop = null; }
    var shell = document.querySelector(".map-shell");
    if (shell) shell.classList.remove("is-card-open");
  }
  function openAptPop(region, c) {
    closeAptPop();
    var content = document.createElement("div");
    content.className = "map-apt-pop";
    content.innerHTML = aptDetailHtml(region, c);
    content.addEventListener("click", function (e) {
      if (e && e.stopPropagation) e.stopPropagation();
      if (e.target.closest && e.target.closest(".apt-close")) closeAptPop();
    });
    MapView.aptPop = new kakao.maps.CustomOverlay({
      position: new kakao.maps.LatLng(c.lat, c.lng),
      content: content,
      yAnchor: 1,
      xAnchor: 0.5,
      zIndex: 60,
      clickable: true
    });
    MapView.aptPop.setMap(MapView.map);
    /* 카드가 지도 위·좌우 밖으로 잘리지 않도록 핀 위치에 맞춰 위/아래와 가로 위치를 조절한다 */
    setTimeout(function () {
      if (!MapView.aptPop || !content.parentNode) return;
      var card = content.querySelector(".map-apt-card");
      var canvas = document.getElementById("map-canvas");
      if (!card || !canvas) return;
      var cw = canvas.clientWidth, ch = canvas.clientHeight;
      var px = cw / 2, py = ch / 2;
      try {
        var pt = MapView.map.getProjection().containerPointFromCoords(new kakao.maps.LatLng(c.lat, c.lng));
        px = pt.x; py = pt.y;
      } catch (e) { /* projection 없으면 기본값 */ }
      var w = card.offsetWidth, h = card.offsetHeight;
      var topDefault = py - h - 46;
      var below = topDefault < 6;
      var top = below ? py + 18 : topDefault;
      /* 하단 지도 안내막대(map-hint)에 가리지 않도록 아래 여백을 남긴다 */
      if (top + h > ch - 42) top = Math.max(6, ch - 42 - h);
      var left = px - w / 2;
      if (left < 6) left = 6;
      if (left + w > cw - 6) left = Math.max(6, cw - 6 - w);
      var layoutTop = py - h;   /* yAnchor:1 기준 변환 전 카드 상단 */
      var dx = left - (px - w / 2);
      var dy = top - layoutTop;
      card.style.transform = "translate(" + Math.round(dx) + "px, " + Math.round(dy) + "px)";
      card.style.setProperty("--arrow-x", Math.max(16, Math.min(w - 16, px - left)) + "px");
      if (below) card.classList.add("is-below");
      /* 우측하단 확대·축소 버튼을 가리지 않도록, 겹치는 만큼 카드를 위로 밀어 올린다 */
      var zoomEl = document.getElementById("map-zoom");
      if (zoomEl && !zoomEl.hidden) {
        var zr = zoomEl.getBoundingClientRect();
        var cr = card.getBoundingClientRect();
        var hitX = cr.right > zr.left - 8 && cr.left < zr.right + 8;
        var hitY = cr.bottom > zr.top - 8 && cr.top < zr.bottom + 8;
        if (hitX && hitY) {
          var up = cr.bottom - zr.top + 8;
          if (top - up >= 6) {
            dy -= up;
            card.style.transform = "translate(" + Math.round(dx) + "px, " + Math.round(dy) + "px)";
            cr = card.getBoundingClientRect();
            hitX = cr.right > zr.left - 8 && cr.left < zr.right + 8;
            hitY = cr.bottom > zr.top - 8 && cr.top < zr.bottom + 8;
          }
        }
        /* 좁은 화면에서는 카드가 지도를 거의 다 덮으므로, 컨트롤을 잠시 숨긴다 */
        if (hitX && hitY) {
          var shell2 = document.querySelector(".map-shell");
          if (shell2) shell2.classList.add("is-card-open");
        }
      }
    }, 0);
  }
  function renderApartments() {
    if (!MapView.ready) return;
    if (!MapView.apts) MapView.apts = {};
    var level = MapView.map.getLevel();
    var sel = state.selected ? findRegion(state.selected) : null;
    /* 확대 단계별 "지역당 표시 수"와 "핀 충돌 허용 간격".
       확대할수록 그 지역 단지를 촘촘히 쭉 보여주고, 줌아웃하면 대표 단지만 남긴다. */
    var rule = level >= 10 ? { self: 4, other: 0, dx: 96, dy: 34 }
      : level === 9 ? { self: 12, other: 0, dx: 74, dy: 26 }
      : level === 8 ? { self: 24, other: 10, dx: 54, dy: 21 }
      : level === 7 ? { self: 40, other: 20, dx: 40, dy: 17 }
      : level === 6 ? { self: 60, other: 30, dx: 34, dy: 14, compact: true }
      : { self: 80, other: 40, dx: 24, dy: 11, compact: true };
    var compact = !!rule.compact;
    /* 현재 화면 범위 (경계에 걸친 단지도 놓치지 않도록 살짝 여유) */
    var view = null;
    try {
      var bd = MapView.map.getBounds();
      if (bd) {
        var sww = bd.getSouthWest(), nee = bd.getNorthEast();
        view = {
          lat1: sww.getLat() - 0.004, lat2: nee.getLat() + 0.004,
          lng1: sww.getLng() - 0.004, lng2: nee.getLng() + 0.004
        };
      }
    } catch (e) { view = null; }
    function inView(c) {
      if (!view) return true;
      return c.lat >= view.lat1 && c.lat <= view.lat2 && c.lng >= view.lng1 && c.lng <= view.lng2;
    }
    var want = {};
    function addRegion(r, limitPer) {
      if (!r || !match(r)) return;
      var list = r.complexes || [];
      var n = 0;
      for (var i = 0; i < list.length && n < limitPer; i++) {
        var c = list[i];
        if (!c || !c.lat || !c.lng || !c.price) continue;
        if (!inView(c)) continue;
        want[r.id + "|" + i] = { r: r, c: c };
        n++;
      }
    }
    if (sel) addRegion(sel, rule.self);
    if (rule.other) {
      /* 화면 안에 단지가 들어온 다른 지역도 함께 보여준다 */
      state.regions.forEach(function (r) {
        if (sel && r.id === sel.id) return;
        var list = r.complexes || [];
        for (var i = 0; i < list.length; i++) {
          var c = list[i];
          if (c && c.lat && c.lng && inView(c)) { addRegion(r, rule.other); break; }
        }
      });
    }
    /* 화면 좌표로 겹침을 줄인다 — 선택 지역을 먼저 놓고, 간격보다 가까운 핀은 건너뛴다 */
    var keys = Object.keys(want).sort(function (a, b) {
      var as = want[a].r.id === state.selected ? 0 : 1;
      var bs = want[b].r.id === state.selected ? 0 : 1;
      return as - bs;
    });
    var proj = null;
    try { proj = MapView.map.getProjection(); } catch (e) { proj = null; }
    var placed = [], keep = {};
    keys.forEach(function (key) {
      var item = want[key];
      var ok = true;
      if (proj && proj.containerPointFromCoords) {
        try {
          var pt = proj.containerPointFromCoords(new kakao.maps.LatLng(item.c.lat, item.c.lng));
          for (var j = 0; j < placed.length; j++) {
            if (Math.abs(placed[j].x - pt.x) < rule.dx && Math.abs(placed[j].y - pt.y) < rule.dy) { ok = false; break; }
          }
          if (ok) placed.push({ x: pt.x, y: pt.y });
        } catch (e) { ok = true; }
      }
      if (ok) keep[key] = item;
    });
    if (MapView.aptCompact !== compact) {
      /* 확대 단계가 바뀌어 핀 모양(이름 표시 여부)이 달라지면 모두 새로 그린다 */
      Object.keys(MapView.apts).forEach(function (key) {
        MapView.apts[key].setMap(null);
        delete MapView.apts[key];
      });
      closeAptPop();
      MapView.aptCompact = compact;
    }
    Object.keys(MapView.apts).forEach(function (key) {
      if (!keep[key]) {
        MapView.apts[key].setMap(null);
        delete MapView.apts[key];
        if (MapView.aptPop && MapView.aptPop.__key === key) closeAptPop();
      }
    });
    Object.keys(keep).forEach(function (key) {
      if (MapView.apts[key]) return;
      var item = keep[key];
      var content = document.createElement("div");
      content.className = "map-apt-wrap";
      content.innerHTML = aptPinHtml(item.r, item.c, compact);
      content.addEventListener("click", function (e) {
        var btn = e.target.closest ? e.target.closest(".map-apt") : null;
        if (!btn) return;
        if (e && e.stopPropagation) e.stopPropagation();
        openAptPop(item.r, item.c);
        if (MapView.aptPop) MapView.aptPop.__key = key;
      });
      var ov = new kakao.maps.CustomOverlay({
        position: new kakao.maps.LatLng(item.c.lat, item.c.lng),
        content: content,
        yAnchor: 1,
        xAnchor: 0.5,
        zIndex: 7,
        clickable: true
      });
      ov.setMap(MapView.map);
      MapView.apts[key] = ov;
    });
  }

  function ensureVisible(region) {
    if (!MapView.ready) return false;
    /* 폴리곤 경계 상자로 그 지역이 화면에 들어오게 이동하고, 동네 하나가 화면을 꽉 채우지 않도록 7~8단계로 맞춘다 */
    MapView.pendingZoom = true;
    var b = MapView.bounds[region.id];
    if (b && window.kakao && kakao.maps.LatLngBounds) {
      MapView.map.setBounds(new kakao.maps.LatLngBounds(
        new kakao.maps.LatLng(b.sw[0], b.sw[1]),
        new kakao.maps.LatLng(b.ne[0], b.ne[1])));
      var lv = MapView.map.getLevel();
      if (lv > 8) MapView.map.setLevel(8);
      else if (lv < 7) MapView.map.setLevel(7);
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

  /* ── 상단 탭 (🗺️ 지도 · 📊 랭킹/비교 · 🏠 청약/전세 · 📰 뉴스/안내) ──
     긴 세로 스크롤을 네 묶음으로 나눠 한 화면에서 보이게 한다. 지도 탭으로 돌아올 때는
     숨겨져 있던 지도 컨테이너 크기를 다시 재도록 relayout() 을 부른다. */
  var TAB_NAMES = ["map", "rank", "deal", "news"];
  var SECTION_TAB = {
    budget: "map", afford: "map", map: "map", "official-links": "map",
    rankings: "rank", watch: "rank", table: "rank",
    subs: "deal", "jeonse-check": "deal", calc: "deal", cost: "deal",
    "live-news": "news", read: "news", faq: "news"
  };

  function relayoutMap() {
    if (!MapView.ready) return;
    window.setTimeout(function () {
      if (!MapView.map) return;
      try { MapView.map.relayout(); } catch (e) { /* 지도 미초기화 */ }
      renderApartments();
    }, 90);
  }

  function showTab(name, opts) {
    if (TAB_NAMES.indexOf(name) < 0) name = "map";
    var wasMap = state.tab === "map";
    state.tab = name;
    TAB_NAMES.forEach(function (t) {
      var btn = document.getElementById("tab-" + t);
      var pane = document.getElementById("pane-" + t);
      var on = t === name;
      if (btn) {
        btn.setAttribute("aria-selected", on ? "true" : "false");
        btn.tabIndex = on ? 0 : -1;
      }
      if (pane) {
        pane.classList.toggle("is-on", on);
        if (on) pane.removeAttribute("hidden");
        else pane.setAttribute("hidden", "");
      }
    });
    if (name === "map" && !wasMap) relayoutMap();
    if (opts && opts.focus) {
      var b2 = document.getElementById("tab-" + name);
      if (b2) b2.focus();
    }
    if (opts && opts.scroll) {
      var sec = document.getElementById(opts.scroll);
      if (sec) sec.scrollIntoView({ block: "start", behavior: "smooth" });
    }
  }

  function bindTabs() {
    var bar = document.getElementById("re-tabs");
    if (!bar) return;
    bar.addEventListener("click", function (e) {
      var btn = e.target.closest ? e.target.closest(".re-tab") : null;
      if (!btn) return;
      showTab(btn.id.replace("tab-", ""));
    });
    bar.addEventListener("keydown", function (e) {
      var idx = TAB_NAMES.indexOf(state.tab || "map");
      if (idx < 0) idx = 0;
      if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
        e.preventDefault();
        var n = e.key === "ArrowRight" ? (idx + 1) % TAB_NAMES.length
          : (idx + TAB_NAMES.length - 1) % TAB_NAMES.length;
        showTab(TAB_NAMES[n], { focus: true });
      } else if (e.key === "Home" || e.key === "End") {
        e.preventDefault();
        showTab(TAB_NAMES[e.key === "Home" ? 0 : TAB_NAMES.length - 1], { focus: true });
      }
    });
    /* 같은 페이지 안 앵커(#jeonse-check 등)는 그 섹션이 있는 탭을 연다 */
    document.addEventListener("click", function (e) {
      var a = e.target.closest ? e.target.closest('a[href*="#"]') : null;
      if (!a) return;
      var href = a.getAttribute("href") || "";
      var hash = href.indexOf("#") >= 0 ? href.slice(href.indexOf("#") + 1) : "";
      if (!hash || !SECTION_TAB[hash]) return;
      if (href.charAt(0) === "#" || href.indexOf("/realestate/") === 0) showTab(SECTION_TAB[hash]);
    }, true);
    /* 처음 열 때 해시(#jeonse-check, #afford …)로 들어온 경우 */
    /* #afford 는 '매수 가능 지역' 메뉴가 가리키는 자금·목적 필터 블록 */
    var HASH_ALIAS = { afford: "budget" };
    var h0 = (location.hash || "").replace("#", "");
    if (h0 && SECTION_TAB[h0]) {
      showTab(SECTION_TAB[h0]);
      window.setTimeout(function () {
        var el = document.getElementById(HASH_ALIAS[h0] || h0);
        if (el) el.scrollIntoView({ block: "start" });
      }, 80);
    }
    window.addEventListener("hashchange", function () {
      var h = (location.hash || "").replace("#", "");
      if (h && SECTION_TAB[h]) showTab(SECTION_TAB[h], { scroll: h });
    });
    var rt = null;
    window.addEventListener("resize", function () {
      clearTimeout(rt);
      rt = setTimeout(function () { if (state.tab === "map") relayoutMap(); }, 180);
    });
  }

  function selectRegion(id, pan) {
    if (pan) showTab("map");
    state.selected = id;
    var r = findRegion(id);
    renderList();
    renderDetail();
    document.querySelectorAll("#b-list .b-card").forEach(function (c) {
      c.setAttribute("aria-current", c.getAttribute("data-id") === id ? "true" : "false");
    });
    if (MapView.ready && r) {
      if (pan) {
        MapView.clusterFocus = null;
        MapView.clusterTest = null;
        ensureVisible(r);
      }
      closeAptPop();
      highlightSelected();
      toggleBadges();
      if (pan) {
        var h = document.getElementById("map-hint");
        if (h) h.textContent = "‘" + r.name + "’으로 확대했습니다 · 아파트 가격 핀을 누르면 상세가 열립니다";
      }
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

  /* ================= 자금·목적 필터 =================
     보유 현금 · 목적(실거주/갭투자) · 평형(59·84㎡)으로 진입 가능한 지역을 고른다.
     계산은 모두 브라우저 안에서만 한다. */
  var B = { cash: 30000, mode: "live", area: 84, ltv: 0.7, rate: 4.0, cost: 2.5, on: false };
  var LEVEL = { easy: "여유", ok: "적정", tight: "빠듯", over: "초과" };
  var TERM_YEARS = 30;
  var CARD_LIMIT = 8;

  function round100(v) { return Math.round(v / 100) * 100; }

  /* 원리금균등 월상환액 (만원 단위 입출력) */
  function monthlyPay(principal, ratePct, years) {
    if (!principal) return 0;
    var r = ratePct / 100 / 12, n = years * 12;
    if (r <= 0) return principal / n;
    return principal * r / (1 - Math.pow(1 + r, -n));
  }

  function budgetActive() { return !!B.on && B.cash > 0; }

  /* 지역 1곳의 매수 가능성 계산 */
  function bMath(r) {
    if (!r.deal84) return null;
    var area = B.area === 59 ? 59 : 84;
    var price = round100(area === 59 ? r.deal84 * 0.76 : r.deal84);
    var jeon = r.jeonse84 ? round100(area === 59 ? r.jeonse84 * 0.78 : r.jeonse84) : null;
    var cost = price * (B.cost / 100);
    var out = { area: area, price: price, jeon: jeon, cost: cost,
      ratio: jeon ? jeon / price * 100 : null };
    if (B.mode === "invest") {
      if (!jeon) return null;
      out.gap = price - jeon;
      out.need = out.gap + cost;
      out.loan = jeon;          /* 전세보증금은 임차인이 부담 */
      out.monthly = 0;
    } else {
      out.loan = price * B.ltv;
      out.need = price - out.loan + cost;
      out.monthly = monthlyPay(out.loan, B.rate, TERM_YEARS);
    }
    out.headroom = B.cash - out.need;
    out.usage = B.cash > 0 ? out.need / B.cash : Infinity;
    out.fit = B.cash > 0 && out.need <= B.cash;
    out.level = !out.fit ? "over" : out.usage <= 0.8 ? "easy" : out.usage <= 0.95 ? "ok" : "tight";
    return out;
  }

  function bSig() { return [B.mode, B.area, B.cash, B.ltv, B.rate, B.cost].join("|"); }

  function bRows() {
    var sig = bSig();
    if (state.bCache && state.bCache.sig === sig) return state.bCache.rows;
    var rows = [], byId = {};
    state.regions.forEach(function (r) {
      var m = bMath(r);
      if (!m) return;
      rows.push({ r: r, m: m });
      byId[r.id] = m;
    });
    state.bCache = { sig: sig, rows: rows, byId: byId };
    return rows;
  }

  function budgetFitOf(r) {
    bRows();
    return state.bCache.byId[r.id] || null;
  }

  /* 추천 순서: 예산 여유 + 입지·상승 흔름(살거주) / 상승률·호재 기사·전세가율 레버리지(투자) */
  function bScore(x) {
    var r = x.r, m = x.m;
    var comfy = Math.max(0, Math.min(1, 1 - m.usage));
    if (B.mode === "invest") {
      var lev = m.ratio >= 80 ? -8 : m.ratio >= 70 ? 10 : m.ratio >= 60 ? 5 : 0;
      return (r.year || 0) * 1.2 + Math.min(r.hotScore || 0, 6) * 2 + lev + comfy * 12;
    }
    var tags = r.tags || [];
    var liv = (tags.indexOf("school") >= 0 ? 10 : 0) + (tags.indexOf("emerging") >= 0 ? 8 : 0) +
      (tags.indexOf("biz") >= 0 ? 4 : 0);
    var areaBonus = r.area === "서울" ? 8 : r.area === "경기" ? 4 : r.area === "인천" ? 2 : 0;
    return comfy * 26 + liv + Math.min(Math.max(r.year || 0, 0), 20) * 0.8 +
      Math.min(r.hotScore || 0, 6) * 1.6 + areaBonus;
  }

  function budgetLineHtml(fit) {
    if (!B.cash) return "보유 현금을 입력하면 지금 조건으로 살 수 있는 지역을 골라 드립니다.";
    if (B.mode === "invest") {
      var maxGap = 0;
      fit.forEach(function (x) { if (x.m.gap > maxGap) maxGap = x.m.gap; });
      return "현금 <b>" + fmt(B.cash) + "</b> 갭투자 · 부대비용 <b>" + B.cost.toFixed(1) + "%</b> → 갭 <b>" +
        fmt(maxGap) + "</b> 이내 <b>" + fit.length + "개</b> 지역";
    }
    var maxPrice = B.cash / ((1 - B.ltv) + B.cost / 100);
    return "현금 <b>" + fmt(B.cash) + "</b> + 주담대 <b>" + Math.round(B.ltv * 100) + "%</b> · 금리 " +
      B.rate.toFixed(1) + "% " + TERM_YEARS + "년 → 매매가 <b>" + fmt(maxPrice) + "</b>까지 <b>" +
      fit.length + "개</b> 지역";
  }

  function budgetSummaryHtml(fit) {
    var html = "";
    if (B.mode === "invest") {
      var maxGap = 0, maxPrice = 0, risky = 0;
      fit.forEach(function (x) {
        if (x.m.gap > maxGap) maxGap = x.m.gap;
        if (x.m.price > maxPrice) maxPrice = x.m.price;
        if (x.m.ratio >= 80) risky++;
      });
      html += "<div><span>갭 예산</span><b>" + fmt(B.cash) + "</b></div>";
      html += "<div><span>최대 갭</span><b>" + (fit.length ? fmt(maxGap) : "—") + "</b></div>";
      html += "<div><span>최대 매매가</span><b>" + (fit.length ? fmt(maxPrice) : "—") + "</b></div>";
      html += "<div><span>전세가율 80%+ 지역</span><b class=\"" + (risky ? "badge-no" : "badge-ok") + "\">" + risky + "곳</b></div>";
      return html;
    }
    var maxPrice = B.cash / ((1 - B.ltv) + B.cost / 100);
    var maxLoan = maxPrice * B.ltv;
    html += "<div><span>매수 가능 최대가</span><b>" + fmt(maxPrice) + "</b></div>";
    html += "<div><span>최대 대출</span><b>" + fmt(maxLoan) + "</b></div>";
    html += "<div><span>예상 월 원리금</span><b>" + Math.round(monthlyPay(maxLoan, B.rate, TERM_YEARS)).toLocaleString("ko-KR") + "만</b></div>";
    html += "<div><span>조건 충족 지역</span><b>" + fit.length + "곳</b></div>";
    return html;
  }

  function budgetCardHtml(x) {
    var r = x.r, m = x.m;
    var tags = (r.tags || []).filter(function (t) { return t !== "danger" && CAT[t]; })
      .map(function (t) { return '<span class="tag ' + CAT[t].cls + '">' + CAT[t].label + "</span>"; }).join("");
    var head = '<span class="b-top"><span class="b-name">' + r.name + "<em>" + (r.area || "") + "</em></span>" +
      (m.ratio && m.ratio >= 80 ? '<span class="b-warn">전세가율 ' + m.ratio.toFixed(0) + "%</span>"
        : m.ratio && m.ratio >= 65 ? '<span class="b-warn warn">전세가율 ' + m.ratio.toFixed(0) + "%</span>" : "") +
      '<span class="b-fit ' + m.level + '">' + LEVEL[m.level] + "</span></span>";
    var figure = '<span class="b-figure"><b>' + fmt(m.price) + "</b><em>" + m.area + "㎡ 매매</em>" +
      (tags ? '<span class="b-tags">' + tags + "</span>" : "") + "</span>";
    var nums, meta;
    if (B.mode === "invest") {
      nums = '<span class="b-nums">' +
        "<span><i>갭</i><b>" + fmt(m.gap) + "</b></span>" +
        "<span><i>전세가율</i><b>" + (m.ratio ? m.ratio.toFixed(1) : "—") + "%</b></span>" +
        "<span><i>1년</i><b class=\"" + cls(r.year) + "\">" + (r.year === null || r.year === undefined ? "—" : pct(r.year, 1)) + "</b></span>" +
        "</span>";
      meta = "전세 " + fmt(m.jeon) + " · 1주 " + pct(r.week) + " · 기사 " + (r.newsCount || 0) + "건" +
        (r.pros ? " · " + r.pros : "");
    } else {
      nums = '<span class="b-nums">' +
        "<span><i>필요 현금</i><b>" + fmt(m.need) + "</b></span>" +
        "<span><i>대출</i><b>" + fmt(m.loan) + "</b></span>" +
        "<span><i>월 원리금</i><b>" + Math.round(m.monthly).toLocaleString("ko-KR") + "만</b></span>" +
        "</span>";
      meta = "1년 " + (r.year === null || r.year === undefined ? "—" : pct(r.year, 1)) + " · 기사 " +
        (r.newsCount || 0) + "건 · 1주 " + pct(r.week) + (r.pros ? " · " + r.pros : "");
    }
    return '<li class="b-item"><button type="button" class="b-card" data-id="' + r.id + '" aria-current="' +
      (state.selected === r.id ? "true" : "false") + '">' + head + figure + nums +
      '<span class="b-meta">' + meta + "</span></button></li>";
  }

  function renderBudget() {
    var line = document.getElementById("b-line");
    var sum = document.getElementById("b-summary");
    var list = document.getElementById("b-list");
    var more = document.getElementById("b-more");
    if (!list || !line || !sum) return;
    var rows = bRows();
    var fit = rows.filter(function (x) { return x.m.fit; });
    fit.sort(function (x, y) { return bScore(y) - bScore(x); });

    line.innerHTML = budgetLineHtml(fit);
    sum.innerHTML = budgetSummaryHtml(fit);

    var shown = state.bShowAll ? fit : fit.slice(0, CARD_LIMIT);
    list.innerHTML = shown.length
      ? shown.map(budgetCardHtml).join("")
      : '<li class="b-empty">조건에 맞는 지역이 없습니다. 현금을 늘리거나 59㎡·LTV 70%로 바꿔 보세요.</li>';
    if (more) {
      more.hidden = fit.length <= CARD_LIMIT;
      more.textContent = state.bShowAll
        ? "접기"
        : "조건에 맞는 나머지 " + (fit.length - CARD_LIMIT) + "개 지역 보기";
    }
  }

  function updateMapLegend() {
    var el = document.getElementById("map-legend");
    if (!el) return;
    el.innerHTML = budgetActive()
      ? '<span><i style="background:#0f766e"></i>여유</span>' +
        '<span><i style="background:#b45309"></i>적정</span>' +
        '<span><i style="background:#b91c1c"></i>빠듯</span>' +
        '<span><i style="background:#cbd5e1"></i>조건 밖</span>'
      : '<span><i style="background:#dc2626"></i>상승</span>' +
        '<span><i style="background:#2563eb"></i>조정</span>' +
        '<span><i style="background:#0f766e"></i>보합</span>' +
        '<span><i style="background:#111827"></i>선택</span>';
  }

  function syncBudgetUi() {
    var btn = document.getElementById("b-map-toggle");
    if (btn) {
      btn.setAttribute("aria-pressed", budgetActive() ? "true" : "false");
      btn.innerHTML = '<span class="dot"></span>' + (budgetActive() ? "지도 강조 끄기" : "지도에 강조");
    }
    var inv = B.mode === "invest";
    var ltvWrap = document.getElementById("b-ltv-wrap");
    var rateWrap = document.getElementById("b-rate-wrap");
    if (ltvWrap) ltvWrap.hidden = inv;
    if (rateWrap) rateWrap.hidden = inv;
    var hint = document.getElementById("map-hint");
    if (hint) {
      hint.textContent = budgetActive()
        ? "자금 조건에 맞는 지역만 선명하게 표시합니다 · 배지를 누르면 확대됩니다"
        : "권역·지역 배지를 누르면 확대됩니다 · 아파트 가격 핀을 누르면 상세가 열립니다";
    }
    updateMapLegend();
  }

  function applyBudget() {
    state.bCache = null;
    renderBudget();
    renderList();
    if (MapView.ready) recolorPolygons();
    syncBudgetUi();
  }

  function markCashChips() {
    document.querySelectorAll("[data-cash]").forEach(function (b) {
      b.setAttribute("aria-pressed", parseInt(b.getAttribute("data-cash"), 10) === B.cash ? "true" : "false");
    });
  }

  function gotoBudgetRegion(id) {
    selectRegion(id, true);
    var sec = document.getElementById("map");
    if (sec) sec.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function bindBudget() {
    var cash = document.getElementById("b-cash");
    var hint = document.getElementById("b-cash-hint");

    function readCash(auto) {
      var v = parseFloat(String(cash.value).replace(/,/g, ""));
      B.cash = isFinite(v) && v > 0 ? v : 0;
      if (hint) hint.textContent = "= " + (B.cash ? fmt(B.cash) : "0만");
      if (auto && B.cash > 0) B.on = true;
      markCashChips();
      applyBudget();
    }
    if (cash) {
      cash.addEventListener("input", function () { readCash(true); });
      cash.addEventListener("change", function () { readCash(true); });
    }
    document.querySelectorAll("[data-cash]").forEach(function (b) {
      b.addEventListener("click", function () {
        var v = parseInt(b.getAttribute("data-cash"), 10);
        B.cash = v;
        B.on = true;
        if (cash) cash.value = v;
        if (hint) hint.textContent = "= " + fmt(v);
        markCashChips();
        applyBudget();
      });
    });
    document.querySelectorAll('input[name="b-mode"]').forEach(function (el) {
      el.addEventListener("change", function () {
        if (!el.checked) return;
        B.mode = el.value;
        if (B.cash > 0) B.on = true;
        state.bShowAll = false;
        applyBudget();
      });
    });
    document.querySelectorAll('input[name="b-area"]').forEach(function (el) {
      el.addEventListener("change", function () {
        if (!el.checked) return;
        B.area = el.value === "59" ? 59 : 84;
        if (B.cash > 0) B.on = true;
        state.bShowAll = false;
        applyBudget();
      });
    });
    var ltv = document.getElementById("b-ltv");
    if (ltv) ltv.addEventListener("change", function () {
      B.ltv = parseFloat(ltv.value) || 0.7;
      applyBudget();
    });
    ["b-rate", "b-cost"].forEach(function (id) {
      var el = document.getElementById(id);
      if (!el) return;
      el.addEventListener("input", function () {
        var v = parseFloat(el.value);
        if (id === "b-rate") B.rate = isFinite(v) && v >= 0 ? v : 0;
        else B.cost = isFinite(v) && v >= 0 ? v : 0;
        applyBudget();
      });
    });
    var toggle = document.getElementById("b-map-toggle");
    if (toggle) toggle.addEventListener("click", function () {
      if (!B.cash) {
        if (hint) hint.textContent = "보유 현금을 먼저 입력해 주세요";
        if (cash) cash.focus();
        return;
      }
      B.on = !B.on;
      applyBudget();
      if (B.on) {
        var sec = document.getElementById("map");
        if (sec) sec.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    });
    var list = document.getElementById("b-list");
    if (list) list.addEventListener("click", function (e) {
      var card = e.target.closest ? e.target.closest(".b-card") : null;
      if (card) gotoBudgetRegion(card.getAttribute("data-id"));
    });
    var more = document.getElementById("b-more");
    if (more) more.addEventListener("click", function () {
      state.bShowAll = !state.bShowAll;
      renderBudget();
    });
    markCashChips();
    if (hint) hint.textContent = "= " + fmt(B.cash);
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
    state.bShowAll = false;
    state.bCache = null;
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
    bindBudget();
    bindSearch();
    bindCalculators();
    renderBudget();
    syncBudgetUi();
    bindTabs();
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

  // 다른 스크립트(관심 지역·비교함·청약 모니터)가 지도 선택을 부를 수 있게 노출한다.
  window.REApp = {
    select: function (id) { selectRegion(id, true); },
    budget: function () { return B; },
    regions: function () { return state.regions; },
    /* 현재 지도 확대 단계(작을수록 확대) — 확대·축소 버튼과 동기 */
    level: function () { return MapView.ready ? MapView.map.getLevel() : null; },
    /* 탭 전환 (다른 스크립트에서 지도/청약 탭으로 보낼 때) */
    tab: function (name) { showTab(name); }
  };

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
