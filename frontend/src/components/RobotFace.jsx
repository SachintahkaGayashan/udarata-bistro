import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { db, auth } from '../firebase';
import { ref, onValue } from 'firebase/database';
import { signInWithEmailAndPassword, signOut, onAuthStateChanged } from 'firebase/auth';
import { Lock, Mail, Bot, RefreshCw, QrCode, X, Wifi, WifiOff, VolumeX } from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';

// ---------------------------------------------------------------------------
// SmartBistro robot face
// Runs on the phone mounted on the robot. It is OUTPUT ONLY: a face, pictures and
// text on the screen plus a voice. There are no buttons on the screen.
// It only READS /robotStatus and works out what the robot is doing from that data:
//
//   robotStatus/status         IDLE | DELIVERING | ARRIVED | RETURNING   (NodeMCU / Admin Panel write this)
//   robotStatus/assignedTable  "Table 03"
//   robotStatus/selectedTable  "Table 03"  set by "Mark ready" in the Admin Panel, cleared on dispatch
//   robotStatus/currentOrderId set by the Admin Panel when the robot is dispatched
//   robotStatus/roadblock      true while the ultrasonic sensor sees an obstacle
//   robotStatus/currentWeight  grams from the load cell
//   robotStatus/battery        percent
//   robotStatus/scan           { result: 'OK'|'FAIL', reason, at }  (written by backend/server.js after each QR scan)
//
// Hidden extras (nothing is drawn for them):
//   * touch the screen once after a page reload -> turns the voice on (browser rule)
//   * press and hold the battery/wifi corner for 3 seconds -> signs out
// ---------------------------------------------------------------------------

const YELLOW = '#f2b632';
const BG = '#1a0e08';
const PANEL = '#2a1810';
const RED = '#ff6b5e';
const GREEN = '#4caf50';
const SOFT = '#e9dcc9';

const LOW_BATTERY = 20;          // % : warning starts
const LOAD_PRESENT_G = 100;      // grams : a plate is on the tray
const LOAD_GONE_G = 40;          // grams : the plate has been taken
const TAKEN_CONFIRM_MS = 1500;   // weight must stay low this long before we say "order taken"
const FAIL_SHOW_MS = 7000;       // how long "try again" stays on screen
const OPEN_MAX_MS = 60000;       // give up waiting for the plate to be taken
const TAKEN_SHOW_MS = 8000;      // how long "order taken" stays before the face shows the return trip
const SIGN_OUT_HOLD_MS = 3000;   // hold the status corner this long to sign out

// Which stage the NodeMCU / Admin Panel status text means
function baseFromStatus(status) {
  const s = String(status || '').toUpperCase();
  if (s.includes('RETURN') || s.includes('GOING_BACK')) return 'RETURNING';
  if (s.includes('ARRIVED') || s.includes('AT_TABLE')) return 'ARRIVED';
  if (s.includes('DELIVER') || s.includes('MOVING') || s.includes('DISPATCH')) return 'MOVING';
  return 'IDLE';
}

// "Table 03" -> "Table 3" so the voice does not say "zero three"
const spokenTable = (t) => String(t || '').replace(/\d+/, (n) => String(Number(n)));

