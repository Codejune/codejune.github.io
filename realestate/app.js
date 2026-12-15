/* 부동산 지도 · 전세사기 위험도 진단 — 화면 동작 (외부 전송 없음, 모든 계산은 브라우저 안에서) */
(function () {
  "use strict";

  var REGIONS = window.REGIONS || [];
  var META = window.REALESTATE_META || {};
  var CAT = {
    rise: { label: "상승", color: "#c9302c", cls: "tag-rise" },
    fall: { label: "조정", color: "#1a5fb4", cls: "tag-fall" },
    emerging: { label: "호재", color: "#b26a00", cls: "tag-emerging" },
    school: { label: "학군지", color: "#0b6e63", cls: "tag-school" },
    biz: { label: "상업·업무", color: "#5b4b9c", cls: "tag-biz" },
    danger: { label: "전세가율 80%+", color: "#8e1b1b", cls: "tag-danger" }
  };
  var CONVERT_RATE = 6.5; /* HUG 보증금 환산·시장 관행 6.5% */
  var LEGAL_CAP = 5.25;   /* 기준금리 3.25% + 2%p */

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
  function cls(v) { return v > 0.0001 ? "up" : (v < -0.0001 ? "down" : "flat"); }
  function ratio(r) { return r.jeonse84 / r.deal84 * 100; }
  function monthly(r) {
    var dep = Math.round(r.jeonse84 * 0.3 / 100) * 100;
    var rent = Math.round((r.jeonse84 - dep) * CONVERT_RATE / 100 / 12);
    return { dep: dep, rent: rent };
  }
  function tagsHtml(r) {
    return r.tags.map(function (t) {
      if (t === "danger" && ratio(r) < 80) return "";
      return '<span class="tag ' + CAT[t].cls + '">' + CAT[t].label + "</span>";
    }).join("");
  }
  function findRegion(id) {
    for (var i = 0; i < REGIONS.length; i++) if (REGIONS[i].id === id) return REGIONS[i];
    return null;
  }

  /* ---------- KPI ---------- */
  var kpiBox = document.getElementById("kpis");
  if (kpiBox && META.kpis) {
    kpiBox.innerHTML = META.kpis.map(function (k) {
      return '<dl class="kpi"><dt>' + k.label + "</dt><dd class=\"" + k.cls + '">' +
        k.value + '<span class="sub">' + k.sub + "</span></dd></dl>";
    }).join("");
  }

  /* ---------- 필터·목록·상세 ---------- */
  var state = { filter: "all", q: "", selected: null };
  var map = null, markers = {}, tileLayer = null;

  var listEl = document.getElementById("region-list");
  var countEl = document.getElementById("region-count");
  var detailEl = document.getElementById("detail");
  var mapEl = document.getElementById("map-canvas");

  function match(r) {
    var f = state.filter;
    if (f === "danger") {
      if (ratio(r) < 80) return false;
    } else if (f !== "all") {
      if (r.tags.indexOf(f) === -1) return false;
    }
    if (state.q) {
      var hay = (r.name + " " + r.area + " " + r.headline + " " + r.pros).toLowerCase();
      if (hay.indexOf(state.q.toLowerCase()) === -1) return false;
    }
    return true;
  }

  function visible() { return REGIONS.filter(match); }

  function markerColor(r) {
    if (state.filter === "all") {
      if (r.week < 0) return CAT.fall.color;
      if (r.year !== null && r.year >= 15) return "#b52a26";
      return CAT.rise.color;
    }
    if (state.filter === "danger") return CAT.danger.color;
    return r.tags.indexOf(state.filter) !== -1 ? CAT[state.filter].color : "#9aa7b8";
  }

  function renderList() {
    var rows = visible();
    if (countEl) countEl.textContent = rows.length + "개 지역";
    if (!listEl) return;
    if (!rows.length) {
      listEl.innerHTML = '<li style="padding:14px;color:var(--text-3);font-size:.88rem;">조건에 맞는 지역이 없습니다. 검색어나 필터를 바꿔 보세요.</li>';
      return;
    }
    listEl.innerHTML = rows.map(function (r) {
      var rt = ratio(r), w = r.week;
      return '<li><button class="region-btn" type="button" data-id="' + r.id + '" aria-current="' +
        (state.selected === r.id ? "true" : "false") + '">' +
        '<span class="nm">' + r.name + tagsHtml(r) + "</span>" +
        '<span class="pct ' + cls(w) + '">' + pct(w) + "</span>" +
        '<span class="meta">84㎡ ' + fmt(r.deal84) + " · 전세가율 " + rt.toFixed(1) + "%</span>" +
        "</button></li>";
    }).join("");
  }

  function renderMarkers() {
    if (!map) return;
    Object.keys(markers).forEach(function (k) { map.removeLayer(markers[k]); });
    markers = {};
    var rows = visible();
    rows.forEach(function (r) {
      var tier = r.deal84 >= 150000 ? 10 : r.deal84 >= 100000 ? 9 : r.deal84 >= 70000 ? 8 : 7;
      var m = L.circleMarker([r.lat, r.lng], {
        radius: tier, color: "#ffffff", weight: 2, opacity: .95,
        fillColor: markerColor(r), fillOpacity: .92
      });
      m.bindTooltip(r.name, { direction: "top", offset: [0, -6] });
      m.bindPopup(
        "<b>" + r.name + "</b><br>" +
        '<div class="popup-row"><span>84㎡ 매매</span><span>' + fmt(r.deal84) + "</span></div>" +
        '<div class="popup-row"><span>84㎡ 전세</span><span>' + fmt(r.jeonse84) + "</span></div>" +
        '<div class="popup-row"><span>전세가율</span><span>' + ratio(r).toFixed(1) + "%</span></div>" +
        '<div class="popup-row"><span>1주 변동</span><span class="' + cls(r.week) + '">' + pct(r.week) + "</span></div>"
      );
      m.on("click", function () { selectRegion(r.id, false); });
      m.addTo(map);
      markers[r.id] = m;
    });
    if (rows.length) {
      var bounds = L.latLngBounds(rows.map(function (r) { return [r.lat, r.lng]; }));
      map.fitBounds(bounds.pad(0.12), { animate: false });
    }
  }

  function renderDetail() {
    if (!detailEl) return;
    var r = findRegion(state.selected);
    if (!r) {
      detailEl.innerHTML = '<p class="detail-empty">지도에서 지역을 클릭하거나 아래 목록에서 골라 주세요. 매매·전세 시세와 전세가율, 호재를 한 화면에서 볼 수 있습니다.</p>';
      return;
    }
    var rt = ratio(r), m = monthly(r);
    var barCls = rt >= 80 ? "danger" : rt >= 70 ? "warn" : "";
    var yearly = r.year === null ? "—" : pct(r.year, 1);
    detailEl.innerHTML =
      "<h3>" + r.name + tagsHtml(r) + "</h3>" +
      '<p class="sub">' + r.area + " · " + r.headline + "</p>" +
      '<div class="price-grid">' +
      "<div><span>84㎡ 매매</span><b>" + fmt(r.deal84) + "</b></div>" +
      "<div><span>84㎡ 전세</span><b>" + fmt(r.jeonse84) + "</b></div>" +
      "<div><span>84㎡ 월세(환산)</span><b>" + fmt(m.dep) + " / " + m.rent + "만</b></div>" +
      "</div>" +
      '<div class="price-grid">' +
      "<div><span>59㎡ 매매</span><b>" + fmt(r.deal84 * 0.76) + "</b></div>" +
      "<div><span>59㎡ 전세</span><b>" + fmt(r.jeonse84 * 0.78) + "</b></div>" +
      "<div><span>평당(전용)</span><b>" + Math.round(r.deal84 / 25.41).toLocaleString("ko-KR") + "만</b></div>" +
      "</div>" +
      "<div><span style=\"font-size:.76rem;color:var(--text-3);\">전세가율 " + rt.toFixed(1) + "%</span>" +
      '<div class="ratio-bar" role="img" aria-label="전세가율 ' + rt.toFixed(1) + '퍼센트"><i class="' + barCls + '" style="width:' + Math.min(rt, 100) + '%"></i></div></div>' +
      "<dl>" +
      "<dt>1주 변동</dt><dd class=\"" + cls(r.week) + "\">" + pct(r.week) + "</dd>" +
      "<dt>1년 변동</dt><dd class=\"" + (r.year === null ? "flat" : cls(r.year)) + "\">" + yearly + "</dd>" +
      "<dt>매매−전세 갭</dt><dd>" + fmt(r.deal84 - r.jeonse84) + "</dd>" +
      "</dl>" +
      '<ul class="news">' + r.news.map(function (n) { return "<li>" + n + "</li>"; }).join("") + "</ul>" +
      '<p class="sub" style="margin-top:10px;">' + r.pros + "</p>" +
      '<a class="more-link" href="https://rt.molit.go.kr/" target="_blank" rel="noopener">국토부 실거래가에서 실제 거래 확인 →</a>';
  }


  /* 데스크톱에서 지도 높이를 오른쪽 패널 높이에 맞춥니다 */
  function syncMapHeight() {
    if (!mapEl) return;
    if (window.innerWidth < 901) {
      mapEl.style.height = "";
      if (map) map.invalidateSize();
      return;
    }
    var side = document.querySelector(".layout .side");
    if (!side) return;
    var h = Math.min(Math.max(side.offsetHeight, 520), 920);
    mapEl.style.height = h + "px";
    if (map) map.invalidateSize();
  }
  var syncTimer = null;
  function scheduleSync() {
    if (syncTimer) clearTimeout(syncTimer);
    syncTimer = setTimeout(syncMapHeight, 60);
  }
  window.addEventListener("resize", scheduleSync);

  function selectRegion(id, pan) {
    state.selected = id;
    renderList();
    renderDetail();
    if (pan && map && markers[id]) map.panTo(markers[id].getLatLng());
    if (map && markers[id] && window.matchMedia("(max-width: 900px)").matches) {
      var d = document.getElementById("detail-panel");
      if (d) d.scrollIntoView({ behavior: "smooth", block: "center" });
    }
    scheduleSync();
  }

  if (listEl) {
    listEl.addEventListener("click", function (e) {
      var btn = e.target.closest ? e.target.closest(".region-btn") : null;
      if (!btn) return;
      selectRegion(btn.getAttribute("data-id"), true);
    });
  }

  document.querySelectorAll("[data-filter]").forEach(function (btn) {
    btn.addEventListener("click", function () {
      state.filter = btn.getAttribute("data-filter");
      document.querySelectorAll("[data-filter]").forEach(function (b) {
        b.setAttribute("aria-pressed", b === btn ? "true" : "false");
      });
      renderMarkers();
      renderList();
    });
  });
  var searchEl = document.getElementById("region-search");
  if (searchEl) {
    searchEl.addEventListener("input", function () {
      state.q = searchEl.value.trim();
      renderMarkers();
      renderList();
    });
  }

  /* ---------- 지도 초기화 ---------- */
  function initMap() {
    if (!mapEl) return;
    if (typeof L === "undefined") {
      mapEl.innerHTML = '<div class="map-fallback">지도를 불러오지 못했습니다.<br>아래 목록과 표에서 지역별 시세를 확인할 수 있습니다.</div>';
      return;
    }
    map = L.map(mapEl, { scrollWheelZoom: false, zoomControl: true, attributionControl: true })
      .setView([37.52, 126.98], 10);
    tileLayer = L.tileLayer(
      "https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}",
      {
        maxZoom: 18, minZoom: 7,
        attribution: 'Tiles &copy; Esri &mdash; Esri, HERE, Garmin, &copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
      }
    ).addTo(map);
    map.on("click", function () { /* 지도 빈 곳 클릭은 선택 유지 */ });
    renderMarkers();
    renderList();
    renderDetail();
    scheduleSync();
  }

  /* ---------- 지역 표 ---------- */
  function buildTable() {
    var tbody = document.getElementById("region-tbody");
    if (!tbody) return;
    var rows = REGIONS.slice().sort(function (a, b) { return ratio(b) - ratio(a); });
    tbody.innerHTML = rows.map(function (r) {
      var rt = ratio(r), m = monthly(r);
      return "<tr>" +
        '<td class="nm">' + r.name + "</td>" +
        "<td>" + fmt(r.deal84) + "</td>" +
        "<td>" + fmt(r.jeonse84) + "</td>" +
        "<td>" + fmt(m.dep) + " / " + m.rent + "만</td>" +
        "<td>" + rt.toFixed(1) + "%</td>" +
        '<td class="' + cls(r.week) + '">' + pct(r.week) + "</td>" +
        '<td class="' + (r.year === null ? "flat" : cls(r.year)) + '">' + (r.year === null ? "—" : pct(r.year, 1)) + "</td>" +
        '<td class="tags">' + tagsHtml(r) + "</td>" +
        "</tr>";
    }).join("");
  }

  /* ---------- 전세사기 위험도 계산기 ---------- */
  var jc = {
    basis: document.querySelector('input[name="j-basis"]:checked'),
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

    /* HUG 기준 주택가격: 시세가 확인되면 시세, 공시가격만 알면 공시가격×140% */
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
    var hugRatio = combined / housingPrice * 100;      /* 보증금+선순위 / 주택가격 */
    var jeonseRatio = deposit / housingPrice * 100;    /* 전세가율(주택가격 기준) */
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
      '<div class="verdict ' + level + '"><div class="lvl">' + levelText + '<small>위험도 ' + score + "/100</small></div><p>" + levelMsg + "</p></div>" +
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

  ["input", "change"].forEach(function (ev) {
    document.querySelectorAll("#jeonse-form input, #jeonse-form select").forEach(function (el) {
      el.addEventListener(ev, calcJeonse);
    });
  });
  document.querySelectorAll(".check-list input").forEach(function (el) {
    el.addEventListener("change", function () {
      var all = document.querySelectorAll(".check-list input");
      var done = document.querySelectorAll(".check-list input:checked").length;
      var p = document.getElementById("check-progress");
      if (p) p.textContent = done + " / " + all.length + " 항목 확인";
    });
  });

  /* ---------- 전월세 전환 계산기 ---------- */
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
  ["input", "change"].forEach(function (ev) {
    document.querySelectorAll("#convert-form input").forEach(function (el) { el.addEventListener(ev, calcConvert); });
  });

  /* ---------- 수익률·대출 계산기 ---------- */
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
  ["input", "change"].forEach(function (ev) {
    document.querySelectorAll("#yield-form input").forEach(function (el) { el.addEventListener(ev, calcYield); });
  });

  /* ---------- 탭 ---------- */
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

  /* ---------- 시작 ---------- */
  function boot() {
    initMap();
    buildTable();
    updateHints();
    if (document.querySelector('input[name="j-basis"]:checked')) {
      var isG = document.querySelector('input[name="j-basis"]:checked').value === "gongsi";
      var pw = document.getElementById("j-price-wrap");
      var gw = document.getElementById("j-gongsi-wrap");
      if (pw) pw.hidden = isG;
      if (gw) gw.hidden = !isG;
    }
    calcJeonse();
    calcConvert();
    calcYield();
    /* 공시가격/매매시세 전환 */
    document.querySelectorAll('input[name="j-basis"]').forEach(function (el) {
      el.addEventListener("change", function () {
        var isG = el.value === "gongsi";
        var pw = document.getElementById("j-price-wrap");
        var gw = document.getElementById("j-gongsi-wrap");
        if (pw) pw.hidden = isG;
        if (gw) gw.hidden = !isG;
      });
    });
    var first = document.getElementById("region-list") && document.querySelector(".region-btn");
    if (first) selectRegion(first.getAttribute("data-id"), false);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
