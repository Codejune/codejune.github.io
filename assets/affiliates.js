/*!
 * affiliates.js — 머니셈 제휴(CPA/CPS) 슬롯 · 중앙 설정 파일
 * ---------------------------------------------------------------------------
 * 쓰는 법
 *   1) 페이지 결과 아래에  <div class="ms-aff" data-affiliate="finance-salary" hidden></div>  를 둡니다.
 *   2) 이 파일의 SLOTS[슬롯ID].items[].offer 에 제휴 링크(파트너스가 준 URL)를 한 줄 넣으면
 *      그 항목이 바로 '광고(제휴)' 링크로 바뀝니다. (다른 코드는 고칠 필요 없음)
 *   3) offer 가 비어 있으면 같은 항목이 '공식 안내' 링크(official.url)로 보입니다.
 *      → 파트너 등록 전에도 빈자리·가짜 링크 없이 쓸 수 있습니다.
 *
 * 안전장치
 *   · active: false 로 두면 offer 가 있어도 전부 공식 안내로만 연결됩니다(비상 스위치).
 *   · 모든 외부 링크는 target="_blank" rel="sponsored nofollow noopener"(제휴) 또는
 *     rel="noopener noreferrer"(공식) 로 열립니다.
 *   · 수집하는 것은 클릭 수뿐이고, 서버로 보내지 않습니다(localStorage 카운트).
 *     다른 도구에서도 읽을 수 있게  document 이벤트 'ms:affiliate' 와 dataLayer 로도 알립니다.
 *
 * 클릭 수 확인(브라우저 콘솔)
 *   MoneySemAffiliates.stats()      → { 'finance-salary:card': 3, ... }
 *   MoneySemAffiliates.stats(true)  → 카운트 초기화
 * ---------------------------------------------------------------------------
 */