// What the screen shows (visual + text) and what the voice says, for every stage
//   visual: 'face' | 'scan' | 'container'
function copyFor(phase, table, reason) {
  const say = spokenTable(table);
  switch (phase) {
    case 'CONNECTING':
      return { visual: 'face', mood: 'sleepy', text: 'Connecting…', accent: YELLOW };
    case 'IDLE':
      return { visual: 'face', mood: 'open', text: 'Waiting for order', accent: SOFT };
    case 'SELECTED':
      return {
        visual: 'face', mood: 'happy', text: `${table} selected`, sub: 'Order is ready', accent: GREEN,
        speak: `${say} selected.`,
      };
    case 'MOVING':
      return {
        visual: 'face', mood: 'look', text: `Delivering to ${table}`, accent: YELLOW,
        speak: `Delivering an order to ${say}. Please make way.`,
      };
    case 'BLOCKED':
      return {
        visual: 'face', mood: 'angry', text: 'Please move, the road is blocked', accent: RED,
        speak: 'Excuse me. The road is blocked. Please move away.', repeatMs: 10000,
      };
    case 'ARRIVED':
      return {
        visual: 'scan', text: 'Please scan your QR code', sub: table, accent: YELLOW,
        speak: `Hello! Your order has arrived at ${say}. Please show the QR code from your receipt email to my camera to open the container.`,
        repeatMs: 25000,
      };
    case 'OPEN':
      return {
        visual: 'container', text: 'QR confirmed. Container opening…', sub: 'Please take your order', accent: GREEN,
        speak: 'QR code confirmed. The container is open. Please take your order.', repeatMs: 15000,
      };
    case 'SCAN_FAIL': {
      const R = String(reason || '').toUpperCase();
      if (R === 'USED') {
        return {
          visual: 'scan', failed: true, text: 'This code was already used', accent: RED,
          speak: 'This code has already been used. Please ask the staff for help.',
        };
      }
      if (R === 'EXPIRED') {
        return {
          visual: 'scan', failed: true, text: 'This code has expired', sub: 'Please ask the staff', accent: RED,
          speak: 'This code has expired. Please ask the staff for help.',
        };
      }
      if (R === 'FINISHED') {
        return {
          visual: 'scan', failed: true, text: 'This order is already delivered', accent: RED,
          speak: 'This order has already been delivered.',
        };
      }
      return {
        visual: 'scan', failed: true, text: 'Could not confirm. Try again…', accent: RED,
        speak: 'Sorry, I could not confirm that code. Please try again.',
      };
    }
    case 'TAKEN':
      return {
        visual: 'face', mood: 'happy', text: 'Order taken. Going back to the kitchen', sub: 'Enjoy your meal!', accent: GREEN,
        speak: 'Thank you. Enjoy your meal. I am going back to the kitchen.',
      };
    case 'RETURNING':
      return {
        visual: 'face', mood: 'look', text: 'Returning to the kitchen', accent: YELLOW,
        speak: 'Returning to the kitchen.',
      };
    default:
      return { visual: 'face', mood: 'open', text: 'Waiting for order', accent: SOFT };
  }
}

// ------------------------------ the face -------------------------------------
const EYE_Y = 92;
const EYE_X = [118, 282];
const EYE_RX = 38;
const EYE_RY = 62;

// the eyelid is a polygon that covers part of the eye (clipped to the eye shape)
function lidPoints(mood, side, cx) {
  const l = cx - 60;
  const r = cx + 60;
  const top = EYE_Y - 80;
  const inner = side < 0 ? 'r' : 'l';
  const edge = (yIn, yOut) => {
    const yl = inner === 'l' ? yIn : yOut;
    const yr = inner === 'r' ? yIn : yOut;
    return `${l},${top} ${r},${top} ${r},${EYE_Y + yr} ${l},${EYE_Y + yl}`;
  };
  if (mood === 'angry') return edge(-4, -52);     // low at the nose, high at the outside
  if (mood === 'worried') return edge(-56, -14);  // high at the nose, lower at the outside
  if (mood === 'sleepy') return edge(-4, -4);     // half closed
  return edge(-80, -80);                          // no lid
}

const MOUTH = {
  open: 'M160 212 Q200 212 240 212',
  look: 'M158 210 Q200 230 242 210',
  happy: 'M148 202 Q200 248 252 202',
  angry: 'M155 226 Q200 196 245 226',
  worried: 'M165 224 Q200 204 235 224',
  sleepy: 'M178 214 Q200 214 222 214',
};

