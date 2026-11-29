/* =====================================================================
   Voltrix: Neon Racing League  —  frontend logic
   - MetaMask + Sepolia wallet connection (game unlocks after connect)
   - Pay SepoliaETH: buy TBC + race entry fee
   - 5-lane racing game: auto-shield blaster, robot mode (auto + TRANSFORM button), synth sounds
   ===================================================================== */

// ---------- config (from config.js, written by scripts/deploy.js) ----------
const CFG = Object.assign({
  TOKEN_ADDRESS: "0x0000000000000000000000000000000000000000",
  GAME_ADDRESS: "0x0000000000000000000000000000000000000000",
  CHAIN_ID: "0xaa36a7", NETWORK_NAME: "SEPOLIA",
  RPC_URL: "https://ethereum-sepolia-rpc.publicnode.com",
  EXPLORER: "https://sepolia.etherscan.io"
}, window.TURBO_CONFIG || {});

const TOKEN_ABI = [
  "function balanceOf(address) view returns (uint256)",
  "function transfer(address,uint256) returns (bool)"
];
const GAME_ABI = [
  "function buyTokens() payable",
  "function startMission(uint256 id) payable",
  "function finishMission(bool completed, uint256 score)",
  "function entryFee() view returns (uint256)",
  "function RATE() view returns (uint256)",
  "function getRacer(address) view returns (uint256 active,uint256 wins,uint256 losses,uint256 bestScore,uint256 level)",
  "function getLevelTarget(address player, uint256 id) view returns (uint256 distance, uint256 timeLimit)",
  "function getMissions() view returns (tuple(string name,uint256 minPower,uint256 reward,uint256 penalty,uint256 minTime,uint256 distance,uint256 timeLimit)[])"
];

// Traffic per mission. Target distance, time limit, rewards and power gates come from the contract.
const TRACKS = [
  { gap: 1.1, tip: "Warm-up lap" },
  { gap: 0.75, tip: "Night sprint" },
  { gap: 0.5, tip: "Pure chaos" }
];
// ---- driving model (km/h) ----
const DRAG = 14, BRAKE = 130, NITRO_TIME = 2.5, NITRO_COOL = 6, NITRO_EXTRA = 70;
// ---- levels: every completed mission = +1 level (max 10), stored on-chain ----
let level = 0;
const MAX_LEVEL = 10;
const diff = () => 1 + 0.09 * level;                                        // traffic gets denser every level
const lvlTarget = (m) => ({ d: Math.floor(Number(m.distance) * (100 + 20 * level) / 100),   // same formula as
                            t: Math.floor(Number(m.timeLimit) * (100 + 12 * level) / 100) }); // getLevelTarget()
const topSpeed = () => Math.round(195 + 165 * powerOf());   // TBC power raises top speed
const accelOf = () => 70 + 55 * powerOf();                   // km/h gained per second of gas
const LANES = [-2, -1, 0, 1, 2];   // 5 lanes
const LANE_W = 0.2;                 // lane width as a fraction of the road
const ROAD_K = 0.62;                // road widening factor (perspective)

let missions = [], bal = 0, ethBal = 0, sel = 0, entryFee = 0n, rate = 100000n;
let provider, signer, user, token, game, unlocked = false;
let racing = false, paused = false, practice = false, progress = 0, timeLeft = 35, boost = 0, speed = 0.25,
    kmh = 0, dist = 0, target = 1200, nitroT = 0, nitroCool = 0, input = { gas: false, brake: false }, scroll = 0, shake = 0, sway = 0, muted = false, raceStart = 0;

const MM = () => (window.ethereum?.providers?.find((p) => p.isMetaMask) || window.ethereum);   // always pick MetaMask
const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fmt = (v) => Number(ethers.formatUnits(v, 18));
const isZero = (a) => /^0x0{40}$/i.test(a);
const short = (h) => h.slice(0, 8) + "..." + h.slice(-6);
let demo = false;
let NET = CFG.NETWORK_NAME === "SEPOLIA" ? "Sepolia" : CFG.NETWORK_NAME;
const txLink = (h) => CFG.EXPLORER && !demo ? `<a href="${CFG.EXPLORER}/tx/${h}" target="_blank" rel="noopener">${short(h)}</a>` : short(h);
const powerOf = () => Math.min(bal / 2000, 1);   // tokens => power (0..1)