(function () {
  'use strict';

  var STORE = 'ms-aff-clicks';

  var AFF = {
    version: 1,

    /* ── 비상 스위치 ────────────────────────────────────────────────
       true  : items[].offer 가 있으면 제휴 링크로 연결
       false : offer 가 있어도 공식 안내로만 연결                        */
    active: true,

    /* ── 파트너 코드(선택) ──────────────────────────────────────────
       제휴사가 '추적 코드'만 준 경우, 아래에 넣고 items[].offer 를
       'coupang:AF1234567' 처럼 쓰면 링크를 조립합니다.
       (제휴사가 완성된 URL 을 주면 그 URL 을 offer 에 그대로 넣으세요 — 더 안전합니다) */
    partner: {
      coupang: 'AF1917853',    // 쿠팡 파트너스 추적 코드
      linkprice: '',  // 링크프라이스 ID
      adpick: '',     // 애드픽 코드
      toss: '',       // 토스 제휴 코드
      finda: ''       // 핀다 제휴 코드
    },

    /* ── 파트너 코드로 조립하는 링크 틀 ────────────────────────────
       제휴사 콘솔에서 실제 규격을 확인한 뒤에만 고치세요.            */
    pattern: {
      coupang: function (code, kw) {
        return 'https://www.coupang.com/np/search?q=' + encodeURIComponent(kw || '') +
          '&src=affiliate&affiliate_id=' + encodeURIComponent(code);
      },
      linkprice: function (code, kw) { return 'https://www.linkprice.com/?id=' + encodeURIComponent(code); },
      adpick: function (code) { return 'https://adpick.co.kr/?ref=' + encodeURIComponent(code); },
      toss: function (code) { return 'https://toss.im/?ref=' + encodeURIComponent(code); },
      finda: function (code) { return 'https://finda.co.kr/?ref=' + encodeURIComponent(code); }
    },

    note: {
      ad: '이 포스팅은 쿠팡 파트너스 활동의 일환으로, 이에 따른 일정액의 수수료를 제공받습니다.',
      official: '공식 기관·서비스 안내로 바로 이동해요. 가입·결제는 그 사이트에서 진행됩니다.'
    },

    /* ── 슬롯 ──────────────────────────────────────────────────────
       items[].offer  : 제휴 URL(또는 'coupang:코드') — 비우면 공식 안내
       items[].cert   : '광고' 표기에 함께 쓰는 짧은 이름                */
    slots: {
      /* 금융 계산기 — 연봉 실수령액 */
      'finance-salary': {
        title: '실수령액, 다음 한 걸음',
        items: [
          {
            id: 'card', name: '카드 혜택 다시 고르기',
            desc: '연말정산 공제율은 신용카드 15%, 체크카드·현금영수증 30%예요. 내 소비에 맞는 쪽이 유리합니다.',
            cta: '혜택 비교하기', cert: '카드',
            official: { label: '파인 금융상품 비교공시', url: 'https://fine.fss.or.kr' },
            offer: ''
          },
          {
            id: 'parking', name: '파킹통장 · CMA 금리',
            desc: '월급이 들어온 날부터 다음 월급날까지 노는 돈에 붙는 이자를 비교해 보세요.',
            cta: '금리 보기', cert: '예금',
            official: { label: '은행연합회 예금금리 공시', url: 'https://portal.kfb.or.kr' },
            offer: ''
          },
          {
            id: 'pension', name: '연금저축 · IRP 세액공제',
            desc: '납입액의 13.2~16.5%가 세액공제로 돌아옵니다. 총급여 5,500만원이 갈림길이에요.',
            cta: '공제 확인', cert: '연금',
            official: { label: '홈택스 연말정산 미리보기', url: 'https://www.hometax.go.kr' },
            offer: ''
          }
        ]
      },

      /* 금융 계산기 — 연말정산 */
      'finance-yearend': {
        title: '환급액을 더 키우는 방법',
        items: [
          {
            id: 'card', name: '카드 공제 한도 점검',
            desc: '총급여의 25%를 넘긴 사용액부터 공제가 시작돼요. 남은 달에 체크카드로 채우는 편이 유리합니다.',
            cta: '카드 혜택 보기', cert: '카드',
            official: { label: '파인 금융상품 비교공시', url: 'https://fine.fss.or.kr' },
            offer: ''
          },
          {
            id: 'pension', name: '연금저축 · IRP 납입',
            desc: '12월 말까지 넣은 금액이 올해 세액공제에 들어갑니다. 합산 900만원까지 인정돼요.',
            cta: '납입 조건 보기', cert: '연금',
            official: { label: '통합연금포털', url: 'https://100lifeplan.fss.or.kr' },
            offer: ''
          },
          {
            id: 'deduct', name: '의료비 · 월세 공제 자료',
            desc: '병원비·월세 납입 내역은 홈택스에서 바로 조회됩니다. 빠진 항목이 없는지 확인하세요.',
            cta: '자료 조회', cert: '공제',
            official: { label: '홈택스 조회', url: 'https://www.hometax.go.kr' },
            offer: ''
          }
        ]
      },

      /* 금융 계산기 — 대출 이자 */
      'finance-loan': {
        title: '이자를 줄이는 다음 한 걸음',
        items: [
          {
            id: 'compare', name: '대출 금리 비교',
            desc: '같은 한도라도 금리 0.5%p 차이가 1억원·30년에서 수백만원이 됩니다.',
            cta: '금리 비교하기', cert: '대출',
            official: { label: '은행연합회 대출금리 공시', url: 'https://portal.kfb.or.kr' },
            offer: ''
          },
          {
            id: 'reduce', name: '금리인하요구권',
            desc: '소득·신용이 올라갔거나 승진·취업했다면 금리를 낮춰 달라고 요구할 수 있어요.',
            cta: '요건 보기', cert: '권리',
            official: { label: '금융소비자 정보포털 파인', url: 'https://fine.fss.or.kr' },
            offer: ''
          },
          {
            id: 'swap', name: '대환대출 조건',
            desc: '기존 대출을 더 낮은 금리로 옮기는 조건을 비교해 보세요. 중도상환수수료를 함께 봐야 합니다.',
            cta: '조건 비교', cert: '대환',
            official: { label: '금융위원회 안내', url: 'https://www.fsc.go.kr' },
            offer: ''
          }
        ]
      },

      /* 금융 계산기 — 퇴직금 */
      'finance-severance': {
        title: '퇴직금, 받은 뒤가 중요해요',
        items: [
          {
            id: 'irp', name: 'IRP로 받으면 세금이 줄어요',
            desc: '퇴직소득세를 미루고 연금으로 받으면 최대 30% 감면됩니다. 내 계좌로 옮기는 것이 기본이에요.',
            cta: 'IRP 조건 보기', cert: '연금',
            official: { label: '통합연금포털', url: 'https://100lifeplan.fss.or.kr' },
            offer: ''
          },
          {
            id: 'rule', name: '퇴직금 지급 기준',
            desc: '1년 이상 근무하고 주 15시간 넘게 일했다면 퇴직금 대상입니다. 지급 기한은 퇴직 후 14일이에요.',
            cta: '기준 확인', cert: '노동',
            official: { label: '고용노동부', url: 'https://www.moel.go.kr' },
            offer: ''
          },
          {
            id: 'benefit', name: '실업급여 신청',
            desc: '권고사직·계약만료라면 실업급여를 받을 수 있어요. 퇴사 후 12개월 안에 신청해야 합니다.',
            cta: '자격 확인', cert: '고용',
            official: { label: '고용24', url: 'https://www.work24.go.kr' },
            offer: ''
          }
        ]
      },

      /* 부동산 — 전세 위험 진단 */
      'realestate-jeonse': {
        title: '계약 전에 확인할 것',
        items: [
          {
            id: 'hug', name: '전세보증보험 가입 가능 여부',
            desc: '보증금과 주택 가격 비율에 따라 가입이 갈립니다. 계약 전에 미리 확인하면 안전해요.',
            cta: '가입 가능 확인', cert: '보증',
            official: { label: 'HUG 전세보증', url: 'https://www.khug.or.kr' },
            offer: ''
          },
          {
            id: 'move', name: '이사 견적 비교',
            desc: '같은 짐이라도 업체마다 견적 차이가 큽니다. 두세 곳 비교가 기본이에요.',
            cta: '견적 받아보기', cert: '이사',
            official: { label: '소비자24 이사 피해 예방', url: 'https://www.consumer.go.kr' },
            offer: ''
          },
          {
            id: 'registry', name: '등기부등본 · 확정일자',
            desc: '근저당과 순위는 등기부등본 갑구·을구에서 확인합니다. 전입신고와 확정일자는 같은 날이 좋아요.',
            cta: '등기부등본 열람', cert: '등기',
            official: { label: '인터넷등기소', url: 'https://www.iros.go.kr' },
            offer: ''
          }
        ]
      },

      /* 부동산 — 5년 총비용 */
      'realestate-cost': {
        title: '5년 비용을 줄이는 방법',
        items: [
          {
            id: 'mortgage', name: '주택담보대출 금리 비교',
            desc: '5년 총비용에서 이자 비중이 가장 큽니다. 금리 0.3%p만 낮아도 차이가 커요.',
            cta: '금리 비교하기', cert: '대출',
            official: { label: '은행연합회 대출금리 공시', url: 'https://portal.kfb.or.kr' },
            offer: ''
          },
          {
            id: 'tax', name: '취득세 · 보유세 미리 계산',
            desc: '집을 사면 취득세가 바로 나갑니다. 위택스에서 예상액을 확인해 예산에 넣어 두세요.',
            cta: '세금 계산', cert: '세금',
            official: { label: '위택스', url: 'https://www.wetax.go.kr' },
            offer: ''
          },
          {
            id: 'move', name: '이사 · 입주청소 견적',
            desc: '이사와 청소를 한 번에 잡으면 당일 일정이 편해집니다.',
            cta: '견적 비교', cert: '이사',
            official: { label: '소비자24 이사 피해 예방', url: 'https://www.consumer.go.kr' },
            offer: ''
          }
        ]
      },

      /* D-day */
      dday: {
        title: '그날을 위한 준비',
        items: [
          {
            id: 'gift', name: '기념일 선물 고르기',
            desc: '100일·1주년은 미리 주문할수록 좋아요. 배송일을 날짜에 맞춰 지정할 수 있습니다.',
            cta: '선물 보기', cert: '선물',
            official: { label: '카카오톡 선물하기', url: 'https://gift.kakao.com' },
            offer: 'https://link.coupang.com/a/jvuWlilgvk'
          },
          {
            id: 'table', name: '그날 식당 예약',
            desc: '주말 저녁은 일주일 전에 마감되는 곳이 많아요. 날짜가 정해졌다면 지금 잡아 두세요.',
            cta: '예약 알아보기', cert: '예약',
            official: { label: '캐치테이블', url: 'https://app.catchtable.co.kr' },
            offer: ''
          }
        ]
      },

      /* 룰렛 · 뽑기 */
      roulette: {
        title: '정했으니, 이제',
        items: [
          {
            id: 'order', name: '뽑힌 메뉴 주문하기',
            desc: '배달이 안 되는 동네라면 장보기로. 재료를 미리 담아 두면 저녁이 빨라집니다.',
            cta: '메뉴 보기', cert: '주문',
            official: { label: '쿠팡', url: 'https://www.coupang.com' },
            offer: 'https://link.coupang.com/a/jvuXgEMskC'
          },
          {
            id: 'table', name: '근처 맛집 예약',
            desc: '룰렛으로 정한 곳이 예약제라면 미리 자리를 잡아 두세요.',
            cta: '예약 알아보기', cert: '예약',
            official: { label: '캐치테이블', url: 'https://app.catchtable.co.kr' },
            offer: ''
          }
        ]
      }
    }
  };

  /* ---------- 설정 해석 ---------- */
  function partnerOf(spec) {
    // 'coupang:AF1234567' → { via:'coupang', code:'AF1234567' }
    // 'https://…' 는 그대로 URL 로 봅니다(pattern 에 없는 이름은 해석하지 않음).
    var m = /^([a-z]+):(.+)$/.exec(String(spec || ''));
    if (!m || !AFF.pattern[m[1]]) return null;
    return { via: m[1], code: m[2] };
  }
  function offerUrl(item) {
    var raw = item.offer;
    if (!raw || !AFF.active) return '';
    var p = partnerOf(raw);
    if (!p) return raw;
    var code = AFF.partner[p.via] || p.code;
    var make = AFF.pattern[p.via];
    if (!code || !make) return '';
    try { return make(code, item.kw || item.name || ''); } catch (e) { return ''; }
  }

  /* ---------- 클릭 카운트 (localStorage) ---------- */
  function readCounts() {
    try {
      var raw = localStorage.getItem(STORE);
      var o = raw ? JSON.parse(raw) : {};
      return (o && typeof o === 'object') ? o : {};
    } catch (e) { return {}; }
  }
  function track(slotId, item, live) {
    var key = slotId + ':' + item.id;
    try {
      var o = readCounts();
      o[key] = (o[key] || 0) + 1;
      o._last = key;
      o._at = new Date().toISOString();
      localStorage.setItem(STORE, JSON.stringify(o));
    } catch (e) { /* 저장이 막혀도 이동은 계속된다 */ }
    var detail = { slot: slotId, item: item.id, live: !!live, at: Date.now() };
    try { document.dispatchEvent(new CustomEvent('ms:affiliate', { detail: detail })); } catch (e) {}
    try {
      (window.dataLayer = window.dataLayer || []).push({
        event: 'affiliate_click', slot: slotId, item: item.id, live: !!live
      });
    } catch (e) {}
  }
  /* ---------- 렌더 ---------- */
  var ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return ESC[c]; }); }

  function renderSlot(el, slotId) {
    var slot = AFF.slots[slotId];
    if (!slot || !slot.items || !slot.items.length) { el.hidden = true; return; }

    var rows = [], anyLive = false;
    for (var i = 0; i < slot.items.length; i++) {
      var it = slot.items[i];
      var url = offerUrl(it);
      var live = !!url;
      if (!live && it.official && it.official.url) url = it.official.url;
      if (!live && !url) continue;
      if (live) anyLive = true;

      var label = live ? (it.cert ? it.cert + ' · 광고' : '광고') : '공식 안내';
      var cta = live ? (it.cta || '보기') : (it.official && it.official.label ? it.official.label : '안내 보기');
      var rel = live ? 'sponsored nofollow noopener' : 'noopener noreferrer';
      var blank = /^https?:/i.test(url);

      rows.push(
        '<li>' +
          '<a class="ms-aff-a" data-aff-item="' + esc(it.id) + '" data-live="' + (live ? '1' : '0') + '"' +
            ' href="' + esc(url) + '"' + (blank ? ' target="_blank"' : '') + ' rel="' + rel + '">' +
            '<span class="ms-aff-body">' +
              '<span class="ms-aff-name">' + esc(it.name) +
                '<em class="ms-aff-badge' + (live ? ' is-ad' : '') + '">' + esc(label) + '</em>' +
              '</span>' +
              '<span class="ms-aff-desc">' + esc(it.desc) + '</span>' +
            '</span>' +
            '<span class="ms-aff-cta">' + esc(cta) + '</span>' +
          '</a>' +
        '</li>'
      );
    }
    if (!rows.length) { el.hidden = true; return; }

    el.innerHTML =
      '<h2 class="ms-aff-t">' + esc(slot.title || '다음 혜택') + '</h2>' +
      '<ul class="ms-aff-list">' + rows.join('') + '</ul>' +
      '<p class="ms-aff-note">' + esc(anyLive ? AFF.note.ad : AFF.note.official) + '</p>';

    el.hidden = false;
    el.setAttribute('data-live', anyLive ? '1' : '0');

    var links = el.querySelectorAll('.ms-aff-a');
    for (var j = 0; j < links.length; j++) {
      (function (a) {
        a.addEventListener('click', function () {
          var id = a.getAttribute('data-aff-item');
          for (var k = 0; k < slot.items.length; k++) {
            if (slot.items[k].id === id) { track(slotId, slot.items[k], a.getAttribute('data-live') === '1'); break; }
          }
        });
      })(links[j]);
    }
  }

  function mountAll(scope) {
    var root = scope || document;
    var els = root.querySelectorAll('.ms-aff[data-affiliate]');
    for (var i = 0; i < els.length; i++) {
      if (els[i].getAttribute('data-aff-mounted') === '1') continue;
      els[i].setAttribute('data-aff-mounted', '1');
      renderSlot(els[i], els[i].getAttribute('data-affiliate'));
    }
  }

  function stats(reset) {
    var o = readCounts();
    if (reset) {
      var keep = {};
      try { localStorage.removeItem(STORE); } catch (e) {}
      return keep;
    }
    return o;
  }

  window.MoneySemAffiliates = {
    config: AFF,
    slots: AFF.slots,
    mount: mountAll,
    stats: stats
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { mountAll(); });
  } else {
    mountAll();
  }
})();
