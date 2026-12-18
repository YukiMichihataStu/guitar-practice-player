// 練習の道具の音。Web Audio でソロ(ギター)、伴奏(和音)、ベース、ドラム、メトロノームを鳴らし、
// テンポの変更、区間の繰り返し、頭の数え(カウント)を扱う。拍の計算は core.js に任せる。
(function (root) {
  "use strict";
  const Core = root.PlayerCore;

  const LOOKAHEAD = 0.15; // 何秒先まで音を予約するか
  const TICK_MS = 25;
  const STRUM = 0.012; // 和音を低い弦から鳴らすずれ(秒)

  // ---- ギター: 弦をはじく物理の簡単な模型(Karplus-Strong)で、音の高さごとに一度だけ波形を作って使い回す ----
  // はじく形は雑音ではなく、弦をつまんで離した山の形(三角)にする。雑音だと高音が強く、三味線のような硬い音になる。
  // 最後に差を取って弦の速さに直す(ギターのピックアップは弦の速さを拾う。変位のままだと笛のような音になる)。
  function renderString(sr, midi) {
    const f = 440 * Math.pow(2, (midi - 69) / 12);
    const t60 = 3.2 - 1.6 * Math.min(1, Math.max(0, (midi - 45) / 36));
    const seconds = Math.min(2.6, t60);
    const len = Math.floor(sr * seconds);
    const period = sr / f;
    // 2点平均で 0.5 サンプル遅れるので、残りを整数の遅れと、全域通過フィルタの端数の遅れで作る(高い音の音程を合わせる)
    const m = Math.max(2, Math.floor(period - 0.5 - 0.1));
    const d = period - 0.5 - m;
    const c = (1 - d) / (1 + d);
    const loss = Math.pow(0.001, 1 / (t60 * f));
    const line = new Float32Array(m);
    const apex = 0.3;
    let mean = 0;
    for (let i = 0; i < m; i++) {
      const x = i / m;
      line[i] = x < apex ? x / apex : (1 - x) / (1 - apex);
      mean += line[i];
    }
    mean /= m;
    let lp = 0;
    for (let i = 0; i < m; i++) {
      lp += 0.6 * (line[i] - mean + (Math.random() * 2 - 1) * 0.06 - lp);
      line[i] = lp;
    }
    const y = new Float32Array(len);
    let idx = 0;
    let prev = 0;
    let apX = 0;
    let apY = 0;
    for (let n = 0; n < len; n++) {
      const out = line[idx];
      const avg = 0.5 * (out + prev);
      prev = out;
      const ap = c * avg + apX - c * apY;
      apX = avg;
      apY = ap;
      line[idx] = ap * loss;
      idx = idx + 1 === m ? 0 : idx + 1;
      y[n] = out;
    }
    let peak = 0;
    for (let n = len - 1; n > 0; n--) {
      y[n] -= y[n - 1];
      peak = Math.max(peak, Math.abs(y[n]));
    }
    y[0] = 0;
    if (peak > 0) for (let n = 0; n < len; n++) y[n] /= peak;
    return y;
  }

  function softClipCurve(amount) {
    const n = 1024;
    const curve = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const x = (i / (n - 1)) * 2 - 1;
      curve[i] = Math.tanh(amount * x) / Math.tanh(amount);
    }
    return curve;
  }

  function create(song) {
    const solo = Core.soloNotes(song);
    const comp = Core.compHits(song);
    const bass = Core.bassNotes(song);
    const drums = Core.drumHits(song);
    const starts = Core.barStarts(song);
    const songEnd = starts[starts.length - 1];

    let ctx = null;
    let buses = null;
    let noise = null;
    const strings = new Map();
    const listeners = new Set();

    const st = {
      playing: false,
      bpm: song.bpmDefault,
      parts: { solo: true, comp: true, bass: true, drums: true, click: false },
      // パートごとの音量の倍率(1 が元の大きさ)。切ったパートは倍率にかかわらず鳴らさない
      levels: { solo: 1, comp: 1, bass: 1, drums: 1, click: 1 },
      loop: null, // {from, to} 拍
      anchorTime: 0,
      anchorBeat: 0,
      schedBeat: 0,
      countEnd: 0, // この拍までは数えだけを鳴らす
      lapEnd: 0,
      laps: 0,
      timer: null,
      // 前の起点の並び(古い順)。予約は少し先を進むので、起点を替えた直後の画面の位置は前の起点で数える。
      // 継ぎ目の直後にテンポを変えると、まだ聞こえていない起点が2つ以上たまるので、1つだけでは足りない
      prevs: [],
    };
    const hooks = { onLap: null };

    function keepPrev(until) {
      // 数えの終わりも覚える。継ぎ目で数えを消しても、継ぎ目の前の時刻は数えとして表示するため
      const now = ctx ? ctx.currentTime : 0;
      st.prevs = st.prevs.filter((p) => p.until > now - 1);
      st.prevs.push({ time: st.anchorTime, beat: st.anchorBeat, bpm: st.bpm, countEnd: st.countEnd, until });
    }

    function emit() {
      for (const fn of listeners) fn();
    }

    function setupGraph() {
      const master = ctx.createDynamicsCompressor();
      master.threshold.value = -14;
      master.ratio.value = 4;
      master.connect(ctx.destination);
      const bus = (name, level) => {
        const g = ctx.createGain();
        g.gain.value = st.parts[name] ? level * st.levels[name] : 0;
        g.connect(master);
        return { node: g, level };
      };
      buses = {
        solo: bus("solo", 0.55),
        comp: bus("comp", 0.16),
        bass: bus("bass", 0.5),
        drums: bus("drums", 0.22),
        click: bus("click", 0.35),
      };
      // ギターの音色: 鼻にかかる帯域を少し下げ、高音を丸め、軽く歪ませる
      const honk = ctx.createBiquadFilter();
      honk.type = "peaking";
      honk.frequency.value = 2600;
      honk.gain.value = -4;
      honk.Q.value = 0.8;
      const tone = ctx.createBiquadFilter();
      tone.type = "lowpass";
      tone.frequency.value = 2600;
      tone.Q.value = 0.7;
      const warm = ctx.createWaveShaper();
      warm.curve = softClipCurve(1.1);
      honk.connect(tone).connect(warm).connect(buses.solo.node);
      buses.guitarIn = honk;
      if (!noise) {
        const n = ctx.sampleRate;
        noise = ctx.createBuffer(1, n, n);
        const data = noise.getChannelData(0);
        for (let i = 0; i < n; i++) data[i] = Math.random() * 2 - 1;
      }
    }

    function stringBuffer(midi) {
      let buf = strings.get(midi);
      if (!buf) {
        const y = renderString(ctx.sampleRate, midi);
        buf = ctx.createBuffer(1, y.length, ctx.sampleRate);
        buf.copyToChannel(y, 0);
        strings.set(midi, buf);
      }
      return buf;
    }

    // 最初の操作(押す)の中で呼ぶ。ブラウザは利用者の操作の前に音を出させない。
    async function ensure() {
      if (!ctx) {
        const AC = root.AudioContext || root.webkitAudioContext;
        if (!AC) throw new Error("no-audio");
        // iPhone と iPad で、消音のスイッチが入っていても鳴らす
        if (root.navigator && root.navigator.audioSession) root.navigator.audioSession.type = "playback";
        ctx = new AC({ latencyHint: "interactive" });
        setupGraph();
        for (const nt of solo) for (const m of nt.midi) stringBuffer(m);
      }
      if (ctx.state !== "running") await ctx.resume();
      if (ctx.state !== "running") throw new Error("suspended");
    }

    const spb = () => 60 / st.bpm;
    const timeAt = (beat) => st.anchorTime + (beat - st.anchorBeat) * spb();
    const beatAt = (time) => st.anchorBeat + (time - st.anchorTime) / spb();

    function playGuitar(nt, when) {
      const dur = nt.len * spb();
      // 和音は低い弦から順に鳴らす(弦の番号が大きいほど低い)
      const order = nt.midi.map((m, i) => ({ m, s: nt.pos[i][0] })).sort((a, b) => b.s - a.s);
      order.forEach((o, k) => {
        const t = when + (order.length > 1 ? k * STRUM : 0);
        const src = ctx.createBufferSource();
        src.buffer = stringBuffer(o.m);
        const lp = ctx.createBiquadFilter();
        lp.type = "lowpass";
        lp.frequency.value = 2300;
        lp.Q.value = 0.7;
        const g = ctx.createGain();
        const peak = order.length > 1 ? 0.9 / Math.sqrt(order.length) : 1.3;
        // 弾き始めを 6ms かけて立ち上げ、カチッという音を消す
        g.gain.setValueAtTime(0, t);
        g.gain.linearRampToValueAtTime(peak, t + 0.006);
        const end = Math.max(t + 0.04, when + dur);
        g.gain.setTargetAtTime(0, end, 0.03);
        src.connect(lp).connect(g).connect(buses.guitarIn);
        src.start(t);
        src.stop(end + 0.3);
      });
    }

    // 伴奏: 柔らかいエレクトリックピアノ風(正弦波の周波数変調。たたいた瞬間だけ明るい)
    function playComp(hit, when) {
      const dur = hit.len * spb();
      for (const m of hit.midi) {
        const f = 440 * Math.pow(2, (m - 69) / 12);
        const car = ctx.createOscillator();
        const mod = ctx.createOscillator();
        const modGain = ctx.createGain();
        const g = ctx.createGain();
        car.frequency.value = f;
        mod.frequency.value = f;
        modGain.gain.setValueAtTime(f * 1.2, when);
        modGain.gain.setTargetAtTime(f * 0.15, when, 0.08);
        mod.connect(modGain).connect(car.frequency);
        g.gain.setValueAtTime(0, when);
        g.gain.linearRampToValueAtTime(0.5, when + 0.008);
        g.gain.setTargetAtTime(0.25, when + 0.01, 0.4);
        g.gain.setTargetAtTime(0, when + dur, 0.06);
        car.connect(g).connect(buses.comp.node);
        car.start(when);
        mod.start(when);
        car.stop(when + dur + 0.5);
        mod.stop(when + dur + 0.5);
      }
    }

    // ベース: 低い正弦波と三角波を丸めた、指で弾くウッドベース風の音
    function playBass(nt, when) {
      const dur = nt.len * spb();
      const f = 440 * Math.pow(2, (nt.midi[0] - 69) / 12);
      const a = ctx.createOscillator();
      const b = ctx.createOscillator();
      a.type = "sine";
      b.type = "triangle";
      a.frequency.value = f;
      b.frequency.value = f * 2;
      const bg = ctx.createGain();
      bg.gain.value = 0.25;
      const lp = ctx.createBiquadFilter();
      lp.type = "lowpass";
      lp.frequency.value = 900;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0, when);
      g.gain.linearRampToValueAtTime(1, when + 0.006);
      g.gain.setTargetAtTime(0.55, when + 0.01, 0.12);
      g.gain.setTargetAtTime(0, when + dur * 0.92, 0.04);
      a.connect(lp);
      b.connect(bg).connect(lp);
      lp.connect(g).connect(buses.bass.node);
      a.start(when);
      b.start(when);
      a.stop(when + dur + 0.3);
      b.stop(when + dur + 0.3);
    }

    function playDrum(hit, when) {
      const src = ctx.createBufferSource();
      src.buffer = noise;
      src.loopStart = Math.random() * 0.5;
      const hp = ctx.createBiquadFilter();
      hp.type = "highpass";
      const g = ctx.createGain();
      if (hit.kind === "ride") {
        hp.frequency.value = 6000;
        const level = hit.accent ? 0.5 : 0.32;
        g.gain.setValueAtTime(level, when);
        g.gain.setTargetAtTime(0, when + 0.005, 0.12);
      } else {
        hp.frequency.value = 8000;
        g.gain.setValueAtTime(Core.hatLevel(hit), when);
        g.gain.setTargetAtTime(0, when + 0.005, 0.025);
      }
      src.connect(hp).connect(g).connect(buses.drums.node);
      src.start(when, Math.random() * 0.5);
      src.stop(when + 0.6);
    }

    function playClick(beat, when, forced) {
      const down = Math.abs(beat - starts[Core.barAt(starts, Math.max(0, beat))]) < 1e-6 || forced === "down";
      const o = ctx.createOscillator();
      o.frequency.value = down ? 1760 : 1320;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0, when);
      g.gain.linearRampToValueAtTime(down ? 1 : 0.6, when + 0.002);
      g.gain.setTargetAtTime(0, when + 0.01, 0.015);
      // 数えの音はメトロノームの切り替えにかかわらず鳴らすので、数え用のバスへつなぐ
      o.connect(g).connect(forced ? buses.countIn : buses.click.node);
      o.start(when);
      o.stop(when + 0.12);
    }

    function scheduleRange(from, to) {
      if (to <= from) return;
      // 数えの区間: 数えの音だけ
      if (from < st.countEnd) {
        const until = Math.min(to, st.countEnd);
        for (let b = Math.ceil(from - 1e-6); b < until - 1e-6; b++) {
          playClick(b, timeAt(b), (st.countEnd - b) % 4 === 0 ? "down" : "up");
        }
        from = until;
        if (to <= from) return;
      }
      for (const nt of Core.eventsIn(solo, from, to)) playGuitar(nt, timeAt(nt.t));
      for (const h of Core.eventsIn(comp, from, to)) playComp(h, timeAt(h.t));
      for (const nt of Core.eventsIn(bass, from, to)) playBass(nt, timeAt(nt.t));
      for (const h of Core.eventsIn(drums, from, to)) playDrum(h, timeAt(h.t));
      for (let b = Math.ceil(from - 1e-6); b < to - 1e-6; b++) playClick(b, timeAt(b));
    }

    function tick() {
      if (!st.playing) return;
      let guard = 0;
      while (guard++ < 8) {
        // 区間の頭へ戻ると起点が替わるので、どこまで予約するかを毎回数え直す
        // (前の起点のまま数えると、1回の呼び出しで何周も先まで予約してしまう)
        const horizon = beatAt(ctx.currentTime + LOOKAHEAD);
        if (st.schedBeat >= horizon - 1e-9) break;
        const upto = Math.min(horizon, st.lapEnd);
        scheduleRange(st.schedBeat, upto);
        st.schedBeat = upto;
        if (st.schedBeat >= st.lapEnd - 1e-9) {
          if (st.loop) {
            // 区間の終わりの時刻を新しい起点にして、区間の頭へ戻る
            keepPrev(timeAt(st.lapEnd));
            st.anchorTime = timeAt(st.lapEnd);
            st.anchorBeat = st.loop.from;
            st.schedBeat = st.loop.from;
            st.lapEnd = st.loop.to;
            // 頭の数えは鳴らし始めだけ。区間を前へ移したあとに数えの区間へ戻らないよう消す
            st.countEnd = -Infinity;
            st.laps += 1;
            // 継ぎ目でテンポを変えたいとき(自動で上げる)は、ここで setTempo を呼ぶと継ぎ目の拍から新しいテンポになる
            if (hooks.onLap) hooks.onLap(st.laps);
          } else {
            const endAt = timeAt(st.lapEnd);
            st.stopAt = endAt;
            break;
          }
        }
      }
      if (st.stopAt != null && ctx.currentTime >= st.stopAt) {
        stop(true);
      }
    }

    function silenceNow() {
      // 予約済みの音を止めるため、各バスを付け替える(予約した音源を1つずつ覚えずに済む)
      const old = buses;
      const now = ctx.currentTime;
      for (const k of ["solo", "comp", "bass", "drums", "click"]) {
        old[k].node.gain.cancelScheduledValues(now);
        old[k].node.gain.setTargetAtTime(0, now, 0.01);
      }
      if (old.countIn) {
        old.countIn.gain.cancelScheduledValues(now);
        old.countIn.gain.setTargetAtTime(0, now, 0.01);
      }
      // 新しいバスを作る(ギターの波形と雑音は作り直さない)
      setupGraph();
    }

    async function play(opts) {
      await ensure();
      if (st.playing) stop(false);
      const loop = opts.loop || null;
      const from = opts.from != null ? opts.from : loop ? loop.from : 0;
      const count = opts.countIn ? 4 : 0;
      st.loop = loop;
      st.laps = 0;
      st.stopAt = null;
      st.prevs = [];
      st.ended = false;
      st.lapEnd = loop ? loop.to : songEnd;
      st.countEnd = from;
      st.countBeats = count;
      st.anchorBeat = from - count;
      st.anchorTime = ctx.currentTime + 0.08;
      st.schedBeat = st.anchorBeat;
      const cg = ctx.createGain();
      cg.gain.value = 0.35;
      cg.connect(ctx.destination);
      buses.countIn = cg;
      st.playing = true;
      st.timer = setInterval(tick, TICK_MS);
      tick();
      emit();
    }

    function stop(ended) {
      if (!st.playing) return;
      st.playing = false;
      clearInterval(st.timer);
      st.timer = null;
      st.stopAt = null;
      if (ctx) silenceNow();
      st.ended = !!ended;
      emit();
    }

    // 再生中にテンポを変えるときは、予約済みの所までは前のテンポのまま、その先を新しいテンポで数える
    function setTempo(bpm) {
      // 区間の継ぎ目で起点を替えた直後(自動で上げる)は、起点の時刻がテンポによらないので替え直さない。
      // 替え直すと、継ぎ目より前の画面の位置を数える前の起点を上書きしてしまう
      if (st.playing && ctx && Math.abs(st.schedBeat - st.anchorBeat) > 1e-9) {
        const t = timeAt(st.schedBeat);
        keepPrev(t);
        st.anchorBeat = st.schedBeat;
        st.anchorTime = t;
      }
      st.bpm = bpm;
      emit();
    }

    function applyBus(name) {
      if (!buses || !buses[name]) return;
      const g = buses[name].node.gain;
      g.cancelScheduledValues(ctx.currentTime);
      g.setTargetAtTime(st.parts[name] ? buses[name].level * st.levels[name] : 0, ctx.currentTime, 0.015);
    }

    function setPart(name, on) {
      st.parts[name] = on;
      applyBus(name);
      emit();
    }

    // 音量の倍率。0〜1.5 に収める
    function setLevel(name, level) {
      if (!(name in st.levels) || !Number.isFinite(level)) return;
      st.levels[name] = Math.max(0, Math.min(1.5, level));
      applyBus(name);
    }

    // 再生中に区間を変えたとき: 今の位置が新しい区間の外なら、今の周回の終わりで区間の頭へ戻る
    function setLoop(loop) {
      st.loop = loop;
      if (st.playing) {
        if (loop) {
          // 曲の終わりで止める時刻を決めたあとでも、区間を選んだら止めずに区間の頭へ戻る
          st.stopAt = null;
          const now = st.schedBeat;
          if (now < st.countEnd) {
            // 頭の数えのあいだは、数えが終わったところで新しい区間の頭へ移る(古い区間の小節を鳴らさない)
            st.lapEnd = st.countEnd;
          } else {
            // 区間の外にいるときは、今の小節の終わりで区間の頭へ戻る。
            // barAt は最後の小節より先を返さず、starts の末尾は曲の終わりなので、添字は範囲に収まる
            st.lapEnd = now < loop.to && now >= loop.from ? loop.to : starts[Core.barAt(starts, now) + 1];
          }
        } else {
          st.lapEnd = songEnd;
        }
      }
      emit();
    }

    // 画面に出す今の位置。音の出口の遅れを引いて、聞こえている音に合わせる
    function position() {
      if (!st.playing || !ctx) return { playing: false, ended: !!st.ended };
      const lat = ctx.outputLatency || ctx.baseLatency || 0;
      const t = ctx.currentTime - lat;
      // 数え終わっていない前の起点のうち、いちばん古いものが今の時刻を受け持つ
      const p = st.prevs.find((x) => t < x.until);
      const before = !!p;
      const beat = before ? p.beat + (t - p.time) * p.bpm / 60 : beatAt(t);
      const countEnd = before ? p.countEnd : st.countEnd;
      if (beat < countEnd) {
        // 1拍目が鳴る前(準備の 0.08 秒)も、数えの1つ目として返す
        return { playing: true, counting: Math.min(st.countBeats, Math.ceil(countEnd - beat)), beat: countEnd };
      }
      const i = Core.noteAt(solo, beat);
      const cur = i >= 0 && solo[i].t + solo[i].len > beat - 0.02 ? solo[i] : null;
      return { playing: true, beat, note: cur, laps: st.laps };
    }

    return {
      ensure, play, stop, setTempo, setPart, setLevel, setLoop, position, hooks,
      get state() {
        return st;
      },
      get context() {
        return ctx;
      },
      onChange(fn) {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
      songEnd, starts, solo,
    };
  }

  const api = { create };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.PlayerAudio = api;
})(typeof window !== "undefined" ? window : globalThis);