function Face({ mood }) {
  const isHappy = mood === 'happy';
  return (
    <svg viewBox="0 0 400 250" className="h-full w-auto" style={{ filter: 'drop-shadow(0 0 22px rgba(242,182,50,0.35))' }}>
      <defs>
        {EYE_X.map((cx, i) => (
          <clipPath id={`eyeclip${i}`} key={i}>
            <ellipse cx={cx} cy={EYE_Y} rx={EYE_RX} ry={EYE_RY} />
          </clipPath>
        ))}
      </defs>

      <motion.g
        animate={{ x: mood === 'look' ? [0, 16, 0, -16, 0] : 0 }}
        transition={mood === 'look' ? { repeat: Infinity, duration: 3.4 } : { duration: 0.3 }}
      >
        {EYE_X.map((cx, i) => {
          const side = i === 0 ? -1 : 1;
          if (isHappy) {
            // "^ ^" smiling eyes
            return (
              <path
                key={i}
                d={`M${cx - 36} ${EYE_Y + 28} Q${cx} ${EYE_Y - 58} ${cx + 36} ${EYE_Y + 28}`}
                fill="none" stroke={YELLOW} strokeWidth="20" strokeLinecap="round"
              />
            );
          }
          return (
            <motion.g
              key={i}
              animate={{ scaleY: mood === 'sleepy' ? 1 : [1, 1, 0.08, 1] }}
              transition={mood === 'sleepy' ? { duration: 0.3 } : { repeat: Infinity, duration: 3.8, times: [0, 0.9, 0.95, 1] }}
            >
              <ellipse cx={cx} cy={EYE_Y} rx={EYE_RX} ry={EYE_RY} fill={YELLOW} />
              <g clipPath={`url(#eyeclip${i})`}>
                <polygon fill={BG} points={lidPoints(mood, side, cx)} />
              </g>
            </motion.g>
          );
        })}
      </motion.g>

      <motion.path
        fill="none" stroke={YELLOW} strokeWidth="14" strokeLinecap="round"
        initial={{ d: MOUTH[mood] || MOUTH.open }} animate={{ d: MOUTH[mood] || MOUTH.open }} transition={{ duration: 0.35 }}
      />
    </svg>
  );
}

// ------------------------- QR scanning picture --------------------------------
function ScanPicture({ color, failed }) {
  return (
    <div className="relative h-full aspect-square max-h-[52vh] flex items-center justify-center">
      <QrCode className="w-full h-full" strokeWidth={1.4} style={{ color }} />
      {failed ? (
        <motion.div
          initial={{ scale: 0.4, opacity: 0 }} animate={{ scale: 1, opacity: 1 }}
          className="absolute inset-0 flex items-center justify-center"
        >
          <X className="w-3/5 h-3/5" strokeWidth={2.2} style={{ color: RED, filter: `drop-shadow(0 0 12px ${BG})` }} />
        </motion.div>
      ) : (
        <motion.div
          className="absolute left-[6%] right-[6%] h-1 rounded"
          style={{ background: color, boxShadow: `0 0 14px ${color}` }}
          animate={{ top: ['8%', '90%', '8%'] }}
          transition={{ repeat: Infinity, duration: 2.2, ease: 'easeInOut' }}
        />
      )}
    </div>
  );
}

// ---------------------- container opening picture -----------------------------
function ContainerPicture({ color }) {
  const slats = Array.from({ length: 8 }, (_, i) => 40 + i * 20);
  return (
    <svg viewBox="0 0 240 220" className="h-full w-auto max-h-[52vh]">
      <defs>
        <clipPath id="doorOpening"><rect x="30" y="36" width="180" height="168" /></clipPath>
      </defs>
      {/* inside the container: the plate */}
      <rect x="30" y="36" width="180" height="168" fill={PANEL} />
      <circle cx="120" cy="150" r="42" fill={SOFT} />
      <circle cx="120" cy="150" r="28" fill="none" stroke={color} strokeWidth="4" />
      {/* roller door that lifts up */}
      <g clipPath="url(#doorOpening)">
        <motion.g animate={{ y: [0, -170, -170, 0] }} transition={{ repeat: Infinity, duration: 4.5, times: [0, 0.4, 0.85, 1], ease: 'easeInOut' }}>
          {slats.map((y) => (
            <rect key={y} x="32" y={y} width="176" height="14" rx="2" fill={YELLOW} />
          ))}
        </motion.g>
      </g>
      {/* frame */}
      <rect x="14" y="10" width="212" height="28" rx="3" fill={color} />
      <rect x="14" y="10" width="16" height="196" fill={color} />
      <rect x="210" y="10" width="16" height="196" fill={color} />
      <rect x="14" y="204" width="212" height="8" rx="3" fill={color} />
    </svg>
  );
}

