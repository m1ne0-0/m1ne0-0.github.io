// アフィリカード共通描画（紹介ページ＋ゲーム内リザルト画面で共用）
// 使い方: <div data-aff-card data-game="hosu-catch"></div> を置き、
// /affiliates.js と /affiliate-card.js を読み込む。
(function () {
  var CSS = [
    ".aff-card{border:1.5px dashed #9cc3e5;background:#f2f8fe;border-radius:14px;padding:12px 14px;margin:12px auto;max-width:420px;font-family:system-ui,-apple-system,'Segoe UI',sans-serif;color:#17324d;text-align:center}",
    ".aff-card .aff-pr{display:inline-block;background:#2f7fd0;color:#fff;font-size:11px;font-weight:700;border-radius:4px;padding:2px 8px;letter-spacing:.06em}",
    ".aff-card .aff-label{font-size:15px;font-weight:700;margin:8px 0 2px}",
    ".aff-card .aff-note{font-size:12px;color:#5b7a94;margin:0}",
    ".aff-card a.aff-btn{display:inline-block;margin-top:8px;background:#ffb020;color:#17324d;font-weight:700;border-radius:999px;padding:10px 22px;font-size:14px;text-decoration:none;min-height:20px}"
  ].join("");
  function render(el) {
    var slug = el.getAttribute("data-game") || "portal";
    var conf = (window.AFFILIATES && window.AFFILIATES.games && window.AFFILIATES.games[slug]) || [];
    var item = conf[0];
    el.className = "aff-card";
    if (!item) { el.innerHTML = ""; el.style.display = "none"; return; }
    var html = '<span class="aff-pr">広告・PR</span><p class="aff-label">' + item.label + "</p>";
    if (item.url) {
      html += '<a class="aff-btn" href="' + item.url + '" target="_blank" rel="nofollow sponsored noopener">見てみる</a>';
    } else {
      html += '<p class="aff-note">おすすめアイテムを準備中です</p>';
    }
    el.innerHTML = html;
  }
  function init() {
    if (!document.getElementById("aff-card-css")) {
      var s = document.createElement("style");
      s.id = "aff-card-css"; s.textContent = CSS;
      document.head.appendChild(s);
    }
    var els = document.querySelectorAll("[data-aff-card]");
    for (var i = 0; i < els.length; i++) render(els[i]);
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
