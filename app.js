// 枯葉の練習ページの画面の動き。
// TAB の枠、曲の地図、指板、再生の帯をつなぎ、区間、テンポ、パート、解説の状態を持つ。
// 決まりの出典は設計の議論(区間の選び方、枠の差し替え、自動で上げる、解説の出し方)。
(function () {
  "use strict";
  const Core = window.PlayerCore;
  const Tab = window.PlayerTab;
  const Fretboard = window.PlayerFretboard;
  const AudioApi = window.PlayerAudio;
  const $ = (id) => document.getElementById(id);

  const TEMPO_MIN = 40;
  const TEMPO_MAX = 200;
  const TEMPO_STEP = 2;
  const AUTO_STEP = 4; // 自動で上げる幅
  const AUTO_EVERY = 2; // 何周ごとに上げるか
  const D_MAX = 36; // フレットの数字の大きさ(px)の上限
  const D_GOOD = 30; // 枠を増やすとき、数字をこの大きさより小さくしない
  const D_MIN = 22;
  // 枠を縦に収めるために数字を D_MIN より小さくするときの下限(Tab.fitRows)
  const D_SQUEEZE_MIN = 12;
  // TAB の行の上の見出しの行(4小節ごとの弾き方の名前)の高さ(px)。名前の無い行でも高さを取り、TAB の位置をそろえる
  const HEAD_H = 26;
  // 1行は常に4小節にする(行の区切りが曲の4小節のまとまりと合い、曲の地図とも対応するため)。
  // 狭い画面では行全体を縮めて幅に収め、譜面を切らない。縮める下限はこの値まで
  const D_FIT_MIN = 6;
  const PER_ROW = 4;
  const LEVEL_MAX = 150; // 音量のつまみの上限(%)
  const WAKE_HOLD_MS = 10 * 60 * 1000; // 止めたあと画面を消さずにおく時間

  // ---- 曲のデータ ----
  const song = window.SONG;
  if (!validSong(song)) {
    showLoadError();
    return;
  }

  function validSong(s) {
    return !!s && Array.isArray(s.bars) && s.bars.length > 0 && Array.isArray(s.sections) && s.sections.length > 0
      && s.chords && typeof s.chords === "object" && Number.isFinite(s.bpmOriginal) && Number.isFinite(s.bpmDefault);
  }

  // 曲のデータが無いときは、直す操作(読み込み直す)だけを残し、再生の帯の部品は押せなくする。
  // この時点ではあとで宣言する値(知らせの行の状態など)をまだ使えないので、DOM を直接書き換える
  function showLoadError() {
    $("scoreError").hidden = false;
    $("map").style.visibility = "hidden";
    $("board").style.visibility = "hidden";
    for (const b of document.querySelectorAll("#dock button")) b.disabled = true;
    $("playBtn").setAttribute("aria-disabled", "true");
    $("reload").addEventListener("click", () => window.location.reload());
  }

  document.title = `${song.title} — ギター練習`;
  $("songTitle").textContent = song.title;

  const nBars = song.bars.length;
  const starts = Core.barStarts(song);
  const indexOfN = new Map(song.bars.map((b, i) => [b.n, i]));
  const sectionStarts = new Set(song.sections.map((s) => s.first));
  const ORIG = song.bpmOriginal;
  const STORE_KEY = `guitar-practice:${song.title}:v1`;

  // 区切りのうち4小節より短いもの(前置き、終わり)は、隣の行に付ける
  function buildRows(per) {
    const rows = [];
    let lead = [];
    for (const sec of song.sections) {
      const bars = [];
      for (let n = sec.first; n <= sec.last; n++) if (indexOfN.has(n)) bars.push(indexOfN.get(n));
      if (bars.length < 4) {
        if (rows.length) rows[rows.length - 1].push(...bars);
        else lead.push(...bars);
        continue;
      }
      for (let k = 0; k < bars.length; k += per) {
        const chunk = bars.slice(k, k + per);
        if (lead.length) {
          chunk.unshift(...lead);
          lead = [];
        }
        rows.push(chunk);
      }
    }
    if (lead.length) rows.push(lead);
    return rows;
  }

  function rowIndexOf(rows) {
    const out = new Array(nBars).fill(0);
    rows.forEach((r, i) => r.forEach((b) => (out[b] = i)));
    return out;
  }

  // 長い区切りの、名前と何番目か。同じ名前が続くときは番号を付ける(アドリブ 1、アドリブ 2)
  const longSections = song.sections.filter((s) => s.last - s.first + 1 >= 4);
  const sectionNames = (() => {
    const base = longSections.map((s) => {
      const m = /^\d+コーラス目\((.+)\)$/.exec(s.label);
      return m ? m[1] : s.label;
    });
    const count = {};
    base.forEach((b) => (count[b] = (count[b] || 0) + 1));
    const seen = {};
    return base.map((b) => (count[b] > 1 ? `${b} ${(seen[b] = (seen[b] || 0) + 1)}` : b));
  })();
  const isLong = (bi) => longSections.some((s) => song.bars[bi].n >= s.first && song.bars[bi].n <= s.last);
  const sectionOfBar = (bi) => longSections.findIndex((s) => song.bars[bi].n >= s.first && song.bars[bi].n <= s.last);

  const mapRows = buildRows(4);
  const mapRowOf = rowIndexOf(mapRows);

  // ---- 状態 ----
  const state = {
    bpm: song.bpmDefault,
    range: null, // {first, last} 小節の番号(配列の位置)
    // 既定値(ソロギター編曲は伴奏オフ)。保存済みの選択があれば loadSaved() で上書きする
    parts: { solo: true, comp: !song.soloGuitar },
    levels: { solo: 100, comp: 100 }, // 音量(%)。100 が元の大きさ
    auto: false,
    autoBase: 0,
    origPrev: null, // 原曲を押す前のテンポ
    notesOpen: false,
    cursor: 0, // 区間が無いとき、次に鳴らす小節(止めた所)
    tempoByRange: {},
  };
  loadSaved();

  const audio = AudioApi.create(song);
  audio.setTempo(state.bpm);
  audio.setPart("solo", state.parts.solo);
  for (const p of ["comp", "bass", "drums"]) audio.setPart(p, state.parts.comp);
  applyLevels();

  // 伴奏の音量は、和音、ベース、ドラムにまとめて掛ける
  function applyLevels() {
    audio.setLevel("solo", state.levels.solo / 100);
    for (const p of ["comp", "bass", "drums"]) audio.setLevel(p, state.levels.comp / 100);
  }

  function rangeKey(r) {
    return `${r.first}-${r.last}`;
  }

  function validBpm(v) {
    return Number.isInteger(v) && v >= TEMPO_MIN && v <= TEMPO_MAX;
  }

  function validRange(r) {
    return !!r && Number.isInteger(r.first) && Number.isInteger(r.last) && r.first >= 0 && r.last < nBars && r.first <= r.last;
  }

  // 保存した値は1つずつ確かめ、使えない値は捨てて既定の値で開く
  function loadSaved() {
    let saved = null;
    try {
      saved = JSON.parse(window.localStorage.getItem(STORE_KEY) || "null");
    } catch (e) {
      console.warn("[player] 保存した設定を読めないので、既定の値で開く", e);
      saved = null;
    }
    if (!saved || typeof saved !== "object") return;
    if (validBpm(saved.bpm)) state.bpm = saved.bpm;
    if (validRange(saved.range)) state.range = { first: saved.range.first, last: saved.range.last };
    if (typeof saved.solo === "boolean") state.parts.solo = saved.solo;
    if (typeof saved.comp === "boolean") state.parts.comp = saved.comp;
    if (saved.levels && typeof saved.levels === "object") {
      for (const k of ["solo", "comp"]) {
        const v = saved.levels[k];
        if (Number.isInteger(v) && v >= 0 && v <= LEVEL_MAX) state.levels[k] = v;
      }
    }
    if (saved.tempoByRange && typeof saved.tempoByRange === "object") {
      for (const [k, v] of Object.entries(saved.tempoByRange)) {
        const m = /^(\d+)-(\d+)$/.exec(k);
        if (m && validRange({ first: +m[1], last: +m[2] }) && validBpm(v)) state.tempoByRange[k] = v;
      }
    }
  }

  function save() {
    try {
      window.localStorage.setItem(STORE_KEY, JSON.stringify({
        bpm: state.bpm,
        range: state.range,
        solo: state.parts.solo,
        comp: state.parts.comp,
        levels: state.levels,
        tempoByRange: state.tempoByRange,
      }));
    } catch (e) {
      // 保存できない(プライベートブラウズなど)ときは、開いているあいだだけ覚える
      console.warn("[player] 設定を保存できない", e);
    }
  }

  const haptics = window.PlayerHaptics.create(navigator);

  // ---- 画面の大きさ ----
  const els = {
    map: $("map"),
    mapRows: $("mapRows"),
    clear: $("clearRange"),
    score: $("score"),
    frames: $("frames"),
    notes: $("notesPanel"),
    board: $("board"),
    legend: $("legend"),
    chordNow: $("chordNow"),
    chordNext: $("chordNext"),
    chordNextName: $("chordNextName"),
    fb: $("fb"),
    dock: $("dock"),
    play: $("playBtn"),
    bpm: $("bpm"),
    bpmValue: $("bpmValue"),
    slower: $("slower"),
    faster: $("faster"),
    orig: $("origBtn"),
    origValue: $("origValue"),
    auto: $("autoBtn"),
    notesBtn: $("notesBtn"),
    solo: $("soloBtn"),
    comp: $("compBtn"),
    soloLevel: $("soloLevel"),
    compLevel: $("compLevel"),
    msg: $("msg"),
    msgText: $("msgText"),
    msgAction: $("msgAction"),
  };

  const view = {
    per: 4,
    rows: [],
    rowOf: [],
    F: 2,
    d: 32,
    frameH: 272,
    width: 0,
    slots: [], // 枠ごとに出している行の番号(null は空)
    cache: new Map(),
  };

  function computeLayout() {
    const vw = document.documentElement.clientWidth;
    const vh = window.innerHeight;
    const side = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--side")) || 24;
    const width = Math.max(280, vw - 2 * side);
    // 曲の地図: 広ければ区切りの名前を出し、狭ければ1行に詰め、さらに狭ければ区切りごとに3行にする
    els.map.classList.toggle("no-labels", width < 1180 && width >= 600);
    els.map.classList.toggle("stacked", width < 600);
    const boardH = Math.round(Math.min(150, Math.max(96, vh * 0.14)));
    document.documentElement.style.setProperty("--board-h", `${boardH}px`);
    // 見出しの行の高さは、枠の高さの計算と同じ値を CSS に渡す(.row-head)
    document.documentElement.style.setProperty("--head-h", `${HEAD_H}px`);
    const per = PER_ROW;
    // 再生の帯は画面の幅で折り返すので、実際の高さを測って下の余白に使う
    const dockH = Math.ceil(els.dock.getBoundingClientRect().height) + 12;
    document.documentElement.style.setProperty("--dock-h", `${dockH}px`);
    const mapH = els.map.offsetHeight;
    const avail = vh - 12 - mapH - 12 - boardH - 12 - dockH - 16;
    let F = 2;
    for (let f = 4; f >= 2; f--) {
      if ((avail - f * HEAD_H) / (f * Tab.V.row) >= D_GOOD) {
        F = f;
        break;
      }
    }
    const dFit = (avail - F * HEAD_H) / (F * Tab.V.row);
    const rows = per === view.per && view.rows.length ? view.rows : buildRows(per);
    const fit = Tab.fitRows(rows.map((r) => r.map((b) => song.bars[b])), width, Math.max(D_MIN, Math.min(D_MAX, dFit)), dFit, D_FIT_MIN, D_SQUEEZE_MIN);
    // 枠の高さは、いちばん高い行に合わせる。行ごとに変えると、行が替わるたびに指板が上下に動くため
    const frameH = Math.ceil(fit.rowH) + HEAD_H;
    // 高さの数 px の揺れ(スマホのツールバーの出入りの途中など)では作り直さない。作り直すと見えている行が出し直される
    const changed = per !== view.per || F !== view.F || Math.abs(fit.d - view.d) > 0.3 || width !== view.width || Math.abs(frameH - view.frameH) > 2 || !view.rows.length;
    const firstVisible = view.slots.find((r) => r != null);
    const keepBar = firstVisible != null && view.rows.length ? view.rows[firstVisible][0] : null;
    if (changed) {
      // 作り直さないときは、view.d と view.frameH を描いてある枠と行の値のままにしておく(placeNotes が view.frameH を使う)
      view.per = per;
      view.F = F;
      view.d = fit.d;
      view.width = width;
      view.frameH = frameH;
      view.rows = rows;
      view.rowOf = rowIndexOf(view.rows);
      view.cache.clear();
      els.frames.innerHTML = Array.from({ length: F }, (_, k) => `<div class="frame" data-slot="${k}" style="height:${view.frameH}px"></div>`).join("");
      const top = keepBar != null ? view.rowOf[keepBar] : startRowForView();
      view.slots = [];
      followed = -1;
      showRowsFrom(top);
    }
    const blocks = els.mapRows.querySelectorAll(".map-block");
    els.map.classList.toggle("no-numbers", blocks.length > 0 && blocks[0].clientWidth < 26);
    renderFretboardNow(true);
    placeNotes();
  }

  // 止めているときに、上の枠に出す行
  function startRowForView() {
    if (state.range) return view.rowOf[preBar(state.range)];
    return view.rowOf[state.cursor] || 0;
  }

  function preBar(r) {
    return r.first > 0 ? r.first - 1 : r.first;
  }

  // 区間の1つ前の小節で、拾い出しより前の音の番号の上限(最後の休符の次から拾い出し)
  function pickupStart(bi) {
    const items = song.bars[bi].items;
    for (let i = items.length - 1; i >= 0; i--) if (items[i].k === "r") return i + 1;
    return 0;
  }

  function rowSvg(rowIdx) {
    const dim = state.range && state.range.first > 0 ? { bar: state.range.first - 1, until: pickupStart(state.range.first - 1) } : null;
    const bars = view.rows[rowIdx];
    const dimHere = dim && bars.includes(dim.bar) ? dim : null;
    const key = `${rowIdx}|${dimHere ? dimHere.until : ""}`;
    let svg = view.cache.get(key);
    if (!svg) {
      const barObjs = bars.map((b) => song.bars[b]);
      const lay = Tab.layoutRow(barObjs, view.width, view.d, D_FIT_MIN);
      svg = Tab.renderRow(barObjs, bars[0], lay, { sectionStarts, dim: dimHere });
      view.cache.set(key, svg);
    }
    return svg;
  }

  // 行の見出し: その行が入る曲の地図の4小節に付いた、弾き方の名前(解説の name)。テーマの行は空
  function rowHeading(rowIdx) {
    return notesBlocks(rowIdx).map((b) => b.name).filter(Boolean).join("、");
  }

  function frameEls() {
    return els.frames.querySelectorAll(".frame");
  }

  function setSlots(next, force) {
    const frames = frameEls();
    next.forEach((row, k) => {
      if (!force && view.slots[k] === row) return;
      frames[k].innerHTML = row == null ? "" : `<p class="row-head">${escapeHtml(rowHeading(row))}</p>${rowSvg(row)}`;
      frames[k].dataset.row = row == null ? "" : String(row);
    });
    view.slots = next.slice();
    applyRangeMarks();
    applyNow(true);
    updateMapView();
    updateNotes();
  }

  // 解説を開いているときは、最後の行も上の枠に出せるようにする(下の枠は解説で隠れる)
  function showRowsFrom(top) {
    const maxTop = state.notesOpen ? view.rows.length - 1 : Math.max(0, view.rows.length - view.F);
    const t = Math.max(0, Math.min(maxTop, top));
    setSlots(Array.from({ length: view.F }, (_, k) => (t + k < view.rows.length ? t + k : null)), true);
  }

  function rerenderFrames() {
    view.cache.clear();
    setSlots(view.slots, true);
  }

  // 止めているときに、ホイールやスワイプで見る行を動かす
  function scrollView(delta) {
    const visible = view.slots.filter((r) => r != null);
    const base = visible.length ? Math.min(...visible) : 0;
    showRowsFrom(base + delta);
  }

  // 鳴らしている行の並び。区間があれば1つ前の小節の行から区間の終わりの行までを繰り返す
  function playSequence() {
    if (state.range) {
      const a = view.rowOf[preBar(state.range)];
      const b = view.rowOf[state.range.last];
      return { rows: Array.from({ length: b - a + 1 }, (_, k) => a + k), cyclic: true };
    }
    return { rows: view.rows.map((_, i) => i), cyclic: false };
  }

  // 今の行と、その先の行を枠に入れる。出ている行はそのまま残し、弾き終えた行の枠だけを先の行に差し替える
  function followRow(cur) {
    const seq = playSequence();
    const needed = [cur];
    let at = seq.rows.indexOf(cur);
    if (at < 0) at = -1; // 区間の外にいる(区間を変えた直後)。次は区間の頭の行
    for (let k = 1; needed.length < view.F && k <= seq.rows.length; k++) {
      let j = at + k;
      if (j >= seq.rows.length) {
        if (!seq.cyclic) break;
        j %= seq.rows.length;
      }
      const r = seq.rows[j];
      if (!needed.includes(r)) needed.push(r);
    }
    const F = view.F;
    const curSlot = view.slots.indexOf(cur);
    if (curSlot < 0) {
      setSlots(Array.from({ length: F }, (_, k) => (k < needed.length ? needed[k] : null)), false);
      return;
    }
    const next = view.slots.map((r) => (needed.includes(r) ? r : null));
    let s = (curSlot + 1) % F;
    for (const r of needed) {
      if (next.includes(r)) continue;
      while (next[s] != null) s = (s + 1) % F;
      next[s] = r;
    }
    // 埋まらなかった枠(曲の終わり)は、前の行をそのまま残す
    for (let k = 0; k < F; k++) if (next[k] == null) next[k] = view.slots[k];
    if (next.some((r, k) => r !== view.slots[k])) setSlots(next, false);
  }

  // ---- 区間の印、今の位置の印 ----
  // なぞっている途中の区間(指を離すまでは印だけを出し、音と保存には使わない)
  let preview = null;
  const shownRange = () => preview || state.range;

  function applyRangeMarks() {
    const r = shownRange();
    els.frames.querySelectorAll(".bar-bg").forEach((el) => {
      const b = +el.dataset.bar;
      el.classList.toggle("in-range", !!r && b >= r.first && b <= r.last);
    });
    els.frames.querySelectorAll(".range-top").forEach((el) => {
      const b = +el.dataset.range;
      el.classList.toggle("on", !!r && b >= r.first && b <= r.last);
    });
    els.frames.querySelectorAll(".range-l").forEach((el) => el.classList.toggle("on", !!r && +el.dataset.rangeL === r.first));
    els.frames.querySelectorAll(".range-r").forEach((el) => el.classList.toggle("on", !!r && +el.dataset.rangeR === r.last));
  }

  const now = { bar: -1, beat: null, note: null }; // 今の小節、拍の目盛り("小節-拍")、音("小節-音")

  function applyNow(force) {
    const q = (sel) => els.frames.querySelectorAll(sel);
    if (force) {
      q(".bar-bg.is-now").forEach((el) => el.classList.remove("is-now"));
      q(".beat.on").forEach((el) => el.classList.remove("on"));
      q(".deg.is-now").forEach((el) => el.classList.remove("is-now"));
    }
    if (now.bar >= 0) q(`.bar-bg[data-bar="${now.bar}"]`).forEach((el) => el.classList.add("is-now"));
    if (now.beat) q(`.beat[data-beat="${now.beat}"]`).forEach((el) => el.classList.add("on"));
    if (now.note) q(`.deg[data-n="${now.note}"]`).forEach((el) => el.classList.add("is-now"));
  }

  function setNow(bar, beat, note) {
    if (bar === now.bar && beat === now.beat && note === now.note) return;
    const q = (sel) => els.frames.querySelectorAll(sel);
    if (bar !== now.bar && now.bar >= 0) q(`.bar-bg[data-bar="${now.bar}"]`).forEach((el) => el.classList.remove("is-now"));
    if (beat !== now.beat && now.beat) q(`.beat[data-beat="${now.beat}"]`).forEach((el) => el.classList.remove("on"));
    if (note !== now.note && now.note) q(`.deg[data-n="${now.note}"]`).forEach((el) => el.classList.remove("is-now"));
    const barChanged = bar !== now.bar;
    now.bar = bar;
    now.beat = beat;
    now.note = note;
    applyNow(false);
    if (barChanged) updateMapView();
  }

  // ---- 曲の地図 ----
  function buildMap() {
    const groups = [];
    mapRows.forEach((bars, m) => {
      const body = bars.filter(isLong);
      const sec = sectionOfBar(body.length ? body[0] : bars[0]);
      if (!groups[sec]) groups[sec] = [];
      groups[sec].push({ m, label: song.bars[body.length ? body[0] : bars[0]].n, first: song.bars[bars[0]].n, last: song.bars[bars[bars.length - 1]].n });
    });
    els.mapRows.innerHTML = groups.map((g, i) => `<div class="map-group"><span class="map-label">${escapeHtml(sectionNames[i] || "")}</span><div class="map-blocks">${g.map((b) => `<button class="map-block" type="button" data-row="${b.m}" data-testid="map-row-${b.m}" aria-label="${b.first}〜${b.last}小節" title="${b.first}〜${b.last}小節"><span>${b.label}</span></button>`).join("")}</div></div>`).join("");
  }

  function updateMapView() {
    const visibleBars = new Set();
    for (const r of view.slots) if (r != null) for (const b of view.rows[r]) visibleBars.add(b);
    const r = shownRange();
    els.mapRows.querySelectorAll(".map-block").forEach((el) => {
      const bars = mapRows[+el.dataset.row];
      el.classList.toggle("is-view", bars.some((b) => visibleBars.has(b)));
      el.classList.toggle("is-now", now.bar >= 0 && bars.includes(now.bar));
      el.classList.toggle("in-range", !!r && bars.some((b) => b >= r.first && b <= r.last));
      el.setAttribute("aria-pressed", String(!!r && bars.some((b) => b >= r.first && b <= r.last)));
    });
    els.clear.style.visibility = state.range ? "visible" : "hidden";
  }

  // ---- 区間 ----
  function loopOf(r) {
    return r ? { from: starts[preBar(r)], to: starts[r.last + 1] } : null;
  }

  function setPreview(r) {
    preview = r;
    applyRangeMarks();
    updateMapView();
  }

  // 区間を選ぶ操作: 押した小節(曲の地図では4小節)だけを選び、押したまま横へなぞるとその間を選ぶ。
  // Shift を押しながら押すと、今の区間をそこまで広げる。指で縦に払ったときは選ばずに行を動かす
  let swipeBlocked = false;
  function attachSelect(container, selector, barsOf, keepView) {
    let drag = null;
    const hitAt = (x, y) => {
      const el = document.elementFromPoint(x, y);
      const hit = el && el.closest(selector);
      return hit && container.contains(hit) ? hit : null;
    };
    container.addEventListener("pointerdown", (e) => {
      const el = e.target.closest(selector);
      if (!el || e.button !== 0) return;
      const [a, b] = barsOf(el);
      drag = { a, b, first: a, last: b, x: e.clientX, y: e.clientY, moved: false, touch: e.pointerType === "touch", shift: e.shiftKey };
      // マウスでは押した時点で捕捉し、入れ物の外で離しても pointerup を受けられるようにする(指は暗黙に捕捉される)
      if (!drag.touch) {
        try {
          container.setPointerCapture(e.pointerId);
        } catch (err) {
          // 取れなくても、下の buttons の確かめで押し続けていないことを見分ける
        }
      }
    });
    container.addEventListener("pointermove", (e) => {
      if (!drag) return;
      if (!drag.touch && e.buttons === 0) {
        // ボタンを離したのを受け損ねた: なぞりを捨てる
        drag = null;
        setPreview(null);
        return;
      }
      const dx = e.clientX - drag.x;
      const dy = e.clientY - drag.y;
      if (!drag.moved) {
        // 指は 12px 動くまで向きを決めない。縦に払ったなら行を動かす操作に任せる
        const need = drag.touch ? 12 : 6;
        if (Math.hypot(dx, dy) < need) return;
        if (drag.touch && Math.abs(dy) > Math.abs(dx)) {
          drag = null;
          return;
        }
        drag.moved = true;
        swipeBlocked = true;
        try {
          container.setPointerCapture(e.pointerId);
        } catch (err) {
          // 取れなくても、なぞる位置は座標から求めるので続けられる
        }
      }
      const el = hitAt(e.clientX, e.clientY);
      if (!el) return;
      const [a, b] = barsOf(el);
      drag.first = Math.min(drag.a, a);
      drag.last = Math.max(drag.b, b);
      setPreview({ first: drag.first, last: drag.last });
    });
    container.addEventListener("pointerup", () => {
      if (!drag) return;
      const d = drag;
      drag = null;
      let r = { first: d.first, last: d.last };
      if (!d.moved && d.shift && state.range) r = { first: Math.min(state.range.first, d.first), last: Math.max(state.range.last, d.last) };
      preview = null;
      setRange(r, { keepView });
      applyRangeMarks();
      updateMapView();
    });
    container.addEventListener("pointercancel", () => {
      if (!drag) return;
      drag = null;
      setPreview(null);
    });
    // キーボードで押したとき(Enter、Space は再生に使う)
    container.addEventListener("click", (e) => {
      if (e.detail !== 0) return;
      const el = e.target.closest(selector);
      if (!el) return;
      const [a, b] = barsOf(el);
      setRange({ first: a, last: b }, { keepView });
    });
  }

  // opts.keepView: 譜面の上で選んだときは、見ている行を動かさない
  function setRange(r, opts) {
    const o = opts || {};
    const before = state.range ? rangeKey(state.range) : null;
    state.range = r && validRange(r) ? { first: r.first, last: r.last } : null;
    const after = state.range ? rangeKey(state.range) : null;
    if (before === after) return;
    if (state.auto) setAuto(false);
    if (state.range && validBpm(state.tempoByRange[after]) && state.tempoByRange[after] !== state.bpm) {
      setBpm(state.tempoByRange[after], { flash: true });
    }
    const playing = audio.state.playing;
    if (playing) audio.setLoop(loopOf(state.range));
    view.cache.clear();
    if (playing) {
      setSlots(view.slots, true);
      followed = -1;
      if (now.bar >= 0) follow(view.rowOf[now.bar]);
    } else if (state.range && !o.keepView) {
      showRowsFrom(view.rowOf[preBar(state.range)]);
    } else {
      setSlots(view.slots, true);
    }
    updateAutoBtn();
    renderFretboardNow(false);
    save();
  }

  function shiftRange(dir) {
    const r = state.range;
    if (!r) {
      if (!audio.state.playing) scrollView(dir);
      return;
    }
    const len = r.last - r.first + 1;
    const first = Math.max(0, Math.min(nBars - len, r.first + dir * len));
    if (first === r.first) return;
    setRange({ first, last: first + len - 1 });
  }

  // ---- テンポ ----
  function setBpm(v, opts) {
    const o = opts || {};
    const next = Math.max(TEMPO_MIN, Math.min(TEMPO_MAX, Math.round(v)));
    if (next === state.bpm) return;
    if (o.manual) {
      state.origPrev = null;
      if (next < state.bpm && state.auto) setAuto(false);
    }
    state.bpm = next;
    audio.setTempo(next);
    if (state.range) state.tempoByRange[rangeKey(state.range)] = next;
    renderTempo();
    if (o.flash) {
      els.bpm.classList.remove("flash");
      void els.bpm.offsetWidth;
      els.bpm.classList.add("flash");
    }
    save();
  }

  function renderTempo() {
    els.bpmValue.textContent = String(state.bpm);
    els.bpm.setAttribute("aria-label", `テンポ ${state.bpm}`);
    // 端のテンポでも押せる形のまま残し、押したら理由を出す(ui-states 1節の5)
    els.slower.setAttribute("aria-disabled", String(state.bpm <= TEMPO_MIN));
    els.faster.setAttribute("aria-disabled", String(state.bpm >= TEMPO_MAX));
    els.orig.setAttribute("aria-pressed", String(state.origPrev != null && state.bpm === ORIG));
  }

  function toggleOrig() {
    if (state.origPrev != null && state.bpm === ORIG) {
      const back = state.origPrev;
      state.origPrev = null;
      setBpm(back, {});
    } else {
      const prev = state.bpm;
      if (prev === ORIG) return;
      if (state.auto) setAuto(false);
      setBpm(ORIG, {});
      state.origPrev = prev;
    }
    renderTempo();
  }

  // 押し続けると繰り返す
  function holdRepeat(btn, step) {
    let timer = 0;
    const atLimit = () => btn.getAttribute("aria-disabled") === "true";
    const limitMsg = () => showMsg(step < 0 ? "いちばん遅いテンポです" : "いちばん速いテンポです");
    const clear = () => {
      clearTimeout(timer);
      clearInterval(timer);
      timer = 0;
    };
    btn.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      if (atLimit()) return limitMsg();
      setBpm(state.bpm + step, { manual: true });
      clear();
      timer = setTimeout(() => {
        timer = setInterval(() => {
          if (atLimit()) return clear();
          setBpm(state.bpm + step, { manual: true });
        }, 90);
      }, 420);
    });
    for (const ev of ["pointerup", "pointerleave", "pointercancel", "blur"]) btn.addEventListener(ev, clear);
    // キーボードで押したとき(押し続けの処理は通らない)
    btn.addEventListener("click", (e) => {
      if (e.detail !== 0) return;
      if (atLimit()) return limitMsg();
      setBpm(state.bpm + step, { manual: true });
    });
  }

  // ---- 自動で上げる ----
  function setAuto(on) {
    state.auto = on;
    state.autoBase = audio.state.laps || 0;
    updateAutoBtn();
  }

  function updateAutoBtn() {
    els.auto.setAttribute("aria-pressed", String(state.auto));
    els.auto.setAttribute("aria-disabled", String(!state.range));
  }

  audio.hooks.onLap = (laps) => {
    if (!state.auto) return;
    const n = laps - state.autoBase;
    if (n <= 0 || n % AUTO_EVERY !== 0) return;
    const next = Math.min(ORIG, state.bpm + AUTO_STEP);
    setBpm(next, { flash: true });
    if (next >= ORIG) {
      setAuto(false);
      showMsg("原曲のテンポになりました");
    }
  };

  // ---- パート ----
  function renderParts() {
    els.solo.setAttribute("aria-pressed", String(state.parts.solo));
    els.comp.setAttribute("aria-pressed", String(state.parts.comp));
    els.soloLevel.value = String(state.levels.solo);
    els.compLevel.value = String(state.levels.comp);
  }

  function setLevel(name, v) {
    state.levels[name] = Math.max(0, Math.min(LEVEL_MAX, Math.round(v)));
    // つまみを動かしたら、切っていたパートも鳴らす(動かしても音が変わらないと、壊れたように見えるため)
    if (!state.parts[name] && state.levels[name] > 0) togglePart(name);
    applyLevels();
    save();
  }

  function togglePart(name) {
    state.parts[name] = !state.parts[name];
    if (name === "solo") audio.setPart("solo", state.parts.solo);
    else for (const p of ["comp", "bass", "drums"]) audio.setPart(p, state.parts.comp);
    renderParts();
    save();
  }

  // ---- 解説 ----
  // 解説を出す行。開いているときは上の枠の行。閉じているときは、開いたら上の枠に出す行
  // (区間があれば区間の頭の行。上の枠には区間の1つ前の小節の行が出ていることがあるため)
  function notesRow() {
    if (!state.notesOpen && state.range) return view.rowOf[state.range.first];
    return view.slots[0];
  }

  function notesBlocks(top) {
    if (top == null || !song.notes) return [];
    const bars = view.rows[top];
    const m = mapRowOf[bars.find(isLong) ?? bars[0]];
    const group = mapRows[m];
    const keys = group.filter((b) => song.notes[String(song.bars[b].n)]);
    return keys.map((b, i) => {
      const n = song.bars[b].n;
      const endBar = i + 1 < keys.length ? song.bars[keys[i + 1]].n - 1 : song.bars[group[group.length - 1]].n;
      const note = song.notes[String(n)];
      return {
        title: endBar > n ? `${n}〜${endBar}小節` : `${n}小節`,
        name: typeof note.name === "string" ? note.name : "",
        points: Array.isArray(note.points) ? note.points : [],
        roles: Array.isArray(note.roles) ? note.roles : [],
      };
    });
  }

  function updateNotes() {
    const blocks = notesBlocks(notesRow());
    els.notesBtn.setAttribute("aria-disabled", String(!blocks.length));
    if (state.notesOpen && !blocks.length) state.notesOpen = false;
    els.notesBtn.setAttribute("aria-pressed", String(state.notesOpen));
    els.notes.classList.toggle("open", state.notesOpen && view.F > 1);
    // 解説を開いているあいだはフレットの図を隠す(解説の欄の下から透けて見えないように)
    document.body.classList.toggle("notes-open", els.notes.classList.contains("open"));
    if (!state.notesOpen) return;
    els.notes.innerHTML = blocks.map((b) => `<h2>${escapeHtml(b.title)}</h2><ul class="points">${b.points.map((p) => `<li>${escapeHtml(p)}</li>`).join("")}</ul><ul class="roles">${b.roles.map((p) => `<li>${escapeHtml(p)}</li>`).join("")}</ul>`).join("");
    placeNotes();
  }

  // 解説は上の枠の下から再生の帯の上までを使う(フレットの図の上にも重ねる)。
  // 鳴らしているあいだは開かないので、フレットの図を隠しても困らない
  function placeNotes() {
    if (!els.notes.classList.contains("open")) return;
    // 高さの足りない画面では、解説を読める高さ(160px)を残すため上の枠に重ねる
    const dockH = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--dock-h")) || 0;
    const top = Math.min(els.frames.getBoundingClientRect().top + view.frameH + 1, window.innerHeight - dockH - 160);
    els.notes.style.top = `${Math.round(Math.max(0, top))}px`;
    els.notes.scrollTop = 0;
    markNotesMore();
  }

  // 続きがあるときは下端を薄くして、スクロールで読めることを見せる
  function markNotesMore() {
    const n = els.notes;
    n.classList.toggle("more", n.scrollTop + n.clientHeight < n.scrollHeight - 2);
  }

  function closeNotes() {
    state.notesOpen = false;
    // 最後の行を上の枠に出していたときは、空いた下の枠を埋め直す
    if (view.slots.includes(null) && view.slots[0] != null) showRowsFrom(view.slots[0]);
    else updateNotes();
  }

  function toggleNotes() {
    if (els.notesBtn.getAttribute("aria-disabled") === "true") {
      showMsg("テーマの行には解説がありません");
      return;
    }
    if (audio.state.playing) stop();
    else if (state.notesOpen) {
      closeNotes();
      return;
    }
    const row = notesRow();
    state.notesOpen = true;
    if (row !== view.slots[0]) showRowsFrom(row);
    else updateNotes();
  }

  // ---- 指板と度数の凡例 ----
  const DEG_ORDER = ["R", "b9", "9", "#9", "b3", "3", "11", "#11", "b5", "5", "b13", "13", "b7", "7"];

  function buildLegend() {
    const used = new Set();
    for (const bar of song.bars) for (const it of bar.items) if (it.deg) for (const d of it.deg) used.add(d);
    for (const c of Object.values(song.chords)) for (const t of c.tones) used.add(t[0]);
    els.legend.innerHTML = DEG_ORDER.filter((d) => used.has(d)).map((d) => `<div class="legend-item"><svg viewBox="-10 -10 20 20" aria-hidden="true"><path class="deg deg-${d.replace("#", "s")}" d="${Core.shapePath(d, 0, 0, 8)}"/></svg><span class="legend-name">${escapeHtml(Core.prettyDegree(d))}</span></div>`).join("");
  }

  // 指板と、今と次のコード名。描き直すのは小節、コード、最後の拍に入ったかのどれかが変わったときだけ
  // (今の音ごとには描き直さない。player/fretboard.js の冒頭の決まり)。
  // late: 今のコードの最後の1拍のあいだ。指板の薄い今のコードの音を次のコードの音の白抜きに替え、次のコード名を濃くする
  let fbKey = "";
  let fbBar = -1; // 指板に出している小節(再生中に小節が替わったかを見る)
  function renderFretboard(bar, chordIdx, force, late) {
    // 区間を変えると、区間の最後の小節の次のコード(繰り返しの戻り先)が変わるので、区間も鍵に入れる
    const key = `${bar}:${chordIdx}:${late ? 1 : 0}:${els.fb.clientWidth}:${state.range ? rangeKey(state.range) : ""}`;
    if (!force && key === fbKey) return;
    fbKey = key;
    fbBar = bar;
    const b = song.bars[bar];
    const ci = Math.min(chordIdx, b.chords.length - 1);
    const chord = b.chords[ci];
    const next = Core.nextChord(song, bar, ci, state.range ? { last: state.range.last, to: preBar(state.range) } : null);
    const hollow = Core.hollowChord(chord, next, late);
    const h = els.board.clientHeight;
    els.fb.innerHTML = Fretboard.render(song, b, chord, els.fb.clientWidth, h, hollow);
    els.chordNow.textContent = chord ? Core.prettyChord(chord) : "";
    els.chordNextName.textContent = next ? Core.prettyChord(next) : "";
    els.chordNext.style.visibility = next ? "visible" : "hidden";
    els.chordNext.classList.toggle("soon", !!hollow);
  }

  function renderFretboardNow(force) {
    if (audio.state.playing && now.bar >= 0) return renderFretboard(now.bar, nowChordIdx, force, nowLate);
    const bar = state.range ? state.range.first : Math.min(state.cursor, nBars - 1);
    renderFretboard(bar, 0, force, false);
  }

  // ---- 再生 ----
  let busy = false;
  let rafId = 0;
  let nowChordIdx = 0;
  let nowLate = false;
  let startBar = 0;
  let uiPlaying = false;

  function playPlan() {
    if (state.range) {
      const loop = loopOf(state.range);
      return { from: loop.from, loop, startBar: preBar(state.range) };
    }
    const sb = Math.max(0, state.cursor - 1);
    return { from: starts[sb], loop: null, startBar: sb };
  }

  async function start() {
    if (busy) return;
    busy = true;
    const busyTimer = setTimeout(() => els.play.classList.add("busy"), 150);
    try {
      // 音の準備は押す操作の中で始める(ブラウザは操作の前に音を出させない)
      await audio.ensure();
      const plan = playPlan();
      startBar = plan.startBar;
      const seqOnly = playSequence();
      // 解説を開いたまま鳴らせるのは、鳴らす行が上の枠の1行に収まるときだけ
      if (state.notesOpen && !(state.range && seqOnly.rows.length === 1 && seqOnly.rows[0] === view.slots[0])) {
        closeNotes();
      }
      hideMsg();
      await audio.play({ from: plan.from, loop: plan.loop, countIn: true });
      setAuto(state.auto);
    } catch (e) {
      console.warn("[player] 再生を始められない", e);
      showMsg("音を出せませんでした", { error: true, action: "もう一度", onAction: start });
    } finally {
      clearTimeout(busyTimer);
      els.play.classList.remove("busy");
      busy = false;
    }
  }

  function stop() {
    const pos = audio.position();
    if (pos.playing && !pos.counting && Number.isFinite(pos.beat)) state.cursor = Core.barAt(starts, pos.beat);
    audio.stop(false);
  }

  function togglePlay() {
    if (els.play.getAttribute("aria-disabled") === "true") return;
    if (audio.state.playing) stop();
    else start();
  }

  // 行が替わったときだけ、枠の差し替えを考え直す
  let followed = -1;
  function follow(row) {
    if (row === followed) return;
    followed = row;
    followRow(row);
  }

  function tick() {
    rafId = 0;
    if (!audio.state.playing) return;
    const pos = audio.position();
    if (pos.playing) {
      if (pos.counting) {
        // 頭の数え: 鳴らし始める小節の拍の目盛りを、1拍ずつ黒くする
        const beats = song.bars[startBar].beats;
        const k = Math.max(0, Math.min(beats - 1, 4 - pos.counting));
        follow(view.rowOf[startBar]);
        setNow(startBar, `${startBar}-${k}`, null);
      } else {
        const bar = Math.min(nBars - 1, Core.barAt(starts, pos.beat));
        const inBar = pos.beat - starts[bar];
        const beat = Math.min(song.bars[bar].beats - 1, Math.floor(inBar + 1e-6));
        const cIdx = Math.min(song.bars[bar].chords.length - 1, Math.floor(inBar / (song.bars[bar].beats / song.bars[bar].chords.length) + 1e-6));
        const late = Core.inLastBeatOfChord(song.bars[bar], cIdx, inBar);
        follow(view.rowOf[bar]);
        setNow(bar, `${bar}-${beat}`, pos.note ? `${pos.note.bar}-${pos.note.item}` : null);
        if (cIdx !== nowChordIdx || late !== nowLate || fbBar !== bar) {
          nowChordIdx = cIdx;
          nowLate = late;
          renderFretboard(bar, cIdx, false, late);
        }
      }
    }
    rafId = requestAnimationFrame(tick);
  }

  audio.onChange(() => {
    const p = audio.state.playing;
    if (p === uiPlaying) return;
    uiPlaying = p;
    els.play.classList.toggle("playing", p);
    els.play.setAttribute("aria-label", p ? "止める" : "再生");
    if (p) {
      followed = -1;
      holdWake();
      if (!rafId) rafId = requestAnimationFrame(tick);
    } else {
      if (rafId) cancelAnimationFrame(rafId);
      rafId = 0;
      if (audio.state.ended) state.cursor = 0;
      setNow(-1, null, null);
      nowChordIdx = 0;
      nowLate = false;
      renderFretboardNow(false);
      releaseWakeLater();
    }
  });

  // 再生中は画面を消さない。止めたあとも少しのあいだは消さない
  let wakeLock = null;
  let wakeTimer = 0;
  async function holdWake() {
    clearTimeout(wakeTimer);
    if (wakeLock || !navigator.wakeLock) return;
    try {
      wakeLock = await navigator.wakeLock.request("screen");
      wakeLock.addEventListener("release", () => {
        wakeLock = null;
      });
    } catch (e) {
      console.warn("[player] 画面を消さない設定を取れない", e);
      wakeLock = null;
    }
  }
  function releaseWakeLater() {
    clearTimeout(wakeTimer);
    wakeTimer = setTimeout(() => {
      if (wakeLock) wakeLock.release();
    }, WAKE_HOLD_MS);
  }

  // ---- 知らせの行 ----
  let msgTimer = 0;
  let msgHandler = null;
  function showMsg(text, opts) {
    const o = opts || {};
    clearTimeout(msgTimer);
    els.msgText.textContent = text;
    els.msg.classList.add("show");
    els.msg.classList.toggle("error", !!o.error);
    els.msg.classList.toggle("has-action", !!o.action);
    els.msgAction.textContent = o.action || "";
    msgHandler = o.onAction || null;
    if (!o.action) msgTimer = setTimeout(hideMsg, 3500);
  }
  function hideMsg() {
    clearTimeout(msgTimer);
    els.msg.classList.remove("show", "error", "has-action");
    msgHandler = null;
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  }

  // ---- 操作のつなぎ ----
  els.play.addEventListener("click", togglePlay);
  holdRepeat(els.slower, -TEMPO_STEP);
  holdRepeat(els.faster, TEMPO_STEP);
  els.orig.addEventListener("click", toggleOrig);
  els.solo.addEventListener("click", () => togglePart("solo"));
  els.comp.addEventListener("click", () => togglePart("comp"));
  els.soloLevel.addEventListener("input", () => setLevel("solo", +els.soloLevel.value));
  els.compLevel.addEventListener("input", () => setLevel("comp", +els.compLevel.value));
  els.notesBtn.addEventListener("click", toggleNotes);
  els.auto.addEventListener("click", () => {
    if (!state.range) {
      showMsg("区間を選ぶと使えます");
      return;
    }
    if (!state.auto && state.bpm >= ORIG) {
      showMsg("原曲のテンポになっています");
      return;
    }
    setAuto(!state.auto);
  });
  els.clear.addEventListener("click", () => setRange(null));
  els.notes.addEventListener("scroll", markNotesMore, { passive: true });
  // ページがスクロールできる高さの画面では、解説の欄を上の枠の下に付いて動かす
  window.addEventListener("scroll", () => {
    if (!els.notes.classList.contains("open")) return;
    const keep = els.notes.scrollTop;
    placeNotes();
    els.notes.scrollTop = keep;
    markNotesMore();
  }, { passive: true });
  els.msgAction.addEventListener("click", () => {
    const fn = msgHandler;
    hideMsg();
    if (fn) fn();
  });
  attachSelect(els.mapRows, ".map-block", (el) => {
    const bars = mapRows[+el.dataset.row];
    return [bars[0], bars[bars.length - 1]];
  }, false);
  attachSelect(els.frames, ".bar-hit", (el) => [+el.dataset.bar, +el.dataset.bar], true);

  // 止めているときは、ホイールとスワイプで見る行を動かす。鳴らしているあいだは行を動かさない
  let wheelAcc = 0;
  let wheelLock = 0;
  els.score.addEventListener("wheel", (e) => {
    e.preventDefault();
    if (audio.state.playing) return;
    const t = performance.now();
    if (t < wheelLock) return;
    wheelAcc += e.deltaY;
    if (Math.abs(wheelAcc) >= 60) {
      scrollView(Math.sign(wheelAcc));
      wheelAcc = 0;
      wheelLock = t + 280;
    }
  }, { passive: false });
  let touchY = null;
  els.score.addEventListener("touchstart", (e) => {
    touchY = e.touches.length === 1 ? e.touches[0].clientY : null;
    swipeBlocked = false;
  }, { passive: true });
  els.score.addEventListener("touchend", (e) => {
    if (touchY == null) return;
    const dy = e.changedTouches[0].clientY - touchY;
    touchY = null;
    // 小節をなぞって区間を選んだときは、行を動かさない
    if (swipeBlocked) {
      swipeBlocked = false;
      return;
    }
    if (Math.abs(dy) > 40 && !audio.state.playing) {
      const before = view.slots.join();
      scrollView(dy < 0 ? 1 : -1);
      // 行を送ったときだけ短く振動させる(app-haptics の「送った」。iOS の Safari には無く、何もしない)
      if (view.slots.join() !== before) haptics.play("sent");
    }
  }, { passive: true });

  // キーボード: Space と PageDown(足で踏むページめくりの機械)で再生と停止
  const isSpace = (e) => e.key === " " || e.code === "Space";
  document.addEventListener("keydown", (e) => {
    if (e.isComposing || e.metaKey || e.ctrlKey || e.altKey) return;
    // 音量のつまみに合わせているときは、矢印のキーをつまみに渡す
    if (e.target instanceof HTMLInputElement && e.target.type === "range" && e.key.startsWith("Arrow")) return;
    if (isSpace(e) || e.key === "PageDown") {
      e.preventDefault();
      if (!e.repeat) togglePlay();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setBpm(state.bpm + TEMPO_STEP, { manual: true });
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setBpm(state.bpm - TEMPO_STEP, { manual: true });
    } else if (e.key === "PageUp") {
      e.preventDefault();
      if (!e.repeat) setBpm(state.bpm - 2 * TEMPO_STEP, { manual: true });
    } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      shiftRange(e.key === "ArrowLeft" ? -1 : 1);
    } else if (e.key === "Escape") {
      if (state.notesOpen) {
        closeNotes();
      } else if (state.range) {
        setRange(null);
      }
    }
  }, true);
  // Space でボタンが押されないようにする(ボタンは Space を離したときに押される)
  document.addEventListener("keyup", (e) => {
    if (isSpace(e)) e.preventDefault();
  }, true);

  // 裏に回ったら止める(画面を見ていないあいだに鳴り続けないように)
  document.addEventListener("visibilitychange", () => {
    if (document.hidden && audio.state.playing) stop();
  });

  let resizeTimer = 0;
  window.addEventListener("resize", () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(computeLayout, 120);
  });

  // ---- 初めの表示 ----
  els.origValue.textContent = String(ORIG);
  buildMap();
  buildLegend();
  renderTempo();
  renderParts();
  updateAutoBtn();
  computeLayout();
})();
