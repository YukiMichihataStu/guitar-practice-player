// 指板(0〜15フレット)。小節が替わったときだけ描き直す。今の音ごとには変えない
// (TAB の今の音と合わせて、音の速さで動く印が2か所にならないようにする。設計の議論で決めた)。
// 出すもの: その小節で手が動く範囲(8フレット)、今のコードの音(薄く)、その小節で弾く音(濃く、黒の縁)。
// 今のコードの最後の拍のあいだは、薄い今のコードの音の代わりに次のコードの音を白抜きで出す
// (同じ範囲に重ねず入れ替えるので、形の数は増えない。docs/archive/2026-12_練習の道具の見せ方/実装計画.md §2.1)。
// ポジションマーク(丸)は描かない。R の度数の形(円)と読み違えるため。
(function (root) {
  "use strict";
  const Core = root.PlayerCore;
  const FRETS = 15;
  const WINDOW = 8;
  const OPEN = [64, 59, 55, 50, 45, 40];

  // 手が動く範囲の最初のフレット(印刷用の TAB 譜の fret_window と同じ決め方。8フレットに入らない小節は全部を含める)
  function windowOf(frets) {
    if (!frets.length) return null;
    const lo = Math.min(...frets);
    const hi = Math.max(...frets);
    if (hi - lo >= WINDOW) return { first: Math.max(1, lo), last: hi };
    let first = Math.max(1, lo - 1);
    if (hi > first + WINDOW - 1) first = hi - WINDOW + 1;
    return { first, last: first + WINDOW - 1 };
  }

  function degreeOf(info, midi) {
    const semi = (((midi - info.root) % 12) + 12) % 12;
    const hit = info.tones.find((t) => t[1] === ((info.root + semi) % 12));
    return hit ? hit[0] : null;
  }

  // bar: 曲のデータの小節、chord: 今のコード名、width/height: px、
  // nextChord: 渡したときは、今のコードの音の代わりに次のコードの音を白抜きで出す
  function render(song, bar, chord, width, height, nextChord) {
    const legendW = 0;
    const left = 30 + legendW;
    const right = width - 12;
    const top = 10;
    const labelH = 22;
    const stringGap = Math.max(10, (height - top - labelH) / 5);
    const cell = (right - left) / FRETS;
    const xOf = (fret) => (fret === 0 ? left - 14 : left + (fret - 0.5) * cell);
    const yOf = (s) => top + (s - 1) * stringGap;
    const parts = [];
    const played = new Map();
    const frets = [];
    if (bar) {
      for (const it of bar.items) {
        if (it.k !== "n") continue;
        it.pos.forEach(([s, f], j) => {
          played.set(`${s}-${f}`, it.deg[j]);
          if (f > 0) frets.push(f);
        });
      }
    }
    const win = windowOf(frets);
    const bottom = yOf(6);
    parts.push(`<rect class="fb-neck" x="${left}" y="${top - 6}" width="${(right - left).toFixed(1)}" height="${(bottom - top + 12).toFixed(1)}"/>`);
    if (win) {
      const x0 = left + (win.first - 1) * cell;
      const w = (win.last - win.first + 1) * cell;
      parts.push(`<rect class="fb-window" x="${x0.toFixed(1)}" y="${top - 6}" width="${w.toFixed(1)}" height="${(bottom - top + 12).toFixed(1)}"/>`);
    }
    for (let f = 1; f <= FRETS; f++) {
      const x = left + f * cell;
      parts.push(`<line class="fb-fret" x1="${x.toFixed(1)}" y1="${top - 6}" x2="${x.toFixed(1)}" y2="${(bottom + 6).toFixed(1)}"/>`);
    }
    parts.push(`<rect class="fb-nut" x="${left - 4}" y="${top - 6}" width="4" height="${(bottom - top + 12).toFixed(1)}"/>`);
    for (let s = 1; s <= 6; s++) {
      parts.push(`<line class="fb-string" x1="${left - 20}" y1="${yOf(s).toFixed(1)}" x2="${right}" y2="${yOf(s).toFixed(1)}"/>`);
    }
    for (const f of [3, 5, 7, 9, 12, 15]) {
      parts.push(`<text class="fb-no" x="${(left + (f - 0.5) * cell).toFixed(1)}" y="${(bottom + 22).toFixed(1)}">${f}</text>`);
    }
    const r = Math.min(cell * 0.36, stringGap * 0.5);
    const hollow = !!(nextChord && song.chords[nextChord]);
    const info = hollow ? song.chords[nextChord] : chord ? song.chords[chord] : null;
    if (info && win) {
      for (let s = 1; s <= 6; s++) {
        for (let f = win.first; f <= win.last; f++) {
          if (played.has(`${s}-${f}`)) continue;
          const deg = degreeOf(info, OPEN[s - 1] + f);
          if (!deg) continue;
          const cls = hollow ? "fb-next" : "fb-tone";
          parts.push(`<path class="deg deg-${deg.replace("#", "s")} ${cls}" d="${Core.shapePath(deg, xOf(f), yOf(s), r * 0.72)}"/>`);
        }
      }
    }
    for (const [key, deg] of played) {
      const [s, f] = key.split("-").map(Number);
      parts.push(`<path class="deg-solid deg-${deg.replace("#", "s")}" d="${Core.shapePath(deg, xOf(f), yOf(s), r)}"/>`);
    }
    return `<svg class="fretboard-svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" aria-hidden="true">${parts.join("")}</svg>`;
  }

  root.PlayerFretboard = { render, windowOf };
})(window);
