/* ==========================================================================
   머니셈 공통 셸 스크립트 (site.js)
   1. 테마 토글(localStorage 동기화 + color-scheme + meta theme-color)
   2. 상단 도구 레일: 활성 항목 중앙 정렬 + 미끄러지는 인디케이터
   3. 세그먼트/탭 슬라이딩 인디케이터
   4. 결과 숫자 카운트업 (tabular-nums 유지)
   5. 토스트
   모든 동작은 prefers-reduced-motion을 존중합니다.
   ========================================================================== */
(function () {
  "use strict";

  var doc = document;
  var root = doc.documentElement;
  var THEME_KEY = "ms-theme";
  var reduce = window.matchMedia("(prefers-reduced-motion: reduce)");

  root.classList.add("ms-js");

  /* ---------------------------------------------------------------- theme */
  function systemTheme() {
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }
  function readTheme() {
    try { return localStorage.getItem(THEME_KEY); } catch (e) { return null; }
  }
  function writeTheme(t) {
    try { localStorage.setItem(THEME_KEY, t); } catch (e) {}
  }
  function paintMeta(t) {
    var metas = doc.querySelectorAll('meta[name="theme-color"]');
    for (var i = 0; i < metas.length; i++) {
      var m = metas[i];
      var media = m.getAttribute("media") || "";
      if (media.indexOf("light") > -1) m.setAttribute("content", t === "dark" ? "#0C0F13" : "#F5F6F8");
      else if (media.indexOf("dark") > -1) m.setAttribute("content", "#0C0F13");
    }
  }
  function applyTheme(t, opts) {
    opts = opts || {};
    root.setAttribute("data-theme", t);
    root.style.colorScheme = t;
    paintMeta(t);
    var btn = doc.querySelector("[data-ms-theme]");
    if (btn) {
      var next = t === "dark" ? "라이트 모드로 바꾸기" : "다크 모드로 바꾸기";
      btn.setAttribute("aria-label", next);
      btn.setAttribute("title", next);
      btn.setAttribute("aria-pressed", t === "dark" ? "true" : "false");
    }
    if (opts.persist) writeTheme(t);
    doc.dispatchEvent(new CustomEvent("ms-themechange", { detail: { theme: t } }));
  }

  /* --------------------------------------------------------------- header */
  function initHeader() {
    var header = doc.querySelector(".ms-header");
    if (header) {
      var onScroll = function () {
        header.classList.toggle("is-scrolled", window.scrollY > 4);
      };
      onScroll();
      window.addEventListener("scroll", onScroll, { passive: true });
    }
    initRail();
    var btn = doc.querySelector("[data-ms-theme]");
    if (btn) {
      applyTheme(root.getAttribute("data-theme") || readTheme() || systemTheme());
      btn.addEventListener("click", function () {
        var next = (root.getAttribute("data-theme") === "dark") ? "light" : "dark";
        applyTheme(next, { persist: true });
      });
    }
    // 시스템 테마가 바뀌면, 사용자가 직접 고른 적이 없을 때만 따라간다
    var mq = window.matchMedia("(prefers-color-scheme: dark)");
    var onSystem = function () {
      if (!readTheme()) applyTheme(systemTheme());
    };
    if (mq.addEventListener) mq.addEventListener("change", onSystem);
    else if (mq.addListener) mq.addListener(onSystem);
  }

  function initRail() {
    var list = doc.querySelector(".ms-rail-list");
    if (!list) return;
    var ind = list.querySelector(".ms-ind");
    var current = list.querySelector('[aria-current="page"]');

    function place() {
      if (!ind || !current) return;
      var lr = list.getBoundingClientRect();
      var ar = current.getBoundingClientRect();
      ind.style.width = ar.width + "px";
      ind.style.transform = "translate3d(" + (ar.left - lr.left + list.scrollLeft) + "px, -50%, 0)";
      ind.classList.add("is-ready");
    }
    function center() {
      if (!current) return;
      var target = current.offsetLeft - (list.clientWidth - current.offsetWidth) / 2;
      var max = list.scrollWidth - list.clientWidth;
      list.scrollLeft = Math.max(0, Math.min(target, max));
      place();
    }

    place();
    if (doc.fonts && doc.fonts.ready) doc.fonts.ready.then(place);
    window.addEventListener("resize", place, { passive: true });
    list.addEventListener("scroll", function () {
      if (ind && current) {
        var lr = list.getBoundingClientRect();
        var ar = current.getBoundingClientRect();
        ind.style.transform = "translate3d(" + (ar.left - lr.left + list.scrollLeft) + "px, -50%, 0)";
      }
    }, { passive: true });
    // 첫 화면에서 활성 항목이 보이도록 (세로 스크롤은 건드리지 않음)
    if (current) {
      if (current.offsetLeft + current.offsetWidth > list.clientWidth || current.offsetLeft < 0) center();
    }
  }

  /* --------------------------------------------------- sliding indicators */
  /* 컨테이너 안에서 "선택된 항목"의 위치로 알약을 옮긴다.
     대상: .segmented(라디오 알약), [data-ms-slider] */
  function makeSlider(container, sel) {
    if (!container || container.dataset.msSliderReady) return;
    container.dataset.msSliderReady = "1";
    var ind = doc.createElement("span");
    ind.className = "ms-slide-ind";
    ind.setAttribute("aria-hidden", "true");
    container.insertBefore(ind, container.firstChild);

    function active() {
      if (sel === "radio") {
        var checked = container.querySelector('input[type="radio"]:checked');
        return checked ? checked.closest("label") || checked.nextElementSibling : null;
      }
      return container.querySelector('[aria-selected="true"], [aria-pressed="true"], a[aria-current="page"]');
    }
    var underline = container.classList.contains("ms-subnav") || container.dataset.msSlider === "underline";
    function place() {
      var a = active();
      if (!a) { ind.style.opacity = "0"; return; }
      var cr = container.getBoundingClientRect();
      var ar = a.getBoundingClientRect();
      ind.style.width = ar.width + "px";
      ind.style.height = (underline ? 2 : ar.height) + "px";
      ind.style.transform = "translate3d(" + (ar.left - cr.left) + "px," +
        (underline ? ar.bottom - cr.top - 2 : ar.top - cr.top) + "px,0)";
      ind.style.opacity = "1";
    }
    container.addEventListener("change", function () { requestAnimationFrame(place); });
    container.addEventListener("click", function () { requestAnimationFrame(place); });
    window.addEventListener("resize", place, { passive: true });
    if (doc.fonts && doc.fonts.ready) doc.fonts.ready.then(place);
    requestAnimationFrame(place);
  }

  /* ---------------------------------------------------------------- menus */
  function initMenus() {
    var menus = Array.prototype.slice.call(document.querySelectorAll("[data-menu]"));
    if (!menus.length) return;
    var hoverable = window.matchMedia("(hover: hover) and (pointer: fine)").matches;
    var timer = null;

    function close(menu) {
      var btn = menu.querySelector(".ms-menu-btn");
      var pop = menu.querySelector(".ms-pop");
      if (!pop) return;
      pop.classList.remove("is-open");
      btn.setAttribute("aria-expanded", "false");
    }
    function closeAll(except) {
      menus.forEach(function (m) { if (m !== except) close(m); });
    }
    function open(menu) {
      closeAll(menu);
      var btn = menu.querySelector(".ms-menu-btn");
      var pop = menu.querySelector(".ms-pop");
      pop.classList.add("is-open");
      btn.setAttribute("aria-expanded", "true");
    }
    menus.forEach(function (menu) {
      var btn = menu.querySelector(".ms-menu-btn");
      var pop = menu.querySelector(".ms-pop");
      if (!btn || !pop) return;
      btn.addEventListener("click", function (e) {
        e.preventDefault();
        e.stopPropagation();
        if (pop.classList.contains("is-open")) close(menu);
        else open(menu);
      });
      if (hoverable) {
        menu.addEventListener("mouseenter", function () {
          clearTimeout(timer);
          timer = setTimeout(function () { open(menu); }, 70);
        });
        menu.addEventListener("mouseleave", function () {
          clearTimeout(timer);
          timer = setTimeout(function () { close(menu); }, 140);
        });
      }
      pop.addEventListener("keydown", function (e) {
        if (e.key === "Escape") { close(menu); btn.focus(); }
      });
    });
    document.addEventListener("click", function (e) {
      if (!e.target.closest("[data-menu]")) closeAll();
    });
    document.addEventListener("keydown", function (e) {
      if (e.key !== "Escape") return;
      var opened = menus.filter(function (m) {
        var p = m.querySelector(".ms-pop");
        return p && p.classList.contains("is-open");
      })[0];
      closeAll();
      if (opened) {
        var b = opened.querySelector(".ms-menu-btn");
        if (b) b.focus();
      }
    });
  }

  /* --------------------------------------------------------------- drawer */
  function initDrawer() {
    var burger = document.querySelector("[data-ms-burger]");
    var drawer = document.querySelector(".ms-drawer");
    var scrim = document.querySelector(".ms-scrim");
    if (!burger || !drawer || !scrim) return;
    var closeBtn = drawer.querySelector(".ms-drawer-close");
    var lastFocus = null;

    function open() {
      lastFocus = document.activeElement;
      drawer.classList.add("is-open");
      scrim.classList.add("is-open");
      burger.setAttribute("aria-expanded", "true");
      document.body.style.overflow = "hidden";
      if (closeBtn) closeBtn.focus();
    }
    function close() {
      drawer.classList.remove("is-open");
      scrim.classList.remove("is-open");
      burger.setAttribute("aria-expanded", "false");
      document.body.style.overflow = "";
      if (lastFocus && lastFocus.focus) lastFocus.focus();
    }
    burger.addEventListener("click", function () {
      if (drawer.classList.contains("is-open")) close();
      else open();
    });
    scrim.addEventListener("click", close);
    if (closeBtn) closeBtn.addEventListener("click", close);
    drawer.addEventListener("click", function (e) {
      if (e.target.closest("a")) close();
    });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && drawer.classList.contains("is-open")) close();
    });
    window.addEventListener("resize", function () {
      if (window.innerWidth > 900 && drawer.classList.contains("is-open")) close();
    });
  }

  /* ---------------------------------------------------------- count-up */
  var NUM_SEL = ".result-value, .result-card .result-value, .result .big, .kpi .k-value, .stat .v, [data-ms-num]";
  var lastValues = new WeakMap();

  function numericTextNode(el) {
    var walker = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    var n;
    while ((n = walker.nextNode())) {
      if (/\d/.test(n.nodeValue)) return n;
    }
    return null;
  }
  function numOf(text) {
    var cleaned = text.replace(/[^\d.,-]/g, "").replace(/,/g, "");
    if (!/\d/.test(cleaned)) return null;
    var v = parseFloat(cleaned);
    return isFinite(v) ? v : null;
  }
  function formatLike(value, sample) {
    var decimals = 0;
    var m = sample.match(/\.(\d+)/);
    if (m) decimals = Math.min(m[1].length, 2);
    var hasComma = sample.indexOf(",") > -1;
    var out;
    if (hasComma) {
      out = value.toLocaleString("ko-KR", {
        minimumFractionDigits: decimals, maximumFractionDigits: decimals
      });
    } else {
      out = decimals ? value.toFixed(decimals) : String(Math.round(value));
    }
    return out;
  }
  function animateNum(el, from, to) {
    var node = numericTextNode(el);
    if (!node) return;
    var sample = node.nodeValue;
    if (reduce.matches) return;
    var start = null;
    var dur = 320;
    el.dataset.msAnimating = "1";
    function frame(ts) {
      if (start === null) start = ts;
      var p = Math.min(1, (ts - start) / dur);
      var eased = 1 - Math.pow(1 - p, 3);
      var v = from + (to - from) * eased;
      var text = formatLike(v, sample);
      node.nodeValue = sample.replace(sample.match(/[\d.,]+/)[0], text);
      if (p < 1) requestAnimationFrame(frame);
      else {
        node.nodeValue = sample;
        delete el.dataset.msAnimating;
      }
    }
    requestAnimationFrame(frame);
  }
  function initCountUp() {
    var main = doc.querySelector("main") || doc.body;
    if (!main || !window.MutationObserver) return;
    var pending = new Set();
    var observer = new MutationObserver(function (records) {
      for (var i = 0; i < records.length; i++) {
        var r = records[i];
        var el = r.target.nodeType === 1 ? r.target : r.target.parentElement;
        if (!el) continue;
        if (el.closest("[data-ms-animating]")) continue;
        var target = el.matches(NUM_SEL) ? el : el.closest(NUM_SEL);
        if (target && !target.dataset.msAnimating) pending.add(target);
      }
      if (!pending.size) return;
      requestAnimationFrame(function () {
        pending.forEach(function (el) {
          var node = numericTextNode(el);
          if (!node) return;
          var now = numOf(node.nodeValue);
          var prev = lastValues.get(el);
          lastValues.set(el, now);
          if (now === null || prev === undefined || prev === null) return;
          if (now === prev) return;
          if (Math.abs(now - prev) < Math.max(1, Math.abs(now) * 0.0005)) return;
          animateNum(el, prev, now);
        });
        pending.clear();
      });
    });
    // 처음 화면에 있던 값은 기준값으로만 기록해 둔다 (첫 입력부터 카운트업)
    doc.querySelectorAll(NUM_SEL).forEach(function (el) {
      var node = numericTextNode(el);
      if (node) lastValues.set(el, numOf(node.nodeValue));
    });
    observer.observe(main, { childList: true, subtree: true, characterData: true });
  }

  /* --------------------------------------------------------------- toast */
  var toastEl = null;
  var toastTimer = null;
  function toast(message) {
    if (!toastEl) {
      toastEl = doc.createElement("div");
      toastEl.className = "ms-toast";
      toastEl.setAttribute("role", "status");
      toastEl.setAttribute("aria-live", "polite");
      doc.body.appendChild(toastEl);
    }
    toastEl.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg><span></span>';
    toastEl.lastChild.textContent = message;
    requestAnimationFrame(function () { toastEl.classList.add("is-on"); });
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.classList.remove("is-on"); }, 1900);
  }

  /* --------------------------------------------------------------- boot */
  function boot() {
    initHeader();
    initMenus();
    initDrawer();
    doc.querySelectorAll(".segmented").forEach(function (el) { makeSlider(el, "radio"); });
    doc.querySelectorAll("[data-ms-slider], .ms-subnav").forEach(function (el) {
      if (!el.dataset.msSliderReady) makeSlider(el, "aria");
    });
    initCountUp();
  }

  if (doc.readyState === "loading") doc.addEventListener("DOMContentLoaded", boot);
  else boot();

  window.MS = window.MS || {};
  window.MS.toast = toast;
  window.MS.setTheme = applyTheme;
})();
