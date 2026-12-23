// 操作の振動。画面のコードはここの play だけを呼ぶ(app-haptics スキル 4節: 呼び出しを1か所にまとめる)。
// navigator.vibrate が無い端末(iOS の Safari など)では何もしない
(function (root) {
  "use strict";

  // 語彙と振動の長さ(ms)。app-haptics スキル 2節の Web の初期値
  const PATTERNS = {
    sent: 10, // 送った: 行を前後へ送った
    panel: 10, // パネル・シートの開閉: 指板・解説・音と設定を出した、しまった
  };
  const MIN_GAP_MS = 40; // 続けて鳴らすときの最小の間隔

  function create(nav) {
    let enabled = true;
    let last = -Infinity;
    const log = [];
    function play(kind, now) {
      const t = now != null ? now : Date.now();
      if (!enabled || !(kind in PATTERNS)) return false;
      if (t - last < MIN_GAP_MS) return false;
      if (!nav || typeof nav.vibrate !== "function") return false;
      last = t;
      log.push(kind);
      nav.vibrate(PATTERNS[kind]);
      return true;
    }
    return {
      play,
      setEnabled(v) {
        enabled = !!v;
      },
      log,
    };
  }

  const api = { create, PATTERNS };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.PlayerHaptics = api;
})(typeof window !== "undefined" ? window : globalThis);
