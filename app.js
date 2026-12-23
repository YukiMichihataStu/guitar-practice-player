// 練習の道具の画面の動き(方向B: ミニマル白地 × Moises型 下まとめコントローラー)。
// TAB の枠、下まとめの曲の地図(セクション＋進行バー)、補助パネル(指板・解説・音と設定)、再生をつなぐ。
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
  const D_MAX = 34; // フレットの数字の大きさ(px)の上限
  const D_GOOD = 22; // 枠を3段まで増やすとき、数字をこの大きさより小さくしない(iPad横で3段収める)
  const D_MIN = 20;
  const D_SQUEEZE_MIN = 12;
  const HEAD_H = 24;
  // 通常は1行4小節(曲の4小節のまとまりと対応)。スマホ縦などの狭い画面では1行2小節にし、フレットの数字を読みやすく保つ
  const D_FIT_MIN = 6;
  const PER_ROW = 4;
  const PER_ROW_NARROW = 2;
  const NARROW_WIDTH = 560;
  const LEVEL_MAX = 150;
  const WAKE_HOLD_MS = 10 * 60 * 1000;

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

  function showLoadError() {
    $("scoreError").hidden = false;
    for (const b of document.querySelectorAll("#dock button, #dock input")) b.disabled = true;
    initSongSelect();
    $("playBtn").setAttribute("aria-disabled", "true");
    $("reload").addEventListener("click", () => window.location.reload());
  }

  function initSongSelect() {
    const sel = $("songSelect");
    const list = Array.isArray(window.PLAYER_SONGS) ? window.PLAYER_SONGS : [];
    if (!sel || !list.length) return;
    sel.innerHTML = list.map((s) => `<option value="${escapeHtml(s.id)}">${escapeHtml(s.title)}</option>`).join("");
    if (window.PLAYER_SONG_ID) sel.value = window.PLAYER_SONG_ID;
    sel.addEventListener("change", () => {
      const nextUrl = Core.songSwitchUrl(window.location.href, window.PLAYER_SONG_ID, sel.value);
      if (nextUrl) window.location.href = nextUrl;
    });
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
    range: null, // {first, last} 小節の配列位置
    parts: { solo: true, comp: !song.soloGuitar },
    levels: { solo: 100, comp: 100 },
    auto: false,
    autoBase: 0,
    origPrev: null,
    panel: null, // null | "sound" | "notes" | "fb" (普段はすべて閉じて TAB を広く出す)
    cursor: 0, // 区間が無いときの現在位置(小節の配列位置)
    tempoByRange: {},
  };
  loadSaved();

  const audio = AudioApi.create(song);
  audio.setTempo(state.bpm);
  audio.setPart("solo", state.parts.solo);
  for (const p of ["comp", "bass", "drums"]) audio.setPart(p, state.parts.comp);
  applyLevels();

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
    if (Number.isInteger(saved.cursor) && saved.cursor >= 0 && saved.cursor < nBars) state.cursor = saved.cursor;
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
        cursor: state.cursor,
        solo: state.parts.solo,
        comp: state.parts.comp,
        levels: state.levels,
        tempoByRange: state.tempoByRange,
      }));
    } catch (e) {
      console.warn("[player] 設定を保存できない", e);
    }
  }

  const haptics = window.PlayerHaptics.create(navigator);

  const els = {
    map: $("map"),
    mapRows: $("mapRows"),
    sectionChips: $("sectionChips"),
    rangeLabel: $("rangeLabel"),
    clear: $("clearRange"),
    curBarLabel: $("curBarLabel"),
    totalBarLabel: $("totalBarLabel"),
    score: $("score"),
    frames: $("frames"),
    notes: $("notesPanel"),
    sound: $("soundPanel"),
    board: $("board"),
    legend: $("legend"),
    chordNow: $("chordNow"),
    chordNext: $("chordNext"),
    chordNextName: $("chordNextName"),
    fb: $("fb"),
    dock: $("dock"),
    play: $("playBtn"),
    prev: $("prevBtn"),
    next: $("nextBtn"),
    repeat: $("repeatBtn"),
    bpm: $("bpm"),
    bpmValue: $("bpmValue"),
    slower: $("slower"),
    faster: $("faster"),
    orig: $("origBtn"),
    origValue: $("origValue"),
    auto: $("autoBtn"),
    soundBtn: $("soundBtn"),
    notesBtn: $("notesBtn"),
    fbBtn: $("fbBtn"),
    solo: $("soloBtn"),
    comp: $("compBtn"),
    soloLevel: $("soloLevel"),
    compLevel: $("compLevel"),
    soloLevelVal: $("soloLevelVal"),
    compLevelVal: $("compLevelVal"),
    msg: $("msg"),
    msgText: $("msgText"),
    msgAction: $("msgAction"),
  };

  // ---- レイアウトと枠の計算 ----
  const view = {
    per: 4,
    rows: [],
    rowOf: [],
    F: 3,
    d: 26,
    frameH: 220,
    width: 0,
    slots: [],
    cache: new Map(),
  };

  function currentFocusBar() {
    // カウントイン中は1小節手前を鳴らしているため、選んだ目的の小節(または区間先頭)をそのまま返す
    if (audio.state.playing && !isCounting && now.bar >= 0) return now.bar;
    if (state.range) return state.range.first;
    return Math.max(0, Math.min(nBars - 1, state.cursor));
  }

  function computeLayout() {
    const vw = document.documentElement.clientWidth;
    const vh = window.innerHeight;
    const side = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--side")) || 24;
    const width = Math.max(280, vw - 2 * side);
    document.documentElement.style.setProperty("--head-h", `${HEAD_H}px`);
    const per = width < NARROW_WIDTH ? PER_ROW_NARROW : PER_ROW;
    // ドック全体(開いている補助パネル＋3段コントローラー)の実測高さを下余白と TAB の空き高さに使う
    const shell = els.dock.querySelector(".dock-shell");
    const dockH = Math.ceil((shell ? shell.getBoundingClientRect().height : els.dock.getBoundingClientRect().height)) + 16;
    document.documentElement.style.setProperty("--dock-h", `${dockH}px`);
    const avail = Math.max(180, vh - 12 - dockH - 12);
    // 普段(パネル閉)は iPad 横で 3段(12小節分)を優先的に収め、開いたときは 2段に自動で縮める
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
    const frameH = Math.ceil(fit.rowH) + HEAD_H;
    const changed = per !== view.per || F !== view.F || Math.abs(fit.d - view.d) > 0.3 || width !== view.width || Math.abs(frameH - view.frameH) > 2 || !view.rows.length;
    if (changed) {
      view.per = per;
      view.F = F;
      view.d = fit.d;
      view.width = width;
      view.frameH = frameH;
      view.rows = rows;
      view.rowOf = rowIndexOf(view.rows);
      view.cache.clear();
      els.frames.innerHTML = Array.from({ length: F }, (_, k) => `<div class="frame" data-slot="${k}" style="height:${view.frameH}px"></div>`).join("");
      view.slots = [];
      followed = -1;
      showRowCentered(view.rowOf[currentFocusBar()]);
    }
    if (state.panel === "fb") renderFretboardNow(true);
  }

  function preBar(r) {
    return r.first > 0 ? r.first - 1 : r.first;
  }

  function pickupStart(bi) {
    const items = song.bars[bi].items;
    for (let i = items.length - 1; i >= 0; i--) if (items[i].k === "r") return i + 1;
    return 0;
  }

  function rowData(rowIdx) {
    const dim = state.range && state.range.first > 0 ? { bar: state.range.first - 1, until: pickupStart(state.range.first - 1) } : null;
    const bars = view.rows[rowIdx];
    const dimHere = dim && bars.includes(dim.bar) ? dim : null;
    const key = `${rowIdx}|${dimHere ? dimHere.until : ""}`;
    let entry = view.cache.get(key);
    if (!entry) {
      const barObjs = bars.map((b) => song.bars[b]);
      const lay = Tab.layoutRow(barObjs, view.width, view.d, D_FIT_MIN);
      const svg = Tab.renderRow(barObjs, bars[0], lay, { sectionStarts, dim: dimHere });
      entry = { svg, lay };
      view.cache.set(key, entry);
    }
    return entry;
  }

  function rowSvg(rowIdx) {
    return rowData(rowIdx).svg;
  }

  function rowHeading(rowIdx) {
    return notesBlocksForRow(rowIdx).map((b) => b.name).filter(Boolean).join("、");
  }

  function frameEls() {
    return els.frames.querySelectorAll(".frame");
  }

  function setSlots(next, force) {
    const frames = frameEls();
    next.forEach((row, k) => {
      if (!force && view.slots[k] === row) return;
      if (activePlayhead && frames[k].contains(activePlayhead)) clearPlayhead();
      frames[k].innerHTML = row == null ? "" : `<p class="row-head">${escapeHtml(rowHeading(row))}</p>${rowSvg(row)}`;
      frames[k].dataset.row = row == null ? "" : String(row);
    });
    view.slots = next.slice();
    applyRangeMarks();
    applyNow(true);
    updateMapView();
    updateNotes();
  }

  function showRowsFrom(top) {
    const maxTop = Math.max(0, view.rows.length - view.F);
    const t = Math.max(0, Math.min(maxTop, top));
    setSlots(Array.from({ length: view.F }, (_, k) => (t + k < view.rows.length ? t + k : null)), true);
  }

  // 3段以上あるときは、対象の4小節を真ん中(2段目)に置いて前後の4小節を見渡せるようにする
  function showRowCentered(targetRow) {
    const offset = view.F >= 3 ? 1 : 0;
    showRowsFrom(targetRow - offset);
  }

  function scrollView(delta) {
    const visible = view.slots.filter((r) => r != null);
    const base = visible.length ? Math.min(...visible) : 0;
    showRowsFrom(base + delta);
  }

  // 再生中の追従: 3段表示のときは常に今鳴っている行を真ん中(2段目)に置き、前後の4小節を見渡せるようにする
  function followRow(cur) {
    showRowCentered(cur);
  }

  // ---- 区間の印、今の位置の印 ----
  let preview = null;
  const shownRange = () => preview || state.range;

  function applyRangeMarks() {
    const r = shownRange();
    const focus = !audio.state.playing && !r ? state.cursor : -1;
    els.frames.querySelectorAll(".bar-bg").forEach((el) => {
      const b = +el.dataset.bar;
      el.classList.toggle("in-range", !!r && b >= r.first && b <= r.last);
      el.classList.toggle("is-focus", focus >= 0 && b === focus);
    });
    els.frames.querySelectorAll(".range-top").forEach((el) => {
      const b = +el.dataset.range;
      el.classList.toggle("on", !!r && b >= r.first && b <= r.last);
    });
    els.frames.querySelectorAll(".range-l").forEach((el) => el.classList.toggle("on", !!r && +el.dataset.rangeL === r.first));
    els.frames.querySelectorAll(".range-r").forEach((el) => el.classList.toggle("on", !!r && +el.dataset.rangeR === r.last));
  }

  const now = { bar: -1, beat: null, note: null };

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
    if (barChanged) {
      updateMapView();
      if (state.panel === "notes") updateNotes();
    }
  }

  // ---- 下まとめの曲の地図(セクションチップ + セグメント進行バー) ----
  function buildMap() {
    els.sectionChips.innerHTML = longSections.map((sec, i) => {
      const firstIdx = indexOfN.has(sec.first) ? indexOfN.get(sec.first) : 0;
      const tone = i % 5;
      return `<button class="sec-chip sec-tone-${tone}" type="button" data-sec="${i}" data-bar="${firstIdx}" data-testid="sec-${i}"><span class="sec-dot" aria-hidden="true"></span>${escapeHtml(sectionNames[i] || sec.label)}</button>`;
    }).join("");

    const tones = Core.sectionTones(mapRows.map((bars) => {
      const body = bars.filter(isLong);
      return sectionOfBar(body.length ? body[0] : bars[0]);
    }), 5);
    els.mapRows.innerHTML = mapRows.map((bars, m) => {
      const first = song.bars[bars[0]].n;
      const last = song.bars[bars[bars.length - 1]].n;
      const { sec, tone, isStart } = tones[m];
      return `<button class="map-block sec-tone-${tone}${isStart ? " sec-start" : ""}" type="button" data-row="${m}" data-sec="${sec}" data-testid="map-row-${m}" aria-label="${first}〜${last}小節" title="${first}〜${last}小節"></button>`;
    }).join("");

    els.totalBarLabel.textContent = `${song.bars[nBars - 1].n}小節`;
  }

  function updateMapView() {
    const visibleBars = new Set();
    for (const r of view.slots) if (r != null) for (const b of view.rows[r]) visibleBars.add(b);
    const r = shownRange();
    const curBar = currentFocusBar();
    const curSec = sectionOfBar(curBar);

    els.sectionChips.querySelectorAll(".sec-chip").forEach((el) => {
      el.classList.toggle("is-now", +el.dataset.sec === curSec);
    });

    els.mapRows.querySelectorAll(".map-block").forEach((el) => {
      const bars = mapRows[+el.dataset.row];
      const inRange = !!r && bars.some((b) => b >= r.first && b <= r.last);
      el.classList.toggle("is-view", bars.some((b) => visibleBars.has(b)));
      el.classList.toggle("is-now", bars.includes(curBar));
      el.classList.toggle("in-range", inRange);
      el.setAttribute("aria-pressed", String(inRange));
    });

    els.curBarLabel.textContent = `${song.bars[curBar].n}小節`;
    if (r) {
      const a = song.bars[r.first].n;
      const b = song.bars[r.last].n;
      els.rangeLabel.textContent = a === b ? `${a}小節 繰り返し中` : `${a}〜${b}小節 繰り返し中`;
      els.rangeLabel.classList.add("is-range");
    } else {
      els.rangeLabel.textContent = "通し再生";
      els.rangeLabel.classList.remove("is-range");
    }
    els.clear.hidden = !state.range;
    els.repeat.setAttribute("aria-pressed", String(!!state.range));
  }

  // ---- 移動・やり直しと区間 ----
  function loopOf(r) {
    return r ? { from: starts[preBar(r)], to: starts[r.last + 1] } : null;
  }

  function setPreview(r) {
    preview = r;
    applyRangeMarks();
    updateMapView();
  }

  // 1回押しは「移動・やり直し」、横になぞる(または Shift+クリック)は「区間(繰り返し)」に分ける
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
      if (!drag.touch) {
        try {
          container.setPointerCapture(e.pointerId);
        } catch (err) {
          // 捕捉できなくても buttons で判定する
        }
      }
    });
    container.addEventListener("pointermove", (e) => {
      if (!drag) return;
      if (!drag.touch && e.buttons === 0) {
        drag = null;
        setPreview(null);
        return;
      }
      const dx = e.clientX - drag.x;
      const dy = e.clientY - drag.y;
      if (!drag.moved) {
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
          // 座標から計算するため続行可能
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
      preview = null;
      if (d.moved) {
        setRange({ first: d.first, last: d.last }, { keepView });
      } else if (d.shift) {
        const base = state.range || { first: state.cursor, last: state.cursor };
        setRange({ first: Math.min(base.first, d.first), last: Math.max(base.last, d.last) }, { keepView });
      } else {
        jumpToBar(d.a, { keepView });
      }
      applyRangeMarks();
      updateMapView();
    });
    container.addEventListener("pointercancel", () => {
      if (!drag) return;
      drag = null;
      setPreview(null);
    });
    container.addEventListener("click", (e) => {
      if (e.detail !== 0) return;
      const el = e.target.closest(selector);
      if (!el) return;
      const [a] = barsOf(el);
      jumpToBar(a, { keepView });
    });
  }

  // 1回押しでその小節へ移動。再生中ならそこからやり直す。区間は勝手に掛けない
  function jumpToBar(barIdx, opts) {
    const o = opts || {};
    const target = Math.max(0, Math.min(nBars - 1, barIdx));
    state.cursor = target;
    let clearedRange = false;
    // 区間が掛かっていて、その外側を押したときは区間を外して移動する
    if (state.range && (target < state.range.first || target > state.range.last)) {
      if (state.auto) setAuto(false);
      state.range = null;
      view.cache.clear();
      updateAutoBtn();
      clearedRange = true;
    }
    if (!o.keepView) showRowCentered(view.rowOf[target]);
    else if (clearedRange) setSlots(view.slots, true);
    else {
      applyRangeMarks();
      if (state.panel === "notes") updateNotes();
    }
    // クリック直後にセクションチップと進行バーを即座に更新する
    updateMapView();
    if (state.panel === "fb") renderFretboardNow(false);
    save();
    if (audio.state.playing) {
      isCounting = true;
      restartFrom(target);
    }
  }

  function setRange(r, opts) {
    const o = opts || {};
    const before = state.range ? rangeKey(state.range) : null;
    const prevFirst = state.range ? state.range.first : state.cursor;
    state.range = r && validRange(r) ? { first: r.first, last: r.last } : null;
    const after = state.range ? rangeKey(state.range) : null;
    if (before === after) return;
    if (state.auto) setAuto(false);
    // 区間を外したときは、前の位置へ飛ばず今の位置(または直前の区間の先頭)に留める
    if (!state.range) {
      state.cursor = audio.state.playing && now.bar >= 0 ? now.bar : prevFirst;
    } else {
      state.cursor = state.range.first;
      if (validBpm(state.tempoByRange[after]) && state.tempoByRange[after] !== state.bpm) {
        setBpm(state.tempoByRange[after], { flash: true });
      }
    }
    const playing = audio.state.playing;
    if (playing) audio.setLoop(loopOf(state.range));
    view.cache.clear();
    if (playing) {
      setSlots(view.slots, true);
      followed = -1;
      if (now.bar >= 0) follow(view.rowOf[now.bar]);
    } else if (state.range && !o.keepView) {
      showRowCentered(view.rowOf[state.range.first]);
    } else {
      setSlots(view.slots, true);
    }
    updateAutoBtn();
    updateMapView();
    if (state.panel === "fb") renderFretboardNow(false);
    save();
  }

  const pulseTimers = new WeakMap();
  function clearPulse(el, cls) {
    const map = pulseTimers.get(el);
    if (map && map.has(cls)) {
      clearTimeout(map.get(cls));
      map.delete(cls);
    }
    el.classList.remove(cls);
  }
  function pulseClass(el, cls, ms) {
    clearPulse(el, cls);
    void el.offsetWidth;
    el.classList.add(cls);
    let map = pulseTimers.get(el);
    if (!map) {
      map = new Map();
      pulseTimers.set(el, map);
    }
    map.set(cls, setTimeout(() => clearPulse(el, cls), ms));
  }

  // 繰り返すボタン: ON で今いる4小節を区間にし、OFF で今の位置のまま解除する
  function toggleRepeat() {
    if (state.range) {
      setRange(null, { keepView: true });
      return;
    }
    const cur = currentFocusBar();
    const bars = mapRows[mapRowOf[cur]];
    setRange({ first: bars[0], last: bars[bars.length - 1] }, { keepView: false });
    pulseClass(els.repeat, "spin", 300);
    pulseClass(els.repeat, "ring-pop", 440);
  }

  // やり直す(◀◀): 再生中なら区間の先頭／今の4小節の先頭からやり直し。停止中なら先頭→前の4小節へ
  function handlePrev() {
    let moved = false;
    if (audio.state.playing) {
      if (state.range) {
        restartFrom(state.range.first);
      } else {
        const bars = mapRows[mapRowOf[currentFocusBar()]];
        state.cursor = bars[0];
        restartFrom(bars[0]);
      }
      moved = true;
    } else if (state.range) {
      moved = shiftRange(-1);
    } else {
      const m = mapRowOf[state.cursor];
      const bars = mapRows[m];
      const target = state.cursor > bars[0] ? bars[0] : mapRows[Math.max(0, m - 1)][0];
      if (target !== state.cursor) {
        jumpToBar(target, { keepView: false });
        moved = true;
      }
    }
    if (moved) haptics.play("sent");
  }

  // 次へ(▶▶): 区間中なら次のブロックへスライド。通しなら次の4小節へ
  function handleNext() {
    let moved = false;
    if (state.range) {
      moved = shiftRange(1);
    } else {
      const m = mapRowOf[currentFocusBar()];
      if (m < mapRows.length - 1) {
        jumpToBar(mapRows[m + 1][0], { keepView: false });
        moved = true;
      }
    }
    if (moved) haptics.play("sent");
  }

  function shiftRange(dir) {
    const r = state.range;
    if (!r) return false;
    const len = r.last - r.first + 1;
    const first = Math.max(0, Math.min(nBars - len, r.first + dir * len));
    if (first === r.first) return false;
    setRange({ first, last: first + len - 1 });
    return true;
  }

  // ---- テンポ ----
  function setBpm(v, opts) {
    const o = opts || {};
    const prev = state.bpm;
    const next = Math.max(TEMPO_MIN, Math.min(TEMPO_MAX, Math.round(v)));
    if (next === prev) return;
    if (o.manual) {
      state.origPrev = null;
      if (next < prev && state.auto) setAuto(false);
    }
    state.bpm = next;
    audio.setTempo(next);
    if (state.range) state.tempoByRange[rangeKey(state.range)] = next;
    renderTempo();
    clearPulse(els.bpm, "flash");
    clearPulse(els.bpm, "pop-up");
    clearPulse(els.bpm, "pop-down");
    if (o.flash) {
      pulseClass(els.bpm, "flash", 920);
    } else {
      pulseClass(els.bpm, next > prev ? "pop-up" : "pop-down", 220);
    }
    save();
  }

  function renderTempo() {
    els.bpmValue.textContent = String(state.bpm);
    els.bpm.setAttribute("aria-label", `テンポ ${state.bpm}`);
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

  function holdRepeat(btn, step) {
    let timer = 0;
    const atLimit = () => btn.getAttribute("aria-disabled") === "true";
    const limitMsg = () => {
      pulseClass(btn, "shake", 340);
      showMsg(step < 0 ? "いちばん遅いテンポです" : "いちばん速いテンポです");
    };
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
    els.soloLevelVal.textContent = `${state.levels.solo}%`;
    els.compLevelVal.textContent = `${state.levels.comp}%`;
  }

  function setLevel(name, v) {
    state.levels[name] = Math.max(0, Math.min(LEVEL_MAX, Math.round(v)));
    if (!state.parts[name] && state.levels[name] > 0) togglePart(name);
    applyLevels();
    renderParts();
    save();
  }

  function togglePart(name) {
    state.parts[name] = !state.parts[name];
    if (name === "solo") audio.setPart("solo", state.parts.solo);
    else for (const p of ["comp", "bass", "drums"]) audio.setPart(p, state.parts.comp);
    renderParts();
    save();
  }

  // ---- 補助パネル(音と設定・解説・指板): 再生を止めずにいつでも開閉 ----
  function setPanel(next) {
    if (state.panel === next) return;
    state.panel = next;
    els.sound.hidden = next !== "sound";
    els.notes.hidden = next !== "notes";
    els.board.hidden = next !== "fb";
    els.soundBtn.setAttribute("aria-pressed", String(next === "sound"));
    els.notesBtn.setAttribute("aria-pressed", String(next === "notes"));
    els.fbBtn.setAttribute("aria-pressed", String(next === "fb"));
    haptics.play("panel");
    if (next === "notes") updateNotes(false);
    computeLayout();
  }

  function togglePanel(name) {
    setPanel(state.panel === name ? null : name);
  }

  // ---- 解説 ----
  function notesBlocksForBar(barIdx) {
    if (barIdx == null || !song.notes) return [];
    const m = mapRowOf[barIdx];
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

  function notesBlocksForRow(rowIdx) {
    if (rowIdx == null || !view.rows[rowIdx]) return [];
    const bars = view.rows[rowIdx];
    const target = bars.find(isLong) ?? bars[0];
    return notesBlocksForBar(target);
  }

  let notesKey = "";
  function updateNotes(relayout = true) {
    if (state.panel !== "notes") return;
    const bar = currentFocusBar();
    const m = mapRowOf[bar];
    const key = String(m);
    if (key === notesKey && els.notes.innerHTML) return;
    notesKey = key;
    const blocks = notesBlocksForBar(bar);
    if (!blocks.length) {
      els.notes.innerHTML = `<p class="notes-empty">この小節(テーマなど)には解説がありません</p>`;
    } else {
      els.notes.innerHTML = blocks.map((b) =>
        `<h2>${escapeHtml(b.title)}${b.name ? ` — ${escapeHtml(b.name)}` : ""}</h2>`
        + `<ul class="points">${b.points.map((p) => `<li>${escapeHtml(p)}</li>`).join("")}</ul>`
        + `<ul class="roles">${b.roles.map((p) => `<li>${escapeHtml(p)}</li>`).join("")}</ul>`
      ).join("");
    }
    // 解説の長さでドロワーの高さが変わるため、TAB の段数と余白を再計算する
    if (relayout) computeLayout();
  }

  // ---- 指板と度数の凡例 ----
  const DEG_ORDER = ["R", "b9", "9", "#9", "b3", "3", "11", "#11", "b5", "5", "b13", "13", "b7", "7"];

  function buildLegend() {
    const used = new Set();
    for (const bar of song.bars) for (const it of bar.items) if (it.deg) for (const d of it.deg) used.add(d);
    for (const c of Object.values(song.chords)) for (const t of c.tones) used.add(t[0]);
    els.legend.innerHTML = DEG_ORDER.filter((d) => used.has(d)).map((d) => `<div class="legend-item"><svg viewBox="-10 -10 20 20" aria-hidden="true"><path class="deg deg-${d.replace("#", "s")}" d="${Core.shapePath(d, 0, 0, 8)}"/></svg><span class="legend-name">${escapeHtml(Core.prettyDegree(d))}</span></div>`).join("");
  }

  let fbKey = "";
  let fbBar = -1;
  function renderFretboard(bar, chordIdx, force, late) {
    if (state.panel !== "fb") return;
    const w = els.fb.clientWidth;
    const h = els.fb.clientHeight || els.board.clientHeight - 16;
    if (w <= 0 || h <= 0) return;
    const key = `${bar}:${chordIdx}:${late ? 1 : 0}:${w}:${state.range ? rangeKey(state.range) : ""}`;
    if (!force && key === fbKey) return;
    fbKey = key;
    fbBar = bar;
    const b = song.bars[bar];
    const ci = Math.min(chordIdx, b.chords.length - 1);
    const chord = b.chords[ci];
    const next = Core.nextChord(song, bar, ci, state.range ? { last: state.range.last, to: preBar(state.range) } : null);
    const hollow = Core.hollowChord(chord, next, late);
    els.fb.innerHTML = Fretboard.render(song, b, chord, w, h, hollow);
    els.chordNow.textContent = chord ? Core.prettyChord(chord) : "";
    els.chordNextName.textContent = next ? Core.prettyChord(next) : "";
    els.chordNext.style.visibility = next ? "visible" : "hidden";
    els.chordNext.classList.toggle("soon", !!hollow);
  }

  function renderFretboardNow(force) {
    if (state.panel !== "fb") return;
    if (audio.state.playing && now.bar >= 0) return renderFretboard(now.bar, nowChordIdx, force, nowLate);
    renderFretboard(currentFocusBar(), 0, force, false);
  }

  // ---- 再生 ----
  let busy = false;
  let rafId = 0;
  let nowChordIdx = 0;
  let nowLate = false;
  let startBar = 0;
  let isCounting = false;
  let uiPlaying = false;

  function playPlan(overrideBar) {
    if (state.range) {
      const loop = loopOf(state.range);
      const sb = overrideBar != null && overrideBar >= state.range.first && overrideBar <= state.range.last
        ? Math.max(preBar(state.range), overrideBar - 1)
        : preBar(state.range);
      return { from: starts[sb], loop, startBar: sb };
    }
    const base = overrideBar != null ? overrideBar : state.cursor;
    const sb = Math.max(0, base - 1);
    return { from: starts[sb], loop: null, startBar: sb };
  }

  async function start(overrideBar) {
    if (busy) return;
    busy = true;
    const busyTimer = setTimeout(() => els.play.classList.add("busy"), 150);
    try {
      await audio.ensure();
      const plan = playPlan(overrideBar);
      startBar = plan.startBar;
      hideMsg();
      await audio.play({ from: plan.from, loop: plan.loop, countIn: true });
      setAuto(state.auto);
    } catch (e) {
      console.warn("[player] 再生を始められない", e);
      showMsg("音を出せませんでした", { error: true, action: "もう一度", onAction: () => start(overrideBar) });
    } finally {
      clearTimeout(busyTimer);
      els.play.classList.remove("busy");
      busy = false;
    }
  }

  async function restartFrom(barIdx) {
    if (busy) return;
    audio.stop(false);
    await start(barIdx);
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

  let followed = -1;
  function follow(row) {
    if (row === followed) return;
    followed = row;
    followRow(row);
  }

  let activePlayhead = null;

  function clearPlayhead() {
    if (activePlayhead) {
      activePlayhead.classList.remove("on");
      activePlayhead = null;
    }
  }

  function updatePlayhead(bar, inBar) {
    const rowIdx = view.rowOf[bar];
    const slotIdx = view.slots.indexOf(rowIdx);
    if (slotIdx < 0) {
      clearPlayhead();
      return;
    }
    const frame = frameEls()[slotIdx];
    const line = frame && frame.querySelector(".playhead");
    if (!line) {
      clearPlayhead();
      return;
    }
    if (activePlayhead && activePlayhead !== line) activePlayhead.classList.remove("on");
    activePlayhead = line;
    const bars = view.rows[rowIdx];
    const k = bars.indexOf(bar);
    if (k < 0) {
      clearPlayhead();
      return;
    }
    const lay = rowData(rowIdx).lay;
    const x = Tab.xAtBeat(song.bars[bar], lay.bars[k], inBar);
    line.setAttribute("transform", `translate(${x.toFixed(1)}, 0)`);
    line.classList.add("on");
  }

  function tick() {
    rafId = 0;
    if (!audio.state.playing) return;
    const pos = audio.position();
    if (pos.playing) {
      if (pos.counting) {
        isCounting = true;
        const beats = song.bars[startBar].beats;
        const k = Math.max(0, Math.min(beats - 1, 4 - pos.counting));
        follow(view.rowOf[currentFocusBar()]);
        setNow(startBar, `${startBar}-${k}`, null);
        clearPlayhead();
      } else {
        isCounting = false;
        const bar = Math.min(nBars - 1, Core.barAt(starts, pos.beat));
        const inBar = pos.beat - starts[bar];
        const beat = Math.min(song.bars[bar].beats - 1, Math.floor(inBar + 1e-6));
        const cIdx = Math.min(song.bars[bar].chords.length - 1, Math.floor(inBar / (song.bars[bar].beats / song.bars[bar].chords.length) + 1e-6));
        const late = Core.inLastBeatOfChord(song.bars[bar], cIdx, inBar);
        follow(view.rowOf[bar]);
        setNow(bar, `${bar}-${beat}`, pos.note ? `${pos.note.bar}-${pos.note.item}` : null);
        updatePlayhead(bar, inBar);
        if (state.panel === "fb" && (cIdx !== nowChordIdx || late !== nowLate || fbBar !== bar)) {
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
      isCounting = false;
      clearPlayhead();
      setNow(-1, null, null);
      nowChordIdx = 0;
      nowLate = false;
      applyRangeMarks();
      updateMapView();
      if (state.panel === "fb") renderFretboardNow(false);
      releaseWakeLater();
    }
  });

  // ---- Wake Lock ----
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
  els.prev.addEventListener("click", handlePrev);
  els.next.addEventListener("click", handleNext);
  els.repeat.addEventListener("click", toggleRepeat);
  holdRepeat(els.slower, -TEMPO_STEP);
  holdRepeat(els.faster, TEMPO_STEP);
  els.orig.addEventListener("click", toggleOrig);
  els.solo.addEventListener("click", () => togglePart("solo"));
  els.comp.addEventListener("click", () => togglePart("comp"));
  els.soloLevel.addEventListener("input", () => setLevel("solo", +els.soloLevel.value));
  els.compLevel.addEventListener("input", () => setLevel("comp", +els.compLevel.value));
  els.soundBtn.addEventListener("click", () => togglePanel("sound"));
  els.notesBtn.addEventListener("click", () => togglePanel("notes"));
  els.fbBtn.addEventListener("click", () => togglePanel("fb"));
  els.auto.addEventListener("click", () => {
    if (!state.range) {
      pulseClass(els.auto, "shake", 340);
      showMsg("繰り返すをオンにすると使えます");
      return;
    }
    if (!state.auto && state.bpm >= ORIG) {
      pulseClass(els.auto, "shake", 340);
      showMsg("原曲のテンポになっています");
      return;
    }
    setAuto(!state.auto);
  });
  els.clear.addEventListener("click", () => setRange(null, { keepView: true }));
  els.sectionChips.addEventListener("click", (e) => {
    const btn = e.target.closest(".sec-chip");
    if (!btn) return;
    jumpToBar(+btn.dataset.bar, { keepView: false });
  });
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

  // 止めているときは、ホイールとスワイプでも見る行を動かせる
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
    if (swipeBlocked) {
      swipeBlocked = false;
      return;
    }
    if (Math.abs(dy) > 40 && !audio.state.playing) {
      const before = view.slots.join();
      scrollView(dy < 0 ? 1 : -1);
      if (view.slots.join() !== before) haptics.play("sent");
    }
  }, { passive: true });

  // キーボード: Space と PageDown(足で踏むページめくり)で再生と停止
  const isSpace = (e) => e.key === " " || e.code === "Space";
  document.addEventListener("keydown", (e) => {
    if (e.isComposing || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.target instanceof HTMLSelectElement) return;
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
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      handlePrev();
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      handleNext();
    } else if (e.key === "r" || e.key === "R") {
      e.preventDefault();
      toggleRepeat();
    } else if (e.key === "Escape") {
      if (state.panel) {
        setPanel(null);
      } else if (state.range) {
        setRange(null, { keepView: true });
      }
    }
  }, true);
  document.addEventListener("keyup", (e) => {
    if (isSpace(e)) e.preventDefault();
  }, true);

  document.addEventListener("visibilitychange", () => {
    if (document.hidden && audio.state.playing) stop();
  });

  let resizeTimer = 0;
  window.addEventListener("resize", () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(computeLayout, 120);
  });

  // ---- 初めの表示 ----
  initSongSelect();
  els.origValue.textContent = String(ORIG);
  buildMap();
  buildLegend();
  renderTempo();
  renderParts();
  updateAutoBtn();
  computeLayout();
})();
