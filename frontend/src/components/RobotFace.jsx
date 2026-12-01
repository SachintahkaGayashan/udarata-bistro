import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { db, auth } from '../firebase';
import { ref, onValue } from 'firebase/database';
import { signInWithEmailAndPassword, signOut, onAuthStateChanged } from 'firebase/auth';
import { Lock, Mail, Battery, BatteryLow, MapPin, Volume2, Bot, RefreshCw, QrCode, Check, X, Ban } from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';

// ---------------------------------------------------------------------------
// SmartBistro robot face
// Runs on the phone mounted on the robot: it is the robot's face, screen and speaker.
// It only READS /robotStatus and works out what the robot is doing from that data:
//
//   robotStatus/status         IDLE | DELIVERING | ARRIVED | RETURNING   (NodeMCU / Admin Panel write this)
//   robotStatus/assignedTable  "Table 03"
//   robotStatus/currentOrderId set by the Admin Panel when the robot is dispatched
//   robotStatus/roadblock      true while the ultrasonic sensor sees an obstacle
//   robotStatus/currentWeight  grams from the load cell
//   robotStatus/battery        percent
//   robotStatus/scan           { result: 'OK'|'FAIL', reason, at }  (written by backend/server.js after each QR scan)
// ---------------------------------------------------------------------------

const YELLOW = '#f2b632';
const BG = '#1a0e08';
const PANEL = '#2a1810';
const RED = '#ff6b5e';
const GREEN = '#4caf50';

const LOW_BATTERY = 20;          // % : warning starts
const LOAD_PRESENT_G = 100;      // grams : a plate is on the tray
const LOAD_GONE_G = 40;          // grams : the plate has been taken
const TAKEN_CONFIRM_MS = 1500;   // weight must stay low this long before we say "order taken"
const FAIL_SHOW_MS = 7000;       // how long "try again" stays on screen
const OPEN_MAX_MS = 60000;       // give up waiting for the plate to be taken
const TAKEN_SHOW_MS = 8000;      // how long "order taken" stays before the face shows the return trip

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

// What the face shows and says for every stage
function copyFor(phase, table, reason) {
  const say = spokenTable(table);
  switch (phase) {
    case 'CONNECTING':
      return { title: 'Starting', text: 'Connecting to the kitchen…', mood: 'sleepy', accent: YELLOW };
    case 'IDLE':
      return { title: 'Ready', text: 'Waiting for orders', mood: 'open', accent: YELLOW };
    case 'MOVING':
      return {
        title: 'On my way', text: `Delivering to ${table}`, mood: 'look', accent: YELLOW,
        speak: `Delivering an order to ${say}. Please make way.`,
      };
    case 'BLOCKED':
      return {
        title: 'Path blocked', text: 'Excuse me, the road is blocked. Please move away.', mood: 'angry', accent: RED,
        speak: 'Excuse me. The road is blocked. Please move away.', repeatMs: 10000,
      };
    case 'ARRIVED':
      return {
        title: "I'm here!", text: 'Please scan the QR code from your receipt email in front of my camera.',
        mood: 'open', accent: YELLOW, showScan: true,
        speak: `Hello! Your order has arrived at ${say}. Please show the QR code from your receipt email to my camera to open the container.`,
        repeatMs: 25000,
      };
    case 'OPEN':
      return {
        title: 'QR confirmed', text: 'The container is open. Please take your order.', mood: 'happy', accent: GREEN,
        speak: 'QR code confirmed. The container is open. Please take your order.', repeatMs: 15000,
      };
    case 'SCAN_FAIL': {
      const R = String(reason || '').toUpperCase();
      if (R === 'USED') {
        return {
          title: 'Try again', text: 'This code has already been used.', mood: 'worried', accent: RED, showScan: true,
          speak: 'This code has already been used. Please ask the staff for help.',
        };
      }
      if (R === 'EXPIRED') {
        return {
          title: 'Try again', text: 'This code has expired. Please ask the staff for help.', mood: 'worried', accent: RED,
          speak: 'This code has expired. Please ask the staff for help.',
        };
      }
      if (R === 'FINISHED') {
        return {
          title: 'Not needed', text: 'This order has already been delivered.', mood: 'worried', accent: RED,
          speak: 'This order has already been delivered.',
        };
      }
      return {
        title: 'Try again', text: 'Sorry, I could not confirm that code. Please try again.', mood: 'worried', accent: RED, showScan: true,
        speak: 'Sorry, I could not confirm that code. Please try again.',
      };
    }
    case 'TAKEN':
      return {
        title: 'Enjoy your meal!', text: 'Order taken. Heading back to the kitchen.', mood: 'happy', accent: GREEN,
        speak: 'Thank you. Enjoy your meal. I am going back to the kitchen.',
      };
    case 'RETURNING':
      return {
        title: 'Heading back', text: 'Returning to the kitchen', mood: 'look', accent: YELLOW,
        speak: 'Returning to the kitchen.',
      };
    default:
      return { title: 'Ready', text: 'Waiting for orders', mood: 'open', accent: YELLOW };
  }
}

