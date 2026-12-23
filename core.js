// 練習の道具の、画面と音に依存しない計算(拍の位置、スウィング、伴奏の音の並び、度数の形)。
// ブラウザでは <script> で読み、window.PlayerCore に入る。node のテスト(player/core.test.cjs)からは require で読む。
(function (root) {
  "use strict";

  // スウィングの比。8分音符2つを、1拍の 0.64 : 0.36 で弾く(ちょうど3連符なら 0.667)。
  // 速いテンポのジャズでは3連符より浅く跳ねるため、3連符より少し小さくする。
  const SWING = 0.64;
  const EPS = 1e-6;

  // 曲のデータの feel が "straight" の曲(ジャズ以外。跳ねない8分音符で、伴奏はバラード調)かどうか
  function isStraight(song) {
    return song.feel === "straight";
  }

  function frac(x) {
    return x - Math.floor(x + EPS);
  }

  // 小節ごとの頭の拍(曲の頭からの拍数)
  function barStarts(song) {
    const out = [];
    let t = 0;
    for (const bar of song.bars) {
      out.push(t);
      t += bar.beats;
    }
    out.push(t);
    return out;
  }

  // ソロの音がどの拍でスウィングするか。1拍の中の音、休符、タイの頭が、拍の頭と裏(0 と 0.5)だけの拍を跳ねさせる。
  // 16分音符や3連符の入る拍は、書いたとおりの間隔で鳴らす(跳ねさせると16分音符の間隔がそろわなくなるため)。
  function swingBeats(song, starts) {
    const straight = new Set();
    song.bars.forEach((bar, bi) => {
      for (const it of bar.items) {
        const f = frac(it.s);
        if (Math.abs(f) > EPS && Math.abs(f - 0.5) > EPS) straight.add(Math.floor(starts[bi] + it.s + EPS));
        // 拍の中で終わる短い音(16分音符など)も、その拍を跳ねさせない
        const end = it.s + it.d;
        const fe = frac(end);
        if (Math.abs(fe) > EPS && Math.abs(fe - 0.5) > EPS) straight.add(Math.floor(starts[bi] + end + EPS));
      }
    });
    return straight;
  }

  // 書いた拍(曲の頭から)を、鳴らす拍に直す。跳ねる拍の裏(x.5)だけを x + SWING へずらす。
  function swingTime(t, straight, ratio) {
    const f = frac(t);
    const beat = Math.floor(t + EPS);
    if (Math.abs(f - 0.5) < EPS && !straight.has(beat)) return beat + ratio;
    return t;
  }

  // ソロの音を、鳴らす時刻の順に並べる。和音は低い弦から少しずつずらして鳴らすので、弦の情報も渡す。
  function soloNotes(song, ratio) {
    const r = ratio == null ? (isStraight(song) ? 0.5 : SWING) : ratio;
    const starts = barStarts(song);
    const straight = swingBeats(song, starts);
    const out = [];
    song.bars.forEach((bar, bi) => {
      bar.items.forEach((it, ii) => {
        if (it.k !== "n") return;
        const a = starts[bi] + it.s;
        const t = swingTime(a, straight, r);
        const end = swingTime(a + it.len, straight, r);
        out.push({ t, len: end - t, midi: it.midi, pos: it.pos, bar: bi, item: ii });
      });
    });
    out.sort((x, y) => x.t - y.t);
    return out;
  }

  // 拍ごとに鳴っているコード。1小節に2つのコードは小節を等分する。
  function chordSegments(song) {
    const starts = barStarts(song);
    const out = [];
    song.bars.forEach((bar, bi) => {
      const n = bar.chords.length;
      bar.chords.forEach((sym, k) => {
        out.push({ t: starts[bi] + (bar.beats / n) * k, len: bar.beats / n, sym, bar: bi });
      });
    });
    return out;
  }

  // 低い音域(G1〜F#2)に根音を置く
  function bassRoot(pc) {
    let m = 31 + ((pc - 7 + 12) % 12);
    return m;
  }

  // コードの音の高さ(0〜11)を度数の名前で引く
  function toneOf(info, deg) {
    const hit = info.tones.find((t) => t[0] === deg);
    return hit ? hit[1] : null;
  }

  function nearest(target, pc, lo, hi) {
    let best = null;
    for (let m = lo; m <= hi; m++) {
      if (((m % 12) + 12) % 12 !== pc) continue;
      if (best === null || Math.abs(m - target) < Math.abs(best - target)) best = m;
    }
    return best;
  }

  // 4分音符で歩くベース。コードの長さが4拍なら 根音、3度、5度、次の根音へ半音で寄る音。
  // 2拍なら 根音、次の根音へ半音で寄る音。同じコードが続く2小節目は 根音、5度、7度、寄る音 にして変化を付ける。
  function bassNotes(song) {
    const segs = chordSegments(song);
    const out = [];
    segs.forEach((seg, i) => {
      const info = song.chords[seg.sym];
      const next = segs[i + 1] ? song.chords[segs[i + 1].sym] : info;
      const root = bassRoot(info.bass ?? info.root);
      const nextRoot = bassRoot(next.bass ?? next.root);
      const approach = (k) => (k % 2 === 0 ? nextRoot - 1 : nextRoot + 1);
      const same = i > 0 && segs[i - 1].sym === seg.sym;
      // sus2・sus4 には3度が、三和音・add9・6・dim7 には7度が無い。無いときは近い音を使い、ベースの音が空にならないようにする
      const pick = (...degs) => {
        for (const d of degs) {
          const t = toneOf(info, d);
          if (t !== null) return t;
        }
        return info.root;
      };
      const third = pick("3", "b3", "9", "11");
      const fifth = pick("5", "b5");
      const seventh = pick("7", "b7", "13", "5");
      if (isStraight(song)) {
        // 跳ねないバラード: 根音を長く伸ばし、3拍以上のコードは3拍目に5度を伸ばす。半音で寄る歩きは入れない
        out.push({ t: seg.t, len: Math.min(seg.len, 2) * 0.95, midi: [root] });
        if (seg.len > 2) out.push({ t: seg.t + 2, len: (seg.len - 2) * 0.95, midi: [nearest(root + 7, fifth, 28, 50)] });
        return;
      }
      let line;
      if (seg.len >= 4) {
        const mid = same ? [nearest(root + 7, fifth, 28, 50), nearest(root + 10, seventh, 28, 50)]
          : [nearest(root + 4, third, 28, 50), nearest(root + 7, fifth, 28, 50)];
        line = [root, mid[0], mid[1], approach(i)];
      } else if (seg.len >= 2) {
        line = [root, approach(i)];
      } else {
        line = [root];
      }
      line.forEach((m, k) => out.push({ t: seg.t + k, len: 1, midi: [m] }));
    });
    return out;
  }

  // 伴奏の和音(根音を弾かない形)。中音域(E3〜G4)で、前の和音から近い位置を選ぶ。
  const VOICING = {
    m7: ["b3", "5", "b7", "9"],
    "7": ["3", "13", "b7", "9"],
    maj7: ["3", "5", "7", "9"],
    m7b5: ["b3", "b5", "b7", "R"],
    maj: ["3", "5", "R"],
    m: ["b3", "5", "R"],
    add9: ["3", "5", "9", "R"],
    "6": ["3", "5", "13", "9"],
    m9: ["b3", "b7", "9", "5"],
    sus2: ["9", "5", "R"],
    sus4: ["11", "5", "R"],
    dim7: ["b3", "b5", "13", "R"],
    "maj#11": ["3", "5", "#11", "R"],
  };
  const SEMI = { R: 0, 9: 2, b3: 3, 3: 4, 11: 5, b5: 6, "#11": 6, 5: 7, 13: 9, b7: 10, 7: 11 };

  function voicing(info, center) {
    return VOICING[info.quality].map((d) => nearest(center, (info.root + SEMI[d]) % 12, 52, 69)).sort((a, b) => a - b);
  }

  // 伴奏のリズム。4拍のコードは1拍目と2拍目の裏(チャールストン)、2拍のコードはその頭で短く弾く。
  function compHits(song) {
    const out = [];
    let center = 60;
    for (const seg of chordSegments(song)) {
      const v = voicing(song.chords[seg.sym], center);
      center = Math.round(v.reduce((a, b) => a + b, 0) / v.length);
      if (isStraight(song)) {
        // 跳ねないバラード: 和音を頭と(3拍以上のコードなら)3拍目で長く鳴らす
        out.push({ t: seg.t, len: Math.min(seg.len, 2) * 0.95, midi: v });
        if (seg.len > 2) out.push({ t: seg.t + 2, len: (seg.len - 2) * 0.95, midi: v });
      } else if (seg.len >= 4) {
        out.push({ t: seg.t, len: 0.9, midi: v });
        out.push({ t: seg.t + 1 + SWING, len: 0.6, midi: v });
      } else {
        out.push({ t: seg.t, len: 0.9, midi: v });
      }
    }
    return out;
  }

  // ハイハットの音量。跳ねない曲の8分のハイハットは accent(強い拍)と soft(裏)で変え、ジャズのハイハット(印が無い)は 0.45
  function hatLevel(hit) {
    if (hit.soft) return 0.16;
    return hit.accent === false ? 0.3 : 0.45;
  }

  // ドラムはライドを 1、2、2の裏、3、4、4の裏、ハイハットを 2 と 4 で鳴らす。
  function drumHits(song) {
    const total = barStarts(song).at(-1);
    const out = [];
    if (isStraight(song)) {
      // 跳ねないバラード: ハイハットを8分音符で刻み、2拍と4拍を強く、裏を弱くする
      // 強い拍は小節の中の2拍目と4拍目(3/4 や 2/4 の小節が入っても、次の小節の頭から数え直す)
      const starts = barStarts(song);
      song.bars.forEach((bar, bi) => {
        for (let k = 0; k < bar.beats; k++) {
          out.push({ t: starts[bi] + k, kind: "hat", accent: k % 2 === 1 });
          out.push({ t: starts[bi] + k + 0.5, kind: "hat", soft: true });
        }
      });
      return out;
    }
    for (let b = 0; b < total; b++) {
      out.push({ t: b, kind: "ride", accent: b % 2 === 1 });
      if (b % 2 === 1) {
        out.push({ t: b, kind: "hat" });
        out.push({ t: b + SWING, kind: "ride", accent: false });
      }
    }
    return out;
  }

  // 時刻の順に並んだ音から、t に鳴っている(鳴り始めた最後の)音の番号を返す。無ければ -1。
  function noteAt(notes, t) {
    let lo = 0;
    let hi = notes.length - 1;
    let ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (notes[mid].t <= t + EPS) {
        ans = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    return ans;
  }

  // 曲の頭からの拍が、何番目の小節に入るか
  function barAt(starts, t) {
    let lo = 0;
    let hi = starts.length - 2;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= t + EPS) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  // 範囲 [from, to) に入る出来事を、時刻の順に返す
  function eventsIn(events, from, to) {
    return events.filter((e) => e.t >= from - EPS && e.t < to - EPS);
  }

  function prettyChord(sym) {
    const m = /^([A-G])([b#]?)(.*)$/.exec(sym);
    if (!m) return sym;
    const acc = { b: "♭", "#": "♯", "": "" }[m[2]];
    const rest = m[3]
      .replace("m7b5", "m7(♭5)")
      .replace("(#11)", "(♯11)")
      .replace(/\/([A-G])([b#])/, (_, n, a) => `/${n}${a === "b" ? "♭" : "♯"}`); // 分数コードのベースの音
    return m[1] + acc + rest;
  }

  // 小節 bi のコード ci の次に鳴るコード名。無ければ null。
  // 同じ小節に次のコードがあればそれ、なければ次の小節の1つ目。
  // wrap = {last, to}(小節の番号)を渡すと、小節 last の次は小節 to に戻る(区間を繰り返すとき)。
  function nextChord(song, bi, ci, wrap) {
    const bar = song.bars[bi];
    if (!bar) return null;
    if (ci + 1 < bar.chords.length) return bar.chords[ci + 1];
    const nb = wrap && bi === wrap.last ? wrap.to : bi + 1;
    const next = song.bars[nb];
    return next && next.chords.length ? next.chords[0] : null;
  }

  // 小節の中の拍 inBar が、コード ci の受け持つ拍の最後の1拍に入っているか。
  // 受け持ちが1拍以下のコード(1小節に4つ以上)は、後ろ半分だけにする(全部が最後の拍になって、今のコードの音が出なくならないように)
  function inLastBeatOfChord(bar, ci, inBar) {
    if (!bar.chords.length) return false;
    const span = bar.beats / bar.chords.length;
    const end = (ci + 1) * span;
    const from = end - Math.min(1, span / 2);
    return inBar >= from - EPS && inBar < end - EPS;
  }

  // 指板に白抜きで出す次のコード。最後の拍のあいだで、次のコードがあって今と名前が違うときだけ返し、ほかは null
  // (39小節の Gm7 から 40小節の Gm7 のように同じ名前なら入れ替えない)
  function hollowChord(chord, next, late) {
    return late && next && next !== chord ? next : null;
  }

  function prettyDegree(label) {
    return label.replace("b", "♭").replace("#", "♯");
  }

  // 度数の形(GuitarKnowledge の DegreeShape、印刷用の theory_sheet.py の shape_path と同じ決まり)。
  // 1=円、2=楕円、3以上=辺の数。長・完全より低い度数は上下を逆さにする。SVG の path の d を返す。
  const NATURAL = [0, 2, 4, 5, 7, 9, 11];
  const SEMITONES = { R: 0, b9: 1, 9: 2, b3: 3, "#9": 3, 3: 4, 11: 5, b5: 6, "#11": 6, 5: 7, b13: 8, 13: 9, b7: 10, 7: 11 };

  function shapePath(label, cx, cy, r) {
    const digits = label.replace(/[^0-9]/g, "");
    const n = digits ? parseInt(digits, 10) : 1;
    const num = ((n - 1) % 7) + 1;
    const lowered = SEMITONES[label] < NATURAL[num - 1];
    const f = (x) => x.toFixed(2);
    if (num === 1) {
      return `M${f(cx - r)},${f(cy)}a${r},${r} 0 1,0 ${2 * r},0a${r},${r} 0 1,0 ${-2 * r},0Z`;
    }
    if (num === 2) {
      const rx = lowered ? r : r * 0.66;
      const ry = lowered ? r * 0.66 : r;
      return `M${f(cx - rx)},${f(cy)}a${f(rx)},${f(ry)} 0 1,0 ${f(2 * rx)},0a${f(rx)},${f(ry)} 0 1,0 ${f(-2 * rx)},0Z`;
    }
    const big = r * (num === 3 ? 1.28 : num === 4 ? 1.12 : 1.05);
    const a0 = lowered ? Math.PI / 2 : -Math.PI / 2;
    const pts = [];
    for (let i = 0; i < num; i++) {
      const a = a0 + (i * 2 * Math.PI) / num;
      pts.push([big * Math.cos(a), big * Math.sin(a)]);
    }
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    const ox = cx - (Math.min(...xs) + Math.max(...xs)) / 2;
    const oy = cy - (Math.min(...ys) + Math.max(...ys)) / 2;
    return "M" + pts.map((p) => `${f(p[0] + ox)},${f(p[1] + oy)}`).join("L") + "Z";
  }

  // 進行バーの各ブロックについて、区切りの色番号(0..paletteCount-1)と区切りの境目(isStart)を返す
  function sectionTones(sectionIndices, paletteCount) {
    const n = paletteCount > 0 ? paletteCount : 5;
    let prev = -1;
    return sectionIndices.map((raw) => {
      const sec = raw >= 0 ? raw : 0;
      const isStart = prev >= 0 && sec !== prev;
      prev = sec;
      return { sec, tone: sec % n, isStart };
    });
  }

  // 曲切り替え時の遷移先 URL。同じ曲か空なら null を返す
  function songSwitchUrl(currentHref, currentId, nextId) {
    if (!nextId || nextId === currentId) return null;
    const url = new URL(currentHref);
    url.searchParams.set("song", nextId);
    return url.toString();
  }

  const api = {
    SWING, isStraight, hatLevel, barStarts, swingBeats, swingTime, soloNotes, chordSegments, bassNotes, compHits, drumHits, voicing,
    noteAt, barAt, eventsIn, prettyChord, prettyDegree, shapePath, nextChord, inLastBeatOfChord, hollowChord,
    sectionTones, songSwitchUrl,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.PlayerCore = api;
})(typeof window !== "undefined" ? window : globalThis);
