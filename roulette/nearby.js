/* ==========================================================================
   룰렛 — 주변 식당 불러오기 (카카오 로컬 API)
   - 현재 위치(geolocation) 또는 동네·역 이름으로 주변 음식점(FD6)을 찾아
     원판 항목으로 채운다.
   - 카카오 로컬은 별점을 주지 않으므로 카카오맵·네이버지도 링크를 함께 제공한다.
   ========================================================================== */
(function () {
  "use strict";

  var root = document.getElementById("panel-nearby");
  if (!root) return;

  var MAX = 15;
  var state = { center: null, radius: 1000, cat: "전체", results: [], selected: {}, busy: false };
  window.NEARBY_PLACES = window.NEARBY_PLACES || {};

  var $ = function (id) { return document.getElementById(id); };
  function setStatus(msg) { $("nbStatus").textContent = msg; }
  function mapLink(kind, name, lat, lng) {
    if (kind === "kakao") return "https://map.kakao.com/?q=" + encodeURIComponent(name);
    if (kind === "naver") return "https://map.naver.com/p/search/" + encodeURIComponent(name);
    return "https://map.kakao.com/link/to/" + encodeURIComponent(name) + "," + lat + "," + lng;
  }

  function kakaoReady(cb) {
    if (window.kakao && kakao.maps && kakao.maps.services) return cb();
    if (window.kakao && kakao.maps && kakao.maps.load) {
      try { kakao.maps.load(cb); return; } catch (e) { /* fall through */ }
    }
    setStatus("지도 서비스를 불러오지 못했습니다. 잠시 뒤 새로고침하거나 아래 룰렛 항목을 직접 쓰세요.");
  }

  function normalize(p) {
    return {
      id: p.id || (p.place_name + (p.x || "")),
      name: p.place_name,
      category: (p.category_name || "").split(" > ").slice(-1)[0] || "음식점",
      address: p.road_address_name || p.address_name || "",
      distance: p.distance || "",
      lat: Number(p.y), lng: Number(p.x),
      kakao: mapLink("kakao", p.place_name, p.y, p.x),
      naver: mapLink("naver", p.place_name, p.y, p.x),
      route: mapLink("route", p.place_name, p.y, p.x),
      phone: p.phone || ""
    };
  }

  function merge(list) {
    var seen = {}, out = [];
    list.forEach(function (p) {
      if (!p || !p.place_name) return;
      if (p.category_group_code && p.category_group_code !== "FD6") return;
      if (seen[p.id] || seen[p.place_name]) return;
      seen[p.id] = seen[p.place_name] = 1;
      out.push(normalize(p));
    });
    return out;
  }

  function searchAt(center) {
    if (!center) return;
    if (state.busy) return;
    state.busy = true;
    setStatus("주변 음식점을 찾는 중…");
    var opts = {
      location: new kakao.maps.LatLng(center.lat, center.lng),
      radius: state.radius,
      sort: kakao.maps.services.SortBy.DISTANCE,
      size: MAX
    };
    var ps = new kakao.maps.services.Places();
    function done(data, status) {
      state.busy = false;
      if (status === kakao.maps.services.Status.OK) {
        state.results = merge(data).slice(0, MAX);
        state.selected = {};
        state.results.forEach(function (p, i) { if (i < MAX) state.selected[p.id] = true; });
        render();
        setStatus(state.results.length + "곳을 찾았습니다 · 반경 " + (state.radius >= 1000 ? (state.radius / 1000) + "km" : state.radius + "m") + " · " + state.cat +
          " · 체크를 풀면 원판에서 빠집니다.");
      } else if (status === kakao.maps.services.Status.ZERO_RESULT) {
        state.results = []; render();
        setStatus("이 반경·종류에 맞는 음식점이 없습니다. 반경을 넓히거나 종류를 바꿔 보세요.");
      } else {
        state.results = []; render();
        setStatus("검색이 잠시 막혔습니다. 잠시 뒤 다시 시도해 주세요.");
      }
    }
    if (state.cat === "전체") {
      ps.categorySearch("FD6", done, opts);
    } else if (state.cat === "분식카페") {
      var got = [];
      var left = 2;
      ["분식", "카페"].forEach(function (kw) {
        ps.keywordSearch(kw, function (data, status) {
          if (status === kakao.maps.services.Status.OK) got = got.concat(data);
          if (--left === 0) done(got, kakao.maps.services.Status.OK);
        }, opts);
      });
    } else {
      ps.keywordSearch(state.cat, done, opts);
    }
  }

  function locate(query, cb) {
    var ps = new kakao.maps.services.Places();
    ps.keywordSearch(query, function (data, status) {
      if (status === kakao.maps.services.Status.OK && data.length) {
        var p = data[0];
        cb({ lat: Number(p.y), lng: Number(p.x), label: p.place_name || query });
      } else {
        cb(null);
      }
    }, { size: 1 });
  }

  function render() {
    var list = $("nbList");
    var fill = $("nbFill");
    var n = 0;
    if (!state.results.length) {
      list.innerHTML = "";
      fill.disabled = true;
      $("nbCount").textContent = "0곳";
      return;
    }
    list.innerHTML = state.results.map(function (p) {
      var on = !!state.selected[p.id];
      if (on) n++;
      return '<li class="nb-item' + (on ? " is-on" : "") + '">' +
        '<label class="nb-check"><input type="checkbox" data-pick="' + p.id + '"' + (on ? " checked" : "") + "><span></span></label>" +
        '<div class="nb-body"><b>' + escapeHtml(p.name) + "</b>" +
        '<span class="nb-cat">' + escapeHtml(p.category) + (p.distance ? " · " + p.distance + "m" : "") + "</span>" +
        '<span class="nb-addr">' + escapeHtml(p.address) + "</span></div>" +
        '<span class="nb-links"><a href="' + p.kakao + '" target="_blank" rel="noopener noreferrer">카카오맵</a>' +
        '<a href="' + p.naver + '" target="_blank" rel="noopener noreferrer">네이버지도</a></span></li>';
    }).join("");
    $("nbCount").textContent = n + "곳 선택";
    fill.disabled = n < 2;
    fill.textContent = n >= 2 ? "선택한 " + n + "곳으로 룰렛 채우기" : "2곳 이상 선택하세요";
    list.querySelectorAll("[data-pick]").forEach(function (cb) {
      cb.addEventListener("change", function () {
        var id = cb.getAttribute("data-pick");
        if (cb.checked) state.selected[id] = true; else delete state.selected[id];
        render();
      });
    });
  }
  function escapeHtml(s) {
    return String(s == null ? "" : s).replace(/[&<>"]/g, function (c) {
      return ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c];
    });
  }

  function fillWheel() {
    var picked = state.results.filter(function (p) { return state.selected[p.id]; }).slice(0, 16);
    if (picked.length < 2) return;
    var items = [], places = {}, used = {};
    picked.forEach(function (p) {
      var base = p.name.length > 12 ? p.name.slice(0, 11) + "…" : p.name;
      var label = base, k = 2;
      while (used[label]) { label = base.slice(0, 9) + " " + k; k++; }
      used[label] = 1; places[label] = p; items.push(label);
    });
    window.NEARBY_PLACES = places;
    if (window.RR && window.RR.setItems) {
      window.RR.setItems("nearby", "주변 식당", "📍", "주변", items);
      window.RR.showTab("roulette");
      var card = document.getElementById("wheelCard");
      if (card) card.scrollIntoView({ behavior: "smooth", block: "center" });
      if (window.MS && window.MS.toast) window.MS.toast(items.length + "곳을 원판에 올렸습니다");
    }
  }

  function setChips(box, attr, value) {
    box.querySelectorAll("[" + attr + "]").forEach(function (b) {
      var on = b.getAttribute(attr) === value;
      b.classList.toggle("is-on", on);
      b.setAttribute("aria-pressed", on ? "true" : "false");
    });
  }

  /* ---------------- 이벤트 ---------------- */
  $("nbRadius").addEventListener("click", function (e) {
    var b = e.target.closest("[data-r]");
    if (!b) return;
    state.radius = Number(b.getAttribute("data-r"));
    setChips($("nbRadius"), "data-r", b.getAttribute("data-r"));
    if (state.center) kakaoReady(function () { searchAt(state.center); });
  });
  $("nbCats").addEventListener("click", function (e) {
    var b = e.target.closest("[data-cat]");
    if (!b) return;
    state.cat = b.getAttribute("data-cat");
    setChips($("nbCats"), "data-cat", state.cat);
    if (state.center) kakaoReady(function () { searchAt(state.center); });
  });
  $("nbSearch").addEventListener("click", function () {
    var q = $("nbQuery").value.trim();
    if (!q) { setStatus("동네나 역 이름을 먼저 넣어 주세요."); $("nbQuery").focus(); return; }
    kakaoReady(function () {
      setStatus(q + " 위치를 찾는 중…");
      locate(q, function (c) {
        if (!c) { setStatus("'" + q + "' 위치를 찾지 못했습니다. 다른 이름으로 시도해 보세요."); return; }
        state.center = c;
        $("nbNote").textContent = c.label + " 기준 · 카카오 로컬은 별점을 제공하지 않아 리뷰는 카카오맵·네이버지도에서 확인합니다.";
        searchAt(c);
      });
    });
  });
  $("nbQuery").addEventListener("keydown", function (e) {
    if (e.key === "Enter") { e.preventDefault(); $("nbSearch").click(); }
  });
  $("nbGeo").addEventListener("click", function () {
    if (!navigator.geolocation) { setStatus("이 브라우저는 위치를 지원하지 않습니다. 동네·역을 검색해 주세요."); return; }
    setStatus("현재 위치를 확인하는 중…");
    kakaoReady(function () {
      navigator.geolocation.getCurrentPosition(function (pos) {
        state.center = { lat: pos.coords.latitude, lng: pos.coords.longitude, label: "현재 위치" };
        $("nbNote").textContent = "현재 위치 기준 · 카카오 로컬은 별점을 제공하지 않아 리뷰는 카카오맵·네이버지도에서 확인합니다.";
        searchAt(state.center);
      }, function () {
        setStatus("위치 권한이 꺼져 있습니다. 동네·역 이름으로 검색해 주세요.");
      }, { enableHighAccuracy: true, timeout: 8000, maximumAge: 60000 });
    });
  });
  $("nbAll").addEventListener("click", function () {
    var allOn = state.results.every(function (p) { return state.selected[p.id]; });
    state.selected = {};
    if (!allOn) state.results.forEach(function (p) { state.selected[p.id] = true; });
    render();
  });
  $("nbFill").addEventListener("click", fillWheel);
})();
