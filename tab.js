// TAB の1行(4小節)を SVG で描く。寸法はすべてフレットの数字の大きさ d からの比で決め、画面の大きさに合わせて伸び縮みする。
// 符尾、連桁、旗、3連符の「3」、休符の形は、本人が認めた印刷用の TAB 譜(tools/score/theory_sheet.py の draw_bar_music)を移した。
// 色は SVG に直接書かず、player/style.css のクラスで当てる(今の位置や区間の印を、描き直さずにクラスの付け替えで出すため)。
(function (root) {
  "use strict";
  const Core = root.PlayerCore;

  // 行の中の縦の位置(d の倍数)。行の高さは中身によらず一定にする(印刷用の TAB 譜と同じ決まり)。
  // 上から、区間の印、小節番号とコード名、拍の目盛り、TAB、符尾の順に積む。区切りの名前は曲の地図に出す。
  const V = {
    bracket: 0.1, // 区間の印の上端
    chord: 1.06, // 小節番号とコード名の下端
    tick: 1.3, // 拍の目盛りの上端
    tickH: 0.22, // 拍の目盛りの高さ
    tab: 2.24, // 1弦の線
    gap: 0.8, // 弦の線の間
    row: 8.5, // 行の高さ
  };
  const PAD_L = 0.7;
  const PAD_R = 0.35;
  const BEAT_MIN = 1.5;
  const BEAT_FLOOR = 0.8;

  function tabBottom() {
    return V.tab + 5 * V.gap;
  }

  function labelOf(it, f) {
    return it.k === "t" ? `(${f})` : String(f);
  }

  // 数字の幅の見積もり(d の倍数)。SF Pro の数字は tabular-nums で 0.6em 前後
  function itemWidth(it) {
    if (it.k === "r") return 0.75;
    let w = 0;
    for (const [, f] of it.pos) {
      const lab = labelOf(it, f);
      w = Math.max(w, it.k === "t" ? 0.48 * lab.length + 0.2 : 0.62 * lab.length + 0.5);
    }
    return w;
  }

  // 拍ごとに要る幅。拍の中の音は時間に比例して置くので、次の音までの拍の割合で幅を割り戻す
  function beatNeeds(bar) {
    const need = new Array(bar.beats).fill(0);
    const items = bar.items;
    items.forEach((it, i) => {
      const b = Math.floor(it.s + 1e-6);
      if (b >= bar.beats) return;
      const next = i + 1 < items.length ? items[i + 1].s : bar.beats;
      const gap = Math.min(1, Math.max(0.05, Math.min(next, b + 1) - it.s));
      const w = itemWidth(it);
      need[b] = Math.max(need[b], w / gap);
    });
    return need;
  }

  // 1行の小節を、幅 width(px)に収める。d は希望の数字の大きさ、minD は下限。
  // 足りなければ、まず拍の最小の幅を詰め、それでも足りなければその行だけ数字を縮める
  function layoutRow(bars, width, d, minD) {
    const needs = bars.map(beatNeeds);
    const total = (floor) =>
      bars.reduce((sum, bar, k) => sum + PAD_L + PAD_R + needs[k].reduce((s, n) => s + Math.max(n, floor), 0), 0);
    let floor = BEAT_MIN;
    let units = total(floor);
    let rowD = d;
    if (units * d > width) {
      floor = BEAT_FLOOR;
      units = total(floor);
      if (units * d > width) rowD = Math.max(minD, width / units);
    }
    const used = units * rowD;
    const beatsCount = bars.reduce((s, b) => s + b.beats, 0);
    const extra = Math.max(0, width - used) / beatsCount;
    let x = 0;
    const out = bars.map((bar, k) => {
      const x0 = x;
      x += PAD_L * rowD;
      const beatX = [];
      const beatW = [];
      for (let b = 0; b < bar.beats; b++) {
        const w = Math.max(needs[k][b], floor) * rowD + extra;
        beatX.push(x);
        beatW.push(w);
        x += w;
      }
      x += PAD_R * rowD;
      const xs = bar.items.map((it) => {
        const b = Math.min(bar.beats - 1, Math.floor(it.s + 1e-6));
        return beatX[b] + (it.s - b) * beatW[b];
      });
      return { x0, x1: x, beatX, beatW, xs };
    });
    return { d: rowD, bars: out, width: Math.max(width, x) };
  }

  // 行を幅 width の枠に出したときの、画面の上の高さ(px)。
  // layoutRow で数字を縮めても広いままの行は、CSS(.frame svg の max-width)で幅に合わせて縮むので、その分も入れる
  function rowHeight(lay, width) {
    return V.row * lay.d * Math.min(1, width / lay.width);
  }

  // 枠に出す全部の行の、数字の大きさ d と、いちばん高い行の高さ rowH(px)を決める。
  // rows: 行ごとの小節の配列。d: 希望の大きさ。dFit: 枠を縦に収められる大きさ。minD: layoutRow の下限。
  // いちばん高い行が dFit で収まる高さを超えるときは、d を dFit まで下げて、枠の下の指板を再生の帯の上に残す。
  // ただし dFit が squeezeMin より小さい画面(横向きのスマホなど)は縮めても読めないので、d のままにしてページを送って見る
  function fitRows(rows, width, d, dFit, minD, squeezeMin) {
    const tallest = (dd) => rows.reduce((h, bars) => Math.max(h, rowHeight(layoutRow(bars, width, dd, minD), width)), 0);
    let rowH = tallest(d);
    if (rowH > V.row * dFit + 0.5 && dFit >= squeezeMin && dFit < d) {
      d = dFit;
      rowH = tallest(d);
    }
    return { d, rowH };
  }

  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

  function chordMarkup(sym) {
    // 根音と ♭ ♯ を大きく、種類(maj7、m7(♭5))を小さく。下の線はそろえる
    const pretty = Core.prettyChord(sym);
    const m = /^([A-G][♭♯]?)(.*)$/.exec(pretty);
    const head = m ? m[1] : pretty;
    const rest = m ? m[2] : "";
    return `<tspan class="chord-root">${esc(head)}</tspan><tspan class="chord-q">${esc(rest)}</tspan>`;
  }

  function beamCount(base) {
    return base === 0.5 ? 1 : base === 0.25 ? 2 : base === 0.125 ? 3 : 0;
  }

  function restPath(x, yMid, base, dots, d) {
    const k = d / 8.5;
    let out = "";
    if (base >= 2) {
      const y = base === 4 ? yMid - 3 * k : yMid - 0.5 * k;
      out = `<rect class="rest" x="${(x - 4 * k).toFixed(1)}" y="${y.toFixed(1)}" width="${(8 * k).toFixed(1)}" height="${(3.5 * k).toFixed(1)}"/>`;
    } else if (base === 1) {
      out = `<path class="rest-line" d="M${(x - 1.5 * k).toFixed(1)},${(yMid - 8 * k).toFixed(1)}l${3.5 * k},${4.5 * k}l${-3 * k},${3.5 * k}l${3.5 * k},${4.5 * k}c${-3 * k},${-1.5 * k} ${-5 * k},0 ${-2.5 * k},${3 * k}" style="stroke-width:${(1.4 * k).toFixed(2)}"/>`;
    } else {
      const flags = beamCount(base);
      out = `<line class="rest-line" x1="${(x + 2.5 * k).toFixed(1)}" y1="${(yMid - 5 * k).toFixed(1)}" x2="${(x - k).toFixed(1)}" y2="${(yMid + (3 + 3 * flags) * k).toFixed(1)}" style="stroke-width:${(1.1 * k).toFixed(2)}"/>`;
      for (let j = 0; j < flags; j++) {
        const cy = yMid + (-4 + 3.6 * j) * k;
        const cx = x + (-1.6 + 0.8 * j) * k;
        out += `<circle class="rest" cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${(1.5 * k).toFixed(1)}"/>`;
        out += `<line class="rest-line" x1="${cx.toFixed(1)}" y1="${(cy + k).toFixed(1)}" x2="${(x + (2.6 - 0.5 * j) * k).toFixed(1)}" y2="${(cy - k).toFixed(1)}" style="stroke-width:${k.toFixed(2)}"/>`;
      }
    }
    for (let j = 0; j < dots; j++) {
      out += `<circle class="rest" cx="${(x + (6 + 3 * j) * k).toFixed(1)}" cy="${(yMid - 2 * k).toFixed(1)}" r="${(1.1 * k).toFixed(1)}"/>`;
    }
    return out;
  }

  // 休符記号(と付点)の右端の x 座標(restPath の描画寸法に合わせる)
  function restSymbolRight(x, base, dots, d) {
    const k = d / 8.5;
    if (dots > 0) return x + (7.1 + 3 * (dots - 1)) * k;
    if (base >= 2) return x + 4 * k;
    return x + 2.6 * k;
  }

  // 休符の時間の長さを示す帯(記号と付点の右端から終わり手前まで弦の中央に淡い破線の帯を引く。余白が足りなければ描かない)
  function restBar(bar, L, it, x, d, dim) {
    const x1 = restSymbolRight(x, it.base, it.dots, d) + 0.16 * d;
    const x2 = xAtBeat(bar, L, it.s + it.d) - 0.14 * d;
    if (x2 - x1 < 0.2 * d) return "";
    const yMid = (V.tab + 2.5 * V.gap) * d;
    const h = 0.24 * d;
    const cls = dim ? "rest-bar pre" : "rest-bar";
    return `<rect class="${cls}" x="${x1.toFixed(1)}" y="${(yMid - h / 2).toFixed(1)}" width="${(x2 - x1).toFixed(1)}" height="${h.toFixed(1)}" rx="${(h / 2).toFixed(1)}"/>`;
  }

  function flagPath(x, y, k) {
    const f = (v) => v.toFixed(2);
    return `M${f(x - 0.45 * k)},${f(y)}C${f(x + 0.4 * k)},${f(y - 3.6 * k)} ${f(x + 6.4 * k)},${f(y - 4.6 * k)} ${f(x + 5.2 * k)},${f(y - 10.4 * k)}C${f(x + 5.4 * k)},${f(y - 6.6 * k)} ${f(x + 1.6 * k)},${f(y - 5.4 * k)} ${f(x - 0.45 * k)},${f(y - 3.4 * k)}Z`;
  }

  // 1小節のリズム(符尾、連桁、旗、付点、3連符)
  function rhythm(bar, lay, d, dimUntil) {
    const k = d / 8.5;
    const parts = [];
    const yTab = V.tab * d;
    const yBottom = tabBottom() * d;
    const stemTop = {};
    const ends = {};
    const STEM_GAP = 0.55 * d;
    const NATURAL = 2.2 * d;
    const BELOW = 1.2 * d;
    const BELOW_HALF = 0.75 * d;
    const LIMIT = yBottom + 1.5 * d;
    bar.items.forEach((it, i) => {
      if (it.k === "r" || it.base >= 4) return;
      const lowest = Math.max(...it.pos.map((p) => p[0]));
      stemTop[i] = yTab + (lowest - 1) * V.gap * d + STEM_GAP;
    });
    for (const key of Object.keys(stemTop)) {
      const i = Number(key);
      const it = bar.items[i];
      const half = it.base === 2;
      const length = NATURAL * (half ? 0.6 : 1);
      let low = yBottom + (half ? BELOW_HALF : BELOW);
      const flags = beamCount(it.base);
      if (flags > 1) low = Math.max(low, yBottom + (1 + 10.4 + 4.2 * (flags - 1)) * k);
      ends[i] = Math.min(LIMIT, Math.max(stemTop[i] + length, low));
    }
    const groups = bar.beams.filter((g) => g.length > 1 && g.every((i) => i in ends));
    for (const g of groups) {
      const y = Math.max(...g.map((i) => ends[i]));
      for (const i of g) ends[i] = y;
    }
    const grouped = new Set(groups.flat());
    const sw = Math.max(1.2, 0.075 * d);
    for (const key of Object.keys(stemTop)) {
      const i = Number(key);
      const x = lay.xs[i];
      parts.push(`<line class="${i < dimUntil ? "stem pre" : "stem"}" x1="${x.toFixed(1)}" y1="${stemTop[i].toFixed(1)}" x2="${x.toFixed(1)}" y2="${ends[i].toFixed(1)}" style="stroke-width:${sw.toFixed(2)}"/>`);
      const flagged = !grouped.has(i) && beamCount(bar.items[i].base) > 0;
      for (let j = 0; j < bar.items[i].dots; j++) {
        parts.push(`<circle class="ink" cx="${(x + (flagged ? 8 : 3.5) * k + 3 * k * j).toFixed(1)}" cy="${(yBottom + 5 * k).toFixed(1)}" r="${(1.1 * k).toFixed(1)}"/>`);
      }
    }
    const BW = 0.16 * d;
    const BG = 0.1 * d;
    for (const g of groups) {
      const gx = g.map((i) => lay.xs[i]);
      const yEnd = ends[g[0]];
      parts.push(`<rect class="beam" x="${(gx[0] - sw / 2).toFixed(1)}" y="${(yEnd - BW).toFixed(1)}" width="${(gx[gx.length - 1] - gx[0] + sw).toFixed(1)}" height="${BW.toFixed(1)}"/>`);
      const counts = g.map((i) => beamCount(bar.items[i].base));
      for (const level of [2, 3]) {
        const y = yEnd - BW - (BW + BG) * (level - 1);
        g.forEach((i, j) => {
          if (counts[j] < level) return;
          const right = j + 1 < g.length && counts[j + 1] >= level;
          const left = j > 0 && counts[j - 1] >= level;
          if (right) {
            parts.push(`<rect class="beam" x="${(gx[j] - sw / 2).toFixed(1)}" y="${y.toFixed(1)}" width="${(gx[j + 1] - gx[j] + sw).toFixed(1)}" height="${BW.toFixed(1)}"/>`);
          } else if (!left) {
            const stub = 0.55 * d;
            const sx = j === 0 ? gx[j] : gx[j] - stub;
            parts.push(`<rect class="beam" x="${sx.toFixed(1)}" y="${y.toFixed(1)}" width="${stub.toFixed(1)}" height="${BW.toFixed(1)}"/>`);
          }
        });
      }
    }
    bar.items.forEach((it, i) => {
      const flags = beamCount(it.base);
      if (it.k === "r" || grouped.has(i) || flags === 0 || !(i in ends)) return;
      const step = flags === 1 ? 4.2 * k : Math.min(4.2 * k, (ends[i] - stemTop[i] - 10.4 * k - k) / (flags - 1));
      for (let j = 0; j < flags; j++) parts.push(`<path class="${i < dimUntil ? "beam pre" : "beam"}" d="${flagPath(lay.xs[i], ends[i] - step * j, k)}"/>`);
    });
    for (const t of bar.tuplets) {
      const x1 = lay.xs[t[0]];
      const x2 = lay.xs[t[t.length - 1]];
      const low = Math.max(...t.filter((i) => i in ends).map((i) => ends[i]), yBottom + BELOW);
      parts.push(`<text class="tuplet" x="${((x1 + x2) / 2).toFixed(1)}" y="${(low + 0.62 * d).toFixed(1)}" style="font-size:${(0.5 * d).toFixed(1)}px">3</text>`);
      if (!t.every((i) => grouped.has(i))) {
        parts.push(`<path class="bracket" d="M${x1.toFixed(1)},${(low + 0.1 * d).toFixed(1)}v${(0.18 * d).toFixed(1)}H${x2.toFixed(1)}v${(-0.18 * d).toFixed(1)}"/>`);
      }
    }
    return parts.join("");
  }

  // 形の大きさ(半径)。隣の音との間に合わせて縮め、隣の形と大きく重ならないようにする
  function shapeR(xs, i, d) {
    const gaps = [];
    if (i > 0) gaps.push(xs[i] - xs[i - 1]);
    if (i + 1 < xs.length) gaps.push(xs[i + 1] - xs[i]);
    const max = 0.56 * d;
    if (!gaps.length) return max;
    return Math.min(max, Math.max(0.4 * d, Math.min(...gaps) * 0.48));
  }

  // 小節の中の拍の位置 t の x。小節の終わり(t が拍の数)は小節の右端
  function xAtBeat(bar, L, t) {
    if (t >= bar.beats - 1e-6) return L.x1;
    const b = Math.max(0, Math.floor(t + 1e-6));
    return L.beatX[b] + (t - b) * L.beatW[b];
  }

  // 1小節の、音の長さの線。音は数字の位置から、タイは拍の位置から、その項目の終わりまで引く。
  // 小節の頭から始まるタイは小節の左端から、小節の終わりまで鳴る項目は右端まで引き、小節線をまたいでも線をつなげる。
  // 続かずに終わる線は、次の数字の手前で少し空ける。区間の1つ前の小節の灰色の音(番号 dimUntil より前)には引かない。
  // 決まりの出典: docs/archive/2026-12_練習の道具の見せ方/実装計画.md §2.3
  function durationLines(bars, k, L, d, dimUntil) {
    const bar = bars[k];
    const items = bar.items;
    const out = [];
    const h = 0.18 * d;
    items.forEach((it, i) => {
      if ((it.k !== "n" && it.k !== "t") || i < dimUntil) return;
      const end = it.s + it.d;
      const x1 = it.k === "t" && it.s < 1e-6 ? L.x0 : L.xs[i];
      let x2 = xAtBeat(bar, L, end);
      const atBarEnd = end >= bar.beats - 1e-6;
      const nextBar = k + 1 < bars.length ? bars[k + 1] : null;
      const continues = atBarEnd ? !nextBar || (nextBar.items.length > 0 && nextBar.items[0].k === "t") : i + 1 < items.length && items[i + 1].k === "t";
      if (!continues) x2 -= 0.15 * d;
      if (x2 - x1 < 0.05 * d) return;
      it.pos.forEach(([s], j) => {
        const deg = it.deg && it.deg[j];
        if (!deg) return;
        const y = (V.tab + (s - 1) * V.gap) * d;
        out.push(`<rect class="dur deg-${deg.replace("#", "s")}" x="${x1.toFixed(1)}" y="${(y - h / 2).toFixed(1)}" width="${(x2 - x1).toFixed(1)}" height="${h.toFixed(1)}" rx="${(h / 2).toFixed(1)}"/>`);
      });
    });
    return out.join("");
  }

  // 行の SVG。
  // opts.sectionStarts: 区切りの頭の小節番号の集合(二重の小節線を引く)
  // opts.dim: {bar, until} 区間の1つ前の小節で、拾い出しより前の音(番号 until より前)を灰にして形を敷かない
  function renderRow(bars, firstIndex, lay, opts) {
    const d = lay.d;
    const W = lay.width;
    const H = V.row * d;
    const yTab = V.tab * d;
    const gap = V.gap * d;
    const yBottom = tabBottom() * d;
    const bg = [];
    const lines = [];
    const durs = [];
    const boxes = [];
    const marks = [];
    const digits = [];
    const extra = [];
    const hits = [];
    const f1 = (v) => v.toFixed(1);
    for (let s = 0; s < 6; s++) {
      const y = yTab + s * gap;
      lines.push(`<line class="string" x1="0" y1="${f1(y)}" x2="${f1(W)}" y2="${f1(y)}"/>`);
    }
    // 小節番号は 15px を目安にするが、行を縮めたときに上端で欠けないよう、コード名の基準線の高さに収める
    const noSize = Math.min(1.3 * d, Math.max(15, 0.46 * d));
    const tickY = V.tick * d;
    const tickH = Math.max(6, V.tickH * d);
    const rangeY = V.bracket * d;
    bars.forEach((bar, k) => {
      const bi = firstIndex + k;
      const L = lay.bars[k];
      const bw = L.x1 - L.x0;
      const sectionStart = opts.sectionStarts && opts.sectionStarts.has(bar.n);
      const dimUntil = opts.dim && opts.dim.bar === bi ? opts.dim.until : -1;
      bg.push(`<rect class="bar-bg" data-bar="${bi}" x="${f1(L.x0)}" y="0" width="${f1(bw)}" height="${f1(H)}"/>`);
      // 区間の印: 上の太い線と、区間の両端で下へ折れる線。区間に入る小節だけを CSS で見せる
      bg.push(`<rect class="range-top" data-range="${bi}" x="${f1(L.x0)}" y="${f1(rangeY)}" width="${f1(bw)}" height="4"/>`);
      bg.push(`<rect class="range-end range-l" data-range-l="${bi}" x="${f1(L.x0)}" y="${f1(rangeY)}" width="4" height="14"/>`);
      bg.push(`<rect class="range-end range-r" data-range-r="${bi}" x="${f1(L.x1 - 4)}" y="${f1(rangeY)}" width="4" height="14"/>`);
      // 拍の目盛り。今の拍と、頭の数えを黒くする
      for (let b = 0; b < bar.beats; b++) {
        const inset = Math.min(0.08 * d, L.beatW[b] * 0.12);
        bg.push(`<rect class="beat" data-beat="${bi}-${b}" x="${f1(L.beatX[b] + inset)}" y="${f1(tickY)}" width="${f1(Math.max(2, L.beatW[b] - 2 * inset))}" height="${f1(tickH)}"/>`);
      }
      // 小節線。区切りの頭は太い線と細い線の二重にする
      if (sectionStart && L.x0 > 0) {
        lines.push(`<rect class="barline-heavy" x="${f1(L.x0 - 0.06 * d)}" y="${f1(yTab)}" width="${f1(0.12 * d)}" height="${f1(5 * gap)}"/>`);
        lines.push(`<line class="barline" x1="${f1(L.x0 + 0.16 * d)}" y1="${f1(yTab)}" x2="${f1(L.x0 + 0.16 * d)}" y2="${f1(yBottom)}"/>`);
      } else {
        lines.push(`<line class="barline" x1="${f1(L.x0)}" y1="${f1(yTab)}" x2="${f1(L.x0)}" y2="${f1(yBottom)}"/>`);
      }
      // 小節番号はコード名の左に置く
      const noX = L.x0 + 0.16 * d;
      const noW = 0.6 * noSize * String(bar.n).length;
      extra.push(`<text class="bar-no" x="${f1(noX)}" y="${f1(V.chord * d)}" style="font-size:${f1(noSize)}px">${bar.n}</text>`);
      // コード名。2つあるときは3拍目の頭に置く
      bar.chords.forEach((sym, c) => {
        const beat = Math.round((bar.beats / bar.chords.length) * c);
        const x = c === 0 ? Math.max(L.beatX[0] - 0.2 * d, noX + noW + 0.3 * d) : L.beatX[beat] - 0.2 * d;
        extra.push(`<text class="chord" x="${f1(x)}" y="${f1(V.chord * d)}" style="font-size:${f1(0.8 * d)}px">${chordMarkup(sym)}</text>`);
      });
      // 音の長さの線(タイの続きも含めて、鳴っているあいだ弦の上に度数の色で引く)
      durs.push(durationLines(bars, k, L, d, dimUntil));
      // 前の行から続くタイだけは、行の頭でどの音の続きかが分かるように数字を残す
      const firstNote = bar.items.findIndex((x) => x.k === "n");
      const keepTieUntil = k === 0 ? (firstNote < 0 ? bar.items.length : firstNote) : 0;
      // 音
      bar.items.forEach((it, i) => {
        const x = L.xs[i];
        const dim = i < dimUntil;
        if (it.k === "t" && i >= keepTieUntil) return;
        if (it.k === "r") {
          const sym = restPath(x, yTab + 2.5 * gap, it.base, it.dots, d);
          const rb = restBar(bar, L, it, x, d, dim);
          if (rb) durs.push(rb);
          extra.push(dim ? `<g class="pre">${sym}</g>` : sym);
          return;
        }
        it.pos.forEach(([s, f], j) => {
          const y = yTab + (s - 1) * gap;
          const lab = labelOf(it, f);
          const size = it.k === "t" ? 0.72 * d : d;
          const w = (it.k === "t" ? 0.48 : 0.6) * lab.length * size / (it.k === "t" ? 0.72 : 1) + 0.12 * d;
          boxes.push(`<rect class="fret-box" x="${f1(x - w / 2)}" y="${f1(y - 0.42 * d)}" width="${f1(w)}" height="${f1(0.84 * d)}"/>`);
          const key = `${bi}-${i}`;
          if (it.k === "n" && !dim) {
            const deg = it.deg[j];
            marks.push(`<path class="deg deg-${deg.replace("#", "s")}" data-n="${key}" d="${Core.shapePath(deg, x, y, shapeR(L.xs, i, d))}"/>`);
          }
          const cls = (it.k === "t" ? "fret tie" : "fret") + (dim ? " pre" : "");
          digits.push(`<text class="${cls}" data-n="${key}" x="${f1(x)}" y="${f1(y + 0.36 * size)}" style="font-size:${f1(size)}px">${esc(lab)}</text>`);
        });
      });
      extra.push(rhythm(bar, L, d, dimUntil));
      // 押して区間を選ぶ所。小節の全体を押せるようにし、なぞると続けて選べる
      hits.push(`<rect class="bar-hit" data-bar="${bi}" x="${f1(L.x0)}" y="0" width="${f1(bw)}" height="${f1(H)}"/>`);
    });
    const last = lay.bars[lay.bars.length - 1];
    lines.push(`<line class="barline" x1="${f1(last.x1 - 0.5)}" y1="${f1(yTab)}" x2="${f1(last.x1 - 0.5)}" y2="${f1(yBottom)}"/>`);
    // 再生中に拍に合わせて横へ動く縦線(app.js が transform で位置を動かす)
    const playhead = `<line class="playhead" x1="0" y1="${f1(tickY)}" x2="0" y2="${f1(yBottom + 0.55 * d)}"/>`;
    return `<svg class="tab-row" viewBox="0 0 ${f1(W)} ${f1(H)}" width="${f1(W)}" height="${f1(H)}" aria-hidden="true">${bg.join("")}${lines.join("")}${durs.join("")}${boxes.join("")}${marks.join("")}${digits.join("")}${extra.join("")}${playhead}${hits.join("")}</svg>`;
  }

  root.PlayerTab = { V, layoutRow, rowHeight, fitRows, renderRow, beatNeeds, itemWidth, tabBottom, durationLines, xAtBeat };
})(window);
