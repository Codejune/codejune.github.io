/* 추가 사전: 링크가 들어가는 문단 등 손으로 다듬은 블록 치환.
   core.js 뒤에 로드된다. */
(function () {
  var b = window.MS_I18N_BLOCKS || (window.MS_I18N_BLOCKS = {});
  var bp = window.MS_I18N_BLOCK_PATTERNS || (window.MS_I18N_BLOCK_PATTERNS = []);
  var t = window.MS_I18N || (window.MS_I18N = {});

  /* 문의 문단: 이메일·개인정보처리방침 링크가 문장 안에 섞여 있어 통째로 바꾼다. */
  var contact = "Send error reports or ideas to <a href=\"mailto:EMAIL\">EMAIL</a>. " +
    "How data is handled is in the <a href=\"/finance-calc/privacy.html\">privacy policy</a>.";
  bp.push([/^계산 오류 제보나 (?:기능 제안은|요율 수정 요청은) .*에서 확인할 수 있습니다\.$/,
    function (m) {
      var found = m[0].match(/[\w.+-]+@[\w.-]+\.\w+/);
      var mail = found ? found[0] : "kbj9704@gmail.com";
      return contact.replace(/EMAIL/g, mail);
    }]);
  bp.push([/^계산이 틀렸거나 고칠 점이 보이면 .*에서 확인할 수 있습니다\.$/,
    function (m) {
      var found = m[0].match(/[\w.+-]+@[\w.-]+\.\w+/);
      var mail = found ? found[0] : "kbj9704@gmail.com";
      return "Found a wrong number or something to fix? Email <a href=\"mailto:" + mail + "\">" + mail + "</a>. " +
        "How the site runs and handles data is in <a href=\"/finance-calc/about.html\">About</a> and " +
        "<a href=\"/finance-calc/privacy.html\">Privacy</a>.";
    }]);
})();
