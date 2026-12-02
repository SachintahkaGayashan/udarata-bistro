import React, { useState, useEffect } from 'react';
import { ShoppingBag, Plus, Minus, Check, X, Utensils, Search, AlertCircle, Star, Lock, QrCode, Bot, Leaf, ChevronUp } from 'lucide-react';
import { getDatabase, ref, push, set, onValue } from 'firebase/database';
import { motion, AnimatePresence } from 'framer-motion';
import emailjs from '@emailjs/browser';

// ---- Auto-reply email (EmailJS) ------------------------------------------
// Fill these three values from your EmailJS dashboard (emailjs.com).
// While they still say YOUR_..., sign-ups are saved but no email is sent.
const EMAILJS = {
  serviceId: 'service_cp5huxt',
  templateId: 'template_4i4o0km',
  publicKey: 'WuIBvxtfI0z6rdMRI',
  receiptTemplateId: 'template_gkixd3o',
};
const emailConfigured = ['serviceId', 'templateId', 'publicKey'].every(k => !EMAILJS[k].startsWith('YOUR_'));
const receiptConfigured = ['serviceId', 'receiptTemplateId', 'publicKey'].every(k => !EMAILJS[k].startsWith('YOUR_'));
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// ---- Container-unlock QR -------------------------------------------------
// A random secret is made in the browser for every order. Only its SHA-256 hash
// is saved in the database (orderLocks/<orderId>); the secret itself goes only
// into the QR code in the customer's receipt email.
// ---- Receipt email: item rows with a small food picture ----------------------
// Everything that goes into the email HTML is escaped, because notes are typed by customers.
const escHtml = (v) => String(v ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const emailImgUrl = (url) => {
  let u = String(url || '').trim();
  if (!u) return '';
  if (u.startsWith('/')) u = `${window.location.origin}${u}`;   // dish photo stored on this site
  if (!/^https:\/\//i.test(u)) return '';                        // only https pictures
  // Cloudinary: ask for a small square JPG so the email stays light
  if (u.includes('res.cloudinary.com') && u.includes('/upload/')) {
    u = u.replace('/upload/', '/upload/w_160,h_160,c_fill,q_auto,f_jpg/');
  }
  return u;
};
const buildItemsHtml = (items) =>
  '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;">' +
  items.map(it => {
    const img = emailImgUrl(it.image);
    const line = Number(it.price) * Number(it.qty);
    return '<tr>' +
      `<td width="76" style="padding:10px 12px 10px 0;vertical-align:top;border-bottom:1px dashed #d8cdb8;">${
        img ? `<img src="${escHtml(img)}" width="64" height="64" alt="${escHtml(it.name)}" style="display:block;width:64px;height:64px;border:0;border-radius:8px;" />` : ''
      }</td>` +
      `<td style="padding:10px 8px 10px 0;vertical-align:top;font-size:14px;line-height:1.5;border-bottom:1px dashed #d8cdb8;"><strong>${escHtml(it.qty)} &times; ${escHtml(it.name)}</strong>${
        it.note ? `<br /><span style="font-size:12px;color:#d92b2b;font-style:italic;">Note: ${escHtml(it.note)}</span>` : ''
      }</td>` +
      `<td style="padding:10px 0;vertical-align:top;text-align:right;white-space:nowrap;font-size:14px;border-bottom:1px dashed #d8cdb8;">LKR ${escHtml(line)}</td>` +
    '</tr>';
  }).join('') +
  '</table>';

const randomHex = (bytes) =>
  Array.from(crypto.getRandomValues(new Uint8Array(bytes)), b => b.toString(16).padStart(2, '0')).join('');
const sha256Hex = async (text) => {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf), b => b.toString(16).padStart(2, '0')).join('');
};

// ---- Site pictures --------------------------------------------------------
// Put your own pictures in frontend/public/site/ with exactly these names.
// If a file is missing, the page falls back to a dish photo from the menu.
const SITE_IMG = {
  hero: '/site/hero.jpg',      // round picture in the top banner (square, 1000 x 1000)
  tile1: '/site/tile-1.jpg',   // tall tile on the left (portrait, 900 x 1200)
  tile2: '/site/tile-2.jpg',   // small tile, top right (landscape, 800 x 600)
  tile3: '/site/tile-3.jpg',   // small tile, bottom right (landscape, 800 x 600)
  about: '/site/about.jpg',    // About us picture (landscape 4:3, 1200 x 900)
};
function SiteImg({ src, fallback, ...props }) {
  const [failed, setFailed] = useState(false);
  return <img src={failed ? fallback : src} onError={() => setFailed(true)} {...props} />;
}

// Customers use phones, and on many phones Firebase's live connection is slow or never answers.
// So customer writes go out as plain HTTPS requests (fast and reliable). Only if the network itself fails
// (not if the database refuses the write) the Firebase SDK is used as a second try.
// The database rules apply exactly the same way to both.
const restPut = async (path, value) => {
  const url = String(getDatabase().app.options.databaseURL || '').replace(/\/$/, '');
  const r = await fetch(`${url}/${path}.json`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(value),
  });
  if (!r.ok) {
    const err = new Error(`Write refused (${r.status})`);
    err.refused = true;
    throw err;
  }
};
const dbWrite = async (path, value) => {
  try {
    await restPut(path, value);
  } catch (e) {
    if (e.refused) throw e;
    await set(ref(getDatabase(), path), value);
  }
};

const DEFAULT_CATEGORIES = ['Mains', 'Appetizers', 'Desserts', 'Beverages'];
// old menu data may say 'Desert'; always show the correct spelling
const catOf = (i) => (String(i.category || '').trim().toLowerCase() === 'desert' ? 'Desserts' : i.category);
const TABLES = ['Table 01', 'Table 02', 'Table 03', 'Table 04', 'Table 05', 'Table 06'];

const NAV = [
  { id: 'home', label: 'Home' },
  { id: 'menu', label: 'Menu' },
  { id: 'my-orders', label: 'Orders' },
  { id: 'reviews', label: 'Reviews' },
  { id: 'about', label: 'About' },
  { id: 'contact', label: 'Contact' },
];

const FALLBACK_IMG = 'https://images.unsplash.com/photo-1546069901-ba9599a7e63c?auto=format&fit=crop&w=800&q=80';

const PATTERN = `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='90' height='90' viewBox='0 0 90 90' fill='none' stroke='%23e3a41c' stroke-width='2' stroke-linecap='round'%3E%3Ccircle cx='14' cy='16' r='6'/%3E%3Cpath d='M58 12v14M52 12v8a6 6 0 0 0 12 0v-8'/%3E%3Cpath d='M20 60l10 10M30 60L20 70'/%3E%3Crect x='62' y='56' width='16' height='12' rx='4'/%3E%3Ccircle cx='46' cy='46' r='2'/%3E%3C/svg%3E")`;

// Tags come only from what the admin saved on the dish (no guessing from the text),
// so removing a tag in the admin panel really removes it here.
const getTags = (item) => {
  const raw = Array.isArray(item.tags) ? item.tags : typeof item.tags === 'string' ? item.tags.split(',') : [];
  return [...new Set(raw.map(t => String(t).trim().toLowerCase()).filter(Boolean))];
};

const tagStyle = (tag) => {
  if (tag === 'veg' || tag === 'vegan') return 'bg-[#2e7d32]/15 text-[#2e7d32]';
  if (tag === 'spicy') return 'bg-[#d92b2b]/15 text-[#d92b2b]';
  return 'bg-[#f2b632]/40 text-[#3a1a0b]';
};

const STEPS = ['Received', 'Preparing', 'Ready', 'On the way', 'Served'];

const getStage = (status) => {
  const s = String(status || 'PENDING').toUpperCase();
  if (s.includes('SERVED') || s.includes('COMPLETED')) return 4;
  if (s.includes('CONFIRMED') || s.includes('DISPATCHED')) return 3;
  if (s.includes('READY')) return 2;
  if (s.includes('PREPAR') || s.includes('COOKING')) return 1;
  return 0;
};

// An unfinished order only blocks its table for this long, so one forgotten order
// (never marked served) cannot keep a table locked for days.
const ACTIVE_MAX_MS = 12 * 60 * 60 * 1000;
// After the food is served the table stays locked until the robot is back in the kitchen.
// Safety limit: 60 minutes after serving.
const RETURN_MAX_MS = 60 * 60 * 1000;

// tableStatus/<table> = { busy, since, orderId, servedAt? } is public and holds NO order details
const isTableBusy = (st) => {
  if (!st || !st.busy) return false;
  if (st.servedAt) return Date.now() - Number(st.servedAt) < RETURN_MAX_MS;
  return Date.now() - Number(st.since || 0) < ACTIVE_MAX_MS;
};

// The customer's own orders are remembered on this phone (the secret tracking key is also in the receipt email)
const MY_KEY = 'bistro_my_orders';
const KEY_RE = /^[a-f0-9]{32}$/;
const loadMine = () => {
  try {
    const a = JSON.parse(localStorage.getItem(MY_KEY) || '[]');
    return Array.isArray(a) ? a.filter(x => x && KEY_RE.test(x.k) && Date.now() - Number(x.ts || 0) < ACTIVE_MAX_MS) : [];
  } catch { return []; }
};
const saveMine = (a) => { try { localStorage.setItem(MY_KEY, JSON.stringify(a.slice(0, 5))); } catch { /* ignore */ } };
const getTrackFromUrl = () => {
  try {
    const k = new URLSearchParams(window.location.search).get('track') || '';
    return KEY_RE.test(k) ? k : '';
  } catch { return ''; }
};

