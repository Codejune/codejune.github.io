/* ==========================================================================
   부동산 — 관심 지역 · 비교함 · 5년 총비용 · 주목 단지/주의 구역 · 청약 모니터
   data.json을 직접 읽어 app.js와 독립적으로 동작한다.
   노출: window.REInsight
   ========================================================================== */
(function () {
  "use strict";

  var KEY_WATCH = "re_watch_v1";
  var KEY_CMP = "re_compare_v1";

  var state = { regions: [], byId: {}, watch: [], compare: [], subs: [], subMeta: null, subFilter: "all" };

  function $(s, r) { return (r || document).querySelector(s); }
  function $$(s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); }
  function manwon(n) {
    var v = Math.round(n || 0), eok = Math.floor(v / 10000), man = v % 10000;
    if (eok && man) return eok + "억 " + man.toLocaleString("ko-KR") + "만";
    if (eok) return eok + "억";
    return man.toLocaleString("ko-KR") + "만";
  }
  function num(v) { var n = Number(String(v).replace(/[^0-9.\-]/g, "")); return isFinite(n) ? n : 0; }
  function load(key, fb) { try { var v = JSON.parse(localStorage.getItem(key) || "null"); return Array.isArray(v) ? v : fb; } catch (e) { return fb; } }
  function save(key, v) { try { localStorage.setItem(key, JSON.stringify(v)); } catch (e) {} }
  function toast(msg) {
    if (window.MS && window.MS.toast) return window.MS.toast(msg);
    var el = $("#re-toast");
    if (!el) { el = document.createElement("div"); el.id = "re-toast"; el.className = "re-toast"; el.setAttribute("role", "status"); document.body.appendChild(el); }
    el.textContent = msg; el.classList.add("is-on");
    clearTimeout(el._t); el._t = setTimeout(function () { el.classList.remove("is-on"); }, 1800);
  }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]; }); }
  function q(name) { return encodeURIComponent(name); }

  function loadData() {
    return fetch("data.json", { cache: "no-store" }).then(function (r) { return r.json(); }).then(function (d) {
      state.regions = (d.regions || []).filter(function (x) { return x && x.id; });
      state.byId = {};
      state.regions.forEach(function (r) { state.byId[r.id] = r; });
      state.subs = d.subscriptions || [];
      state.subMeta = d.subscriptionMeta || null;
      return d;
    }).catch(function () { return null; });
  }

  /* --------------------------------------------------------- 관심 지역 */
  function toggleWatch(id) {
    var i = state.watch.indexOf(id);
    if (i > -1) state.watch.splice(i, 1);
    else { state.watch.push(id); if (state.watch.length > 12) state.watch.shift(); }
    save(KEY_WATCH, state.watch);
    renderWatch(); syncButtons(); renderSubs();
    toast(i > -1 ? "관심 지역에서 뺐습니다" : "관심 지역에 담았습니다");
  }
  function renderWatch() {
    var host = $("#re-watch");
    if (!host) return;
    if (!state.watch.length) {
      host.innerHTML = '<p class="re-empty">아직 담은 지역이 없습니다. 지역 상세의 <b>☆ 관심</b>을 누르면 여기에 모이고, 청약 모니터에서 이 지역 공고만 따로 볼 수 있습니다. 담은 값은 이 브라우저에만 저장됩니다.</p>';
      return;
    }
    host.innerHTML = state.watch.map(function (id) {
      var r = state.byId[id];
      if (!r) return "";
      return '<span class="re-chip"><button type="button" class="re-chip-go" data-go="' + esc(id) + '">' + esc(r.name) + "</button>" +
        '<button type="button" class="re-chip-x" data-unwatch="' + esc(id) + '" aria-label="' + esc(r.name) + ' 관심 지역에서 빼기">✕</button></span>';
    }).join("");
    $$("[data-go]", host).forEach(function (b) { b.addEventListener("click", function () { openRegion(b.getAttribute("data-go")); }); });
    $$("[data-unwatch]", host).forEach(function (b) { b.addEventListener("click", function () { toggleWatch(b.getAttribute("data-unwatch")); }); });
  }
  function syncButtons() {
    $$("[data-watch]").forEach(function (b) {
      var on = state.watch.indexOf(b.getAttribute("data-watch")) > -1;
      b.classList.toggle("is-on", on);
      b.textContent = on ? "★ 관심" : "☆ 관심";
      b.setAttribute("aria-pressed", on ? "true" : "false");
    });
    $$("[data-compare]").forEach(function (b) {
      var on = state.compare.indexOf(b.getAttribute("data-compare")) > -1;
      b.classList.toggle("is-on", on);
      b.textContent = on ? "✓ 비교 중" : "⇄ 비교";
      b.setAttribute("aria-pressed", on ? "true" : "false");
    });
  }
  function openRegion(id) {
    if (window.REApp && typeof window.REApp.select === "function") { window.REApp.select(id); return; }
    var card = document.querySelector('[data-id="' + id + '"]');
    if (card) { card.click(); card.scrollIntoView({ block: "center", behavior: "smooth" }); }
  }

  /* ------------------------------------------------------------ 비교함 */
  function toggleCompare(id) {
    var i = state.compare.indexOf(id);
    if (i > -1) state.compare.splice(i, 1);
    else {
      if (state.compare.length >= 3) { toast("비교는 3개 지역까지 담을 수 있습니다"); return; }
      state.compare.push(id);
    }
    save(KEY_CMP, state.compare);
    renderCompare(); syncButtons();
  }
  function rentYield(r) {
    if (!r.deal84 || !r.jeonse84) return null;
    return (r.jeonse84 - 1000) * 0.065 / r.deal84 * 100;
  }
  function renderCompare() {
    var host = $("#re-compare");
    if (!host) return;
    if (!state.compare.length) {
      host.innerHTML = '<p class="re-empty">비교할 지역을 2~3개 담으면 매매·전세·전세가율·1년 변동·갭을 나란히 볼 수 있습니다.</p>';
      return;
    }
    var rows = [
      { k: "매매 (84㎡)", get: function (r) { return r.deal84 ? manwon(r.deal84) : "—"; } },
      { k: "전세 (84㎡)", get: function (r) { return r.jeonse84 ? manwon(r.jeonse84) : "—"; } },
      { k: "전세가율", get: function (r) { return r.ratio ? r.ratio.toFixed(1) + "%" : "—"; }, cls: function (r) { return r.ratio >= 80 ? "is-warn" : r.ratio <= 65 ? "is-good" : ""; } },
      { k: "갭 (매매−전세)", get: function (r) { return (r.deal84 && r.jeonse84) ? manwon(r.deal84 - r.jeonse84) : "—"; } },
      { k: "1년 변동", get: function (r) { return r.year == null ? "—" : (r.year > 0 ? "+" : "") + r.year.toFixed(2) + "%"; }, cls: function (r) { return r.year > 0 ? "is-up" : r.year < 0 ? "is-down" : ""; } },
      { k: "주간 변동", get: function (r) { return r.week == null ? "—" : (r.week > 0 ? "+" : "") + r.week.toFixed(2) + "%"; } },
      { k: "추정 월세수익률", get: function (r) { var y = rentYield(r); return y ? y.toFixed(2) + "%" : "—"; } }
    ];
    var regs = state.compare.map(function (id) { return state.byId[id]; }).filter(Boolean);
    host.innerHTML =
      '<div class="re-cmp-wrap"><table class="re-cmp"><caption class="re-sr">관심 지역 비교</caption><thead><tr><th scope="col">항목</th>' +
      regs.map(function (r) {
        return '<th scope="col"><span>' + esc(r.name) + "</span><em>" + esc(r.area || "") + "</em>" +
          '<button type="button" class="re-cmp-x" data-uncompare="' + esc(r.id) + '" aria-label="' + esc(r.name) + ' 비교에서 빼기">✕</button></th>';
      }).join("") + "</tr></thead><tbody>" +
      rows.map(function (row) {
        return "<tr><th scope=\"row\">" + row.k + "</th>" + regs.map(function (r) {
          return '<td class="' + (row.cls ? row.cls(r) : "") + '">' + row.get(r) + "</td>";
        }).join("") + "</tr>";
      }).join("") + "</tbody></table></div>" +
      '<p class="re-note">월세수익률은 전세가와 매매가 차이에 전월세전환율 6.5%를 적용한 추정값입니다(보증금 1,000만 가정). 실제 수익률은 관리비·공실에 따라 달라집니다.</p>';
    $$("[data-uncompare]", host).forEach(function (b) { b.addEventListener("click", function () { toggleCompare(b.getAttribute("data-uncompare")); }); });
  }

  /* ------------------------------------------------- 5년 총비용 계산기 */
  var cost = { buy: 60000, jeonse: 30000, deposit: 1000, rent: 60, loanPct: 60, rate: 4.2, growth: 3, alt: 3.5 };
  function loanInterest(principal, ratePct, years) {
    if (principal <= 0) return 0;
    var n = years * 12, i = ratePct / 100 / 12;
    if (i === 0) return 0;
    var pay = principal * i * Math.pow(1 + i, n) / (Math.pow(1 + i, n) - 1);
    return pay * n - principal;
  }
  function acqRate(price) {
    var eok = price / 10000;
    var base = eok <= 6 ? 0.01 : eok <= 9 ? (eok * 2 / 3 - 3) / 100 : 0.03;
    return base * 1.1; /* 취득세 + 지방교육세(10%), 85㎡ 이하 기준 */
  }
  function fiveYear(o) {
    var t = 5;
    var loan = o.buy * o.loanPct / 100;
    var equity = o.buy - loan;
    var acq = o.buy * acqRate(o.buy);
    var feeBuy = o.buy * 0.0045;
    var interest = loanInterest(loan, o.rate, t);
    var equityOpp = equity * (Math.pow(1 + o.alt / 100, t) - 1);
    var salePrice = o.buy * Math.pow(1 + o.growth / 100, t);
    var feeSell = salePrice * 0.0045;
    var gain = salePrice - o.buy;
    var buyCost = acq + feeBuy + interest + equityOpp + feeSell - gain;
    var jeonseCost = o.jeonse * (Math.pow(1 + o.alt / 100, t) - 1) + loanInterest(o.jeonse * 0.6, o.rate, t);
    var monthlyTotal = 0;
    for (var y = 0; y < t; y++) monthlyTotal += o.rent * 12 * Math.pow(1.05, y);
    var monthlyCost = o.deposit * (Math.pow(1 + o.alt / 100, t) - 1) + monthlyTotal;
    var target = Math.min(jeonseCost, monthlyCost);
    var breakeven = null;
    for (var g = -50; g <= 200; g += 0.5) {
      var rate = g / 1000;
      var sale = o.buy * Math.pow(1 + rate, t);
      var c = o.buy * acqRate(o.buy) + o.buy * 0.0045 + loanInterest(o.buy * o.loanPct / 100, o.rate, t) +
        (o.buy - o.buy * o.loanPct / 100) * (Math.pow(1 + o.alt / 100, t) - 1) + sale * 0.0045 - (sale - o.buy);
      if (c <= target) { breakeven = g / 10; break; }
    }
    return { buy: buyCost, jeonse: jeonseCost, monthly: monthlyCost, breakeven: breakeven,
      parts: { acq: acq, feeBuy: feeBuy, interest: interest, equityOpp: equityOpp, feeSell: feeSell, gain: gain, monthlyRent: monthlyTotal } };
  }
  function renderCost() {
    var host = $("#re-cost");
    if (!host) return;
    var f = fiveYear(cost);
    var min = Math.min(f.buy, f.jeonse, f.monthly);
    function col(title, val, extra) {
      return '<div class="re-cost-card' + (val === min ? " is-best" : "") + '"><span class="k">' + title +
        (val === min ? "<em>가장 적음</em>" : "") + '</span><p class="v">' + (val < 0 ? "−" : "") + manwon(Math.abs(val)) +
        '</p><p class="s">' + extra + "</p></div>";
    }
    host.innerHTML =
      '<p class="re-cost-sum">매매 <b>' + manwon(cost.buy) + '</b> · 전세 <b>' + manwon(cost.jeonse) + '</b> · 월세 보증금 <b>' +
      manwon(cost.deposit) + "</b> / 월 <b>" + cost.rent + "만</b> · 5년 · 집값 연 " + cost.growth + "% 가정</p>" +
      '<div class="re-cost-grid">' +
      col("매매", f.buy, "월 평균 " + manwon(Math.abs(f.buy) / 60) + " · 5년 뒤 처분 가정") +
      col("전세", f.jeonse, "보증금 기회비용 + 전세대출 이자") +
      col("월세", f.monthly, "보증금 기회비용 + 월세(연 5% 인상)") +
      "</div>" +
      '<p class="re-cost-result">' + (f.breakeven === null
        ? "입력한 가정에서는 매매가 총비용에서 유리해지는 구간이 없습니다."
        : "집값이 연 <b>" + f.breakeven.toFixed(1) + "%</b>보다 더 오르면 매매가 가장 유리합니다. 그보다 덜 오르면 " +
          (f.jeonse <= f.monthly ? "전세" : "월세") + "가 유리합니다.") + "</p>" +
      '<details class="re-cost-detail"><summary>계산 근거 보기</summary><div>' +
      "<p>매매: 취득세 " + manwon(f.parts.acq) + " + 매수 중개보수 " + manwon(f.parts.feeBuy) + " + 대출이자 " + manwon(f.parts.interest) +
      " + 자기자본 기회비용 " + manwon(f.parts.equityOpp) + " + 매도 중개보수 " + manwon(f.parts.feeSell) + " − 시세차익 " + manwon(f.parts.gain) + "</p>" +
      "<p>전세: 보증금 기회비용 + 전세대출(보증금의 60%) 이자. 월세: 보증금 기회비용 + 5년치 월세 " + manwon(f.parts.monthlyRent) + ".</p>" +
      "<p>보증금과 자기자본 원금은 돌려받는 돈이라 비용에서 뺐습니다. 취득세는 6억 이하 1.1%, 6~9억 (가액억×2/3−3)%+지방교육세, 9억 초과 3.3%로 계산합니다.</p>" +
      "</div></details>";
  }
  function bindCost() {
    var form = $("#re-cost-form");
    if (!form) return;
    $$("input[data-key]", form).forEach(function (el) {
      var key = el.getAttribute("data-key");
      el.value = cost[key];
      el.addEventListener("input", function () { cost[key] = num(el.value); renderCost(); });
    });
    var sel = $("#re-cost-region");
    if (sel) {
      sel.innerHTML = '<option value="">지역 선택</option>' + state.regions.map(function (r) {
        return '<option value="' + esc(r.id) + '">' + esc(r.name) + " (" + esc(r.area || "") + ")</option>";
      }).join("");
      sel.addEventListener("change", function () {
        var r = state.byId[sel.value];
        if (!r) return;
        cost.buy = r.deal84 || cost.buy;
        cost.jeonse = r.jeonse84 || cost.jeonse;
        form.querySelector('[data-key="buy"]').value = cost.buy;
        form.querySelector('[data-key="jeonse"]').value = cost.jeonse;
        renderCost();
      });
    }
    renderCost();
  }

  /* --------------------------------------------- 지역 상세 추가 블록 */
  function detailHtml(r) {
    var hot = (r.hotComplexes || []).map(function (h) {
      return '<li><b>' + esc(h.name) + "</b>" +
        (h.tags && h.tags.length ? "<span class=\"re-tagline\">" + h.tags.map(function (t) { return '<i class="re-tag">' + esc(t) + "</i>"; }).join("") + "</span>" : "") +
        "<p>" + esc(h.why) + "<span class=\"re-links\"><a href=\"" + esc(h.naver) + "\" target=\"_blank\" rel=\"noopener noreferrer\">네이버부동산</a>" +
        "<a href=\"" + esc(h.kakao) + "\" target=\"_blank\" rel=\"noopener noreferrer\">카카오맵</a></span></p></li>";
    }).join("");
    var caution = (r.cautionZones || []).map(function (c) {
      return '<li class="' + (c.basis === "data" ? "is-data" : "") + '"><b>' + esc(c.name) + '</b><p>' + esc(c.why) +
        '<span class="re-basis">' + (c.basis === "data" ? "시세 데이터 기준" : "지역 특성 메모") + "</span></p></li>";
    }).join("");
    return '<section class="re-detail-extra" aria-label="' + esc(r.name) + ' 주목 단지와 주의 구역">' +
      '<div class="re-act">' +
      '<button type="button" class="re-btn" data-watch="' + esc(r.id) + '">☆ 관심</button>' +
      '<button type="button" class="re-btn" data-compare="' + esc(r.id) + '">⇄ 비교</button>' +
      '<button type="button" class="re-btn" data-cost-jump="' + esc(r.id) + '">5년 총비용 계산</button>' +
      "</div>" +
      '<div class="re-block"><h4>🏆 주목 단지 · 인기 생활권</h4>' +
      (hot ? '<ul class="re-hot">' + hot + "</ul>" : '<p class="re-note">대표 단지 정보가 아직 없습니다. 네이버부동산에서 확인하세요.</p>') +
      '<p class="re-note">실시간 개별 매물 호가는 정적 페이지에서 가져올 수 없습니다. 대표 단지·생활권의 특징과 확인 링크입니다.</p></div>' +
      '<div class="re-block"><h4>⚠️ 지역 안에서 주의할 구역</h4>' +
      (caution ? '<ul class="re-caution">' + caution + "</ul>" : "") +
      '<p class="re-note">지역 평균이 아니라 계약 전 확인할 유형입니다. 등기부등본·보증보험 가능 여부를 함께 보세요.</p></div>' +
      '<div class="re-official"><span>공식 확인</span>' +
      '<a href="https://rt.molit.go.kr/" target="_blank" rel="noopener noreferrer">국토부 실거래가</a>' +
      '<a href="https://www.applyhome.co.kr/" target="_blank" rel="noopener noreferrer">청약홈</a>' +
      '<a href="https://www.khug.or.kr/" target="_blank" rel="noopener noreferrer">HUG 안심전세</a>' +
      '<a href="https://m.land.naver.com/" target="_blank" rel="noopener noreferrer">네이버부동산</a></div>' +
      "</section>";
  }

  /* -------------------------------------------------- 청약·분양 모니터 */
  function budgetMax() {
    var cash = num($("#b-cash") && $("#b-cash").value);
    var mode = (document.querySelector('input[name="b-mode"]:checked') || {}).value || "live";
    var ltv = (num($("#b-ltv") && $("#b-ltv").value) || 70) / 100;
    var extra = (num($("#b-cost") && $("#b-cost").value) || 2.5) / 100;
    if (!cash) return null;
    if (mode === "invest") return { mode: mode, cash: cash, extra: extra };
    return { mode: mode, cash: cash, ltv: ltv, extra: extra, max: cash / Math.max(0.05, 1 - ltv + extra) };
  }
  function fitLabel(regionName, type) {
    var b = budgetMax();
    if (!b) return "";
    var r = null;
    for (var i = 0; i < state.regions.length; i++) if (state.regions[i].name === regionName || state.regions[i].id === regionName) { r = state.regions[i]; break; }
    if (!r || !r.deal84) return "";
    if (b.mode === "invest") {
      var gap = r.deal84 - (r.jeonse84 || 0);
      var need = gap * (1 + b.extra);
      return need <= b.cash ? '<span class="re-fit ok">갭 ' + manwon(need) + " · 내 자금으로 가능</span>"
        : '<span class="re-fit no">갭 ' + manwon(need) + " · " + manwon(need - b.cash) + " 부족</span>";
    }
    return b.max >= r.deal84 ? '<span class="re-fit ok">내 자금으로 진입 가능</span>'
      : '<span class="re-fit no">' + manwon(r.deal84 - b.max) + " 부족</span>";
  }
  function subMatches(s, f) {
    if (f === "watch") return s.region && state.watch.indexOf(s.region) > -1;
    if (f === "gg") return /구리|남양주|하남|광명|의왕|과천/.test((s.region || "") + (s.title || "")) || s.area === "경기";
    if (f === "seoul") return s.area === "서울" || /서울/.test(s.title || "");
    if (f === "public") return !!s.public;
    return true;
  }
  function renderSubs() {
    var host = $("#re-subs");
    if (!host) return;
    var chips = [
      { k: "all", label: "전체" },
      { k: "watch", label: "관심 지역" },
      { k: "gg", label: "구리·남양주·경기" },
      { k: "seoul", label: "서울" },
      { k: "public", label: "공공임대·행복주택" }
    ];
    var list = state.subs.filter(function (s) { return subMatches(s, state.subFilter); });
    host.innerHTML =
      '<div class="re-subfilter" role="group" aria-label="청약 공고 필터">' + chips.map(function (c) {
        return '<button type="button" class="re-fchip' + (state.subFilter === c.k ? " is-on" : "") + '" data-subfilter="' + c.k + '">' + c.label + "</button>";
      }).join("") + "</div>" +
      (list.length ? '<ul class="re-sub">' + list.map(function (s) {
        var regionId = s.region && state.byId[s.region] ? s.region : "";
        return '<li><div class="re-sub-top"><span class="re-sub-type ' + (s.public ? "public" : "") + '">' + esc(s.type) + "</span>" +
          "<b>" + esc(s.title) + "</b></div>" +
          '<div class="re-sub-meta">' +
          (s.region ? '<button type="button" class="re-sub-region" data-sub-region="' + esc(regionId) + '">' + esc(s.region) + " 지도</button>" : (s.area ? "<span>" + esc(s.area) + "</span>" : "")) +
          (s.date ? "<span>" + esc(s.date.slice(5, 16)) + "</span>" : "") +
          (s.source ? "<span>" + esc(s.source) + "</span>" : "") +
          fitLabel(s.region, s.type) +
          "</div>" +
          '<a class="re-sub-link" href="' + esc(s.link) + '" target="_blank" rel="noopener noreferrer">기사 원문</a>' +
          '<a class="re-sub-link" href="https://www.applyhome.co.kr/" target="_blank" rel="noopener noreferrer">청약홈에서 확인</a></li>';
      }).join("") + "</ul>"
        : '<p class="re-empty">이 필터에 맞는 공고가 없습니다. 필터를 바꾸거나 청약홈에서 직접 확인하세요.</p>') +
      '<p class="re-note">' + (state.subMeta ? esc(state.subMeta.note) + " · " + esc(state.subMeta.updatedAt) + " 갱신" : "") + "</p>";
    $$("[data-subfilter]", host).forEach(function (b) { b.addEventListener("click", function () { state.subFilter = b.getAttribute("data-subfilter"); renderSubs(); }); });
    $$("[data-sub-region]", host).forEach(function (b) {
      b.addEventListener("click", function () { if (b.getAttribute("data-sub-region")) openRegion(b.getAttribute("data-sub-region")); });
    });
  }

  /* ------------------------------------------------------------- 초기화 */
  function bindDetail() {
    var panel = $("#detail");
    if (!panel) return;
    panel.addEventListener("click", function (e) {
      var w = e.target.closest("[data-watch]");
      if (w) { toggleWatch(w.getAttribute("data-watch")); return; }
      var c = e.target.closest("[data-compare]");
      if (c) { toggleCompare(c.getAttribute("data-compare")); return; }
      var j = e.target.closest("[data-cost-jump]");
      if (j) {
        var r = state.byId[j.getAttribute("data-cost-jump")];
        var sel = $("#re-cost-region");
        if (r && sel) {
          sel.value = r.id;
          cost.buy = r.deal84 || cost.buy; cost.jeonse = r.jeonse84 || cost.jeonse;
          var form = $("#re-cost-form");
          if (form) { form.querySelector('[data-key="buy"]').value = cost.buy; form.querySelector('[data-key="jeonse"]').value = cost.jeonse; }
          renderCost();
        }
        var host = $("#cost");
        if (host) {
          /* 5년 총비용은 ‘청약·전세’ 탭에 있으므로 탭을 바꾼 뒤 이동한다 */
          if (window.REApp && typeof window.REApp.tab === "function") window.REApp.tab("deal");
          setTimeout(function () { host.scrollIntoView({ behavior: "smooth", block: "start" }); }, 60);
        }
      }
    });
  }

  function boot() {
    state.watch = load(KEY_WATCH, []).filter(function (x) { return typeof x === "string"; });
    state.compare = load(KEY_CMP, []).filter(function (x) { return typeof x === "string"; }).slice(0, 3);
    renderWatch(); renderCompare();
    loadData().then(function () {
      renderWatch(); renderCompare(); bindCost(); renderSubs(); syncButtons(); bindDetail();
    });
  }

  window.REInsight = {
    toggle: toggleWatch, compare: toggleCompare, open: openRegion,
    has: function (id) { return state.watch.indexOf(id) > -1; },
    detailHtml: detailHtml,
    refreshSubs: renderSubs,
    sync: syncButtons
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