// ---------- toasts & sound ----------
function toast(msg, type = "", html = false) {
  const t = document.createElement("div");
  t.className = "toast " + type; t[html ? "innerHTML" : "textContent"] = msg;
  $("toasts").appendChild(t); setTimeout(() => t.remove(), 6000);
}
function errMsg(e) {
  if (e?.code === "ACTION_REJECTED" || e?.code === 4001 || e?.info?.error?.code === 4001) return "You rejected the request in MetaMask.";
  if (e?.code === "INSUFFICIENT_FUNDS" || /insufficient funds/i.test(e?.message || "")) return "Not enough SepoliaETH for this payment + gas.";
  return e?.reason || e?.shortMessage || e?.message || "Transaction failed";
}
let actx, master, musicBus, noiseBuf, engine = null, music = null, musicOn = true;
function ac() {
  if (!actx) {
    actx = new (window.AudioContext || window.webkitAudioContext)();
    master = actx.createGain(); master.gain.value = 1; master.connect(actx.destination);
    musicBus = actx.createGain(); musicBus.gain.value = 0.32; musicBus.connect(master);
    noiseBuf = actx.createBuffer(1, actx.sampleRate, actx.sampleRate);
    const d = noiseBuf.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  if (actx.state === "suspended") actx.resume();
  return actx;
}
// tone with optional pitch slide (f -> f2) and start delay
function beep(f, d = 0.12, type = "square", v = 0.07, f2 = null, delay = 0, bus = null) {
  if (muted) return;
  try {
    const c = ac(), t = c.currentTime + delay, o = c.createOscillator(), gn = c.createGain();
    o.type = type; o.frequency.setValueAtTime(f, t);
    if (f2) o.frequency.exponentialRampToValueAtTime(Math.max(1, f2), t + d);
    gn.gain.setValueAtTime(v, t); gn.gain.exponentialRampToValueAtTime(0.0001, t + d);
    o.connect(gn).connect(bus || master); o.start(t); o.stop(t + d + 0.02);
  } catch (e) {}
}
// filtered noise burst (explosions, whooshes, tyre screech)
function noise(d = 0.3, v = 0.1, f1 = 1500, f2 = 300, type = "lowpass", delay = 0, q = 1) {
  if (muted) return;
  try {
    const c = ac(), t = c.currentTime + delay, src = c.createBufferSource(), fl = c.createBiquadFilter(), gn = c.createGain();
    src.buffer = noiseBuf; fl.type = type; fl.Q.value = q;
    fl.frequency.setValueAtTime(f1, t); fl.frequency.exponentialRampToValueAtTime(Math.max(20, f2), t + d);
    gn.gain.setValueAtTime(v, t); gn.gain.exponentialRampToValueAtTime(0.0001, t + d);
    src.connect(fl).connect(gn).connect(master); src.start(t); src.stop(t + d + 0.02);
  } catch (e) {}
}
const sfx = {
  boom()   { noise(0.55, 0.28, 2200, 90); beep(70, 0.45, "sawtooth", 0.12, 30); beep(45, 0.35, "square", 0.08, 25, 0.06); },
  laser()  { beep(1500, 0.16, "sawtooth", 0.06, 180); beep(900, 0.1, "square", 0.04, 120, 0.02); },
  warn()   { beep(1500, 0.05, "square", 0.04); },
  alarm()  { for (let i = 0; i < 3; i++) { beep(880, 0.12, "square", 0.06, null, i * 0.2); beep(660, 0.12, "square", 0.06, null, i * 0.2 + 0.1); } },
  horn()   { beep(392, 0.28, "sawtooth", 0.05); beep(494, 0.28, "sawtooth", 0.05); beep(392, 0.28, "sawtooth", 0.05, null, 0.34); beep(494, 0.28, "sawtooth", 0.05, null, 0.34); },
  lane()   { noise(0.12, 0.07, 3500, 700, "bandpass", 0, 2); },
  nitro()  { noise(0.7, 0.16, 300, 5000, "highpass"); beep(130, 0.7, "sawtooth", 0.1, 700); beep(65, 0.5, "square", 0.06, 300); },
  near()   { noise(0.3, 0.12, 500, 2600, "bandpass", 0, 3); beep(1100, 0.1, "triangle", 0.06, 1700); beep(1700, 0.12, "triangle", 0.05, null, 0.08); },
  coin()   { beep(988, 0.09, "square", 0.05); beep(1319, 0.25, "square", 0.05, null, 0.09); },
  robot()  { // servo + metal clanks + robot "voice" + power-up
    beep(160, 0.45, "sawtooth", 0.07, 760); beep(80, 0.55, "square", 0.05, 380);
    noise(0.12, 0.2, 2600, 900, "bandpass", 0.18, 6); noise(0.12, 0.2, 2200, 700, "bandpass", 0.38, 6);
    [330, 440, 554, 880].forEach((f, i) => beep(f, 0.09, "square", 0.05, null, 0.5 + i * 0.07));
    beep(200, 0.5, "sawtooth", 0.07, 1800, 0.55);
  },
  robotEnd() { beep(900, 0.4, "sawtooth", 0.06, 110); noise(0.2, 0.1, 2000, 300, "lowpass"); },
  rev()    { beep(60, 0.9, "sawtooth", 0.09, 300); noise(0.7, 0.07, 300, 1800, "bandpass", 0, 2); },
  win()    { [523, 659, 784, 1047, 1319].forEach((f, i) => beep(f, 0.22, "square", 0.06, null, i * 0.12)); beep(1047, 0.7, "triangle", 0.06, null, 0.6); },
  lose()   { [392, 330, 262, 196].forEach((f, i) => beep(f, 0.35, "sawtooth", 0.07, f * 0.9, i * 0.24)); },
  pause()  { beep(600, 0.06, "triangle", 0.05); beep(450, 0.08, "triangle", 0.05, null, 0.07); }
};
const boom = () => sfx.boom();

// engine: two oscillators + low-pass, pitch follows speed with gear shifts every 75 km/h
function startEngine() {
  if (muted || engine) return;
  const c = ac(), o1 = c.createOscillator(), o2 = c.createOscillator(), fl = c.createBiquadFilter(), gn = c.createGain();
  o1.type = "sawtooth"; o2.type = "square"; fl.type = "lowpass"; fl.frequency.value = 500; gn.gain.value = 0.0001;
  o1.connect(fl); o2.connect(fl); fl.connect(gn).connect(master); o1.start(); o2.start();
  engine = { o1, o2, fl, gn };
}
function updateEngine() {
  if (!engine) return;
  const t = actx.currentTime, gear = Math.floor(kmh / 75), rpm = (kmh - gear * 75) / 75, f = 52 + rpm * 90 + gear * 16;
  engine.o1.frequency.setTargetAtTime(f, t, 0.04); engine.o2.frequency.setTargetAtTime(f / 2, t, 0.04);
  engine.fl.frequency.setTargetAtTime(380 + kmh * 5 + (input.gas ? 500 : 0), t, 0.08);
  engine.gn.gain.setTargetAtTime(input.gas || nitroT > 0 ? 0.05 : 0.025, t, 0.1);
}
function stopEngine() { try { engine && (engine.o1.stop(), engine.o2.stop()); } catch (e) {} engine = null; }

// synthwave music loop (Am - F - C - G): kick, snare, hats, saw bass, square arpeggio
function startMusic() {
  if (muted || !musicOn || music) return;
  const c = ac(), s16 = 60 / 112 / 4;
  const bass = [55, 43.65, 65.41, 49], arp = [[220, 261.63, 329.63], [174.61, 220, 261.63], [261.63, 329.63, 392], [196, 246.94, 293.66]];
  let step = 0, next = c.currentTime + 0.1;
  const play = (f, d, type, v, t, f2) => {
    const o = c.createOscillator(), gn = c.createGain(); o.type = type; o.frequency.setValueAtTime(f, t);
    if (f2) o.frequency.exponentialRampToValueAtTime(f2, t + d);
    gn.gain.setValueAtTime(v, t); gn.gain.exponentialRampToValueAtTime(0.0001, t + d); o.connect(gn).connect(musicBus); o.start(t); o.stop(t + d + 0.02);
  };
  const hit = (d, v, f, type, t) => {
    const src = c.createBufferSource(), fl = c.createBiquadFilter(), gn = c.createGain(); src.buffer = noiseBuf; fl.type = type; fl.frequency.value = f;
    gn.gain.setValueAtTime(v, t); gn.gain.exponentialRampToValueAtTime(0.0001, t + d); src.connect(fl).connect(gn).connect(musicBus); src.start(t); src.stop(t + d + 0.02);
  };
  const sched = (st, t) => {
    const bar = Math.floor(st / 16) % 4, k = st % 16;
    if (k % 4 === 0) play(150, 0.18, "sine", 0.9, t, 42);                    // kick
    if (k === 4 || k === 12) hit(0.14, 0.5, 1800, "bandpass", t);            // snare
    if (k % 2 === 0) hit(0.04, 0.15, 7000, "highpass", t);                   // hat
    if (k % 2 === 0) play(bass[bar] * (k % 8 === 6 ? 2 : 1), 0.2, "sawtooth", 0.35, t);   // bass
    const ch = arp[bar]; play(ch[[0, 1, 2, 1][k % 4]] * 2, 0.11, "square", 0.1, t);       // arpeggio
  };
  const timer = setInterval(() => { while (next < c.currentTime + 0.25) { sched(step++, next); next += s16; } }, 60);
  music = { timer };
}
function stopMusic() { if (music) { clearInterval(music.timer); music = null; } }
function toggleMute() { muted = !muted; $("muteBtn").textContent = muted ? "🔇" : "🔊"; if (muted) { stopEngine(); stopMusic(); } else if (racing && !paused) { startEngine(); startMusic(); } }
function toggleMusic() { musicOn = !musicOn; $("musicBtn").style.opacity = musicOn ? 1 : 0.4; if (!musicOn) stopMusic(); else if (racing && !paused) startMusic(); }
$("muteBtn").onclick = toggleMute;
$("musicBtn").onclick = toggleMusic;

// =====================================================================
//  CANVAS SCENE
// =====================================================================
const cv = $("scene"), g = cv.getContext("2d");
let W, H, HY;
function resize() {
  const r = cv.getBoundingClientRect(), d = window.devicePixelRatio || 1;
  cv.width = r.width * d; cv.height = r.height * d; g.setTransform(d, 0, 0, d, 0, 0);
  W = r.width; H = r.height; HY = H * 0.42;
}
window.addEventListener("resize", resize); resize();

const city = Array.from({ length: 34 }, (_, i) => ({ x: i / 34, w: 0.02 + Math.random() * 0.03, h: 0.05 + Math.random() * 0.17, hue: Math.random() < 0.5 }));
let parts = [];
const spawn = (x, y, vx, vy, c, s = 3, life = 1) => parts.push({ x, y, vx, vy, c, s, life });

function roadX(y, off = 0) { // [left, right] road edges at screen y
  const t = (y - HY) / (H - HY), half = W * (0.03 + ROAD_K * t);
  return [W / 2 + off * t - half, W / 2 + off * t + half];
}
function quad(y0, y1, off, k0 = 0, k1 = 1) {
  const a = roadX(y0, off), b = roadX(y1, off), wa = a[1] - a[0], wb = b[1] - b[0];
  g.beginPath();
  g.moveTo(a[0] + wa * k0, y0); g.lineTo(a[0] + wa * k1, y0);
  g.lineTo(b[0] + wb * k1, y1); g.lineTo(b[0] + wb * k0, y1); g.fill();
}
const carScale = () => Math.min(1.1, W / 820) * 0.5;

function drawCar(x, y, s, t) {
  g.save(); g.translate(x, y); g.scale(s, s);
  g.fillStyle = "#0008"; g.beginPath(); g.ellipse(0, 40, 120, 14, 0, 0, 7); g.fill();
  g.shadowColor = "#22d3ee"; g.shadowBlur = 40; g.fillStyle = "#22d3ee33"; g.beginPath(); g.ellipse(0, 36, 110, 12, 0, 0, 7); g.fill(); g.shadowBlur = 0;
  g.fillStyle = "#050510"; [-92, 62].forEach((wx) => g.fillRect(wx, 0, 30, 42));
  const grd = g.createLinearGradient(0, -50, 0, 40); grd.addColorStop(0, "#4a1a8a"); grd.addColorStop(1, "#12062e");
  g.fillStyle = grd; g.strokeStyle = "#f72585"; g.lineWidth = 3; g.shadowColor = "#f72585"; g.shadowBlur = 14;
  g.beginPath(); g.moveTo(-100, 30); g.quadraticCurveTo(-108, -8, -78, -14); g.lineTo(-52, -44); g.lineTo(52, -44); g.lineTo(78, -14); g.quadraticCurveTo(108, -8, 100, 30); g.closePath(); g.fill(); g.stroke(); g.shadowBlur = 0;
  g.fillStyle = "#0a1a3a"; g.beginPath(); g.moveTo(-44, -38); g.lineTo(44, -38); g.lineTo(62, -16); g.lineTo(-62, -16); g.fill();
  g.fillStyle = "#f72585"; g.shadowColor = "#ff0040"; g.shadowBlur = 20; g.fillRect(-86, -2, 52, 8); g.fillRect(34, -2, 52, 8); g.shadowBlur = 0;
  g.fillStyle = "#1c0b45"; g.fillRect(-98, -52, 196, 8); g.fillRect(-84, -48, 8, 20); g.fillRect(76, -48, 8, 20);
  // roof blaster turret
  const heat = Math.min(1, tr.turretHeat);
  g.fillStyle = "#2b1a6b"; g.strokeStyle = "#22d3ee"; g.lineWidth = 2; g.fillRect(-18, -66, 36, 14); g.strokeRect(-18, -66, 36, 14);
  g.fillStyle = heat > 0.05 ? `rgb(255,${160 + 80 * (1 - heat)},60)` : "#22d3ee"; g.shadowColor = g.fillStyle; g.shadowBlur = 8 + 20 * heat;
  g.fillRect(-5, -84, 10, 20); g.shadowBlur = 0;
  g.fillStyle = "#111"; g.fillRect(-14, 18, 28, 8);
  if (boost > 0.1) [-62, 62].forEach((fx) => {
    const L = 50 + boost * 90 + Math.sin(t * 60) * 12;
    const fg = g.createLinearGradient(0, 24, 0, 24 + L); fg.addColorStop(0, "#fff"); fg.addColorStop(.3, "#4cc9f0"); fg.addColorStop(1, "#7209b700");
    g.fillStyle = fg; g.beginPath(); g.moveTo(fx - 14, 24); g.lineTo(fx + 14, 24); g.lineTo(fx, 24 + L); g.fill();
  });
  g.restore();
}

function drawScene(t, dt) {
  const sx = shake ? (Math.random() - .5) * shake : 0, sy = shake ? (Math.random() - .5) * shake : 0;
  g.save(); g.translate(sx, sy);
  const sky = g.createLinearGradient(0, 0, 0, HY); sky.addColorStop(0, "#05011a"); sky.addColorStop(.6, "#3a0ca3"); sky.addColorStop(1, "#f72585");
  g.fillStyle = sky; g.fillRect(-10, -10, W + 20, HY + 10);
  // sun
  const sr = H * 0.2, sxp = W / 2, syp = HY - sr * 0.35;
  const sg = g.createLinearGradient(0, syp - sr, 0, syp + sr); sg.addColorStop(0, "#ffe66d"); sg.addColorStop(1, "#ff2e63");
  g.fillStyle = sg; g.beginPath(); g.arc(sxp, syp, sr, 0, 7); g.fill();
  g.fillStyle = "#3a0ca3"; for (let i = 0; i < 6; i++) g.fillRect(sxp - sr, syp + sr * 0.05 + i * sr * 0.17, sr * 2, 2 + i * 1.4);
  // skyline
  city.forEach((b, i) => {
    const bx = ((b.x * W + sway * -0.15) % W + W) % W, bh = b.h * H, bw = b.w * W;
    g.fillStyle = "#0b0426"; g.fillRect(bx, HY - bh, bw, bh);
    g.fillStyle = b.hue ? "#22d3ee" : "#f72585"; g.fillRect(bx, HY - bh, bw, 2);
    g.fillStyle = "#ffe66d88"; for (let k = 0; k < bh / 9; k++) if ((i * 7 + k * 3) % 4 === 0) g.fillRect(bx + 3 + ((k * 5) % Math.max(1, bw - 6)), HY - bh + 6 + k * 9, 2, 3);
  });
  g.fillStyle = "#12062e"; g.fillRect(-10, HY, W + 20, H - HY + 10);
  // road bands with 5 lanes
  const N = 16, ofs = scroll % 1, fl = Math.floor(scroll), off = sway * 0.8;
  const Y = (z) => HY + (H - HY) * z * z;
  for (let k = -1; k <= N; k++) {
    const z0 = Math.max(0, (k + ofs) / N), z1 = Math.min(1, (k + 1 + ofs) / N);
    if (z1 <= z0) continue;
    const y0 = Y(z0), y1 = Y(z1), odd = (k + fl) % 2 === 0;
    g.fillStyle = odd ? "#1b0b45" : "#150838"; g.fillRect(0, y0, W, y1 - y0 + 1);
    g.fillStyle = odd ? "#2a1068" : "#211058"; quad(y0, y1 + 1, off);
    g.fillStyle = odd ? "#f72585" : "#ffffff"; quad(y0, y1 + 1, off, -0.03, 0); quad(y0, y1 + 1, off, 1, 1.03);
    if (odd) {
      g.fillStyle = "#22d3eeaa";
      for (let d = 1; d < LANES.length; d++) { const k0 = d * LANE_W; quad(y0, y1, off, k0 - 0.006, k0 + 0.006); }
    }
  }
  // finish line
  const left = target - dist;
  if (racing && left < 160) {
    const fz = Math.max(0.02, PZ() * (1 - left / 160)), y0 = Y(fz), y1 = Y(Math.min(1, fz + 0.04));
    for (let c = 0; c < 20; c++) { g.fillStyle = c % 2 ? "#fff" : "#111"; quad(y0, y1, off, c / 20, (c + 1) / 20); }
    g.fillStyle = "#ffe66d"; g.font = "900 " + Math.max(10, 26 * fz) + "px Orbitron,sans-serif"; g.textAlign = "center";
    g.fillText("🏁 TARGET", W / 2 + off * ((y0 - HY) / (H - HY)), y0 - 6);
  }
  // speed lines
  if (boost > 0.15) {
    g.strokeStyle = `rgba(160,240,255,${boost * 0.6})`; g.lineWidth = 2; g.beginPath();
    for (let i = 0; i < 26; i++) { const a = Math.random() * 6.28, r1 = H * (.25 + Math.random() * .3), r2 = r1 + H * .3 * boost; g.moveTo(W / 2 + Math.cos(a) * r1 * 1.8, HY + 40 + Math.sin(a) * r1 * .7); g.lineTo(W / 2 + Math.cos(a) * r2 * 1.8, HY + 40 + Math.sin(a) * r2 * .7); }
    g.stroke();
  }
  // traffic + player
  const cs = carScale(), cy0 = H * 0.8 + Math.sin(t * 25) * speed * 1.2, cx0 = playerScreenX(off);
  drawTrafficAll(off, cs); drawPlayer(cx0, cy0, cs, t);
  if (boost > 0.1 && Math.random() < 0.8) [-1, 1].forEach((d) => spawn(cx0 + d * 80 * cs, cy0 + 40 * cs, d * (Math.random() * 90), -30 - Math.random() * 90, Math.random() < .5 ? "#ffb703" : "#fff", 2.5, 0.5));
  // particles
  parts = parts.filter((p) => (p.life -= dt) > 0);
  parts.forEach((p) => { p.x += p.vx * dt; p.y += p.vy * dt; p.vy += 260 * dt; g.globalAlpha = Math.min(1, p.life * 2); g.fillStyle = p.c; g.fillRect(p.x, p.y, p.s, p.s); });
  g.globalAlpha = 1; g.restore();
  drawFx(off, cs, dt, cx0, cy0);
  // vignette
  const vg = g.createRadialGradient(W / 2, H / 2, H * .35, W / 2, H / 2, H * .95); vg.addColorStop(0, "#0000"); vg.addColorStop(1, "#000b");
  g.fillStyle = vg; g.fillRect(0, 0, W, H);
}

let last = performance.now();
function frame(now) {
  const dt0 = Math.min(0.05, (now - last) / 1000); last = now;
  const dt = paused ? 0 : dt0;
  shake *= Math.pow(0.001, dt); if (shake < 0.3) shake = 0;
  if (racing && !paused) drive(dt);
  boost += ((nitroT > 0 ? 1 : input.gas ? 0.35 : 0) - boost) * Math.min(1, dt * 6);
  speed = racing ? kmh / 150 : speed + (0.22 - speed) * Math.min(1, dt * 2); scroll += speed * dt * 1.6;
  if (!racing) sway += (Math.sin(now / 1500) * 30 - sway) * dt0 * 2;
  if (racing && !paused) {
    updateTraffic(dt);
    timeLeft -= dt;
    if (dist >= target) finish(true);
    else if (timeLeft <= 0) { timeLeft = 0; finish(false); }
    updateEngine();
  }
  tr.turretHeat = Math.max(0, tr.turretHeat - dt0 * 3);
  drawScene(now / 1000, dt); updateHUD(); requestAnimationFrame(frame);
}
function updateHUD() {
  $("timer").textContent = timeLeft.toFixed(1);
  $("pauseBtn").textContent = paused ? "▶ RESUME" : "⏸ PAUSE";
  $("pct").textContent = (dist / 1000).toFixed(2) + " / " + (target / 1000).toFixed(1) + " km";
  $("progFill").style.width = progress + "%";
  const v = racing ? Math.round(kmh) : 0;
  $("speedNum").textContent = v;
  $("gaugeArc").style.strokeDashoffset = 157 * (1 - Math.min(1, v / 400));
  $("nitroBtn").classList.toggle("ready", racing && nitroCool <= 0);
  $("nitroBtn").querySelector("small").textContent = !racing ? "N / SHIFT" : nitroT > 0 ? "BOOSTING!" : nitroCool > 0 ? "RECHARGE " + nitroCool.toFixed(1) + "s" : "READY: N / SHIFT";
  const rb = $("robotBtn"), rdy = racing && !tr.robot && tr.cool <= 0;
  rb.classList.toggle("ready", racing && (tr.robot || tr.cool <= 0)); rb.classList.toggle("alert", rdy && tr.boxed);
  rb.querySelector("small").textContent = !racing ? "B" : tr.robot ? "TRANSFORMED!" : tr.cool > 0 ? "RECHARGE " + tr.cool.toFixed(1) + "s" : "READY: B";
}
requestAnimationFrame(frame);

// =====================================================================
//  TRAFFIC, AUTO-SHIELD BLASTER, MANUAL BLAST, ROBOT MODE
// =====================================================================
const ROBOT_COOL = 8;      // seconds between robot transforms
const LOCK_ZONE = 0.42;    // depth before the player where a car in your lane triggers the DANGER warning
const FIRE_ZONE = 0.13;    // depth before the player where the auto-shield fires (you can never crash)
const tr = {
  cars: [], px: 0, lane: 0, spawnT: 1, score: 0, heavy: 0, transforms: 0, near: 0, combo: 0, blasts: 0, autoSaves: 0, bonus: 0,
  robot: 0, robotT: 0, robotShotT: 0, cool: ROBOT_COOL, manualCool: 0, shots: [], rings: [], pops: [], waveT: 3.5, waveLeft: 0, turretHeat: 0, safeT: 0, flash: 0, warnT: 0, hintT: 0, boxed: false
};
const TCOL = ["#22d3ee", "#ffb703", "#39ff88", "#8b5cf6", "#ff5d73", "#e5e7eb"];
const PZ = () => Math.sqrt((0.8 * H - HY) / (H - HY));                                  // depth of the player car
const ZY = (z) => HY + (H - HY) * z * z;                                                  // depth -> screen y
const ZR = (z) => (0.03 + ROAD_K * z * z) / (0.03 + ROAD_K * PZ() * PZ());                // size vs player car
function laneX(lane, z, off) { const a = roadX(ZY(z), off), w = a[1] - a[0]; return a[0] + w * (0.5 + lane * LANE_W); }
const playerScreenX = (off) => laneX(tr.px, PZ(), off);

const trEl = document.createElement("div"); trEl.className = "trhud"; $("screen").appendChild(trEl);
const bnEl = document.createElement("div"); bnEl.className = "trbanner"; $("screen").appendChild(bnEl);
function trHud() {
  trEl.innerHTML = `<div>LEVEL<b>${level + 1}</b></div><div>SCORE<b>${tr.score}</b></div><div>LANE<b>${tr.lane + 3}/5</b></div>` +
    `<div>BLASTS<b>${tr.blasts}</b></div><div>AUTO-SHIELD SAVES<b>${tr.autoSaves}</b></div>` +
    `<div>ROBOT<b>${tr.robot ? "ACTIVE" : tr.cool > 0 ? Math.ceil(tr.cool) + "s" : "READY"}</b></div><div>NEAR MISS<b>${tr.near} (x${Math.max(1, Math.min(5, tr.combo))})</b></div><div>BONUS TIME<b>+${tr.bonus.toFixed(1)}s</b></div>`;
}
let bnT; function showBanner(txt, ms = 1600) { bnEl.textContent = txt; bnEl.classList.add("on"); clearTimeout(bnT); bnT = setTimeout(() => bnEl.classList.remove("on"), ms); }
const pop = (text, color) => { tr.pops.push({ text, color, life: 1.3 }); if (tr.pops.length > 4) tr.pops.shift(); };

function resetTraffic() {
  Object.assign(tr, { cars: [], px: 0, lane: 0, spawnT: 1, score: 0, heavy: 0, transforms: 0, near: 0, combo: 0, blasts: 0, autoSaves: 0, bonus: 0, safeT: 0, flash: 0, warnT: 0, hintT: 0,
    robot: 0, robotT: 0, robotShotT: 0, cool: 0, boxed: false, blockT: 5, manualCool: 0, shots: [], rings: [], pops: [], waveT: 3.5, waveLeft: 0 });
  trEl.style.display = "flex"; trHud();
}
function endTraffic() { tr.robot = 0; tr.cars = []; tr.shots = []; }
function bonusTime(sec, pts, text, color) {
  const add = Math.max(0, Math.min(sec, 12 - tr.bonus)); tr.bonus += add; timeLeft += add; tr.score += pts;
  pop(text + (add > 0 ? " +" + add.toFixed(1) + "s" : ""), color); trHud();
}
function timePenalty(text) {   // crash or transform: 5 seconds off the clock
  timeLeft = Math.max(0, timeLeft - 5); shake = Math.max(shake, 16);
  pop(text + " -5s", "#ff2e63"); trHud();
}
function explode(x, y, big = false) {
  const n = big ? 110 : 70;
  for (let i = 0; i < n; i++) spawn(x, y, (Math.random() - .5) * 520, -Math.random() * 380, ["#fff", "#ffb703", "#ff5d73", "#22d3ee", "#ff9f1c"][i % 5], big ? 5 : 4, 0.9);
  tr.rings.push({ x, y, r: 6, life: 0.55, fire: 1 });
}

// fire the roof blaster at a traffic car
function shoot(c, kind) {
  if (c.dead) return;
  const off = sway * 0.8, x = laneX(c.lane, c.z, off), y = ZY(c.z) - 30 * carScale() * ZR(c.z);
  c.dead = true; c.locked = false;
  tr.shots.push({ x, y, life: 0.22, robot: !!tr.robot }); tr.turretHeat = 1;
  explode(x, y, kind === "ROBOT"); shake = Math.max(shake, kind === "AUTO" ? 14 : 10);
  tr.blasts++;
  if (kind === "AUTO") { tr.autoSaves++; tr.score += 150; if (!tr.robot) timePenalty("CRASH!"); }
  else if (kind === "MANUAL") { tr.score += 250; bonusTime(0.4, 0, "BLAST! +250", "#ff9f1c"); }
  else { tr.score += 200; }
  sfx.laser(); boom(); trHud();
}


function changeLane(d) {
  if (!racing || paused) return;
  const nl = Math.max(-2, Math.min(2, tr.lane + d));
  if (nl !== tr.lane) { tr.lane = nl; sfx.lane(); trHud(); }
}
function manualBlast() {
  if (!racing || paused || tr.manualCool > 0) return;
  const pz = PZ();
  // nearest car ahead (prefer your lane, otherwise any lane)
  const ahead = tr.cars.filter((c) => !c.dead && c.z > 0.12 && c.z < pz - 0.02).sort((a, b) => b.z - a.z);
  const target = ahead.find((c) => Math.abs(c.lane - tr.px) < 0.75) || ahead[0];
  if (!target) { pop("NO TARGET", "#9fb3d9"); return; }
  tr.manualCool = 0.45; shoot(target, "MANUAL");
}
function startRobot(auto = false) {   // automatic when boxed in, or by the TRANSFORM button / key B
  if (!racing || paused || tr.robot) return;
  if (tr.cool > 0) { pop("ROBOT RECHARGING " + Math.ceil(tr.cool) + "s", "#9fb3d9"); return; }
  tr.robot = 1; tr.robotT = 0; tr.robotShotT = 0.3; tr.transforms++; tr.safeT = 0;
  // the robot destroys only ONE car: the nearest one in front of you in your own lane
  tr.cars.forEach((c) => { c.rtarget = false; });
  const first = tr.cars.filter((c) => !c.dead && c.z < PZ() && Math.abs(c.lane - tr.px) < 0.75).sort((a, b) => b.z - a.z)[0];
  if (first) first.rtarget = true;
  showBanner(auto ? "TRANSFORM!" : "ROBOT MODE: BLASTING THE CAR AHEAD", 1800); sfx.robot();
}

function updateTraffic(dt) {
  tr.manualCool = Math.max(0, tr.manualCool - dt);
  tr.px += (tr.lane - tr.px) * Math.min(1, dt * 12);            // smooth lane change
  const pz = PZ(), slow = tr.robot ? 0.35 : 1, zv = (0.06 + kmh / 300 * 0.7) * slow;

  // rush-hour waves
  tr.waveT -= dt; if (tr.waveT <= 0) { tr.waveT = (9 + Math.random() * 3) / diff(); tr.waveLeft = 4 + Math.floor(level / 2); showBanner("RUSH HOUR", 1000); sfx.horn(); }
  // roadblock: a row of cars across your lane and the lanes beside it
  tr.blockT -= dt * Math.min(1.5, 0.3 + kmh / 200);
  if (tr.blockT <= 0 && kmh > 60) {
    tr.blockT = (11 + Math.random() * 4) / diff();
    [tr.lane - 1, tr.lane, tr.lane + 1].filter((n) => n >= -2 && n <= 2).forEach((lane) =>
      tr.cars.push({ lane, z: 0.06, col: TCOL[(Math.random() * TCOL.length) | 0], dead: false, done: false, locked: false }));
    showBanner("ROADBLOCK AHEAD", 1000); sfx.alarm();
  }
  tr.spawnT -= dt * Math.min(1.5, 0.3 + kmh / 200);   // faster driving = more traffic to pass
  if (tr.spawnT <= 0) {
    const wave = tr.waveLeft > 0; tr.spawnT = wave ? 0.32 : TRACKS[sel].gap * 1.35 * (0.7 + Math.random() * 0.6) / diff();
    const lane = LANES[(Math.random() * LANES.length) | 0], busy = new Set(tr.cars.filter((c) => c.z < 0.22).map((c) => c.lane));
    if (!busy.has(lane) && busy.size < 4) { tr.cars.push({ lane, z: 0.06, col: TCOL[(Math.random() * TCOL.length) | 0], dead: false, done: false, locked: false }); if (wave) tr.waveLeft--; }
  }

  for (let i = tr.cars.length - 1; i >= 0; i--) {
    const c = tr.cars[i]; c.z += zv * dt;
    if (c.dead) { tr.cars.splice(i, 1); continue; }
    const gap = Math.abs(c.lane - tr.px), inLane = gap < 0.75, d = pz - c.z;
    // AUTO-SHIELD: a car you are about to hit is target-locked, then blasted. No crash ever.
    if (inLane && d < LOCK_ZONE && d > -0.06) {
      if (!c.locked) { c.locked = true; sfx.warn(); }
      if (d < FIRE_ZONE) { shoot(c, "AUTO"); tr.cars.splice(i, 1); continue; }
    } else if (c.locked && !inLane) { c.locked = false; if (d > 0) c.dodged = true; }   // you left its lane at the last moment
    // near miss: ONLY when you changed lane at the last moment to dodge this car (it was locked on you).
    // Cars that simply pass in other lanes are normal and give nothing.
    if (!c.done && c.z >= pz + 0.05) { c.done = true; if (c.dodged && !tr.robot) { tr.near++; tr.combo++; bonusTime(1.2, 100 * Math.min(tr.combo, 5), "NEAR MISS x" + Math.min(tr.combo, 5), "#ffe66d"); sfx.near(); } }
    if (c.z > 1.08) tr.cars.splice(i, 1);
  }

  // NO WAY OUT: a car is coming at you in your lane AND every lane next to you is taken
  // (or is the road edge) -> the car transforms into the robot by itself
  tr.cool = Math.max(0, tr.cool - (tr.robot ? 0 : dt));
  tr.boxed = boxedIn(pz);
  tr.safeT = Math.max(0, tr.safeT - dt); tr.flash = Math.max(0, tr.flash - dt * 1.8);
  // continuous siren while a car is about to hit you
  tr.warnT -= dt; if (tr.cars.some((c) => c.locked && !c.dead) && tr.warnT <= 0) { sfx.warn(); tr.warnT = 0.16; }
  // NO WAY OUT: a car is ahead in your lane and every lane beside you is taken -> the car transforms into the robot BY ITSELF
  // (the TRANSFORM button / key B still works any time you want it)
  if (!tr.robot && tr.boxed && tr.cool <= 0) startRobot(true);
  // robot mode: transform, then blast that one car
  if (tr.robot) {
    tr.robotT += dt; tr.robotShotT -= dt;
    if (tr.robotT > 0.28 && tr.robotShotT <= 0) {
      const t = tr.cars.filter((c) => !c.dead && c.rtarget && c.z < pz).sort((a, b) => b.z - a.z)[0];
      if (t) { shoot(t, "ROBOT"); tr.robotShotT = 0.18; }
    }
    if (tr.robotT >= 1.7) { tr.robot = 0; tr.cool = ROBOT_COOL; tr.safeT = 0.6; sfx.robotEnd(); }
  }
  sway = -tr.px * 50;
}
function boxedIn(pz) {
  const live = tr.cars.filter((c) => !c.dead);
  return live.some((c) => Math.abs(c.lane - tr.px) < 0.75 && pz - c.z > FIRE_ZONE && pz - c.z < 0.42);   // a car is coming at you in your lane
}
const robotMorph = () => { const t = tr.robotT; return t < 0.28 ? t / 0.28 : t < 1.4 ? 1 : Math.max(0, 1 - (t - 1.4) / 0.3); };

function drawTrafficCar(x, y, s, col) {
  g.save(); g.translate(x, y); g.scale(s, s);
  g.fillStyle = "#0009"; g.beginPath(); g.ellipse(0, 6, 98, 12, 0, 0, 7); g.fill();
  g.fillStyle = "#050510"; g.fillRect(-90, -36, 26, 42); g.fillRect(64, -36, 26, 42);
  g.fillStyle = col; g.strokeStyle = "#000a"; g.lineWidth = 3; g.fillRect(-94, -64, 188, 46); g.strokeRect(-94, -64, 188, 46);
  g.fillStyle = "#0a1a3a"; g.beginPath(); g.moveTo(-64, -64); g.lineTo(64, -64); g.lineTo(48, -100); g.lineTo(-48, -100); g.fill();
  g.fillStyle = "#1e3a5f"; g.beginPath(); g.moveTo(-42, -66); g.lineTo(42, -66); g.lineTo(32, -94); g.lineTo(-32, -94); g.fill();
  g.fillStyle = "#ff1744"; g.shadowColor = "#ff1744"; g.shadowBlur = 14; g.fillRect(-86, -54, 36, 12); g.fillRect(50, -54, 36, 12); g.shadowBlur = 0;
  g.fillStyle = "#ddd"; g.fillRect(-16, -32, 32, 10); g.restore();
}
function drawTrafficAll(off, cs) {
  tr.cars.slice().sort((a, b) => a.z - b.z).forEach((c) => { if (!c.dead) drawTrafficCar(laneX(c.lane, c.z, off), ZY(c.z), cs * ZR(c.z), c.col); });
}
function drawRobot(x, y, s, t) {
  g.save(); g.translate(x, y); g.scale(s, s);
  const pulse = 0.6 + 0.4 * Math.sin(t * 14);
  g.fillStyle = "#0008"; g.beginPath(); g.ellipse(0, 44, 90, 12, 0, 0, 7); g.fill();
  g.fillStyle = "#2b1a6b"; g.strokeStyle = "#22d3ee"; g.lineWidth = 3;
  [[-50, -8], [16, -8]].forEach(([lx, ly]) => { g.fillRect(lx, ly, 34, 50); g.strokeRect(lx, ly, 34, 50); g.fillStyle = "#f72585"; g.fillRect(lx - 8, 34, 50, 10); g.fillStyle = "#2b1a6b"; });
  const gr = g.createLinearGradient(0, -90, 0, -6); gr.addColorStop(0, "#5a22a8"); gr.addColorStop(1, "#12062e");
  g.fillStyle = gr; g.strokeStyle = "#f72585"; g.shadowColor = "#f72585"; g.shadowBlur = 14; g.fillRect(-62, -90, 124, 84); g.strokeRect(-62, -90, 124, 84); g.shadowBlur = 0;
  g.fillStyle = "#f72585"; g.fillRect(-90, -96, 28, 36); g.fillRect(62, -96, 28, 36);
  g.fillStyle = "#2b1a6b"; g.fillRect(-88, -60, 24, 58); g.fillRect(64, -60, 24, 40);
  g.fillStyle = "#ff9f1c"; g.shadowColor = "#ff9f1c"; g.shadowBlur = 10 + 12 * pulse; g.fillRect(70, -128, 14, 70); g.shadowBlur = 0;
  g.fillStyle = "#22d3ee"; g.shadowColor = "#22d3ee"; g.shadowBlur = 20 * pulse; g.beginPath(); g.arc(0, -48, 13, 0, 7); g.fill(); g.shadowBlur = 0;
  g.fillStyle = "#1c0b45"; g.strokeStyle = "#22d3ee"; g.fillRect(-26, -126, 52, 36); g.strokeRect(-26, -126, 52, 36);
  g.fillStyle = "#22d3ee"; g.shadowColor = "#22d3ee"; g.shadowBlur = 12; g.fillRect(-20, -114, 40, 10); g.shadowBlur = 0;
  g.fillStyle = "#f72585"; g.fillRect(-2, -142, 4, 16); g.restore();
}
function drawPlayer(x, y, s, t) {
  const m = tr.robot ? robotMorph() : 0;
  if (m < 1) { g.save(); g.globalAlpha = 1 - m; drawCar(x, y, s, t); g.restore(); }
  if (m > 0) { g.save(); g.globalAlpha = m; drawRobot(x, y + (1 - m) * 10, s, t); g.restore(); }
  if (m > 0 && m < 1 && Math.random() < 0.6) spawn(x + (Math.random() - .5) * 160 * s, y - Math.random() * 90 * s, (Math.random() - .5) * 140, -80, "#22d3ee", 3, 0.5);
}
function drawReticle(x, y, R, label) {
  g.strokeStyle = "#ff2e63"; g.lineWidth = 2.5; g.shadowColor = "#ff2e63"; g.shadowBlur = 12; g.setLineDash([8, 6]); g.lineDashOffset = -performance.now() / 25;
  g.beginPath(); g.arc(x, y, R, 0, 7); g.stroke(); g.setLineDash([]);
  g.beginPath(); g.moveTo(x - R * 1.4, y); g.lineTo(x - R * .5, y); g.moveTo(x + R * .5, y); g.lineTo(x + R * 1.4, y); g.moveTo(x, y - R * 1.4); g.lineTo(x, y - R * .5); g.moveTo(x, y + R * .5); g.lineTo(x, y + R * 1.4); g.stroke();
  g.fillStyle = "#ff2e63"; g.font = "700 12px Orbitron,sans-serif"; g.textAlign = "center"; g.fillText(label, x, y - R - 6);
}
function drawFx(off, cs, dt, px, py) {
  g.save();
  // lock-on reticles for cars about to hit you
  tr.cars.forEach((c) => { if (c.locked && !c.dead) { const r = ZR(c.z); drawReticle(laneX(c.lane, c.z, off), ZY(c.z) - 40 * cs * r, 70 * cs * r + 10, "TARGET LOCKED"); } });
  // laser beams from the roof turret (or robot cannon)
  tr.shots = tr.shots.filter((s) => (s.life -= dt) > 0);
  tr.shots.forEach((s) => {
    const a = s.life / 0.22, bx = s.robot ? px + 77 * cs : px, by = s.robot ? py - 128 * cs : py - 84 * cs;
    g.strokeStyle = `rgba(255,220,140,${a})`; g.lineWidth = 10 * a + 2; g.shadowColor = "#ff9f1c"; g.shadowBlur = 28;
    g.beginPath(); g.moveTo(bx, by); g.lineTo(s.x, s.y); g.stroke();
    g.strokeStyle = `rgba(255,255,255,${a})`; g.lineWidth = 3 * a; g.stroke();
  });
  g.shadowBlur = 0;
  // explosion fireballs + shockwave rings
  tr.rings = tr.rings.filter((r) => (r.life -= dt) > 0);
  tr.rings.forEach((r) => {
    r.r += 380 * dt; const a = r.life / 0.55;
    const fb = g.createRadialGradient(r.x, r.y, 0, r.x, r.y, r.r * 0.6);
    fb.addColorStop(0, `rgba(255,255,220,${a})`); fb.addColorStop(.4, `rgba(255,160,40,${a * .9})`); fb.addColorStop(1, "rgba(255,40,80,0)");
    g.fillStyle = fb; g.beginPath(); g.arc(r.x, r.y, r.r * 0.6, 0, 7); g.fill();
    g.strokeStyle = `rgba(255,170,60,${a})`; g.lineWidth = 4; g.beginPath(); g.arc(r.x, r.y, r.r, 0, 7); g.stroke();
  });
  // floating texts
  g.textAlign = "center"; g.font = "900 22px Orbitron,sans-serif";
  tr.pops = tr.pops.filter((p) => (p.life -= dt) > 0);
  tr.pops.forEach((p, i) => { g.globalAlpha = Math.min(1, p.life * 2); g.fillStyle = p.color; g.shadowColor = p.color; g.shadowBlur = 12; g.fillText(p.text, W / 2, H * 0.52 - (1.3 - p.life) * 50 - i * 28); });
  g.restore();
}

// =====================================================================
//  CONTROLS: keyboard + on-screen pad (mouse & touch)
// =====================================================================
const ACTIONS = { left: () => changeLane(-1), right: () => changeLane(1), nitro: () => nitro(), blast: () => manualBlast(), robot: () => startRobot(), pause: () => togglePause(),
  gas: (on) => (input.gas = on), brake: (on) => (input.brake = on) };
const HOLD = new Set(["gas", "brake"]);
const GAS_KEYS = [" ", "ArrowUp", "w", "W"], BRAKE_KEYS = ["ArrowDown", "s", "S"];
addEventListener("keydown", (e) => {
  if (e.target.tagName === "INPUT" || e.target.tagName === "SELECT") return;
  const k = e.key;
  if (k === "m" || k === "M") return toggleMute();
  if (k === "u" || k === "U") return toggleMusic();
  if (k === " " && e.target.tagName !== "BUTTON") e.preventDefault();   // Space never scrolls the page
  if (!racing) return;
  if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", " ", "a", "A", "d", "D", "w", "W", "s", "S"].includes(k)) e.preventDefault();
  if (k === "p" || k === "P" || k === "Escape") return togglePause();
  if (GAS_KEYS.includes(k)) { input.gas = true; return; }
  if (BRAKE_KEYS.includes(k)) { input.brake = true; return; }
  if (e.repeat) return;
  if (k === "ArrowLeft" || k === "a" || k === "A") changeLane(-1);
  else if (k === "ArrowRight" || k === "d" || k === "D") changeLane(1);
  else if (k === "n" || k === "N" || k === "Shift") nitro();
  else if (k === "f" || k === "F") manualBlast();
  else if (k === "b" || k === "B") startRobot();
});
addEventListener("keyup", (e) => {
  if (GAS_KEYS.includes(e.key)) input.gas = false;
  if (BRAKE_KEYS.includes(e.key)) input.brake = false;
});
addEventListener("blur", () => { input.gas = input.brake = false; });
document.querySelectorAll("#pad button").forEach((b) => {
  const a = b.dataset.act;
  b.addEventListener("pointerdown", (e) => { e.preventDefault(); b.classList.add("press"); HOLD.has(a) ? ACTIONS[a](true) : ACTIONS[a](); });
  ["pointerup", "pointerleave", "pointercancel"].forEach((ev) => b.addEventListener(ev, () => { b.classList.remove("press"); if (HOLD.has(a)) ACTIONS[a](false); }));
});
// swipe on the game screen to change lanes (phones)
let swX = null;
$("screen").addEventListener("touchstart", (e) => { swX = e.touches[0].clientX; }, { passive: true });
$("screen").addEventListener("touchend", (e) => { if (swX == null) return; const dx = e.changedTouches[0].clientX - swX; if (Math.abs(dx) > 40) changeLane(dx > 0 ? 1 : -1); swX = null; });
function setPad(on) { document.querySelectorAll("#pad button").forEach((b) => (b.disabled = !on)); $("pauseBtn").disabled = !on; $("endBtn").disabled = !on; }
let endArm = 0;
$("pauseBtn").addEventListener("pointerdown", (e) => { e.preventDefault(); togglePause(); });
$("endBtn").addEventListener("pointerdown", (e) => {
  e.preventDefault(); if (!racing) return;
  if (Date.now() < endArm) { endArm = 0; $("endBtn").textContent = "■ END"; finish(false); return; }   // second tap = end the race
  endArm = Date.now() + 2500; $("endBtn").textContent = "TAP AGAIN";
  setTimeout(() => { if (Date.now() >= endArm) $("endBtn").textContent = "■ END"; }, 2600);
});
function togglePause() {
  if (!racing) return;
  paused = !paused; $("pauseOv").classList.toggle("hidden", !paused); sfx.pause();
  if (paused) { stopEngine(); stopMusic(); } else { last = performance.now(); startEngine(); startMusic(); }
}

// =====================================================================
//  GAME FLOW
// =====================================================================
async function countdown() {
  const el = $("countdown");
  for (const n of ["3", "2", "1", "GO!"]) {
    el.textContent = n; el.classList.remove("pop"); void el.offsetWidth; el.classList.add("pop");
    if (n === "GO!") { beep(880, 0.4, "square", 0.08, 1320); sfx.rev(); } else beep(440, 0.15); await sleep(750);
  }
  el.textContent = "";
}
async function beginRace(isPractice) {
  const L0 = lvlTarget(missions[sel]), lt = { distance: L0.d, timeLimit: L0.t };   // level only counts inside this session
  practice = isPractice; progress = 0; dist = 0; kmh = 0; nitroT = 0; nitroCool = 0; input.gas = input.brake = false;
  target = Number(lt.distance); timeLeft = Number(lt.timeLimit); paused = false; $("missionSel").disabled = true; resetTraffic();
  await countdown();
  racing = true; raceStart = Date.now(); $("nitroBtn").disabled = false; $("robotBtn").disabled = false; setPad(true); startEngine(); startMusic();
  showBanner("LEVEL " + (level + 1) + " · TARGET " + (target / 1000).toFixed(1) + " KM · HOLD SPACE", 1800);
}
// speed control: gas (Space/↑/W) raises speed, brake (↓/S) lowers it, releasing both lets the car coast down
function drive(dt) {
  nitroT = Math.max(0, nitroT - dt); nitroCool = Math.max(0, nitroCool - dt);
  const top = topSpeed() + (nitroT > 0 ? NITRO_EXTRA : 0);
  if (input.brake) kmh -= BRAKE * dt;
  else if (kmh > top) kmh = Math.max(top, kmh - 60 * dt);   // ease back down after nitro ends
  else if (input.gas || nitroT > 0) kmh = Math.min(top, kmh + (accelOf() + (nitroT > 0 ? 90 : 0)) * dt);
  else kmh -= DRAG * dt;
  kmh = Math.max(0, kmh);
  dist += (kmh / 3.6) * dt;
  progress = Math.min(100, (dist / target) * 100);
}
function nitro() {
  if (!racing || paused) return;
  if (nitroCool > 0) { pop("NITRO RECHARGING", "#9fb3d9"); return; }
  nitroT = NITRO_TIME; nitroCool = NITRO_TIME + NITRO_COOL; shake = Math.max(shake, 8);
  pop("NITRO! +" + NITRO_EXTRA + " KM/H", "#ff9f1c"); sfx.nitro();
}
$("nitroBtn").onclick = nitro;
$("robotBtn").onclick = () => startRobot();

function finalScore(won) { return tr.score + Math.round(dist) + (won ? Math.round(timeLeft * 100) + 1000 : 0); }

function showResult(won, sub, reward) {
  const card = document.querySelector(".res-card");
  card.className = "res-card " + (won ? "win" : "lose");
  $("resTitle").textContent = won ? "MISSION COMPLETE" : "MISSION FAILED";
  $("resSub").textContent = sub; $("resReward").textContent = reward; $("resTx").textContent = "";
  $("result").classList.remove("hidden");
  if (won) {
    sfx.win();
    for (let i = 0; i < 160; i++) spawn(Math.random() * W, -10, (Math.random() - .5) * 200, Math.random() * 120, ["#f72585", "#22d3ee", "#ffb703", "#39ff88"][i % 4], 5, 3);
  } else { sfx.lose(); shake = 14; }
}
$("resClose").onclick = () => $("result").classList.add("hidden");

function setRaceButtons(on) { $("startBtn").disabled = !on; $("practiceBtn").disabled = !on; }

async function finish(won) {
  if (!racing) return;
  const score = finalScore(won);
  racing = false; paused = false; input.gas = input.brake = false; $("pauseOv").classList.add("hidden"); stopEngine(); stopMusic(); $("nitroBtn").disabled = true; $("robotBtn").disabled = true; setPad(false); $("missionSel").disabled = false; endTraffic();
  const m = missions[sel];
  if (practice) {
    showResult(won, `Practice run. Score ${score}. No tokens or SepoliaETH were used.`, won ? "+" + fmt(m.reward) + " TBC (practice)" : "No penalty in practice");
    setRaceButtons(true); return;
  }
  if (won) bal += fmt(m.reward); else bal = Math.max(0, bal - fmt(m.penalty));
  showBal(); updatePower();
  showResult(won, `Score ${score}. Confirm the result transaction in MetaMask...`, won ? "+" + fmt(m.reward) + " TBC" : "-" + fmt(m.penalty) + " TBC penalty");
  try {
    const tx = await game.finishMission(won, score); $("resTx").textContent = "⛓️ Confirming on " + NET + " (about 12 s)...";
    await tx.wait();
    $("resTx").innerHTML = `✅ Recorded on ${NET}: tx ${txLink(tx.hash)}`;
    $("resSub").textContent = won ? (level < MAX_LEVEL ? `Victory! Score ${score}. LEVEL UP: level ${level + 2} is next, with a longer target and heavier traffic.` : `Victory! Score ${score}. You are at the max level.`) : `Score ${score}. Level stays ${level + 1}. Try again, driver.`;
    if (won && level < MAX_LEVEL) level++;   // next level only if you keep playing in the same session
    toast(won ? fmt(m.reward) + " TBC minted to your wallet!" : "Penalty applied to your TBC.", won ? "ok" : "");
  } catch (e) {
    $("resTx").textContent = "❌ " + errMsg(e);
    $("resSub").textContent = "The result was not recorded. Press START MISSION: it will close the open mission first.";
    toast(errMsg(e), "err");
  }
  setRaceButtons(true); refresh();
}

// =====================================================================
//  WALLET: MetaMask + Sepolia
// =====================================================================
async function switchToSepolia() {
  const cur = await MM().request({ method: "eth_chainId" });
  if (cur.toLowerCase() === CFG.CHAIN_ID.toLowerCase()) return;
  try {
    await MM().request({ method: "wallet_switchEthereumChain", params: [{ chainId: CFG.CHAIN_ID }] });
  } catch (e) {
    if (e.code === 4902 || e?.data?.originalError?.code === 4902) {
      await MM().request({ method: "wallet_addEthereumChain", params: [{ chainId: CFG.CHAIN_ID, chainName: "Sepolia", rpcUrls: [CFG.RPC_URL],
        nativeCurrency: { name: "Sepolia Ether", symbol: "SepoliaETH", decimals: 18 }, blockExplorerUrls: CFG.EXPLORER ? [CFG.EXPLORER] : [] }] });
    } else throw e;
  }
}

// shared by MetaMask mode and Demo mode: load missions and open the track
async function openTrack(pill, btnText) {
  [missions, entryFee, rate] = await Promise.all([game.getMissions(), game.entryFee(), game.RATE()]);
  fillMissions();
  unlocked = true;
  $("lockOv").classList.add("hidden");
  $("addr").textContent = short(user); $("addr").title = user;
  $("connectBtn").textContent = btnText; $("connectBtn").disabled = false;
  $("netPill").textContent = pill; $("netPill").className = "chip on";
  ["buyBtn", "sendBtn", "missionSel"].forEach((id) => ($(id).disabled = false));
  setRaceButtons(true);
  $("feeTxt").textContent = ethers.formatEther(entryFee) + " SepoliaETH";
  $("startSub").textContent = "ENTRY FEE " + ethers.formatEther(entryFee) + " SepoliaETH";
  showLinks(); updateGet();
  await refresh();
}

function lockError(msg) { $("lockErr").textContent = msg; toast(msg, "err"); }

async function connect() {
  if (unlocked) return location.reload();   // "EXIT DEMO": back to the lock screen, then connect MetaMask
  if (unlocked) return;
  if (($("lockAddr")?.value || "").trim().toLowerCase() === DEMO_ADDR.toLowerCase()) return enterDemo();   // the special address runs without contracts
  if (!MM()) return lockError("MetaMask not found. Install it from metamask.io, then reload this page.");
  if (isZero(CFG.TOKEN_ADDRESS) || isZero(CFG.GAME_ADDRESS)) return lockError("Contracts are not deployed yet. Run: npm run deploy:sepolia (see README), then reload.");
  $("lockErr").textContent = ""; $("connectBtn").disabled = true; $("lockConnect").disabled = true; $("connectBtn").textContent = "CONNECTING...";
  try {
    const want = ($("lockAddr")?.value || "").trim();
    if (want && !ethers.isAddress(want)) throw new Error("That is not a valid address (0x + 40 hex characters).");
    const has = (list) => list.some((a) => a.toLowerCase() === want.toLowerCase());
    let accs = await MM().request({ method: "eth_requestAccounts" });
    if (want && !has(accs)) {   // let the user tick the wanted account in MetaMask's account list
      await MM().request({ method: "wallet_requestPermissions", params: [{ eth_accounts: {} }] });
      accs = await MM().request({ method: "eth_accounts" });
      if (!has(accs)) throw new Error("MetaMask does not have " + short(want) + " connected. Import it in MetaMask, tick it in the account list, and try again.");
    }
    await switchToSepolia();
    provider = new ethers.BrowserProvider(MM());
    signer = await provider.getSigner(want || undefined); user = await signer.getAddress();
    const code = await provider.getCode(CFG.GAME_ADDRESS);
    if (code === "0x") throw new Error("No game contract at " + short(CFG.GAME_ADDRESS) + " on Sepolia. Check frontend/config.js.");
    token = new ethers.Contract(CFG.TOKEN_ADDRESS, TOKEN_ABI, signer);
    game = new ethers.Contract(CFG.GAME_ADDRESS, GAME_ABI, signer);
    [missions, entryFee, rate] = await Promise.all([game.getMissions(), game.entryFee(), game.RATE()]);
    await openTrack("● " + CFG.NETWORK_NAME, "DISCONNECT");
    toast("MetaMask connected: " + short(user) + " on " + NET + ". The track is open!", "ok"); beep(880, .15); beep(1320, .2, "square", .06, null, .12);
    if (bal < fmt(missions[0].minPower)) toast("You need TBC power to race. Buy some in FUEL UP with SepoliaETH.", "");
  } catch (e) {
    lockError(errMsg(e));
    $("connectBtn").disabled = false; $("lockConnect").disabled = false; $("connectBtn").textContent = "CONNECT METAMASK";
  }
}

/* =====================================================================
   DEMO ACCOUNT: play without MetaMask.
   A small fake blockchain in this browser that follows the same rules as
   TurboRacing.sol (same functions, fees, missions, rewards, penalties).
   State is saved in localStorage so progress survives a reload.
   ===================================================================== */
const DEMO_KEY = "turbochain_demo_v4";
const E18 = 10n ** 18n;
const DEMO_ADDR = "0x6BAd5b8BAe0Ed3Bc94d68F5B6D3CE160416574B7";   // the ONLY demo account (no MetaMask needed)
const DEMO_FEE = E18 / 1000n;                  // 0.001 demo SepoliaETH per race (same as the contract)
const DEMO_RATE = 100000n;
const DEMO_MISSIONS = [
  { name: "Rookie Run",      minPower: 100n * E18,  reward: 150n * E18,  penalty: 50n * E18,  minTime: 20n, distance: 2500n, timeLimit: 60n },
  { name: "Midnight Sprint", minPower: 500n * E18,  reward: 700n * E18,  penalty: 250n * E18, minTime: 30n, distance: 4000n, timeLimit: 80n },
  { name: "Neon Inferno",    minPower: 1500n * E18, reward: 2500n * E18, penalty: 800n * E18, minTime: 45n, distance: 6000n, timeLimit: 100n }
];
const demoFresh = () => ({ w: { [DEMO_ADDR.toLowerCase()]: { tbc: (2000n * E18).toString(), eth: (5n * E18 / 100n).toString(), active: 0, start: 0, wins: 0, losses: 0, best: 0, level: 0 } } });
let dState = demoFresh();
try { dState = JSON.parse(localStorage.getItem(DEMO_KEY)) || dState; } catch (e) {}
const dSave = () => { try { localStorage.setItem(DEMO_KEY, JSON.stringify(dState)); } catch (e) {} };
const dw = (a) => (dState.w[a.toLowerCase()] ||= { tbc: "0", eth: "0", active: 0, start: 0, wins: 0, losses: 0, best: 0, level: 0 });
const dGet = (a, k) => BigInt(dw(a)[k]);
const dSet = (a, k, v) => { dw(a)[k] = v.toString(); };
const fakeHash = () => "0x" + Array.from({ length: 32 }, () => Math.floor(Math.random() * 256).toString(16).padStart(2, "0")).join("");
async function dTx(fn) { await sleep(500); fn(); dSave(); return { hash: fakeHash(), wait: async () => { await sleep(350); } }; }

const demoProvider = { getBalance: async (a) => dGet(a, "eth") };
const demoToken = {
  balanceOf: async (a) => dGet(a, "tbc"),
  transfer: (to, v) => dTx(() => {
    if (dGet(user, "tbc") < v) throw new Error("Insufficient TBC balance");
    dSet(user, "tbc", dGet(user, "tbc") - v); dSet(to, "tbc", dGet(to, "tbc") + v);
  })
};
const demoGame = {
  entryFee: async () => DEMO_FEE,
  RATE: async () => DEMO_RATE,
  getMissions: async () => DEMO_MISSIONS,
  getRacer: async (a) => { const r = dw(a); return { active: BigInt(r.active), wins: BigInt(r.wins), losses: BigInt(r.losses), bestScore: BigInt(r.best), level: BigInt(r.level || 0) }; },
  getLevelTarget: async (a, id) => { const m = DEMO_MISSIONS[Number(id)], lv = BigInt(dw(a).level || 0);
    return { distance: m.distance * (100n + 20n * lv) / 100n, timeLimit: m.timeLimit * (100n + 12n * lv) / 100n }; },
  buyTokens: ({ value } = {}) => dTx(() => {
    if (!value || value <= 0n) throw new Error("Send some SepoliaETH");
    if (dGet(user, "eth") < value) throw new Error("Not enough SepoliaETH. Press REFILL BALANCE to refill.");
    dSet(user, "eth", dGet(user, "eth") - value); dSet(user, "tbc", dGet(user, "tbc") + value * DEMO_RATE);
  }),
  startMission: (id, { value } = {}) => dTx(() => {
    const r = dw(user), m = DEMO_MISSIONS[Number(id)];
    if (!m) throw new Error("Unknown mission");
    if (!value || value < DEMO_FEE) throw new Error("Entry fee not paid");
    if (dGet(user, "eth") < value) throw new Error("Not enough SepoliaETH for the entry fee. Press REFILL BALANCE.");
    if (r.active) throw new Error("Finish your current mission first");
    if (dGet(user, "tbc") < m.minPower) throw new Error("Not enough TBC power");
    dSet(user, "eth", dGet(user, "eth") - value);
    r.active = Number(id) + 1; r.start = Date.now();
  }),
  finishMission: (completed, score) => dTx(() => {
    const r = dw(user);
    if (!r.active) throw new Error("No active mission");
    const m = DEMO_MISSIONS[r.active - 1], el = (Date.now() - r.start) / 1000;
    r.active = 0;
    if (completed && el >= Number(m.minTime)) { r.wins++; if ((r.level || 0) < MAX_LEVEL) r.level = (r.level || 0) + 1; dSet(user, "tbc", dGet(user, "tbc") + m.reward); }
    else { r.losses++; const b = dGet(user, "tbc"); dSet(user, "tbc", b - (m.penalty > b ? b : m.penalty)); }
    if (Number(score) > r.best) r.best = Number(score);
  })
};

async function enterDemo() {
  if (unlocked) return;
  demo = true; NET = "Voltrix chain";
  user = DEMO_ADDR; provider = demoProvider; token = demoToken; game = demoGame;
  await openTrack("● ONLINE", "DISCONNECT");
  $("watchBtn").textContent = "↺ REFILL BALANCE"; $("addr").title = user;
  $("startSub").textContent = "ENTRY FEE " + ethers.formatEther(entryFee) + " SepoliaETH";
  toast("Connected: " + short(user) + ". The track is open!", "ok"); beep(880, .15);
}


$("connectBtn").onclick = connect;
const txBusy = () => document.querySelector("#buyBtn:disabled,#startBtn:disabled,#sendBtn:disabled");
setInterval(() => { if (unlocked && !racing && !txBusy()) refresh(); }, 8000);
addEventListener("focus", () => { if (unlocked && !racing && !txBusy()) refresh(); });
$("lockAddr").value = ""; addEventListener("pageshow", () => { if (!unlocked) $("lockAddr").value = ""; });
$("lockConnect").onclick = connect;

function fillMissions() {
  const el = $("missionSel"); el.innerHTML = "";
  missions.forEach((m, i) => {
    const o = document.createElement("option"); o.value = i;
    el.appendChild(o);
  });
  el.onchange = () => { sel = +el.value; updatePower(); };
  updatePower();
}
let lastBal = null, lastEth = null;
function flashChip(id, up) {
  const el = $(id).parentElement; el.classList.remove("flash-up", "flash-down"); void el.offsetWidth; el.classList.add(up ? "flash-up" : "flash-down");
}
function showBal() {   // header balances: update at once and flash green (up) / red (down)
  const nt = bal.toFixed(2), ne = ethBal.toFixed(4);
  if ($("tbcBal").textContent !== nt) { if (lastBal !== null) flashChip("tbcBal", bal >= lastBal); $("tbcBal").textContent = nt; }
  if ($("ethBal").textContent !== ne) { if (lastEth !== null) flashChip("ethBal", ethBal >= lastEth); $("ethBal").textContent = ne; }
  lastBal = bal; lastEth = ethBal;
}
function updatePower() {
  const pw = powerOf();
  $("powerFill").style.width = pw * 100 + "%";
  $("powerTxt").textContent = Math.round(pw * 100) + "% | top speed " + topSpeed() + " km/h";
  if (!missions.length) return;
  [...$("missionSel").options].forEach((o, i) => { const mm = missions[i], lt = lvlTarget(mm);
    o.textContent = `${mm.name} | 🏁 ${(lt.d / 1000).toFixed(1)} km in ${lt.t}s | need ${fmt(mm.minPower)} TBC | +${fmt(mm.reward)} / -${fmt(mm.penalty)}`; });
  const m = missions[sel], t = TRACKS[sel], L = lvlTarget(m), need = Math.ceil(L.d / L.t * 3.6);
  $("missionInfo").textContent = `LEVEL ${level + 1}${level >= MAX_LEVEL ? " (MAX)" : ""} · 🏁 ${t.tip}: drive ${(L.d / 1000).toFixed(1)} km in ${L.t}s (average ${need} km/h, your top speed ${topSpeed()} km/h). Needs ${fmt(m.minPower)} TBC power + ${ethers.formatEther(entryFee)} SepoliaETH entry. Win +${fmt(m.reward)} TBC, lose -${fmt(m.penalty)} TBC.`;
  if (!racing) { timeLeft = L.t; target = L.d; $("timer").textContent = timeLeft.toFixed(1); }
}
function showLinks() {}
async function refresh() {
  if (!user) return;
  try {
    const [tb, eb, r] = await Promise.all([token.balanceOf(user), provider.getBalance(user), game.getRacer(user)]);
    bal = fmt(tb); ethBal = Number(ethers.formatEther(eb));
    showBal(); updatePower();
    const w = Number(r.wins), l = Number(r.losses), tot = w + l;
    $("wins").textContent = w; $("losses").textContent = l; $("bestScore").textContent = Number(r.bestScore);
    $("levelTxt").textContent = level + 1 + (level >= MAX_LEVEL ? " (MAX)" : ""); updatePower();
    $("winrate").textContent = (tot ? Math.round((w / tot) * 100) : 0) + "%";
    $("rank").textContent = w >= 10 ? "LEGEND" : w >= 3 ? "STREET RACER" : "ROOKIE";
    $("xpFill").style.width = (w >= 10 ? 100 : (w % 10) * 10) + "%";
  } catch (e) { console.error(e); }
}
async function guard(btn, fn) {
  if (!unlocked) return lockError("Connect MetaMask first.");
  btn.disabled = true;
  let keep = false;
  try { keep = (await fn()) === "keep"; } catch (e) { toast(errMsg(e), "err"); }
  if (!keep) btn.disabled = false;
}

// ---- Fuel up: pay SepoliaETH -> TBC
function updateGet() {
  const v = parseFloat($("ethAmt").value) || 0;
  $("getTbc").textContent = (v * Number(rate)).toLocaleString(undefined, { maximumFractionDigits: 2 });
}
$("ethAmt").addEventListener("input", updateGet);
document.querySelectorAll(".quick button").forEach((b) => (b.onclick = () => { $("ethAmt").value = b.dataset.eth; updateGet(); }));
$("buyBtn").onclick = () => guard($("buyBtn"), async () => {
  const v = $("ethAmt").value.trim();
  if (!(parseFloat(v) > 0)) throw new Error("Enter how much SepoliaETH to pay.");
  if (parseFloat(v) > ethBal) throw new Error("You only have " + ethBal.toFixed(4) + " SepoliaETH.");
  toast(`Confirm the payment of ${v} SepoliaETH in MetaMask...`);
  const tx = await game.buyTokens({ value: ethers.parseEther(v) });
  ethBal = Math.max(0, ethBal - parseFloat(v)); showBal();
  toast(`Paid. Waiting for ${NET}: ${txLink(tx.hash)}`, "", true);
  await tx.wait();
  toast(`${(parseFloat(v) * Number(rate)).toLocaleString()} TBC added to your wallet ⚡`, "ok"); sfx.coin(); refresh();
});

// ---- Start mission: pays the SepoliaETH entry fee
$("startBtn").onclick = () => guard($("startBtn"), async () => {
  $("practiceBtn").disabled = true;
  try {
    const st = await game.getRacer(user);
    if (st.active) { toast("Closing your unfinished mission first (counts as a loss)..."); await (await game.finishMission(false, 0)).wait(); await refresh(); }
    if (bal < fmt(missions[sel].minPower)) throw new Error(`Not enough power: this mission needs ${fmt(missions[sel].minPower)} TBC. Buy TBC in FUEL UP.`);
    toast(`Confirm the ${ethers.formatEther(entryFee)} SepoliaETH entry fee in MetaMask...`);
    const tx = await game.startMission(sel, { value: entryFee });
    ethBal = Math.max(0, ethBal - Number(ethers.formatEther(entryFee))); showBal();
    toast(`Entry fee paid. Waiting for ${NET}: ${txLink(tx.hash)}`, "", true);
    await tx.wait();
    refresh(); await beginRace(false);
    return "keep"; // START stays disabled until the race finishes
  } catch (e) { $("practiceBtn").disabled = false; throw e; }
});
$("practiceBtn").onclick = async () => { if (!unlocked) return; setRaceButtons(false); await beginRace(true); };

// ---- Transfer TBC
$("sendBtn").onclick = () => guard($("sendBtn"), async () => {
  const to = $("toAddr").value.trim(), amt = $("sendAmt").value.trim();
  if (!ethers.isAddress(to)) throw new Error("Enter a valid recipient address (0x + 40 hex characters).");
  if (!(parseFloat(amt) > 0)) throw new Error("Enter an amount of TBC to send.");
  if (parseFloat(amt) > bal) throw new Error("You only have " + bal.toFixed(2) + " TBC.");
  const tx = await token.transfer(to, ethers.parseUnits(amt, 18));
  bal = Math.max(0, bal - parseFloat(amt)); showBal(); updatePower();
  toast(`Sending ${amt} TBC: ${txLink(tx.hash)}`, "", true); await tx.wait(); toast("Transfer complete 💸", "ok"); sfx.coin(); refresh();
});

$("watchBtn").onclick = () => demo ? resetDemo() : MM() && !isZero(CFG.TOKEN_ADDRESS) && MM().request({ method: "wallet_watchAsset", params: { type: "ERC20", options: { address: CFG.TOKEN_ADDRESS, symbol: "TBC", decimals: 18 } } }).catch(() => {});

if (MM()) {
  MM().on?.("accountsChanged", () => { if (!demo) location.reload(); });
  MM().on?.("chainChanged", (id) => { if (!demo && unlocked && id.toLowerCase() !== CFG.CHAIN_ID.toLowerCase()) { $("netPill").textContent = "● WRONG NETWORK"; $("netPill").className = "chip netbad"; } location.reload(); });
}
function resetDemo() {
  if (racing) return toast("Finish the race before resetting.", "err");
  dState = demoFresh(); dSave(); refresh(); toast("Balance refilled: 2000 TBC + 0.05 SepoliaETH.", "ok");
}
updatePower();