// Works with the short link (/table01) and the older /?table=Table 01 link
const getTableFromUrl = () => {
  try {
    const fromPath = window.location.pathname.match(/^\/table[\s\-_]*0*(\d+)\/?$/i);
    const raw = fromPath ? fromPath[1] : new URLSearchParams(window.location.search).get('table');
    if (!raw) return '';
    const n = parseInt(String(raw).replace(/\D/g, ''), 10);
    return TABLES.find(t => parseInt(t.replace(/\D/g, ''), 10) === n) || '';
  } catch {
    return '';
  }
};

function OrderProgress({ status }) {
  const stage = getStage(status);
  return (
    <div className="flex items-start">
      {STEPS.map((label, i) => {
        const last = STEPS.length - 1;
        const done = i < stage || stage === last;
        const current = i === stage && stage < last;
        return (
          <React.Fragment key={label}>
            <div className="flex flex-col items-center gap-1 w-12">
              <motion.span
                initial={false}
                animate={{ scale: current ? 1.15 : 1 }}
                className={`w-6 h-6 rounded-full flex items-center justify-center text-[11px] f-cond ${
                  done ? 'bg-[#2e7d32] text-white' : current ? 'bg-[#f2b632] text-[#3a1a0b] ring-4 ring-[#f2b632]/40' : 'bg-[#3a1a0b]/10 text-[#3a1a0b]/50'
                }`}
              >
                {done ? <Check className="w-3 h-3" /> : i + 1}
              </motion.span>
              <span className={`f-cond uppercase tracking-wider text-[10px] ${i <= stage ? 'text-[#3a1a0b]' : 'text-[#3a1a0b]/55'}`}>
                {label}
              </span>
            </div>
            {i < STEPS.length - 1 && (
              <div className="flex-1 h-0.5 mt-3 bg-[#3a1a0b]/10 overflow-hidden">
                <motion.div
                  initial={false}
                  animate={{ width: i < stage ? '100%' : '0%' }}
                  transition={{ duration: 0.5 }}
                  className="h-full bg-[#2e7d32]"
                />
              </div>
            )}
          </React.Fragment>
        );
      })}
    </div>
  );
}

const fadeUp = {
  hidden: { opacity: 0, y: 24 },
  show: { opacity: 1, y: 0, transition: { duration: 0.5, ease: 'easeOut' } },
};

const stagger = {
  hidden: {},
  show: { transition: { staggerChildren: 0.12, delayChildren: 0.15 } },
};