// ------------------------------- eyes ---------------------------------------
function Eye({ side, mood }) {
  // side: -1 left eye, 1 right eye
  if (mood === 'happy') {
    // "^ ^" smiling eyes
    return (
      <motion.svg
        key="happy" initial={{ scale: 0.6, opacity: 0 }} animate={{ scale: 1, opacity: 1 }}
        width="84" height="112" viewBox="0 0 84 112" style={{ filter: 'drop-shadow(0 0 18px rgba(242,182,50,0.55))' }}
      >
        <path d="M10 82 Q42 18 74 82" fill="none" stroke={YELLOW} strokeWidth="18" strokeLinecap="round" />
      </motion.svg>
    );
  }

  const sleepy = mood === 'sleepy';
  const angry = mood === 'angry';
  const worried = mood === 'worried';
  // eyelid: slopes down toward the nose for angry, away from it for worried, flat and low for sleepy
  const lidRotate = angry ? -20 * side : worried ? 20 * side : 0;
  const lidHeight = sleepy ? '58%' : angry || worried ? '48%' : '0%';

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{
        opacity: 1,
        x: mood === 'look' ? [0, 10, 0, -10, 0] : 0,
        scaleY: sleepy ? 1 : [1, 1, 0.08, 1],
      }}
      transition={{
        opacity: { duration: 0.3 },
        x: mood === 'look' ? { repeat: Infinity, duration: 3.2 } : { duration: 0.3 },
        scaleY: sleepy ? { duration: 0.3 } : { repeat: Infinity, duration: 3.8, times: [0, 0.9, 0.95, 1] },
      }}
      className="relative w-16 h-28 rounded-full overflow-hidden"
      style={{ background: YELLOW, boxShadow: '0 0 36px rgba(242,182,50,0.45)' }}
    >
      <motion.div
        className="absolute"
        style={{ left: '-30%', top: '-8%', width: '160%', background: BG, transformOrigin: 'center top' }}
        animate={{ rotate: lidRotate, height: lidHeight }}
        transition={{ duration: 0.35 }}
      />
    </motion.div>
  );
}

function Eyes({ mood }) {
  return (
    <div className="flex gap-12 items-center justify-center h-28">
      <Eye side={-1} mood={mood} />
      <Eye side={1} mood={mood} />
    </div>
  );
}

// Little camera-guide: a QR box with a scanning line
function ScanGuide({ color }) {
  return (
    <div className="relative w-24 h-24 shrink-0 border-2 flex items-center justify-center" style={{ borderColor: color }}>
      <QrCode className="w-14 h-14" style={{ color }} />
      <motion.div
        className="absolute left-0 right-0 h-0.5"
        style={{ background: color, boxShadow: `0 0 8px ${color}` }}
        animate={{ top: ['6%', '92%', '6%'] }}
        transition={{ repeat: Infinity, duration: 2.2, ease: 'easeInOut' }}
      />
    </div>
  );
}