// ------------------------- small status icons ---------------------------------
function BatteryIcon({ percent, low }) {
  const color = low ? RED : SOFT;
  const p = percent === null ? 0 : Math.max(0, Math.min(100, percent));
  return (
    <svg viewBox="0 0 64 30" className={`h-8 w-auto ${low ? 'animate-pulse' : ''}`}>
      <rect x="2" y="2" width="52" height="26" rx="5" fill="none" stroke={color} strokeWidth="3" />
      <rect x="55" y="10" width="6" height="10" rx="2" fill={color} />
      <rect x="6" y="6" width={Math.max(0, (44 * p) / 100)} height="18" rx="2" fill={color} />
    </svg>
  );
}

export default function RobotFace() {
  const [user, setUser] = useState(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loginError, setLoginError] = useState('');

  const [data, setData] = useState({});
  const [loaded, setLoaded] = useState(false);       // first answer from the database has arrived
  const [override, setOverride] = useState(null);    // { type: 'OPEN'|'TAKEN'|'FAIL', since, reason, sawLoad }
  const [audioOn, setAudioOn] = useState(false);     // browsers need one tap before they allow speech

  const lastScanRef = useRef(undefined);
  const lastOrderRef = useRef(undefined);
  const phaseRef = useRef('CONNECTING');
  const wakeRef = useRef(null);

  // ---- auth ----
  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (currentUser) => {
      setUser(currentUser);
      setAuthLoading(false);
    });
    return () => unsubscribe();
  }, []);

  // ---- live data (with an HTTPS backup in case the live connection is blocked) ----
  useEffect(() => {
    if (!user) return undefined;
    let cancelled = false;
    let alive = false;
    const apply = (val) => { setData(val || {}); setLoaded(true); };

    const unsub = onValue(
      ref(db, 'robotStatus'),
      (snap) => { alive = true; apply(snap.val()); },
      (err) => console.error('robotStatus read failed:', err)
    );

    const poll = async () => {
      if (cancelled || alive) return;
      try {
        const token = await auth.currentUser.getIdToken();
        const base = String(db.app.options.databaseURL || '').replace(/\/$/, '');
        const res = await fetch(`${base}/robotStatus.json?auth=${encodeURIComponent(token)}`);
        if (res.ok && !cancelled && !alive) apply(await res.json());
      } catch (err) {
        console.error('HTTPS read failed:', err);
      }
    };
    const t0 = setTimeout(poll, 2500);
    const iv = setInterval(poll, 3000);

    return () => { cancelled = true; clearTimeout(t0); clearInterval(iv); unsub(); };
  }, [user]);

  // Admin "weight override": FOOD = pretend a plate is on the tray, NONE = pretend the tray is empty, otherwise the real sensor
  const weightOverride = data.weightOverride === 'FOOD' || data.weightOverride === 'NONE' ? data.weightOverride : '';
  const rawWeight = Number(data.currentWeight) || 0;
  const weight = weightOverride === 'FOOD' ? Math.max(rawWeight, 250) : weightOverride === 'NONE' ? 0 : rawWeight;
  const battery = data.battery === undefined || data.battery === null ? null : Number(data.battery);
  const table = data.assignedTable && data.assignedTable !== 'None' ? data.assignedTable : '';

  // ---- react to a new QR scan result / a new dispatch ----
  useEffect(() => {
    if (!loaded) return;
    const scan = data.scan || {};
    const scanAt = scan.at || 0;
    const orderId = data.currentOrderId || '';

    if (lastScanRef.current === undefined) {
      // first load: remember what is already there, do not replay it
      lastScanRef.current = scanAt;
      lastOrderRef.current = orderId;
      return;
    }

    if (orderId !== lastOrderRef.current) {
      lastOrderRef.current = orderId;
      setOverride(null); // a new delivery starts from a clean slate
    }

    if (scanAt && scanAt !== lastScanRef.current) {
      lastScanRef.current = scanAt;
      const now = Date.now();
      if (String(scan.result).toUpperCase() === 'OK') {
        setOverride({ type: 'OPEN', since: now, sawLoad: weight >= LOAD_PRESENT_G });
      } else {
        // a stray scan while the box is open must not hide the "please take your order" message
        setOverride((prev) => (prev && (prev.type === 'OPEN' || prev.type === 'TAKEN')
          ? prev
          : { type: 'FAIL', since: now, reason: scan.reason }));
      }
    }
  }, [data, loaded, weight]);

  // ---- container open: wait until the plate has really been lifted off the tray ----
  useEffect(() => {
    if (!override || override.type !== 'OPEN') return undefined;
    if (weight >= LOAD_PRESENT_G && !override.sawLoad) {
      setOverride((o) => (o && o.type === 'OPEN' ? { ...o, sawLoad: true } : o));
      return undefined;
    }
    if (override.sawLoad && weight < LOAD_GONE_G) {
      const t = setTimeout(
        () => setOverride((o) => (o && o.type === 'OPEN' ? { type: 'TAKEN', since: Date.now() } : o)),
        TAKEN_CONFIRM_MS
      );
      return () => clearTimeout(t);
    }
    return undefined;
  }, [override, weight]);

  // ---- temporary screens clear themselves ----
  useEffect(() => {
    if (!override) return undefined;
    const ms = { FAIL: FAIL_SHOW_MS, OPEN: OPEN_MAX_MS, TAKEN: TAKEN_SHOW_MS }[override.type];
    if (!ms) return undefined; // DONE stays until the next delivery
    // after "order taken" the order is finished: whatever the status says, the robot is on its way back
    const t = setTimeout(
      () => setOverride(override.type === 'TAKEN' ? { type: 'DONE', since: Date.now() } : null),
      ms
    );
    return () => clearTimeout(t);
  }, [override?.type, override?.since]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- which stage is the robot in? ----
  const phase = useMemo(() => {
    if (!loaded) return 'CONNECTING';
    if (override?.type === 'FAIL') return 'SCAN_FAIL';
    if (override?.type === 'OPEN') return 'OPEN';
    if (override?.type === 'TAKEN') return 'TAKEN';
    let base = baseFromStatus(data.status);
    if (override?.type === 'DONE' && base !== 'IDLE') base = 'RETURNING';
    if (data.roadblock === true && (base === 'MOVING' || base === 'RETURNING')) return 'BLOCKED';
    // the kitchen pressed "Mark ready" for a table and the robot has not been dispatched yet
    if (base === 'IDLE' && data.selectedTable) return 'SELECTED';
    return base;
  }, [loaded, override, data.status, data.roadblock, data.selectedTable]);
  phaseRef.current = phase;

  const lowBattery = battery !== null && battery <= LOW_BATTERY;
  const shownTable = phase === 'SELECTED' ? data.selectedTable : table;
  const copy = copyFor(phase, shownTable, override?.reason);
  // a tired face while idle and low on power
  const mood = phase === 'IDLE' && lowBattery ? 'sleepy' : copy.mood;

  // ---- voice ----
  const speak = useCallback((text) => {
    if (!text || !('speechSynthesis' in window)) return;
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.pitch = 1.0;
    u.rate = 0.9;
    u.lang = 'en-US';
    window.speechSynthesis.speak(u);
  }, []);

  // announce when the stage (or table, or failure reason) changes; repeat only for stages that need it
  const speakKey = `${phase}|${shownTable}|${override?.reason || ''}|${override?.since || ''}`;
  useEffect(() => {
    if (!user || !audioOn || !copy.speak) return undefined;
    speak(copy.speak);
    if (!copy.repeatMs) return undefined;
    const iv = setInterval(() => speak(copy.speak), copy.repeatMs);
    return () => clearInterval(iv);
  }, [speakKey, audioOn, user]); // eslint-disable-line react-hooks/exhaustive-deps

  // battery warning every 2 minutes, but never over an important message
  useEffect(() => {
    if (!user || !audioOn || !lowBattery) return undefined;
    const iv = setInterval(() => {
      if (['ARRIVED', 'OPEN', 'SCAN_FAIL', 'BLOCKED'].includes(phaseRef.current)) return;
      speak('Battery low. Please charge me soon.');
    }, 120000);
    return () => clearInterval(iv);
  }, [lowBattery, audioOn, user, speak]);

  // keep the phone screen awake while it is the robot's face
  useEffect(() => {
    if (!user || !audioOn || !('wakeLock' in navigator)) return undefined;
    let stopped = false;
    const request = async () => {
      try {
        const lock = await navigator.wakeLock.request('screen');
        if (stopped) { lock.release(); return; }
        wakeRef.current = lock;
      } catch (err) { /* not supported or denied: ignore */ }
    };
    const onVisible = () => { if (document.visibilityState === 'visible') request(); };
    request();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      stopped = true;
      document.removeEventListener('visibilitychange', onVisible);
      if (wakeRef.current) { wakeRef.current.release().catch(() => {}); wakeRef.current = null; }
    };
  }, [user, audioOn]);

  // ---- wifi indicator ----
  const [online, setOnline] = useState(typeof navigator === 'undefined' ? true : navigator.onLine);
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => { window.removeEventListener('online', on); window.removeEventListener('offline', off); };
  }, []);

  // ---- no buttons: the first touch anywhere on the screen turns the voice on (browsers require a touch) ----
  useEffect(() => {
    if (!user || audioOn) return undefined;
    const enable = () => setAudioOn(true);
    window.addEventListener('pointerdown', enable, { once: true });
    return () => window.removeEventListener('pointerdown', enable);
  }, [user, audioOn]);

  // ---- hidden sign-out: hold the battery/wifi corner for 3 seconds ----
  const holdRef = useRef(null);
  const startHold = () => {
    clearTimeout(holdRef.current);
    holdRef.current = setTimeout(() => { handleLock(); }, SIGN_OUT_HOLD_MS);
  };
  const stopHold = () => clearTimeout(holdRef.current);
  useEffect(() => () => clearTimeout(holdRef.current), []);

  const handleLogin = async (e) => {
    e.preventDefault();
    setLoginError('');
    try {
      await signInWithEmailAndPassword(auth, email, password);
      setAudioOn(true); // the login tap counts as the user gesture speech needs
    } catch (err) {
      console.error(err);
      setLoginError('Invalid Email or Password.');
    }
  };

  const handleLock = async () => {
    setAudioOn(false);
    window.speechSynthesis?.cancel();
    setOverride(null);
    setLoaded(false);
    lastScanRef.current = undefined;
    lastOrderRef.current = undefined;
    await signOut(auth);
  };

  const fonts = (
    <style>{`
      @import url('https://fonts.googleapis.com/css2?family=Alfa+Slab+One&family=Oswald:wght@400;500;600&display=swap');
      .f-slab { font-family: 'Alfa Slab One', Georgia, serif; font-weight: 400; }
      .f-cond { font-family: 'Oswald', 'Arial Narrow', sans-serif; }
    `}</style>
  );

  if (authLoading) {
    return (
      <div className="w-screen h-screen flex items-center justify-center" style={{ background: BG, color: YELLOW }}>
        {fonts}
        <RefreshCw className="w-8 h-8 animate-spin" />
      </div>
    );
  }

  // ================= LOGIN SCREEN =================
  if (!user) {
    return (
      <div className="w-screen h-screen text-white flex items-center justify-center p-6" style={{ background: BG }}>
        {fonts}
        <motion.div
          initial={{ opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
          className="border-t-4 p-6 w-full max-w-sm space-y-5"
          style={{ borderColor: YELLOW, background: PANEL }}
        >
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-full flex items-center justify-center" style={{ background: YELLOW, color: BG }}>
              <Bot className="w-5 h-5" />
            </div>
            <div>
              <h1 className="f-slab text-xl leading-none">ROBOT DISPLAY</h1>
              <p className="f-cond uppercase tracking-widest text-[11px] text-white/60 mt-1">Staff login</p>
            </div>
          </div>

          {loginError && (
            <div className="p-3 bg-[#d92b2b]/20 border border-[#d92b2b]/50 text-sm text-center">{loginError}</div>
          )}

          <form onSubmit={handleLogin} className="space-y-4">
            <div>
              <label className="f-cond uppercase tracking-widest text-[11px] text-white/70 block mb-1">Email</label>
              <div className="relative">
                <Mail className="w-4 h-4 text-white/40 absolute left-3 top-3" />
                <input
                  type="email"
                  required
                  autoComplete="username"
                  placeholder="staff@example.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="w-full border border-white/20 pl-9 pr-3 py-2.5 text-sm text-white placeholder-white/30 focus:outline-none focus:border-[#f2b632]"
                  style={{ background: BG }}
                />
              </div>
            </div>

            <div>
              <label className="f-cond uppercase tracking-widest text-[11px] text-white/70 block mb-1">Password</label>
              <div className="relative">
                <Lock className="w-4 h-4 text-white/40 absolute left-3 top-3" />
                <input
                  type="password"
                  required
                  autoComplete="current-password"
                  placeholder="••••••••"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full border border-white/20 pl-9 pr-3 py-2.5 text-sm text-white placeholder-white/30 focus:outline-none focus:border-[#f2b632]"
                  style={{ background: BG }}
                />
              </div>
            </div>

            <button
              type="submit"
              className="w-full py-3 f-cond uppercase tracking-widest text-sm hover:brightness-110 transition"
              style={{ background: YELLOW, color: BG }}
            >
              Unlock display
            </button>
          </form>
        </motion.div>
      </div>
    );
  }

  // ================= ROBOT FACE (output only) =================
  const wifiOk = online && loaded;

  return (
    <div className="fixed inset-0 w-screen h-screen flex flex-col overflow-hidden select-none z-50" style={{ background: BG, color: '#fff' }}>
      {fonts}

      {/* top bar: battery + wifi (hold 3 s to sign out), speaker-off hint on the right */}
      <div className="flex items-center justify-between px-5 pt-4 shrink-0">
        <div
          className="flex items-center gap-4"
          onPointerDown={startHold}
          onPointerUp={stopHold}
          onPointerLeave={stopHold}
          onPointerCancel={stopHold}
          style={{ touchAction: 'none' }}
        >
          <div className="flex items-center gap-2">
            <BatteryIcon percent={battery} low={lowBattery} />
            <span className="f-cond text-lg" style={{ color: lowBattery ? RED : SOFT }}>
              {battery === null ? '' : `${battery}%`}
            </span>
          </div>
          {wifiOk
            ? <Wifi className="w-8 h-8" style={{ color: SOFT }} />
            : <WifiOff className="w-8 h-8 animate-pulse" style={{ color: RED }} />}
          {lowBattery && (
            <span className="f-cond uppercase tracking-widest text-sm animate-pulse" style={{ color: RED }}>Battery low</span>
          )}
          {weightOverride && (
            <span className="f-cond uppercase tracking-widest text-xs" style={{ color: YELLOW }}>Manual override</span>
          )}
        </div>

        {!audioOn && <VolumeX className="w-7 h-7 animate-pulse" style={{ color: YELLOW }} />}
      </div>

      {/* picture */}
      <div className="flex-1 min-h-0 flex items-center justify-center py-2">
        <AnimatePresence mode="wait">
          <motion.div
            key={`${copy.visual}|${copy.failed ? 'x' : ''}`}
            initial={{ opacity: 0, scale: 0.96 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
            className="h-full flex items-center justify-center"
          >
            {copy.visual === 'scan' && <ScanPicture color={copy.accent} failed={copy.failed} />}
            {copy.visual === 'container' && <ContainerPicture color={copy.accent} />}
            {copy.visual === 'face' && <Face mood={mood} />}
          </motion.div>
        </AnimatePresence>
      </div>

      {/* caption */}
      <div className="shrink-0 px-6 pb-5 text-center" style={{ minHeight: '22vh' }}>
        <AnimatePresence mode="wait">
          <motion.div
            key={`${phase}|${override?.reason || ''}`}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
          >
            <p className="f-cond font-medium leading-tight" style={{ color: copy.accent, fontSize: 'clamp(1.6rem, 7vh, 3.2rem)' }}>
              {copy.text}
            </p>
            {copy.sub && (
              <p className="f-cond leading-tight mt-1 opacity-80" style={{ fontSize: 'clamp(1.1rem, 4.4vh, 2rem)' }}>{copy.sub}</p>
            )}
          </motion.div>
        </AnimatePresence>
      </div>
    </div>
  );
}