export default function CustomerMenu() {
  const [cart, setCart] = useState([]);
  const lockedTable = getTableFromUrl();
  // The table comes ONLY from the QR code link (/table03). There is no table picker, so nobody can order for another table.
  const tableName = lockedTable;
  const [activeCategory, setActiveCategory] = useState('All');
  const [orderPlaced, setOrderPlaced] = useState(false);
  const [loading, setLoading] = useState(false);
  const [menuItems, setMenuItems] = useState([]);
  const [tableStatus, setTableStatus] = useState({});
  const [statusLoaded, setStatusLoaded] = useState(false);
  const [myKeys, setMyKeys] = useState(() => {
    const mine = loadMine();
    const fromUrl = getTrackFromUrl();
    if (fromUrl && !mine.some(x => x.k === fromUrl)) mine.unshift({ k: fromUrl, t: '', ts: Date.now() });
    saveMine(mine);
    return mine;
  });
  const [myData, setMyData] = useState({});
  const [trackOnly, setTrackOnly] = useState(false);
  const [reviews, setReviews] = useState([]);
  const [activeTab, setActiveTab] = useState('home');
  const [showCart, setShowCart] = useState(false);
  const [showTop, setShowTop] = useState(false);
  useEffect(() => {
    const onScroll = () => setShowTop(window.scrollY > 700);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);
  const [search, setSearch] = useState('');
  const [activeTags, setActiveTags] = useState([]);
  const [alertMessage, setAlertMessage] = useState('');

  // Newsletter Form State
  const [newsletterEmail, setNewsletterEmail] = useState('');
  const [newsletterDob, setNewsletterDob] = useState('');
  const [newsletterConsent, setNewsletterConsent] = useState(false);
  const [subscribing, setSubscribing] = useState(false);

  // Receipt email step (asked after "Place order")
  const [showReceipt, setShowReceipt] = useState(false);
  const [receiptEmail, setReceiptEmail] = useState('');
  const [receiptError, setReceiptError] = useState('');
  const [receiptSentTo, setReceiptSentTo] = useState('');
  const [receiptFailed, setReceiptFailed] = useState(false);

  // Review Form State
  const [reviewerName, setReviewerName] = useState('');
  const [reviewComment, setReviewComment] = useState('');
  const [reviewRating, setReviewRating] = useState(5);

  useEffect(() => {
    const db = getDatabase();

    // Backup path: some phones/networks never get Firebase's live connection, so the page would stay empty.
    // Until the live listener answers, the public data is also fetched with plain HTTPS requests.
    const live = { menu: false, status: false, reviews: false };
    const dbUrl = String(db.app.options.databaseURL || '').replace(/\/$/, '');
    const applyMenu = (data) => setMenuItems(data ? Object.keys(data).map(key => ({ id: key, ...data[key] })) : []);
    const applyStatus = (data) => { setStatusLoaded(true); setTableStatus(data || {}); };
    const applyReviews = (data) => setReviews(data ? Object.keys(data).map(key => ({ id: key, ...data[key] })).reverse() : []);
    const restLoad = async (name, apply) => {
      if (live[name]) return;
      try {
        const r = await fetch(`${dbUrl}/${name === 'status' ? 'tableStatus' : name}.json`);
        if (!r.ok) return;
        const data = await r.json();
        if (!live[name]) apply(data);
      } catch (e) { /* ignore, retried below */ }
    };
    const restAll = () => {
      restLoad('menu', applyMenu);
      restLoad('status', applyStatus);
      restLoad('reviews', applyReviews);
    };
    restAll();
    const restTimer = setInterval(() => {
      if (live.menu && live.status && live.reviews) { clearInterval(restTimer); return; }
      restAll();
    }, 6000);

    const menuRef = ref(db, 'menu');
    const unsubMenu = onValue(menuRef, (snapshot) => {
      live.menu = true;
      applyMenu(snapshot.val());
    });

    const statusRef = ref(db, 'tableStatus');
    const unsubStatus = onValue(statusRef, (snapshot) => {
      live.status = true;
      applyStatus(snapshot.val());
    }, () => setStatusLoaded(true));
    // slow or blocked connection: do not leave the customer on 'Checking table' forever
    const statusTimer = setTimeout(() => setStatusLoaded(true), 8000);

    const reviewsRef = ref(db, 'reviews');
    const unsubReviews = onValue(reviewsRef, (snapshot) => {
      live.reviews = true;
      applyReviews(snapshot.val());
    });

    return () => {
      clearTimeout(statusTimer);
      clearInterval(restTimer);
      unsubMenu();
      unsubStatus();
      unsubReviews();
    };
  }, []);

  // Follow this customer's own orders. Each order has a secret key; the record can only be read while the order is not served.
  const dropKey = (k) => setMyKeys(prev => {
    const next = prev.filter(x => x.k !== k);
    saveMine(next);
    return next;
  });
  const keyList = myKeys.map(x => x.k).join(',');
  useEffect(() => {
    const db = getDatabase();
    const keys = keyList.split(',').filter(Boolean);
    const live = {};
    // which table an order key belongs to (so a served order can still be matched to its table)
    const tOf = (k) => (myKeys.find(x => x.k === k) || {}).t || '';
    const apply = (k, v) => {
      if (v) setMyData(p => ({ ...p, [k]: v }));
      else { setMyData(p => ({ ...p, [k]: { ended: true, tableName: (p[k] && p[k].tableName) || tOf(k) } })); dropKey(k); }
    };
    const ended = (k) => {
      // permission denied = the order was served (or the link is old): keep what we showed, mark it served
      setMyData(p => ({ ...p, [k]: p[k] && !p[k].ended ? { ...p[k], status: 'SERVED' } : { ended: true, tableName: (p[k] && p[k].tableName) || tOf(k) } }));
      dropKey(k);
    };
    const unsubs = keys.map(k =>
      onValue(
        ref(db, `orderTracking/${k}`),
        (snap) => { live[k] = true; apply(k, snap.val()); },
        () => { live[k] = true; ended(k); }
      )
    );
    // backup for phones where the live connection never answers: poll over plain HTTPS
    const dbUrl = String(db.app.options.databaseURL || '').replace(/\/$/, '');
    const poll = () => keys.forEach(async (k) => {
      if (live[k]) return;
      try {
        const r = await fetch(`${dbUrl}/orderTracking/${k}.json`);
        if (live[k]) return;
        if (r.status === 401 || r.status === 403) ended(k);
        else if (r.ok) apply(k, await r.json());
      } catch (e) { /* retried next time */ }
    });
    poll();
    const timer = setInterval(() => {
      if (keys.every(k => live[k])) { clearInterval(timer); return; }
      poll();
    }, 6000);
    return () => { clearInterval(timer); unsubs.forEach(u => u()); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keyList]);

  useEffect(() => {
    if (orderPlaced) setShowCart(false);
  }, [orderPlaced]);

  const scrollToSection = (id) => {
    setActiveTab(id);
    const element = document.getElementById(id);
    if (element) {
      element.scrollIntoView({ behavior: 'smooth' });
    }
  };

  const allTags = [...new Set(menuItems.flatMap(getTags))];

  const toggleTag = (tag) => {
    setActiveTags(prev => prev.includes(tag) ? prev.filter(t => t !== tag) : [...prev, tag]);
  };

  // category buttons come from the menu itself, so a new category appears as soon as a dish uses it
  const itemCategories = [...new Set(menuItems.map(catOf).filter(Boolean))];
  const CATEGORIES = ['All', ...DEFAULT_CATEGORIES.filter(c => itemCategories.includes(c)), ...itemCategories.filter(c => !DEFAULT_CATEGORIES.includes(c))];
  const categoryFilter = CATEGORIES.includes(activeCategory) ? activeCategory : 'All';

  const filteredItems = menuItems.filter(item => {
    if (categoryFilter !== 'All' && catOf(item) !== categoryFilter) return false;
    const q = search.trim().toLowerCase();
    if (q && !`${item.name || ''} ${item.desc || ''} ${item.category || ''}`.toLowerCase().includes(q)) return false;
    if (activeTags.length > 0) {
      const tags = getTags(item);
      if (!activeTags.every(t => tags.includes(t))) return false;
    }
    return true;
  });

  const addToCart = (item) => {
    if (item.soldOut) return;
    if (tableBusy) {
      setAlertMessage(`${tableName} already has an order in progress. You can order again once it has been served and our robot is back in the kitchen.`);
      return;
    }
    setCart(prev => {
      const existing = prev.find(i => i.id === item.id);
      if (existing) {
        return prev.map(i => i.id === item.id ? { ...i, qty: i.qty + 1 } : i);
      }
      return [...prev, { ...item, qty: 1 }];
    });
  };

  const updateQty = (id, delta) => {
    setCart(prev => prev.map(item => {
      if (item.id === id) {
        const newQty = item.qty + delta;
        return newQty > 0 ? { ...item, qty: newQty } : null;
      }
      return item;
    }).filter(Boolean));
  };

  const updateNote = (id, note) => {
    setCart(prev => prev.map(item => item.id === id ? { ...item, note } : item));
  };

  const calculateTotal = () => {
    return cart.reduce((sum, item) => sum + (Number(item.price) * item.qty), 0);
  };

  // Step 1: check the order is valid, then ask for an email for the receipt
  const handleCheckout = (e) => {
    e.preventDefault();
    if (!tableName) {
      setAlertMessage('Please scan the QR code on your table to order. Orders can only be placed from a table QR code.');
      return;
    }
    if (cart.length === 0) {
      setAlertMessage('Your cart is empty. Please select items to order.');
      return;
    }

    if (isTableBusy(tableStatus[tableName])) {
      setAlertMessage(`⚠️ ${tableName} already has an order in progress. Please wait until it is served and our robot is back in the kitchen.`);
      return;
    }

    setReceiptError('');
    setShowReceipt(true);
  };

  // Step 2: place the order; if an email was given, send the receipt.
  // The email is only used for this one message and is never saved to the database.
  const placeOrder = async (email) => {
    const to = (email || '').trim();
    if (to && !EMAIL_RE.test(to)) {
      setReceiptError('That email address does not look right.');
      return;
    }
    if (loading) return;

    // last check: someone may have ordered for this table while the receipt box was open
    if (isTableBusy(tableStatus[tableName])) {
      setShowReceipt(false);
      setAlertMessage(`${tableName} was just taken by another order. Please wait until it is served.`);
      return;
    }

    setLoading(true);
    try {
      const db = getDatabase();
      const newOrderRef = push(ref(db, 'orders'));
      const items = cart;
      const total = calculateTotal();
      const timestamp = Date.now();

      // unlock secret: only the hash is stored; the secret goes into the emailed QR code
      const unlockToken = randomHex(16);
      const unlockHash = await sha256Hex(unlockToken);
      const lockWrite = dbWrite(`orderLocks/${newOrderRef.key}`, { qrHash: unlockHash, timestamp });

      // secret tracking key: lets this customer (and nobody else) follow the order until it is served
      const trackKey = randomHex(16);

      const orderWrite = dbWrite(`orders/${newOrderRef.key}`, {
        tableName: tableName,
        items,
        total,
        status: 'PENDING',
        paymentMethod: 'Pay at Counter',
        trackKey,
        timestamp
      });

      // what the customer may see: only the status and their own items (no names, no email)
      const trackWrite = dbWrite(`orderTracking/${trackKey}`, {
        status: 'PENDING',
        tableName,
        items: items.map(it => ({
          name: String(it.name || '').slice(0, 100),
          qty: Number(it.qty),
          price: Number(it.price),
          ...(it.note ? { note: String(it.note).slice(0, 200) } : {}),
        })),
        total,
        timestamp,
        active: true,
      });

      // the three writes are independent, so they run at the same time
      await Promise.all([lockWrite, orderWrite, trackWrite]);

      // lock the table for everyone else (public flag only, no order details)
      try {
        await dbWrite(`tableStatus/${tableName}`, { busy: true, since: timestamp, orderId: newOrderRef.key });
      } catch (lockErr) {
        console.error('Table lock error:', lockErr);
        setAlertMessage(`Your order was sent, but ${tableName} was just taken by another order. Please tell our staff.`);
      }

      const mine = [{ k: trackKey, t: tableName, ts: timestamp }, ...loadMine().filter(x => x.k !== trackKey)];
      saveMine(mine);
      setMyKeys(mine);

      setShowReceipt(false);
      setReceiptEmail('');
      setReceiptSentTo('');
      setReceiptFailed(false);
      setTrackOnly(true); // the customer who just ordered keeps the page; only newcomers see the 'booked' screen
      setOrderPlaced(true);
      setCart([]);
      setTimeout(() => setOrderPlaced(false), 9000);

      if (to && receiptConfigured) {
        const when = new Date(timestamp);
        const itemsText = items
          .map(it => `${it.qty} x ${it.name}  -  LKR ${Number(it.price) * it.qty}${it.note ? `\n    Note: ${it.note}` : ''}`)
          .join('\n');
        try {
          await emailjs.send(
            EMAILJS.serviceId,
            EMAILJS.receiptTemplateId,
            {
              to_email: to,
              restaurant_name: 'SmartBistro',
              order_no: String(newOrderRef.key || '').slice(-6).toUpperCase(),
              table_name: tableName,
              order_date: when.toLocaleDateString('en-GB'),
              order_time: when.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
              items_text: itemsText,
              items_html: buildItemsHtml(items),
              total: `LKR ${total}`,
              payment: 'Pay at the counter',
              qr_url: `${window.location.origin}/api/qr?d=${encodeURIComponent(`SB1.${newOrderRef.key}.${unlockToken}`)}`,
              track_url: `${window.location.origin}/?track=${trackKey}`,
            },
            { publicKey: EMAILJS.publicKey }
          );
          setReceiptSentTo(to);
        } catch (mailErr) {
          console.error('Receipt email error:', mailErr);
          setReceiptFailed(true);
        }
      } else if (to) {
        setReceiptFailed(true);
      }
    } catch (err) {
      console.error('Order error:', err);
      setShowReceipt(false);
      setAlertMessage('Failed to place order. Please check your network connection.');
    } finally {
      setLoading(false);
    }
  };

  const handleNewsletterSubmit = async (e) => {
    e.preventDefault();
    if (!newsletterEmail) {
      setAlertMessage('Please enter your email address.');
      return;
    }
    if (!newsletterConsent) {
      setAlertMessage('Please tick the box to agree to receive our newsletter.');
      return;
    }
    if (subscribing) return;
    setSubscribing(true);
    const email = newsletterEmail.trim();
    try {
      const db = getDatabase();
      const newsletterRef = ref(db, 'newsletters');
      await dbWrite(`newsletters/${push(newsletterRef).key}`, {
        email,
        dob: newsletterDob || 'Not provided',
        consentAt: Date.now(),
        timestamp: Date.now()
      });

      // send the auto-reply; a failure here must not undo the sign-up
      let mailSent = false;
      if (emailConfigured) {
        try {
          await emailjs.send(
            EMAILJS.serviceId,
            EMAILJS.templateId,
            { to_email: email, restaurant_name: 'SmartBistro' },
            { publicKey: EMAILJS.publicKey }
          );
          mailSent = true;
        } catch (mailErr) {
          console.error('Auto-reply email failed:', mailErr);
        }
      }

      setAlertMessage(
        mailSent
          ? 'Thank you for subscribing! We have sent a confirmation email to your inbox.'
          : 'Thank you for subscribing to our newsletter!'
      );
      setNewsletterEmail('');
      setNewsletterDob('');
      setNewsletterConsent(false);
    } catch (err) {
      console.error(err);
      setAlertMessage('Failed to subscribe. Please try again.');
    } finally {
      setSubscribing(false);
    }
  };

  const handleReviewSubmit = async (e) => {
    e.preventDefault();
    if (!reviewerName || !reviewComment) {
      setAlertMessage('Please enter your name and review comment.');
      return;
    }
    try {
      const db = getDatabase();
      const reviewsRef = ref(db, 'reviews');
      await dbWrite(`reviews/${push(reviewsRef).key}`, {
        name: reviewerName.trim().slice(0, 40),
        comment: reviewComment.trim().slice(0, 500),
        rating: Math.min(5, Math.max(1, Number(reviewRating) || 5)),
        timestamp: Date.now()
      });
      setAlertMessage('Thank you for your review!');
      setReviewerName('');
      setReviewComment('');
      setReviewRating(5);
    } catch (err) {
      console.error(err);
      setAlertMessage('Failed to submit review.');
    }
  };

  const cartCount = cart.reduce((a, c) => a + c.qty, 0);
  const qtyInCart = (id) => cart.find(i => i.id === id)?.qty || 0;

  // is this table busy? (public flag only: other customers never see any order details)
  const tableBusy = !!tableName && isTableBusy(tableStatus[tableName]);
  const tableRobotOut = tableBusy && !!tableStatus[tableName]?.servedAt;

  // this customer's own orders, newest first.
  // On a table page (/table02) only THAT table's orders are shown, never another table's.
  const visibleOrders = Object.keys(myData)
    .map(k => ({ id: k, ...myData[k] }))
    .filter(o => !lockedTable || o.tableName === lockedTable)
    .sort((a, b) => Number(b.timestamp || 0) - Number(a.timestamp || 0));
  // this phone ordered for this table recently, so it is allowed past the 'already booked' screen
  const hasMyOrderHere = !!tableName && myKeys.some(x => x.t === tableName && Date.now() - Number(x.ts || 0) < ACTIVE_MAX_MS);

  // 'Orders' only appears in the menu once this customer has an order
  const navItems = NAV.filter(t => t.id !== 'my-orders' || visibleOrders.length > 0);

  const withImages = menuItems.filter(i => i.image);
  const pickImg = (n) => (withImages.length ? withImages[n % withImages.length].image : FALLBACK_IMG);
  const heroImg = pickImg(0);
  const tiles = [
    { kicker: 'Guest favourite', title: 'Our most loved dish', img: SITE_IMG.tile1, fb: pickImg(0), tall: true },
    { kicker: 'Made for sharing', title: 'Small plates, big taste', img: SITE_IMG.tile2, fb: pickImg(1) },
    { kicker: 'Fresh today', title: 'Bold & flavourful', img: SITE_IMG.tile3, fb: pickImg(2) },
  ];

  const statusStyle = (status) => {
    if (!status || status === 'PENDING') return 'bg-[#f2b632] text-[#3a1a0b]';
    if (status.includes('CONFIRMED')) return 'bg-[#2e7d32] text-white';
    return 'bg-[#3a1a0b] text-white';
  };

  const wrap = 'max-w-6xl mx-auto px-4 md:px-6';

  // Scanning the QR code of a table that already has an order in progress:
  // show a full-screen "already booked" message instead of the menu.
  const gateStyle = { backgroundImage: PATTERN };
  if (lockedTable && !statusLoaded) {
    return (
      <div className="min-h-screen bg-[#f2b632] flex items-center justify-center f-body text-[#3a1a0b]" style={gateStyle}>
        <style>{`@import url('https://fonts.googleapis.com/css2?family=Alfa+Slab+One&family=Oswald:wght@400;500;600&family=Montserrat:wght@400;500;600&display=swap'); .f-slab{font-family:'Alfa Slab One',Georgia,serif;font-weight:400}.f-cond{font-family:'Oswald','Arial Narrow',sans-serif}.f-body{font-family:'Montserrat',system-ui,sans-serif}`}</style>
        <p className="f-cond uppercase tracking-widest text-sm">Checking {lockedTable}…</p>
      </div>
    );
  }
  if (lockedTable && tableBusy && !trackOnly && !hasMyOrderHere) {
    const freeTables = TABLES.filter(t => !isTableBusy(tableStatus[t]));
    return (
      <div className="min-h-screen bg-[#f2b632] flex items-center justify-center p-5 f-body text-[#3a1a0b]" style={gateStyle}>
        <style>{`@import url('https://fonts.googleapis.com/css2?family=Alfa+Slab+One&family=Oswald:wght@400;500;600&family=Montserrat:wght@400;500;600&display=swap'); .f-slab{font-family:'Alfa Slab One',Georgia,serif;font-weight:400}.f-cond{font-family:'Oswald','Arial Narrow',sans-serif}.f-body{font-family:'Montserrat',system-ui,sans-serif}`}</style>
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          className="bg-white border-t-8 border-[#d92b2b] shadow-2xl max-w-sm w-full p-7 text-center space-y-4"
        >
          <img src="/logo.png" alt="SmartBistro" className="w-24 h-24 object-contain mx-auto" />
          <div>
            <p className="f-cond uppercase tracking-widest text-xs text-[#3a1a0b]/60">{tableName}</p>
            <h1 className="f-slab text-3xl text-[#d92b2b] leading-tight mt-1">ALREADY BOOKED</h1>
          </div>
          <p className="text-sm leading-relaxed text-[#3a1a0b]/80">
            This table already has an order in progress, so it can't take a new order right now. It opens again once the order has been served and our robot is back in the kitchen.
          </p>
          <p className="text-sm leading-relaxed text-[#3a1a0b]/80">
            {freeTables.length > 0
              ? <>Free tables: <strong>{freeTables.join(', ')}</strong>. Please scan the QR code on one of those, or ask our staff.</>
              : <>All tables are busy at the moment. Please ask our staff.</>}
          </p>
        </motion.div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-white text-[#3a1a0b] f-body scroll-smooth">
      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=Alfa+Slab+One&family=Oswald:wght@400;500;600&family=Montserrat:wght@400;500;600&display=swap');
        .f-slab { font-family: 'Alfa Slab One', Georgia, serif; font-weight: 400; }
        .f-cond { font-family: 'Oswald', 'Arial Narrow', sans-serif; }
        .f-body { font-family: 'Montserrat', system-ui, sans-serif; }
        @keyframes drift { to { background-position: 90px 90px; } }
        .drift { animation: drift 40s linear infinite; }
        @keyframes pulse-ring { 0% { box-shadow: 0 0 0 0 rgba(217,43,43,0.5); } 100% { box-shadow: 0 0 0 16px rgba(217,43,43,0); } }
        .pulse-ring { animation: pulse-ring 2s ease-out infinite; }
        @media (prefers-reduced-motion: reduce) { .drift, .pulse-ring { animation: none; } }
      `}</style>

      {/* HEADER */}
      <motion.header
        initial={{ y: -70, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
        transition={{ duration: 0.5, ease: 'easeOut' }}
        className="sticky top-0 z-40 bg-[#f2b632] border-b border-[#3a1a0b]/10"
        style={{ backgroundImage: PATTERN }}
      >
        <div className={`${wrap} h-16 flex items-center justify-between`}>
          <button onClick={() => scrollToSection('home')} className="flex items-center gap-2.5">
            <img src="/logo.png" alt="SmartBistro logo" className="w-11 h-11 object-contain" />
            <span className="f-cond text-xl font-semibold uppercase tracking-wide leading-none">
              SmartBistro
            </span>
          </button>

          <div className="flex items-center gap-6">
            <nav className="hidden md:flex items-center gap-6">
              {navItems.map(tab => (
                <button
                  key={tab.id}
                  onClick={() => scrollToSection(tab.id)}
                  className={`f-cond text-sm uppercase tracking-[0.18em] pb-0.5 border-b-2 transition-colors ${
                    activeTab === tab.id ? 'border-[#d92b2b]' : 'border-transparent hover:border-[#3a1a0b]/40'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </nav>

            <button
              onClick={() => setShowCart(true)}
              className="f-cond uppercase tracking-wider text-sm flex items-center gap-2 px-4 py-2 bg-[#d92b2b] text-white hover:bg-[#b82020] transition-colors"
            >
              <ShoppingBag className="w-4 h-4" />
              Order
              {cartCount > 0 && (
                <motion.span
                  key={cartCount}
                  initial={{ scale: 1.8 }}
                  animate={{ scale: 1 }}
                  transition={{ type: 'spring', stiffness: 400, damping: 15 }}
                  className="bg-white text-[#d92b2b] text-xs font-semibold px-1.5 rounded-sm"
                >
                  {cartCount}
                </motion.span>
              )}
            </button>
          </div>
        </div>
      </motion.header>

      {/* MOBILE BOTTOM NAVIGATION */}
      <div className="md:hidden fixed bottom-0 left-0 right-0 bg-[#3a1a0b] z-40 px-3 py-3 flex justify-between">
        {navItems.map(tab => (
          <button
            key={tab.id}
            onClick={() => scrollToSection(tab.id)}
            className={`f-cond text-[11px] uppercase tracking-wider ${
              activeTab === tab.id ? 'text-[#f2b632]' : 'text-white/70'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* TABLE BUSY BANNER: the table's QR code stays locked until its order is served */}
      <AnimatePresence>
        {tableBusy && (
          <motion.div
            initial={{ opacity: 0, y: -10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            className="bg-[#3a1a0b] text-white"
          >
            <div className={`${wrap} py-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm`}>
              <Lock className="w-4 h-4 flex-shrink-0 text-[#f2b632]" />
              <span className="flex-1 min-w-[220px]">
                <strong>{tableName}</strong> is in use (
                {tableRobotOut ? 'robot returning to the kitchen' : 'order in progress'}
                ). New orders for this table open again once the order is served and our robot is back in the kitchen.
              </span>
              <button
                onClick={() => scrollToSection('my-orders')}
                className="f-cond uppercase tracking-widest text-xs underline text-[#f2b632]"
              >
                Follow order
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* SUCCESS BANNER */}
      <AnimatePresence>
        {orderPlaced && (
          <motion.div
            initial={{ opacity: 0, y: -10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            className="bg-[#2e7d32] text-white"
          >
            <div className={`${wrap} py-3 flex items-center gap-3 text-sm`}>
              <Check className="w-4 h-4 flex-shrink-0" />
              <span>
                Order sent for <strong>{tableName}</strong>. Follow it under Orders.
                {receiptSentTo && <> Receipt emailed to <strong>{receiptSentTo}</strong>.</>}
                {receiptFailed && <> We could not send the receipt email, but your order is in.</>}
              </span>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* HERO */}
      <section id="home" className="scroll-mt-16 bg-[#f2b632] overflow-hidden drift" style={{ backgroundImage: PATTERN }}>
        <div className={`${wrap} py-10 md:py-14 grid md:grid-cols-2 gap-8 items-center`}>
          <motion.div className="space-y-5" variants={stagger} initial="hidden" animate="show">
            <motion.span
              variants={fadeUp}
              className="inline-block f-cond uppercase tracking-widest text-xs md:text-sm border border-dashed border-[#3a1a0b] px-3 py-1.5"
            >
              Fast, Fresh, Future
            </motion.span>
            <motion.h1 variants={fadeUp} className="f-slab leading-[0.95]">
              <span className="block text-6xl md:text-8xl">TASTE</span>
              <span className="block text-4xl md:text-6xl mt-1">THE FUTURE</span>
            </motion.h1>
            <motion.p variants={fadeUp} className="text-base md:text-lg max-w-md leading-relaxed text-[#3a1a0b] font-medium">
              Relaxed bistro dining in the heart of Kandy. Scan the code at your table, choose what you love and our kitchen and delivery robot do the rest. Pay at the counter when you're done.
            </motion.p>
            <motion.div variants={fadeUp} className="flex flex-wrap gap-3 pt-1">
              <motion.button
                whileHover={{ scale: 1.05 }}
                whileTap={{ scale: 0.95 }}
                onClick={() => scrollToSection('menu')}
                className="f-cond uppercase tracking-widest text-sm px-7 py-3 bg-[#d92b2b] text-white hover:bg-[#b82020] transition-colors"
              >
                Order now
              </motion.button>
              <motion.button
                whileHover={{ scale: 1.05 }}
                whileTap={{ scale: 0.95 }}
                onClick={() => scrollToSection('about')}
                className="f-cond uppercase tracking-widest text-sm px-7 py-3 border-2 border-[#3a1a0b] hover:bg-[#3a1a0b] hover:text-[#f2b632] transition-colors"
              >
                About us
              </motion.button>
            </motion.div>
            <motion.ol variants={fadeUp} className="flex flex-wrap gap-x-6 gap-y-2 pt-2 f-cond uppercase tracking-widest text-xs md:text-sm">
              {['Scan at your table', 'Pick & order', 'Pay at the counter'].map((t, i) => (
                <li key={t} className="flex items-center gap-2">
                  <span className="w-6 h-6 rounded-full bg-[#3a1a0b] text-[#f2b632] flex items-center justify-center text-xs">{i + 1}</span>
                  {t}
                </li>
              ))}
            </motion.ol>
          </motion.div>

          <motion.div
            initial={{ opacity: 0, scale: 0.7, rotate: -10 }}
            animate={{ opacity: 1, scale: 1, rotate: 0 }}
            transition={{ type: 'spring', stiffness: 90, damping: 14, delay: 0.2 }}
            className="relative flex justify-center"
          >
            <motion.div
              animate={{ y: [0, -12, 0] }}
              transition={{ duration: 5, repeat: Infinity, ease: 'easeInOut' }}
              className="w-72 h-72 md:w-[26rem] md:h-[26rem] rounded-full overflow-hidden border-[10px] border-white shadow-[0_25px_50px_-12px_rgba(58,26,11,0.55)]"
            >
              <SiteImg src={SITE_IMG.hero} fallback={heroImg} alt="Featured dish" className="w-full h-full object-cover" />
            </motion.div>
            <motion.div
              initial={{ scale: 0 }}
              animate={{ scale: 1, rotate: [-8, -3, -8] }}
              transition={{
                scale: { type: 'spring', stiffness: 200, damping: 12, delay: 0.8 },
                rotate: { duration: 4, repeat: Infinity, ease: 'easeInOut', delay: 1 },
              }}
              className="pulse-ring absolute -bottom-2 right-2 md:right-8 w-24 h-24 md:w-28 md:h-28 rounded-full bg-[#d92b2b] text-white flex flex-col items-center justify-center text-center border-2 border-dashed border-white/80"
            >
              <span className="f-slab text-xl md:text-2xl leading-none">TABLE</span>
              <span className="f-cond text-xs tracking-[0.2em] mt-1">ORDERING</span>
            </motion.div>
          </motion.div>
        </div>
      </section>

      {/* PROMO TILES */}
      <section className={`${wrap} py-10 md:py-14`}>
        <div className="grid md:grid-cols-2 gap-5">
          {tiles.map((t, i) => (
            <motion.button
              key={i}
              initial={{ opacity: 0, y: 40 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true, margin: '-60px' }}
              transition={{ duration: 0.55, delay: i * 0.12 }}
              onClick={() => scrollToSection('menu')}
              className={`relative overflow-hidden rounded-md bg-[#1a0e08] text-left group ${
                t.tall ? 'md:row-span-2 h-72 md:h-auto min-h-[24rem]' : 'h-44 md:h-[11.5rem]'
              }`}
            >
              <SiteImg
                src={t.img}
                fallback={t.fb}
                alt=""
                className={`absolute object-cover transition-transform duration-500 group-hover:scale-105 ${
                  t.tall ? 'inset-0 w-full h-full opacity-90' : 'right-0 top-0 h-full w-3/5'
                }`}
              />
              <div className={`absolute inset-0 ${t.tall ? 'bg-gradient-to-b from-black/80 via-black/20 to-transparent' : 'bg-gradient-to-r from-[#1a0e08] from-45% to-transparent'}`} />
              <div className="relative p-5 md:p-7">
                <p className="f-cond text-xs uppercase tracking-widest text-white/85">{t.kicker}</p>
                <p className={`f-cond uppercase text-white leading-tight mt-1 ${t.tall ? 'text-3xl md:text-4xl max-w-[12rem]' : 'text-2xl max-w-[9rem]'}`}>
                  {t.title}
                </p>
              </div>
            </motion.button>
          ))}
        </div>
      </section>

      {/* WHY SMARTBISTRO */}
      <section className="bg-[#3a1a0b] text-white py-12 md:py-14">
        <div className={wrap}>
          <div className="text-center">
            <span className="inline-block f-cond uppercase tracking-widest text-xs bg-[#f2b632] text-[#3a1a0b] px-3 py-1.5">Why SmartBistro</span>
            <h2 className="f-slab text-3xl md:text-4xl mt-3">EASY, FRESH &amp; A LITTLE BIT FUTURE</h2>
          </div>
          <div className="grid md:grid-cols-3 gap-8 mt-8">
            {[
              { Icon: QrCode, title: 'Order from your table', text: 'Scan the code at your table, pick your dishes and send them straight to the kitchen. No waiting to catch anyone\'s eye.' },
              { Icon: Bot, title: 'Served by our robot', text: 'A friendly delivery robot brings your food to the table, and a private QR code opens your container only for you.' },
              { Icon: Leaf, title: 'Fresh, local, made to order', text: 'A short menu cooked with local ingredients, so every dish gets proper attention.' },
            ].map(({ Icon, title, text }, i) => (
              <motion.div
                key={title}
                className="text-center px-2"
                initial={{ opacity: 0, y: 30 }}
                whileInView={{ opacity: 1, y: 0 }}
                viewport={{ once: true, margin: '-60px' }}
                transition={{ duration: 0.5, delay: i * 0.12 }}
              >
                <div className="w-16 h-16 mx-auto rounded-full bg-[#f2b632] text-[#3a1a0b] flex items-center justify-center">
                  <Icon className="w-8 h-8" />
                </div>
                <h3 className="f-cond uppercase tracking-widest text-lg mt-4 text-[#f2b632]">{title}</h3>
                <p className="text-sm leading-relaxed text-white/80 mt-2 max-w-xs mx-auto">{text}</p>
              </motion.div>
            ))}
          </div>
        </div>
      </section>

      {/* MENU */}
      <section id="menu" className="scroll-mt-16 pt-12 md:pt-16 pb-12 md:pb-16">
        <div className={wrap}>
          <motion.div
            className="text-center"
            initial={{ opacity: 0, y: 30 }}
            whileInView={{ opacity: 1, y: 0 }}
            viewport={{ once: true, margin: '-60px' }}
            transition={{ duration: 0.5 }}
          >
            <span className="inline-block f-cond uppercase tracking-widest text-xs bg-[#f2b632] px-3 py-1.5">
              Fresh daily
            </span>
            <h2 className="f-slab text-4xl md:text-5xl mt-3">PICK YOUR FAVOURITES</h2>
            <p className="text-sm text-[#3a1a0b]/80 max-w-md mx-auto mt-3">
              Freshly prepared with local ingredients. Choose your dishes, sit back and relax, and we'll bring them to your table.
            </p>
          </motion.div>

          <div className="flex items-center justify-center gap-2 flex-wrap mt-7">
            {CATEGORIES.map(category => (
              <button
                key={category}
                onClick={() => setActiveCategory(category)}
                className={`f-cond uppercase tracking-widest text-sm px-5 py-2 border-2 transition-colors ${
                  categoryFilter === category
                    ? 'bg-[#3a1a0b] border-[#3a1a0b] text-[#f2b632]'
                    : 'border-[#3a1a0b]/25 hover:border-[#3a1a0b]'
                }`}
              >
                {category}
              </button>
            ))}
          </div>

          <div className="max-w-xl mx-auto mt-6 space-y-3">
            <div className="relative">
              <Search className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-[#3a1a0b]/50" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search dishes…"
                className="w-full pl-10 pr-10 py-3 bg-white border-2 border-[#3a1a0b]/25 text-sm focus:outline-none focus:border-[#3a1a0b]"
              />
              {search && (
                <button
                  onClick={() => setSearch('')}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-[#3a1a0b]/60 hover:text-[#3a1a0b]"
                  aria-label="Clear search"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
            {allTags.length > 0 && (
              <div className="flex flex-wrap justify-center gap-2">
                {allTags.map(tag => (
                  <button
                    key={tag}
                    onClick={() => toggleTag(tag)}
                    className={`f-cond uppercase tracking-widest text-xs px-3.5 py-1.5 rounded-full border-2 transition-colors ${
                      activeTags.includes(tag)
                        ? 'bg-[#d92b2b] border-[#d92b2b] text-white'
                        : 'border-[#3a1a0b]/25 hover:border-[#3a1a0b]'
                    }`}
                  >
                    {tag}
                  </button>
                ))}
                {(activeTags.length > 0 || search) && (
                  <button
                    onClick={() => { setActiveTags([]); setSearch(''); }}
                    className="f-cond uppercase tracking-widest text-xs px-2 py-1.5 underline text-[#3a1a0b]/70"
                  >
                    Clear
                  </button>
                )}
              </div>
            )}
          </div>

          <div className="grid grid-cols-2 lg:grid-cols-4 gap-x-4 gap-y-10 mt-8">
            {filteredItems.length === 0 ? (
              <div className="col-span-full py-12 text-center text-sm text-[#3a1a0b]/70 border-2 border-dashed border-[#3a1a0b]/20">
                No dishes match your search or filters.
              </div>
            ) : (
              filteredItems.map(item => {
                const inCart = qtyInCart(item.id);
                return (
                  <motion.div
                    key={item.id}
                    layout
                    initial={{ opacity: 0, y: 30 }}
                    whileInView={{ opacity: 1, y: 0 }}
                    viewport={{ once: true, margin: '-40px' }}
                    transition={{ duration: 0.45 }}
                    className="flex flex-col items-center text-center h-full"
                  >
                    <motion.div
                      whileHover={{ scale: 1.08, rotate: 4 }}
                      transition={{ type: 'spring', stiffness: 260, damping: 16 }}
                      className="w-36 h-36 md:w-44 md:h-44 rounded-full overflow-hidden border-4 border-white shadow-lg bg-[#f1e7d6]"
                    >
                      <img src={item.image || FALLBACK_IMG} alt={item.name} className="w-full h-full object-cover" />
                    </motion.div>
                    <div className="w-28 h-3 rounded-[50%] bg-[#3a1a0b]/20 blur-md mt-2" />
                    <h3 className="f-cond uppercase text-lg md:text-xl mt-3 leading-tight">{item.name}</h3>
                    <p className="text-[13px] text-[#3a1a0b]/80 mt-1.5 line-clamp-2 max-w-[15rem] leading-relaxed min-h-[2.6rem]">{item.desc}</p>
                    <div className="flex flex-wrap justify-center content-start gap-1.5 mt-2 min-h-[1.5rem]">
                      {getTags(item).map(t => (
                        <span key={t} className={`f-cond uppercase tracking-widest text-[11px] px-2 py-0.5 rounded-sm ${tagStyle(t)}`}>
                          {t}
                        </span>
                      ))}
                    </div>
                    <p className="f-slab text-lg text-[#d92b2b] mt-2">LKR {item.price}</p>
                    <div className="mt-auto pt-3 w-full flex justify-center">
                    {inCart > 0 ? (
                      <div className="flex items-center bg-[#3a1a0b] text-white min-h-[44px]">
                        <button onClick={() => updateQty(item.id, -1)} className="px-4 min-h-[44px] hover:bg-white/10" aria-label="Decrease">
                          <Minus className="w-4 h-4" />
                        </button>
                        <span className="f-cond w-8 text-center">{inCart}</span>
                        <button onClick={() => updateQty(item.id, 1)} className="px-4 min-h-[44px] hover:bg-white/10" aria-label="Increase">
                          <Plus className="w-4 h-4" />
                        </button>
                      </div>
                    ) : (
                      <motion.button
                        whileHover={{ scale: 1.06 }}
                        whileTap={{ scale: 0.9 }}
                        onClick={() => addToCart(item)}
                        disabled={!!item.soldOut || tableBusy}
                        className="f-cond uppercase tracking-widest text-sm min-h-[44px] px-8 bg-[#d92b2b] text-white hover:bg-[#b82020] transition-colors disabled:bg-[#3a1a0b]/30 disabled:cursor-not-allowed"
                      >
                        {item.soldOut ? 'Sold out' : tableBusy ? 'Table in use' : 'Order now'}
                      </motion.button>
                    )}
                    </div>
                  </motion.div>
                );
              })
            )}
          </div>
        </div>
      </section>

      {/* YOUR ORDERS: only this customer's own orders (secret link / this phone) */}
      {visibleOrders.length > 0 && (
      <section id="my-orders" className="scroll-mt-16 bg-[#faf3e3] py-10 md:py-12">
        <div className={wrap}>
          <div className="mb-6">
            <span className="inline-block f-cond uppercase tracking-widest text-xs bg-[#f2b632] px-3 py-1.5">Kitchen</span>
            <h2 className="f-slab text-3xl md:text-4xl mt-2">YOUR ORDERS</h2>
          </div>

          {visibleOrders.length === 0 ? (
            <p className="py-6 px-4 text-sm text-[#3a1a0b]/70 border-2 border-dashed border-[#3a1a0b]/20 text-center">
              You have no order in progress. After you order, you can follow it here, and from the link in your receipt email.
            </p>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {visibleOrders.map((order) => (
                order.ended ? (
                  <div key={order.id} className="bg-white border-t-4 border-[#3a1a0b]/30 shadow-sm p-4 text-sm text-[#3a1a0b]/80">
                    This order has already been served, or its link has expired. Thank you for visiting SmartBistro!
                  </div>
                ) : (
                  <motion.div
                    key={order.id}
                    initial={{ opacity: 0, y: 24 }}
                    whileInView={{ opacity: 1, y: 0 }}
                    viewport={{ once: true }}
                    className="bg-white border-t-4 border-[#3a1a0b] shadow-sm p-4 space-y-3"
                  >
                    <div className="flex items-start justify-between">
                      <div>
                        <p className="f-cond uppercase text-xl leading-none">{order.tableName}</p>
                        <p className="text-xs text-[#3a1a0b]/70 mt-1">{order.timestamp ? new Date(order.timestamp).toLocaleTimeString() : ''}</p>
                      </div>
                      <span className={`f-cond uppercase tracking-widest text-xs px-2.5 py-1 ${statusStyle(order.status)}`}>
                        {order.status || 'PENDING'}
                      </span>
                    </div>

                    <OrderProgress status={order.status} />

                    <div className="space-y-1.5 border-t border-dashed border-[#3a1a0b]/30 pt-3">
                      {order.items?.map((it, idx) => (
                        <div key={idx} className="text-sm">
                          <div className="flex justify-between">
                            <span>{it.qty} × {it.name}</span>
                            <span className="text-[#3a1a0b]/75">LKR {it.price * it.qty}</span>
                          </div>
                          {it.note && (
                            <p className="text-xs italic text-[#d92b2b] mt-0.5">“{it.note}”</p>
                          )}
                        </div>
                      ))}
                    </div>

                    <div className="border-t border-dashed border-[#3a1a0b]/30 pt-3 flex items-baseline justify-between">
                      <span className="f-cond uppercase tracking-widest text-xs">Total</span>
                      <span className="f-slab text-lg text-[#d92b2b]">LKR {order.total}</span>
                    </div>

                  </motion.div>
                )
              ))}
            </div>
          )}
        </div>
      </section>
      )}

      {/* REVIEWS SECTION */}
      <section id="reviews" className="scroll-mt-16 py-12 md:py-16 bg-[#f9f5ed]">
        <div className={wrap}>
          <div className="text-center mb-10">
            <span className="inline-block f-cond uppercase tracking-widest text-xs bg-[#f2b632] px-3 py-1.5">Feedback</span>
            <h2 className="f-slab text-3xl md:text-4xl mt-2">CUSTOMER REVIEWS</h2>
            <p className="text-sm text-[#3a1a0b]/80 mt-1">Tell us how we did. Every comment helps us serve you better.</p>
          </div>

          <div className="grid md:grid-cols-2 gap-8 items-start">
            {/* Submit Review Form */}
            <div className="bg-white p-6 md:p-8 border-t-8 border-[#3a1a0b] shadow-sm space-y-4">
              <h3 className="f-slab text-2xl">Leave a Review</h3>
              <form onSubmit={handleReviewSubmit} className="space-y-4">
                <div>
                  <label className="f-cond uppercase tracking-widest text-xs block mb-1">Your Name</label>
                  <input
                    type="text"
                    required
                    value={reviewerName}
                    maxLength={40}
                    onChange={(e) => setReviewerName(e.target.value)}
                    placeholder="John Doe"
                    className="w-full bg-[#faf3e3] border-2 border-[#3a1a0b]/25 px-3 py-2.5 text-sm focus:outline-none focus:border-[#3a1a0b]"
                  />
                </div>
                <div>
                  <label className="f-cond uppercase tracking-widest text-xs block mb-1">Rating</label>
                  <div className="flex gap-2">
                    {[1, 2, 3, 4, 5].map((star) => (
                      <button
                        type="button"
                        key={star}
                        onClick={() => setReviewRating(star)}
                        className="focus:outline-none"
                      >
                        <Star
                          className={`w-6 h-6 ${star <= reviewRating ? 'text-[#f2b632] fill-[#f2b632]' : 'text-gray-300'}`}
                        />
                      </button>
                    ))}
                  </div>
                </div>
                <div>
                  <label className="f-cond uppercase tracking-widest text-xs block mb-1">Your Comments</label>
                  <textarea
                    rows="3"
                    required
                    value={reviewComment}
                    maxLength={500}
                    onChange={(e) => setReviewComment(e.target.value)}
                    placeholder="Delicious food and great service!"
                    className="w-full bg-[#faf3e3] border-2 border-[#3a1a0b]/25 px-3 py-2.5 text-sm focus:outline-none focus:border-[#3a1a0b]"
                  />
                </div>
                <button
                  type="submit"
                  className="w-full py-3 f-cond uppercase tracking-widest text-sm bg-[#d92b2b] text-white hover:bg-[#b82020] transition-colors"
                >
                  Submit Review
                </button>
              </form>
            </div>

            {/* Display Reviews */}
            <div className="space-y-4 max-h-[450px] overflow-y-auto pr-2">
              <h3 className="f-slab text-2xl">What Others Say</h3>
              {reviews.length === 0 ? (
                <p className="text-sm text-[#3a1a0b]/70 py-6 text-center border-2 border-dashed border-[#3a1a0b]/20 bg-white">
                  No reviews yet. Be the first to review!
                </p>
              ) : (
                reviews.map((rev) => (
                  <div key={rev.id} className="bg-white p-5 border-l-4 border-[#d92b2b] shadow-sm space-y-2">
                    <div className="flex justify-between items-start">
                      <div>
                        <p className="f-cond uppercase font-bold text-base">{rev.name}</p>
                        <p className="text-xs text-[#3a1a0b]/65">{new Date(rev.timestamp).toLocaleDateString()}</p>
                      </div>
                      <div className="flex">
                        {[...Array(Math.min(5, Math.max(1, Math.round(Number(rev.rating)) || 5)))].map((_, i) => (
                          <Star key={i} className="w-4 h-4 text-[#f2b632] fill-[#f2b632]" />
                        ))}
                      </div>
                    </div>
                    <p className="text-sm text-[#3a1a0b]/80 italic">"{rev.comment}"</p>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </section>

      {/* NEWSLETTER SECTION (Matching your image) */}
      <section className="py-14 bg-[#f3ecdd] border-t border-[#3a1a0b]/10">
        <div className="max-w-md mx-auto px-4 text-center space-y-6">
          <div className="space-y-2">
            <h2 className="f-slab text-4xl md:text-5xl text-[#d92b2b]">Stay in the Loop</h2>
            <p className="f-cond text-2xl md:text-3xl uppercase tracking-wider text-[#1a5c38]">JOIN OUR CLUB</p>
            <p className="text-sm text-[#3a1a0b]/80 font-medium pt-2">
              Get news, new dishes and special offers straight to your inbox.
            </p>
          </div>

          <form onSubmit={handleNewsletterSubmit} className="space-y-4 text-left">
            <div>
              <input
                type="email"
                required
                value={newsletterEmail}
                onChange={(e) => setNewsletterEmail(e.target.value)}
                placeholder="Enter Email"
                className="w-full bg-[#f7f2e8] border-2 border-[#1a5c38] px-4 py-3 text-sm text-[#3a1a0b] focus:outline-none placeholder-[#3a1a0b]/60"
              />
            </div>
            <div>
              <label htmlFor="nl-dob" className="block f-cond uppercase tracking-widest text-xs text-[#3a1a0b]/80 mb-1.5">
                Birthday <span className="normal-case tracking-normal">(optional, for a birthday treat)</span>
              </label>
              <input
                id="nl-dob"
                type="date"
                max={new Date().toISOString().slice(0, 10)}
                value={newsletterDob}
                onChange={(e) => setNewsletterDob(e.target.value)}
                className="w-full bg-[#f7f2e8] border-2 border-[#1a5c38] px-4 py-3 text-sm text-[#3a1a0b] focus:outline-none"
              />
            </div>
            <label className="flex items-start gap-2 text-xs text-[#3a1a0b]/80 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={newsletterConsent}
                onChange={(e) => setNewsletterConsent(e.target.checked)}
                className="mt-0.5 w-4 h-4 accent-[#d92b2b]"
              />
              <span>
                I agree to receive news and offers by email. My email and date of birth are kept private and used only for this newsletter. I can ask to be removed at any time.
              </span>
            </label>
            <button
              type="submit"
              disabled={subscribing}
              className="w-full py-3.5 bg-[#d92b2b] text-white f-cond uppercase tracking-widest text-sm hover:bg-[#b82020] transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {subscribing ? 'SENDING…' : 'SUBMIT'}
            </button>
          </form>
        </div>
      </section>

      {/* ABOUT */}
      <section id="about" className="scroll-mt-16 py-12 md:py-16">
        <motion.div
          className={`${wrap} grid md:grid-cols-2 gap-8 md:gap-12 items-center`}
          initial={{ opacity: 0, y: 40 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true, margin: '-80px' }}
          transition={{ duration: 0.6 }}
        >
          <div className="space-y-4">
            <span className="inline-block f-cond uppercase tracking-widest text-xs bg-[#f2b632] px-3 py-1.5">Our story</span>
            <h2 className="f-slab text-3xl md:text-4xl leading-tight">A WARM PLACE TO EAT, MEET &amp; RELAX</h2>
            <p className="text-sm leading-relaxed text-[#3a1a0b]/85">
              SmartBistro is a cosy modern bistro in the heart of Kandy, made for catching up with friends, relaxed family lunches and quiet moments on your own. Our menu is short on purpose, so every dish is cooked fresh from local ingredients.
            </p>
            <p className="text-sm leading-relaxed text-[#3a1a0b]/85">
              We love good food and clever ideas. You order from your phone at the table and our little delivery robot brings your meal to you. Fast, fresh and a bit of the future.
            </p>
            <button
              onClick={() => scrollToSection('menu')}
              className="f-cond uppercase tracking-widest text-sm px-7 py-3 bg-[#d92b2b] text-white hover:bg-[#b82020] transition-colors"
            >
              See the menu
            </button>
          </div>
          <div className="aspect-[4/3] bg-[#1a0e08] overflow-hidden rounded-md">
            <SiteImg src={SITE_IMG.about} fallback={pickImg(3)} alt="" className="w-full h-full object-cover" />
          </div>
        </motion.div>
      </section>

      {/* CONTACT + FOOTER */}
      <footer id="contact" className="scroll-mt-16 bg-[#3a1a0b] text-white">
        <div className={`${wrap} py-10 grid grid-cols-1 md:grid-cols-4 gap-8`}>
          <div>
            <img src="/logo.png" alt="SmartBistro" className="w-24 h-24 object-contain mb-3" />
            <p className="f-slab text-2xl text-[#f2b632]">FIND US</p>
            <p className="text-sm text-white/70 mt-2">SmartBistro, Kandy<br />Fast, Fresh, Future</p>
          </div>
          <div>
            <h3 className="f-cond uppercase tracking-widest text-xs text-[#f2b632] mb-2">Address</h3>
            <p className="text-sm leading-relaxed text-white/85">No. 42, Peradeniya Road<br />Kandy, Central Province<br />Sri Lanka</p>
          </div>
          <div>
            <h3 className="f-cond uppercase tracking-widest text-xs text-[#f2b632] mb-2">Call us</h3>
            <p className="text-sm leading-relaxed text-white/85">+94 (0) 81 223 4567<br />+94 (0) 77 987 6543</p>
          </div>
          <div>
            <h3 className="f-cond uppercase tracking-widest text-xs text-[#f2b632] mb-2">Hours</h3>
            <p className="text-sm leading-relaxed text-white/85">Every day<br />10:00 AM – 11:00 PM</p>
          </div>
        </div>
        <div className="border-t border-white/10 py-4 pb-20 md:pb-4 text-center text-xs text-white/70">
          © 2026 SmartBistro, Kandy
        </div>
      </footer>

      {/* BACK TO TOP */}
      <AnimatePresence>
        {showTop && (
          <motion.button
            initial={{ opacity: 0, scale: 0.8 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.8 }}
            onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
            aria-label="Back to top"
            className="fixed z-30 right-4 bottom-32 md:bottom-6 md:right-auto md:left-6 w-11 h-11 rounded-full bg-[#3a1a0b] text-[#f2b632] shadow-lg flex items-center justify-center hover:bg-[#2a1208]"
          >
            <ChevronUp className="w-5 h-5" />
          </motion.button>
        )}
      </AnimatePresence>

      {/* FLOATING CART BAR */}
      <AnimatePresence>
        {cartCount > 0 && !showCart && (
          <motion.button
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 20 }}
            onClick={() => setShowCart(true)}
            className="fixed z-30 left-4 right-4 bottom-16 md:bottom-6 md:left-auto md:right-6 md:w-80 flex items-center justify-between px-4 py-3 bg-[#d92b2b] text-white shadow-xl"
          >
            <span className="f-cond uppercase tracking-widest text-sm">{cartCount} {cartCount === 1 ? 'item' : 'items'}</span>
            <span className="f-cond uppercase tracking-widest text-sm">View order · LKR {calculateTotal()}</span>
          </motion.button>
        )}
      </AnimatePresence>

      {/* CART DRAWER */}
      <AnimatePresence>
        {showCart && (
          <>
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setShowCart(false)}
              className="fixed inset-0 bg-black/50 z-50"
            />
            <motion.aside
              initial={{ x: '100%' }}
              animate={{ x: 0 }}
              exit={{ x: '100%' }}
              transition={{ type: 'tween', duration: 0.25 }}
              className="fixed top-0 right-0 bottom-0 w-full max-w-sm bg-white z-50 flex flex-col"
            >
              <div className="flex items-center justify-between px-5 h-16 bg-[#f2b632]" style={{ backgroundImage: PATTERN }}>
                <h2 className="f-slab text-xl">YOUR ORDER</h2>
                <button onClick={() => setShowCart(false)} className="p-1.5 hover:bg-black/10 rounded" aria-label="Close">
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="px-5 py-4 space-y-1.5 border-b border-[#3a1a0b]/10">
                <label className="f-cond uppercase tracking-widest text-xs">Your table</label>

                {tableName ? (
                  <div className="w-full bg-[#faf3e3] border-2 border-[#3a1a0b]/25 px-3 py-2.5 text-sm font-bold text-[#3a1a0b]">
                    {tableName} (from your table's QR code)
                  </div>
                ) : (
                  <div className="w-full bg-[#faf3e3] border-2 border-dashed border-[#d92b2b]/50 px-3 py-2.5 text-sm text-[#3a1a0b]">
                    Please scan the QR code on your table to order.
                  </div>
                )}

              </div>

              <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
                {cart.length === 0 ? (
                  <p className="text-sm text-[#3a1a0b]/60 py-10 text-center">Nothing added yet.</p>
                ) : (
                  cart.map(item => (
                    <div key={item.id} className="space-y-2">
                     <div className="flex items-center gap-3">
                      <img
                        src={item.image || FALLBACK_IMG}
                        alt=""
                        className="w-14 h-14 rounded-full object-cover border-2 border-white shadow bg-[#f1e7d6]"
                      />
                      <div className="min-w-0 flex-1">
                        <p className="f-cond uppercase text-base truncate">{item.name}</p>
                        <p className="text-xs text-[#d92b2b] font-semibold">LKR {Number(item.price) * item.qty}</p>
                      </div>
                      <div className="flex items-center bg-[#3a1a0b] text-white">
                        <button onClick={() => updateQty(item.id, -1)} className="p-2 hover:bg-white/10" aria-label="Decrease">
                          <Minus className="w-3 h-3" />
                        </button>
                        <span className="f-cond text-sm w-6 text-center">{item.qty}</span>
                        <button onClick={() => updateQty(item.id, 1)} className="p-2 hover:bg-white/10" aria-label="Increase">
                          <Plus className="w-3 h-3" />
                        </button>
                      </div>
                     </div>
                     <input
                       type="text"
                       value={item.note || ''}
                       onChange={(e) => updateNote(item.id, e.target.value)}
                       maxLength={80}
                       placeholder="Special request (e.g. no chili)"
                       className="w-full text-xs bg-[#faf3e3] border border-[#3a1a0b]/20 px-3 py-2 focus:outline-none focus:border-[#3a1a0b]"
                     />
                    </div>
                  ))
                )}
              </div>

              <div className="px-5 py-4 border-t border-[#3a1a0b]/10 space-y-3">
                <div className="flex items-baseline justify-between">
                  <span className="f-cond uppercase tracking-widest text-sm">Total</span>
                  <span className="f-slab text-2xl text-[#d92b2b]">LKR {calculateTotal()}</span>
                </div>
                <button
                  disabled={loading || cart.length === 0 || tableBusy || !tableName}
                  onClick={handleCheckout}
                  className="w-full py-3.5 f-cond uppercase tracking-widest text-sm bg-[#d92b2b] text-white hover:bg-[#b82020] disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                >
                  {loading ? 'Sending…' : tableBusy ? 'Table in use' : 'Place order'}
                </button>
                <p className="text-xs text-[#3a1a0b]/60 text-center">
                  {tableBusy ? 'This table has an order in progress.' : 'Pay at the counter.'}
                </p>
              </div>
            </motion.aside>
          </>
        )}
      </AnimatePresence>

      {/* RECEIPT EMAIL STEP */}
      <AnimatePresence>
        {showReceipt && (
          <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
            <motion.form
              onSubmit={(e) => { e.preventDefault(); placeOrder(receiptEmail); }}
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="bg-white border-t-8 border-[#f2b632] max-w-sm w-full p-6 space-y-4 shadow-2xl"
            >
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h3 className="f-slab text-2xl">WANT A RECEIPT?</h3>
                  <p className="text-sm text-[#3a1a0b]/70 mt-1">
                    Enter your email and we will send the receipt for {tableName}. We do not save it in our database. It is sent to our email service (EmailJS) only to deliver this receipt.
                  </p>
                </div>
                <button type="button" onClick={() => setShowReceipt(false)} aria-label="Close" className="p-1 -mr-1 hover:bg-[#3a1a0b]/10">
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="bg-[#faf3e3] px-4 py-3 flex items-baseline justify-between">
                <span className="f-cond uppercase tracking-widest text-xs">{cart.reduce((n, it) => n + it.qty, 0)} items</span>
                <span className="f-slab text-xl text-[#d92b2b]">LKR {calculateTotal()}</span>
              </div>

              <div>
                <input
                  type="email"
                  autoFocus
                  inputMode="email"
                  autoComplete="email"
                  value={receiptEmail}
                  onChange={(e) => { setReceiptEmail(e.target.value); setReceiptError(''); }}
                  placeholder="you@example.com"
                  className="w-full bg-white border-2 border-[#3a1a0b]/25 px-3 py-2.5 text-sm focus:outline-none focus:border-[#3a1a0b]"
                />
                {receiptError && <p className="text-xs text-[#d92b2b] mt-1.5">{receiptError}</p>}
              </div>

              <div className="space-y-2">
                <button
                  type="submit"
                  disabled={loading || !receiptEmail.trim()}
                  className="w-full py-3.5 f-cond uppercase tracking-widest text-sm bg-[#d92b2b] text-white hover:bg-[#b82020] disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                >
                  {loading ? 'Sending…' : 'Place order & email receipt'}
                </button>
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => placeOrder('')}
                  className="w-full py-3 f-cond uppercase tracking-widest text-xs border-2 border-[#3a1a0b]/30 hover:border-[#3a1a0b] disabled:opacity-40 transition-colors"
                >
                  Place order without receipt
                </button>
              </div>
            </motion.form>
          </div>
        )}
      </AnimatePresence>

      {/* CUSTOM ALERT MODAL */}
      <AnimatePresence>
        {alertMessage && (
          <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0, scale: 0.9 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.9 }}
              className="bg-white border-t-8 border-[#d92b2b] max-w-sm w-full p-6 space-y-4 shadow-2xl rounded-lg text-center"
            >
              <div className="w-12 h-12 bg-[#d92b2b]/10 rounded-full flex items-center justify-center mx-auto text-[#d92b2b]">
                <AlertCircle className="w-6 h-6" />
              </div>
              <h3 className="f-slab text-xl text-[#3a1a0b]">Notice</h3>
              <p className="text-sm text-[#3a1a0b]/80 leading-relaxed font-medium">
                {alertMessage}
              </p>
              <button
                onClick={() => setAlertMessage('')}
                className="w-full py-2.5 bg-[#3a1a0b] text-[#f2b632] f-cond uppercase tracking-widest text-xs hover:bg-[#2a1208] transition-colors"
              >
                OK
              </button>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
}