function PhaseIcon({ phase, color }) {
  const cls = 'w-7 h-7';
  if (phase === 'OPEN' || phase === 'TAKEN') return <Check className={cls} style={{ color }} />;
  if (phase === 'SCAN_FAIL') return <X className={cls} style={{ color }} />;
  if (phase === 'BLOCKED') return <Ban className={cls} style={{ color }} />;
  return null;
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

  const weight = Number(data.currentWeight) || 0;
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
    return base;
  }, [loaded, override, data.status, data.roadblock]);
  phaseRef.current = phase;

  const lowBattery = battery !== null && battery <= LOW_BATTERY;
  const copy = copyFor(phase, table, override?.reason);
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
  const speakKey = `${phase}|${table}|${override?.reason || ''}|${override?.since || ''}`;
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

  // ================= LANDSCAPE ROBOT FACE =================
  const batteryColor = lowBattery ? RED : YELLOW;
  const showTable = table && ['MOVING', 'BLOCKED', 'ARRIVED', 'OPEN', 'SCAN_FAIL', 'TAKEN'].includes(phase);

  return (
    <div
      className="fixed inset-0 w-screen h-screen text-white flex items-center justify-between px-6 py-4 gap-4 overflow-hidden select-none z-50"
      style={{ background: BG }}
    >
      {fonts}

      {/* One tap is needed after a page reload before the browser allows the voice */}
      {!audioOn && (
        <button
          onClick={() => { setAudioOn(true); }}
          className="absolute inset-0 z-50 flex flex-col items-center justify-center gap-3"
          style={{ background: 'rgba(26,14,8,0.94)' }}
        >
          <Volume2 className="w-12 h-12" style={{ color: YELLOW }} />
          <span className="f-slab text-3xl" style={{ color: YELLOW }}>TAP TO START</span>
          <span className="f-cond uppercase tracking-widest text-xs text-white/60">Turns on the robot voice and keeps the screen awake</span>
        </button>
      )}

      {/* LEFT: robot id & battery */}
      <div className="flex flex-col justify-center gap-3 w-36 shrink-0">
        <div className="flex items-center gap-2 px-3 py-2" style={{ background: PANEL }}>
          <span className="w-2.5 h-2.5 rounded-full animate-pulse" style={{ background: GREEN }} />
          <span className="f-cond uppercase tracking-widest text-sm">AGV-01</span>
        </div>

        <div
          className={`flex items-center gap-2 px-3 py-2 ${lowBattery ? 'animate-pulse' : ''}`}
          style={{ background: PANEL, color: batteryColor }}
        >
          {lowBattery ? <BatteryLow className="w-5 h-5" /> : <Battery className="w-5 h-5" />}
          <span className="f-cond text-base font-medium">{battery === null ? '—' : `${battery}%`}</span>
        </div>
        {lowBattery && (
          <p className="f-cond uppercase tracking-widest text-[11px] -mt-1 px-1" style={{ color: RED }}>Battery low</p>
        )}

        <button
          onClick={handleLock}
          className="f-cond uppercase tracking-widest text-[11px] text-white/40 hover:text-white/80 underline text-left px-1"
        >
          Lock session
        </button>
      </div>

      {/* CENTER: eyes & table */}
      <div className="flex flex-col items-center justify-center gap-5 flex-1 min-w-0">
        <Eyes mood={mood} />

        <div className="h-11 flex items-center">
          {showTable ? (
            <div className="flex items-center gap-2 px-6 py-2 f-slab text-2xl" style={{ background: copy.accent, color: BG }}>
              <MapPin className="w-5 h-5" />
              <span>{table}</span>
            </div>
          ) : (
            <span className="f-cond uppercase tracking-[0.3em] text-sm text-white/40">SmartBistro</span>
          )}
        </div>
      </div>

      {/* RIGHT: message */}
      <div className="flex flex-col justify-center gap-3 w-72 shrink-0">
        <AnimatePresence mode="wait">
          <motion.div
            key={`${phase}|${override?.reason || ''}`}
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
            className="border-l-4 p-4 space-y-2"
            style={{ borderColor: copy.accent, background: PANEL }}
          >
            <div className="flex items-center gap-2">
              <PhaseIcon phase={phase} color={copy.accent} />
              <p className="f-cond uppercase tracking-widest text-sm" style={{ color: copy.accent }}>{copy.title}</p>
            </div>
            <div className="flex items-center gap-3">
              {copy.showScan && <ScanGuide color={copy.accent} />}
              <p className="f-cond text-xl leading-snug">{copy.text}</p>
            </div>
          </motion.div>
        </AnimatePresence>

        <button
          onClick={() => speak(copy.speak || copy.text)}
          className="w-full py-3 border border-white/25 hover:border-[#f2b632] f-cond uppercase tracking-widest text-xs flex items-center justify-center gap-2 transition-colors active:scale-95"
        >
          <Volume2 className="w-4 h-4" style={{ color: YELLOW }} /> Replay voice
        </button>
      </div>
    </div>
  );
}