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


  /* 한국식 금액 표기("4억 2,000만")를 ₩420M 처럼 바꾼다. 사전 패턴에서 쓴다. */
  function money(text) {
    var v = 0, m;
    m = /([\d,]+(?:\.\d+)?)\s*억/.exec(text);
    if (m) v += Number(m[1].replace(/,/g, "")) * 100000000;
    m = /([\d,]+(?:\.\d+)?)\s*만/.exec(text);
    if (m) v += Number(m[1].replace(/,/g, "")) * 10000;
    if (!v) return null;
    if (v >= 1000000) {
      var mil = v / 1000000;
      var shown = mil >= 10 ? Math.round(mil) : Math.round(mil * 10) / 10;
      return "\u20a9" + String(shown).replace(/\.0$/, "") + "M";
    }
    return "\u20a9" + v.toLocaleString("en-US");
  }

  /* ------------------------------------------------------------ language */
  /* KO / EN 전환. 사전은 페이지마다 assets/i18n/<slug>.js 가 window.MS_I18N 으로
     미리 넣어 두고, 이 엔진이 텍스트 노드와 속성을 바꾼다. 원문은 WeakMap 에
     보관해 두었다가 한국어로 되돌릴 때 그대로 복원한다. */
  var LANG_KEY = "ms-lang";
  var DICT = window.MS_I18N || {};
  var PATTERNS = window.MS_I18N_PATTERNS || [];
  var ATTRS = ["alt", "placeholder", "aria-label", "title", "content", "value"];
  var KR = /[\uac00-\ud7a3\u1100-\u11ff\u3130-\u318f]/;

  var langState = "ko";
  var textOrig = new WeakMap();
  var attrOrig = new WeakMap();
  var touched = [];
  var applying = false;

  function urlLang() {
    try {
      var m = new RegExp("[?&]lang=(ko|en)").exec(window.location.search);
      return m ? m[1] : null;
    } catch (e) { return null; }
  }
  function storedLang() {
    try { return localStorage.getItem(LANG_KEY); } catch (e) { return null; }
  }
  function detectLang() {
    var v = urlLang() || storedLang();
    if (v === "ko" || v === "en") return v;
    var nav = (navigator.language || navigator.userLanguage || "ko").toLowerCase();
    return nav.indexOf("ko") === 0 ? "ko" : "en";
  }
  function translate(raw) {
    if (DICT[raw] !== undefined) return DICT[raw];
    var i;
    for (i = 0; i < PATTERNS.length; i++) {
      var p = PATTERNS[i];
      var m = p[0].exec(raw);
      if (m) {
        if (typeof p[1] === "function") {
          /* 함수형 치환은 (matchArray, group1, group2…) 로 부른다. */
          return p[1].apply(null, [m].concat(Array.prototype.slice.call(m, 1)));
        }
        return raw.replace(p[0], p[1]);
      }
    }
    /* "Q. 질문", "① 조건" 처럼 앞머리가 라틴 문자·기호인 경우 꼬리만 번역한다. */
    var hit = KR.exec(raw);
    if (hit && hit.index > 0) {
      var prefix = raw.slice(0, hit.index);
      var rest = raw.slice(hit.index);
      if (DICT[rest] !== undefined) return prefix + DICT[rest];
    }
    return null;
  }

  function norm(s) { return s.replace(/\s+/g, " ").trim(); }

  function doText(node) {
    var raw = node.nodeValue;
    if (!raw) return;
    var lead = raw.match(/^\s*/)[0];
    var tail = raw.match(/\s*$/)[0];
    var core = raw.slice(lead.length, raw.length - tail.length);
    if (!core) return;
    var to = translate(norm(core));
    if (to === null || to === core) return;
    if (!textOrig.has(node)) { textOrig.set(node, raw); touched.push({ n: node, kind: "t" }); }
    node.nodeValue = lead + to + tail;
  }
  function doAttrs(el) {
    for (var i = 0; i < ATTRS.length; i++) {
      var a = ATTRS[i];
      if (!el.hasAttribute || !el.hasAttribute(a)) continue;
      if (a === "value" && (el.tagName === "INPUT" || el.tagName === "TEXTAREA")) {
        /* 라디오·체크박스·숨은 입력의 value 는 화면 글자가 아니라 값이다. */
        var ty = (el.getAttribute("type") || "").toLowerCase();
        if (el.tagName === "TEXTAREA" || ty === "radio" || ty === "checkbox" || ty === "hidden" || el.closest("[data-user-text]")) continue;
      }
      var raw = el.getAttribute(a);
      if (!raw || !KR.test(raw)) continue;
      var to = translate(norm(raw));
      if (to === null || to === raw) continue;
      var bag = attrOrig.get(el);
      if (!bag) { bag = {}; attrOrig.set(el, bag); touched.push({ n: el, kind: "a" }); }
      if (bag[a] === undefined) bag[a] = raw;
      el.setAttribute(a, to);
    }
  }
  var SKIP = { SCRIPT: 1, STYLE: 1, NOSCRIPT: 1 };
  var BLOCKS = window.MS_I18N_BLOCKS || {};
  var BLOCK_PATTERNS = window.MS_I18N_BLOCK_PATTERNS || [];
  var blocksOrig = [];

  /* 문장 중간에 <a>·<b> 같은 인라인 태그가 끼어 텍스트 노드가 조각난 경우,
     조각별로 번역하면 어순이 깨진다. 요소 전체 텍스트로 사전을 찾아
     innerHTML 을 통째로 바꾼다. */
  function doBlock(el) {
    if (el.childElementCount === 0) return false;
    if (el.hasAttribute("data-i18n-block")) return true;
    if (el.closest("[data-no-i18n]")) return false;
    var t = norm(el.textContent || "");
    if (!t || t.length > 600) return false;
    var html = BLOCKS[t];
    if (html === undefined) html = BLOCKS[t.replace(/\s+/g, "")];
    if (html === undefined) {
      for (var i = 0; i < BLOCK_PATTERNS.length; i++) {
        var mt = BLOCK_PATTERNS[i][0].exec(t);
        if (mt) {
          html = typeof BLOCK_PATTERNS[i][1] === "function"
            ? BLOCK_PATTERNS[i][1].apply(null, [mt].concat(Array.prototype.slice.call(mt, 1)))
            : t.replace(BLOCK_PATTERNS[i][0], BLOCK_PATTERNS[i][1]);
          break;
        }
      }
    }
    if (html === undefined) return false;
    blocksOrig.push({ el: el, html: el.innerHTML });
    el.setAttribute("data-i18n-block", "1");
    el.innerHTML = html;
    return true;
  }

  function scan(root) {
    if (!root) return;
    if (root.nodeType === 3) { doText(root); return; }
    if (root.nodeType !== 1) return;
    if (SKIP[root.tagName] || root.hasAttribute("data-no-i18n")) return;
    doAttrs(root);
    if (doBlock(root)) return;
    var walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
      acceptNode: function (n) {
        if (n.nodeType === 1) {
          return (SKIP[n.tagName] || n.hasAttribute("data-no-i18n")) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT;
        }
        var p = n.parentNode;
        if (!p || !p.closest) return NodeFilter.FILTER_ACCEPT;
        if (p.closest("[data-no-i18n]") || p.closest("textarea")) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      }
    });
    while (walker.nextNode()) {
      var n = walker.currentNode;
      if (n.nodeType === 3) doText(n);
      else if (n.nodeType === 1) { doAttrs(n); doBlock(n); }
    }
  }

  function restore() {
    for (var b = 0; b < blocksOrig.length; b++) {
      var bo = blocksOrig[b];
      bo.el.innerHTML = bo.html;
      bo.el.removeAttribute("data-i18n-block");
    }
    blocksOrig.length = 0;
    for (var i = 0; i < touched.length; i++) {
      var it = touched[i];
      if (it.kind === "t") {
        if (it.n.isConnected !== false) it.n.nodeValue = textOrig.get(it.n);
      } else {
        var bag = attrOrig.get(it.n);
        for (var a in bag) if (bag.hasOwnProperty(a)) it.n.setAttribute(a, bag[a]);
      }
    }
    touched.length = 0;
  }

  var observer = null;
  function startObserver() {
    if (observer || !window.MutationObserver) return;
    var queue = [];
    observer = new MutationObserver(function (records) {
      if (applying || langState !== "en") return;
      for (var i = 0; i < records.length; i++) {
        var r = records[i];
        if (r.type === "characterData") queue.push(r.target);
        else {
          for (var j = 0; j < r.addedNodes.length; j++) queue.push(r.addedNodes[j]);
        }
      }
      if (!queue.length) return;
      applying = true;
      try {
        for (var k = 0; k < queue.length; k++) scan(queue[k]);
      } finally {
        queue.length = 0;
        applying = false;
      }
    });
    observer.observe(doc.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["aria-label", "title", "placeholder", "alt"] });
  }

  function paintToggle() {
    var btns = doc.querySelectorAll("[data-ms-lang]");
    for (var i = 0; i < btns.length; i++) {
      var b = btns[i];
      var on = b.getAttribute("data-ms-lang") === langState;
      b.classList.toggle("is-on", on);
      b.setAttribute("aria-pressed", on ? "true" : "false");
    }
    var group = doc.querySelector(".ms-lang");
    if (group) group.setAttribute("data-lang", langState);
  }

  function applyLang(next, opts) {
    opts = opts || {};
    langState = next === "en" ? "en" : "ko";
    root.setAttribute("lang", langState);
    root.setAttribute("data-lang", langState);
    applying = true;
    try {
      if (langState === "en") {
        scan(doc.body);
        if (DICT[doc.title]) doc.title = DICT[doc.title];
      } else {
        restore();
        if (doc.__msTitleKo) doc.title = doc.__msTitleKo;
      }
    } finally { applying = false; }
    paintToggle();
    if (opts.persist) {
      try { localStorage.setItem(LANG_KEY, langState); } catch (e) {}
      try {
        var u = new URL(window.location.href);
        u.searchParams.set("lang", langState);
        window.history.replaceState({}, "", u.pathname + u.search + u.hash);
      } catch (e) {}
    }
    doc.dispatchEvent(new CustomEvent("ms-langchange", { detail: { lang: langState } }));
  }

  function initLang() {
    if (!doc.__msTitleKo) doc.__msTitleKo = doc.title;
    var next = root.getAttribute("data-lang") || detectLang();
    if (next === "en") applyLang("en");
    else { langState = "ko"; root.setAttribute("lang", "ko"); paintToggle(); }
    startObserver();
    doc.querySelectorAll("[data-ms-lang]").forEach(function (b) {
      b.addEventListener("click", function (e) {
        e.preventDefault();
        applyLang(b.getAttribute("data-ms-lang"), { persist: true });
      });
    });
    root.classList.add("ms-lang-ready");
    if (root.hasAttribute("data-lang-hold")) root.removeAttribute("data-lang-hold");
  }

  /* --------------------------------------------------------------- boot */
  function boot() {
    initHeader();
    initLang();
    initMenus();
    initDrawer();
    doc.querySelectorAll(".segmented").forEach(function (el) { makeSlider(el, "radio"); });
    doc.querySelectorAll("[data-ms-slider], .ms-subnav").forEach(function (el) {
      if (!el.dataset.msSliderReady) makeSlider(el, "aria");
    });
    initCountUp();
  }

  window.MS = window.MS || {};
  window.MS.toast = toast;
  window.MS.setTheme = applyTheme;
  window.MS.setLang = function (l) { applyLang(l, { persist: true }); };
  window.MS.translate = translate;
  window.MS.apply = function () { if (langState === "en") { applying = true; try { scan(doc.body); } finally { applying = false; } } };
  window.MS.money = money;
  window.MS.lang = function () { return langState; };

  if (doc.readyState === "loading") doc.addEventListener("DOMContentLoaded", boot);
  else boot();

})();
