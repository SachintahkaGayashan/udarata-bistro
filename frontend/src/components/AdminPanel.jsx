import React, { useState, useEffect } from 'react';
import {
  Shield, LogOut, Utensils, ClipboardList, Plus, Trash2, Edit3,
  CheckCircle, AlertTriangle, Scale, Lock, Mail, RefreshCw, X, Save,
  Battery, MapPin, Navigation, Wifi, QrCode, Printer, ArrowRight, AlertCircle as AlertIcon,
  Star, Download, LayoutDashboard, History as HistoryIcon, Search, RotateCcw, Clock, Unlock
} from 'lucide-react';
import { db, auth } from '../firebase';
import { ref, onValue, push, set, update, remove } from 'firebase/database';
import { signInWithEmailAndPassword, signOut, onAuthStateChanged } from 'firebase/auth';
import { motion, AnimatePresence } from 'framer-motion';

// ---------- HTTPS (REST) helpers ----------
// Some phone networks block or slow the Firebase live connection, which leaves the admin
// pages empty. These helpers talk to the database over plain HTTPS instead, using the
// admin's own login token, so the same security rules still apply.
const dbBase = () => String(db.app.options.databaseURL || '').replace(/\/$/, '');

async function restReq(method, path, body) {
  const token = await auth.currentUser.getIdToken();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15000);
  try {
    const url = `${dbBase()}/${path ? path : ''}.json?auth=${encodeURIComponent(token)}`;
    const res = await fetch(url, {
      method,
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
    });
    if (!res.ok) {
      const err = new Error(`HTTP ${res.status}`);
      err.http = res.status; // a real answer from the server (for example permission denied)
      throw err;
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

// Write over HTTPS first; if the network itself fails, fall back to the normal Firebase connection.
async function viaRest(restFn, sdkFn) {
  try {
    return await restFn();
  } catch (err) {
    if (err && err.http) throw err;
    return await sdkFn();
  }
}
const dbMultiUpdate = (updates) => viaRest(() => restReq('PATCH', '', updates), () => update(ref(db), updates));
const dbPatch = (path, data) => viaRest(() => restReq('PATCH', path, data), () => update(ref(db, path), data));
const dbPut = (path, data) => viaRest(() => restReq('PUT', path, data), () => set(ref(db, path), data));
const dbRemove = (path) => viaRest(() => restReq('DELETE', path), () => remove(ref(db, path)));

const TABLES = ['Table 01', 'Table 02', 'Table 03', 'Table 04', 'Table 05', 'Table 06'];
const TAG_OPTIONS = ['veg', 'spicy', 'popular'];
const DEFAULT_CATEGORIES = ['Mains', 'Appetizers', 'Beverages'];
// category names typed by the admin: letters, numbers, spaces, & ' - only, max 24 characters
const cleanCategory = (v) => String(v || '').replace(/[^A-Za-z0-9&'\- ]/g, '').replace(/\s+/g, ' ').trim().slice(0, 24);
const EMPTY_FOOD = { name: '', price: '', category: 'Mains', image: '', desc: '', tags: [], soldOut: false };

const ROBOT_DISPATCH_STATUS = 'DELIVERING';
// A served order keeps its table locked until the robot is back in the kitchen (safety limit: 60 min)
const RETURN_MAX_MS = 60 * 60 * 1000;

// Image upload (Cloudinary, unsigned preset). Both values are public, never put an API secret here.
const CLOUD_NAME = import.meta.env.VITE_CLOUDINARY_CLOUD_NAME;
const UPLOAD_PRESET = import.meta.env.VITE_CLOUDINARY_UPLOAD_PRESET;
const MAX_IMAGE_MB = 5;

const ROBOT_HOLD_MAX_MS = 12 * 60 * 60 * 1000;

// every step of an order is saved with its time in Firebase (orders/<id>/<field>)
const TIMELINE = [
  ['Ordered', 'timestamp'],
  ['Preparing', 'preparingAt'],
  ['Ready', 'readyAt'],
  ['Dispatched', 'dispatchedAt'],
  ['Arrived', 'arrivedAt'],
  ['Opened', 'openedAt'],
  ['Closed', 'closedAt'],
  ['Collected', 'collectedAt'],
  ['Served', 'servedAt'],
  ['Robot back', 'robotReturnedAt'],
];
const shortTime = (ts) => (ts ? new Date(Number(ts)).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '');
const fullTime = (ts) => (ts ? new Date(Number(ts)).toLocaleString('en-GB') : '');

const STAGE_LABELS = ['Pending', 'Preparing', 'Ready', 'On the way', 'Served'];

const NEXT_ACTION = [
  { label: 'Start preparing', status: 'PREPARING' },
  { label: 'Mark ready', status: 'READY' },
  { label: 'Dispatch robot', status: 'CONFIRMED & DISPATCHED' },
  { label: 'Mark served', status: 'SERVED' },
  null,
];

const getStage = (status) => {
  const s = String(status || 'PENDING').toUpperCase();
  if (s.includes('SERVED') || s.includes('COMPLETED')) return 4;
  if (s.includes('CONFIRMED') || s.includes('DISPATCHED')) return 3;
  if (s.includes('READY')) return 2;
  if (s.includes('PREPAR') || s.includes('COOKING')) return 1;
  return 0;
};

const stageBadge = (stage) => {
  if (stage === 0) return 'bg-[#f2b632] text-[#3a1a0b]';
  if (stage === 1) return 'bg-[#b5542a] text-white';
  if (stage === 2) return 'bg-[#2e7d32] text-white';
  if (stage === 3) return 'bg-[#1f5f8b] text-white';
  return 'bg-[#3a1a0b]/15 text-[#3a1a0b]/70';
};

const normalizeTags = (tags) => {
  if (Array.isArray(tags)) return tags.map(t => String(t).trim().toLowerCase()).filter(Boolean);
  if (typeof tags === 'string') return tags.split(',').map(t => t.trim().toLowerCase()).filter(Boolean);
  return [];
};

const inp = 'w-full bg-white border-2 border-[#3a1a0b]/25 px-3 py-2.5 text-sm focus:outline-none focus:border-[#3a1a0b]';
const lbl = 'f-cond uppercase tracking-widest text-xs block mb-1';
const btnRed = 'f-cond uppercase tracking-widest text-xs px-5 py-3 bg-[#d92b2b] text-white hover:bg-[#b82020] transition-colors';
const btnBrown = 'f-cond uppercase tracking-widest text-xs px-5 py-3 bg-[#3a1a0b] text-[#f2b632] hover:bg-[#2a1208] transition-colors';
const btnLine = 'f-cond uppercase tracking-widest text-xs px-4 py-3 border-2 border-[#3a1a0b]/30 hover:border-[#3a1a0b] transition-colors';

function Fonts() {
  return (
    <style>{`
      @import url('https://fonts.googleapis.com/css2?family=Alfa+Slab+One&family=Oswald:wght@400;500;600&family=Montserrat:wght@400;500;600&display=swap');
      .f-slab { font-family: 'Alfa Slab One', Georgia, serif; font-weight: 400; }
      .f-cond { font-family: 'Oswald', 'Arial Narrow', sans-serif; }
      .f-body { font-family: 'Montserrat', system-ui, sans-serif; }
    `}</style>
  );
}

// ================= Order helpers (used by Live orders, History and Dashboard) =================
const orderNo = (o) => String(o.id || '').slice(-6).toUpperCase();
const orderTotal = (o) => Number(o.total) || 0;
const orderTime = (o) => Number(o.timestamp) || 0;
const fmtMoney = (n) => `LKR ${Math.round(Number(n) || 0).toLocaleString('en-US')}`;
const pad2 = (n) => String(n).padStart(2, '0');
const dayKey = (ts) => {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
};
// local midnight, n days ago (0 = today)
const daysAgoStart = (n) => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - n);
  return d.getTime();
};
const itemsSummary = (o) => (o.items || []).map(it => `${it.qty}× ${it.name}`).join(', ');

// Price check: does the order total match its items, and do the item prices match the current menu?
// Returns a list of problems (empty list = order looks fine).
const checkOrder = (o, menuItems) => {
  const items = o.items || [];
  const sum = items.reduce((s, it) => s + (Number(it.price) || 0) * (Number(it.qty) || 0), 0);
  const issues = [];
  if (Math.round(sum) !== Math.round(orderTotal(o))) {
    issues.push(`Total says ${fmtMoney(orderTotal(o))} but the items add up to ${fmtMoney(sum)}`);
  }
  items.forEach(it => {
    const m = menuItems.find(x => x.id === it.id);
    // a price that was changed in the admin panel AFTER the order was placed is not a problem
    const changedLater = Number(m?.priceUpdatedAt) > orderTime(o);
    if (m && !changedLater && Number(m.price) !== Number(it.price)) {
      issues.push(`${it.name}: ordered at ${fmtMoney(it.price)}, menu price is ${fmtMoney(m.price)}`);
    }
  });
  return issues;
};

// cells starting with = + - @ tab or CR are prefixed so spreadsheets don't run them as formulas
const downloadCsv = (filename, rows) => {
  const cell = (v) => {
    let s = String(v ?? '');
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return `"${s.replace(/"/g, '""')}"`;
  };
  const csv = rows.map(r => r.map(cell).join(',')).join('\n');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
};

const RANGES = [
  { id: 1, label: 'Today' },
  { id: 7, label: '7 days' },
  { id: 30, label: '30 days' },
  { id: 0, label: 'All time' },
];
const STAGE_COLORS = ['#f2b632', '#b5542a', '#2e7d32', '#1f5f8b', '#3a1a0b'];

// Everything the dashboard shows, computed from the orders list.
// Revenue counts SERVED orders only (food that was actually delivered).
function computeStats(orders, rangeDays, nowTs) {
  const from = rangeDays === 0 ? 0 : daysAgoStart(rangeDays - 1);
  const inRange = orders.filter(o => orderTime(o) >= from);
  const served = inRange.filter(o => getStage(o.status) === 4);
  const revenue = served.reduce((s, o) => s + orderTotal(o), 0);

  const stageCounts = [0, 0, 0, 0, 0];
  inRange.forEach(o => { stageCounts[getStage(o.status)] += 1; });

  const dishMap = {};
  inRange.forEach(o => (o.items || []).forEach(it => {
    const key = it.name || 'Unknown';
    if (!dishMap[key]) dishMap[key] = { name: key, qty: 0, revenue: 0 };
    const qty = Number(it.qty) || 0;
    dishMap[key].qty += qty;
    dishMap[key].revenue += (Number(it.price) || 0) * qty;
  }));
  const topDishes = Object.values(dishMap).sort((a, b) => b.qty - a.qty).slice(0, 6);

  // per-day series (Today shows the last 7 days, All time the last 30, so the chart is never a single bar)
  const chartDays = rangeDays === 0 ? 30 : rangeDays === 1 ? 7 : rangeDays;
  const days = [];
  for (let i = chartDays - 1; i >= 0; i--) {
    const start = daysAgoStart(i);
    days.push({ key: dayKey(start), date: new Date(start), orders: 0, revenue: 0 });
  }
  const dayIndex = {};
  days.forEach((d, i) => { dayIndex[d.key] = i; });
  orders.forEach(o => {
    if (!orderTime(o)) return;
    const idx = dayIndex[dayKey(orderTime(o))];
    if (idx === undefined) return;
    days[idx].orders += 1;
    if (getStage(o.status) === 4) days[idx].revenue += orderTotal(o);
  });

  // busiest hours (opening hours 10-22 always shown, extended if orders fall outside them)
  const hourCounts = Array(24).fill(0);
  inRange.forEach(o => { if (orderTime(o)) hourCounts[new Date(orderTime(o)).getHours()] += 1; });
  let lo = 10;
  let hi = 22;
  hourCounts.forEach((c, h) => { if (c > 0) { lo = Math.min(lo, h); hi = Math.max(hi, h); } });
  const hours = [];
  for (let h = lo; h <= hi; h++) hours.push({ hour: h, count: hourCounts[h] });

  // orders still being handled, longest-waiting first
  const waiting = orders
    .filter(o => getStage(o.status) < 4)
    .map(o => ({ ...o, ageMin: Math.max(0, Math.floor((nowTs - orderTime(o)) / 60000)) }))
    .sort((a, b) => b.ageMin - a.ageMin);

  return {
    placed: inRange.length,
    servedCount: served.length,
    revenue,
    avg: served.length ? revenue / served.length : 0,
    activeCount: waiting.length,
    stageCounts,
    topDishes,
    days,
    hours,
    waiting,
  };
}

const hourLabel = (h) => `${h % 12 || 12}${h < 12 ? 'am' : 'pm'}`;

// Simple single-series bar chart: thin bars on a baseline, hover (or focus) a bar to read its value
function BarChart({ data, format }) {
  const [hover, setHover] = useState(null);
  const max = Math.max(1, ...data.map(d => d.value));
  const step = data.length > 10 ? Math.ceil(data.length / 8) : 1;
  const active = hover !== null ? data[hover] : null;

  return (
    <div>
      <div className="h-6 text-sm" aria-live="polite">
        {active
          ? <span><strong>{active.tooltip}</strong></span>
          : <span className="text-[#3a1a0b]/50">Hover a bar to see the exact figure</span>}
      </div>
      <div className="flex gap-2">
        <div className="flex flex-col justify-between text-[10px] text-[#3a1a0b]/50 h-44 w-14 text-right pr-1">
          <span>{format(max)}</span>
          <span>{format(max / 2)}</span>
          <span>0</span>
        </div>
        <div className="flex-1 min-w-0">
          <div className="relative h-44 border-b border-[#3a1a0b]/40">
            <div className="absolute inset-x-0 top-0 border-t border-dashed border-[#3a1a0b]/15" />
            <div className="absolute inset-x-0 top-1/2 border-t border-dashed border-[#3a1a0b]/15" />
            <div className="absolute inset-0 flex items-end gap-1" onMouseLeave={() => setHover(null)}>
              {data.map((d, i) => (
                <div
                  key={d.key}
                  tabIndex={0}
                  role="img"
                  aria-label={d.tooltip}
                  title={d.tooltip}
                  onMouseEnter={() => setHover(i)}
                  onFocus={() => setHover(i)}
                  onBlur={() => setHover(null)}
                  className="flex-1 h-full flex items-end justify-center outline-none"
                >
                  <div
                    className="w-full max-w-[28px] rounded-t-[4px] transition-colors"
                    style={{
                      height: `${(d.value / max) * 100}%`,
                      minHeight: d.value > 0 ? 3 : 0,
                      background: hover === i ? '#d92b2b' : '#3a1a0b',
                    }}
                  />
                </div>
              ))}
            </div>
          </div>
          <div className="flex gap-1 mt-1.5">
            {data.map((d, i) => (
              <div key={d.key} className="flex-1 relative h-4">
                {i % step === 0 && (
                  <span className="absolute left-1/2 -translate-x-1/2 whitespace-nowrap text-[10px] text-[#3a1a0b]/60">
                    {d.label}
                  </span>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

// Horizontal bars with the label and number written out (colour never carries the meaning alone)
function HBarList({ rows, emptyText }) {
  const max = Math.max(1, ...rows.map(r => r.value));
  if (rows.length === 0) {
    return <p className="text-sm text-[#3a1a0b]/60 py-6 text-center">{emptyText}</p>;
  }
  return (
    <div className="space-y-3">
      {rows.map(r => (
        <div key={r.label}>
          <div className="flex justify-between gap-3 text-sm">
            <span className="truncate">{r.label}</span>
            <span className="text-[#3a1a0b]/70 whitespace-nowrap">{r.right}</span>
          </div>
          <div className="h-2 bg-[#3a1a0b]/10 mt-1 rounded-[4px] overflow-hidden">
            <div
              className="h-full rounded-[4px]"
              style={{ width: `${(r.value / max) * 100}%`, minWidth: r.value > 0 ? 4 : 0, background: r.color || '#3a1a0b' }}
            />
          </div>
        </div>
      ))}
    </div>
  );
}

function Card({ title, subtitle, right, children, className = '' }) {
  return (
    <section className={`bg-white border-t-4 border-[#3a1a0b] shadow-sm p-5 space-y-4 ${className}`}>
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <h3 className="f-cond uppercase tracking-widest text-sm font-semibold">{title}</h3>
          {subtitle && <p className="text-xs text-[#3a1a0b]/60 mt-0.5">{subtitle}</p>}
        </div>
        {right}
      </div>
      {children}
    </section>
  );
}

function Chip({ active, onClick, children }) {
  return (
    <button
      onClick={onClick}
      className={`f-cond uppercase tracking-widest text-xs px-3.5 py-1.5 rounded-full border-2 transition-colors ${
        active ? 'bg-[#3a1a0b] border-[#3a1a0b] text-[#f2b632]' : 'border-[#3a1a0b]/25 hover:border-[#3a1a0b]'
      }`}
    >
      {children}
    </button>
  );
}

function DashboardTab({ orders, menuItems, reviews, subscribers, robot, robotWeight, weightReady, weightOverride, goTab }) {
  const [rangeDays, setRangeDays] = useState(7);
  const [metric, setMetric] = useState('revenue'); // 'revenue' | 'orders'
  const [showTable, setShowTable] = useState(false);
  const [nowTs, setNowTs] = useState(Date.now());

  // keeps "waiting X min" fresh
  useEffect(() => {
    const t = setInterval(() => setNowTs(Date.now()), 30000);
    return () => clearInterval(t);
  }, []);

  const s = computeStats(orders, rangeDays, nowTs);
  const rangeLabel = (RANGES.find(r => r.id === rangeDays) || RANGES[0]).label.toLowerCase();

  const dayLabel = (d) => (s.days.length <= 7
    ? d.date.toLocaleDateString('en-GB', { weekday: 'short' })
    : d.date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }));
  const dayFull = (d) => d.date.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });

  const dayData = s.days.map(d => ({
    key: d.key,
    label: dayLabel(d),
    value: metric === 'revenue' ? d.revenue : d.orders,
    tooltip: `${dayFull(d)}: ${fmtMoney(d.revenue)} revenue · ${d.orders} ${d.orders === 1 ? 'order' : 'orders'}`,
  }));
  const hourData = s.hours.map(h => ({
    key: String(h.hour),
    label: hourLabel(h.hour),
    value: h.count,
    tooltip: `${hourLabel(h.hour)}: ${h.count} ${h.count === 1 ? 'order' : 'orders'}`,
  }));

  const ratings = reviews.map(r => Math.min(5, Math.max(1, Math.round(Number(r.rating)) || 5)));
  const avgRating = ratings.length ? ratings.reduce((a, b) => a + b, 0) / ratings.length : 0;
  const soldOut = menuItems.filter(i => i.soldOut).length;

  const kpi = (label, value, sub, onClick) => (
    <div
      onClick={onClick}
      className={`bg-white border-t-4 border-[#3a1a0b] shadow-sm p-5 ${onClick ? 'cursor-pointer hover:bg-[#fffaf0]' : ''}`}
    >
      <p className="f-cond uppercase tracking-widest text-xs">{label}</p>
      <p className="f-slab text-3xl mt-2 break-words">{value}</p>
      <p className="text-xs text-[#3a1a0b]/60 mt-1">{sub}</p>
    </div>
  );

  return (
    <div className="space-y-6">
      <div className="flex items-end justify-between flex-wrap gap-3">
        <div>
          <h2 className="f-slab text-3xl">DASHBOARD</h2>
          <p className="text-sm text-[#3a1a0b]/70 mt-1">How the restaurant is doing. Revenue counts served orders only.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {RANGES.map(r => (
            <Chip key={r.id} active={rangeDays === r.id} onClick={() => setRangeDays(r.id)}>{r.label}</Chip>
          ))}
        </div>
      </div>

      {/* Headline numbers */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {kpi('Orders placed', s.placed, `${s.servedCount} served · ${rangeLabel}`)}
        {kpi('Revenue', fmtMoney(s.revenue), `from ${s.servedCount} served ${s.servedCount === 1 ? 'order' : 'orders'}`)}
        {kpi('Average order', fmtMoney(s.avg), 'per served order')}
        {kpi('Active now', s.activeCount, s.activeCount ? 'open Live orders →' : 'nothing waiting', () => goTab('orders'))}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        <Card
          className="lg:col-span-2"
          title={metric === 'revenue' ? 'Revenue per day' : 'Orders per day'}
          subtitle={`Last ${s.days.length} days`}
          right={
            <div className="flex gap-2">
              <Chip active={metric === 'revenue'} onClick={() => setMetric('revenue')}>Revenue</Chip>
              <Chip active={metric === 'orders'} onClick={() => setMetric('orders')}>Orders</Chip>
            </div>
          }
        >
          <BarChart data={dayData} format={metric === 'revenue' ? (n) => Math.round(n).toLocaleString('en-US') : (n) => String(Math.round(n * 10) / 10)} />
          <button
            onClick={() => setShowTable(v => !v)}
            className="f-cond uppercase tracking-widest text-xs underline"
          >
            {showTable ? 'Hide table' : 'Show as table'}
          </button>
          {showTable && (
            <div className="overflow-x-auto max-h-64 overflow-y-auto">
              <table className="w-full text-sm text-left">
                <thead>
                  <tr className="f-cond uppercase tracking-widest text-xs border-b border-[#3a1a0b]/20">
                    <th className="py-2 pr-4">Date</th>
                    <th className="py-2 pr-4">Orders</th>
                    <th className="py-2">Revenue</th>
                  </tr>
                </thead>
                <tbody>
                  {[...s.days].reverse().map(d => (
                    <tr key={d.key} className="border-b border-[#3a1a0b]/10">
                      <td className="py-1.5 pr-4">{dayFull(d)}</td>
                      <td className="py-1.5 pr-4">{d.orders}</td>
                      <td className="py-1.5">{fmtMoney(d.revenue)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>

        <Card title="Orders by status" subtitle={`Orders placed · ${rangeLabel}`}>
          <HBarList
            emptyText="No orders in this period."
            rows={s.placed === 0 ? [] : STAGE_LABELS.map((label, i) => ({
              label,
              value: s.stageCounts[i],
              right: String(s.stageCounts[i]),
              color: STAGE_COLORS[i],
            }))}
          />
        </Card>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        <Card title="Top dishes" subtitle={`By quantity ordered · ${rangeLabel}`}>
          <HBarList
            emptyText="No dishes ordered in this period."
            rows={s.topDishes.map(d => ({
              label: d.name,
              value: d.qty,
              right: `${d.qty} · ${fmtMoney(d.revenue)}`,
            }))}
          />
        </Card>

        <Card title="Busiest hours" subtitle={`Orders by hour of day · ${rangeLabel}`}>
          <BarChart data={hourData} format={(n) => String(Math.round(n * 10) / 10)} />
        </Card>

        <Card title="Waiting longest" subtitle="Orders not yet served">
          {s.waiting.length === 0 ? (
            <p className="text-sm text-[#3a1a0b]/60 py-6 text-center">No orders waiting. 🎉</p>
          ) : (
            <ul className="space-y-2">
              {s.waiting.slice(0, 5).map(o => {
                const st = getStage(o.status);
                const late = o.ageMin >= 15 && st < 3;
                return (
                  <li
                    key={o.id}
                    onClick={() => goTab('orders')}
                    className="flex items-center justify-between gap-3 text-sm cursor-pointer hover:bg-[#fffaf0] -mx-2 px-2 py-1.5"
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <span className="f-cond uppercase text-base">{o.tableName}</span>
                      <span className={`f-cond uppercase tracking-widest text-[10px] px-2 py-0.5 ${stageBadge(st)}`}>{STAGE_LABELS[st]}</span>
                    </span>
                    <span className={`flex items-center gap-1 whitespace-nowrap ${late ? 'text-[#d92b2b] font-semibold' : 'text-[#3a1a0b]/70'}`}>
                      <Clock className="w-3.5 h-3.5" /> {o.ageMin} min{late ? ' · late' : ''}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>
      </div>

      {/* Quick snapshot of the rest of the system */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border-t-4 border-[#3a1a0b] shadow-sm p-5 cursor-pointer hover:bg-[#fffaf0]" onClick={() => goTab('robot')}>
          <p className="f-cond uppercase tracking-widest text-xs">Robot</p>
          <p className="f-slab text-2xl mt-2">{robot.battery}%</p>
          <p className="text-xs text-[#3a1a0b]/60 mt-1">
            battery · load {robotWeight}g ({weightReady ? 'ready' : 'empty'}){weightOverride !== 'AUTO' ? ' · OVERRIDE' : ''} ·{' '}
            <span className={robot.roadblock ? 'text-[#d92b2b] font-semibold' : ''}>{robot.roadblock ? 'path blocked' : 'path clear'}</span>
          </p>
        </div>
        <div className="bg-white border-t-4 border-[#3a1a0b] shadow-sm p-5 cursor-pointer hover:bg-[#fffaf0]" onClick={() => goTab('reviews')}>
          <p className="f-cond uppercase tracking-widest text-xs">Reviews</p>
          <p className="f-slab text-2xl mt-2">{ratings.length ? `${avgRating.toFixed(1)} ★` : '–'}</p>
          <p className="text-xs text-[#3a1a0b]/60 mt-1">{reviews.length} {reviews.length === 1 ? 'review' : 'reviews'}</p>
        </div>
        <div className="bg-white border-t-4 border-[#3a1a0b] shadow-sm p-5 cursor-pointer hover:bg-[#fffaf0]" onClick={() => goTab('newsletter')}>
          <p className="f-cond uppercase tracking-widest text-xs">Newsletter</p>
          <p className="f-slab text-2xl mt-2">{subscribers.length}</p>
          <p className="text-xs text-[#3a1a0b]/60 mt-1">{subscribers.length === 1 ? 'subscriber' : 'subscribers'}</p>
        </div>
        <div className="bg-white border-t-4 border-[#3a1a0b] shadow-sm p-5 cursor-pointer hover:bg-[#fffaf0]" onClick={() => goTab('menu')}>
          <p className="f-cond uppercase tracking-widest text-xs">Menu</p>
          <p className="f-slab text-2xl mt-2">{menuItems.length}</p>
          <p className="text-xs text-[#3a1a0b]/60 mt-1">dishes · {soldOut} sold out</p>
        </div>
      </div>
    </div>
  );
}

// Past records: every order, searchable by date, table, dish
function HistoryTab({ orders, onDelete }) {
  const [scope, setScope] = useState('served'); // 'served' | 'all'
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [table, setTable] = useState('');
  const [q, setQ] = useState('');
  const [sort, setSort] = useState('new'); // 'new' | 'old' | 'high'
  const [visible, setVisible] = useState(20);

  const setQuick = (days) => {
    if (days === 0) {
      setFrom('');
      setTo('');
    } else {
      setFrom(dayKey(daysAgoStart(days - 1)));
      setTo(dayKey(Date.now()));
    }
    setVisible(20);
  };

  const fromTs = from ? new Date(`${from}T00:00:00`).getTime() : 0;
  const toTs = to ? new Date(`${to}T23:59:59.999`).getTime() : Infinity;
  const ql = q.trim().toLowerCase();

  const rows = orders
    .filter(o => {
      const st = getStage(o.status);
      if (scope === 'served' && st !== 4) return false;
      const t = orderTime(o);
      if (t < fromTs || t > toTs) return false;
      if (table && o.tableName !== table) return false;
      if (ql) {
        const hay = `${o.tableName || ''} ${orderNo(o)} ${(o.items || []).map(it => `${it.name} ${it.note || ''}`).join(' ')}`.toLowerCase();
        if (!hay.includes(ql)) return false;
      }
      return true;
    })
    .sort((a, b) => {
      if (sort === 'old') return orderTime(a) - orderTime(b);
      if (sort === 'high') return orderTotal(b) - orderTotal(a);
      return orderTime(b) - orderTime(a);
    });

  const servedRows = rows.filter(o => getStage(o.status) === 4);
  const revenue = servedRows.reduce((sum, o) => sum + orderTotal(o), 0);
  const changed = scope !== 'served' || from || to || table || q || sort !== 'new';

  const reset = () => {
    setScope('served');
    setFrom('');
    setTo('');
    setTable('');
    setQ('');
    setSort('new');
    setVisible(20);
  };

  const exportCsv = () => {
    const header = ['Order no.', 'Date', 'Time', 'Table', 'Items', 'Notes', 'Total (LKR)', 'Status',
      'Preparing at', 'Ready at', 'Dispatched at', 'Arrived at', 'Container opened at', 'Container closed at', 'Collected at', 'Served at', 'Robot returned at'];
    const body = rows.map(o => {
      const d = new Date(orderTime(o));
      const notes = (o.items || []).filter(it => it.note).map(it => `${it.name}: ${it.note}`).join('; ');
      return [
        orderNo(o),
        orderTime(o) ? d.toLocaleDateString('en-GB') : '',
        orderTime(o) ? d.toLocaleTimeString() : '',
        o.tableName,
        itemsSummary(o),
        notes,
        orderTotal(o),
        STAGE_LABELS[getStage(o.status)],
        fullTime(o.preparingAt),
        fullTime(o.readyAt),
        fullTime(o.dispatchedAt),
        fullTime(o.arrivedAt),
        fullTime(o.openedAt),
        fullTime(o.closedAt),
        fullTime(o.collectedAt),
        fullTime(o.servedAt),
        fullTime(o.robotReturnedAt),
      ];
    });
    downloadCsv(`orders-history-${dayKey(Date.now())}.csv`, [header, ...body]);
  };

  return (
    <div className="space-y-5">
      <div className="flex justify-between items-end flex-wrap gap-3">
        <div>
          <h2 className="f-slab text-3xl">ORDER HISTORY</h2>
          <p className="text-sm text-[#3a1a0b]/70 mt-1">Past records. By default only served orders are listed.</p>
        </div>
        <button
          onClick={exportCsv}
          disabled={rows.length === 0}
          className={`${btnRed} flex items-center gap-2 disabled:opacity-40 disabled:cursor-not-allowed`}
        >
          <Download className="w-4 h-4" /> Download CSV
        </button>
      </div>

      <div className="bg-white border border-[#3a1a0b]/15 p-4 space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="f-cond uppercase tracking-widest text-xs mr-1">Quick range</span>
          <Chip active={false} onClick={() => setQuick(1)}>Today</Chip>
          <Chip active={false} onClick={() => setQuick(7)}>7 days</Chip>
          <Chip active={false} onClick={() => setQuick(30)}>30 days</Chip>
          <Chip active={!from && !to} onClick={() => setQuick(0)}>All time</Chip>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2 text-sm">
            From
            <input type="date" value={from} max={to || undefined} onChange={(e) => { setFrom(e.target.value); setVisible(20); }} className={`${inp} !w-auto`} />
          </label>
          <label className="flex items-center gap-2 text-sm">
            To
            <input type="date" value={to} min={from || undefined} onChange={(e) => { setTo(e.target.value); setVisible(20); }} className={`${inp} !w-auto`} />
          </label>
          <select value={table} onChange={(e) => { setTable(e.target.value); setVisible(20); }} className={`${inp} !w-auto`}>
            <option value="">All tables</option>
            {TABLES.map(t => <option key={t} value={t}>{t}</option>)}
          </select>
          <select value={scope} onChange={(e) => { setScope(e.target.value); setVisible(20); }} className={`${inp} !w-auto`}>
            <option value="served">Served orders only</option>
            <option value="all">All orders</option>
          </select>
          <select value={sort} onChange={(e) => setSort(e.target.value)} className={`${inp} !w-auto`}>
            <option value="new">Newest first</option>
            <option value="old">Oldest first</option>
            <option value="high">Highest total</option>
          </select>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative flex-1 min-w-[200px]">
            <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-[#3a1a0b]/50" />
            <input
              type="text"
              value={q}
              onChange={(e) => { setQ(e.target.value); setVisible(20); }}
              placeholder="Search table, order no., dish or note…"
              className={`${inp} pl-9`}
            />
          </div>
          {changed && (
            <button onClick={reset} className="f-cond uppercase tracking-widest text-xs flex items-center gap-1.5 underline">
              <RotateCcw className="w-3.5 h-3.5" /> Reset
            </button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-3 gap-4">
        <div className="bg-white border-t-4 border-[#3a1a0b] shadow-sm p-4">
          <p className="f-cond uppercase tracking-widest text-xs">Orders found</p>
          <p className="f-slab text-2xl mt-1">{rows.length}</p>
        </div>
        <div className="bg-white border-t-4 border-[#3a1a0b] shadow-sm p-4">
          <p className="f-cond uppercase tracking-widest text-xs">Revenue (served)</p>
          <p className="f-slab text-2xl mt-1 break-words">{fmtMoney(revenue)}</p>
        </div>
        <div className="bg-white border-t-4 border-[#3a1a0b] shadow-sm p-4">
          <p className="f-cond uppercase tracking-widest text-xs">Average order</p>
          <p className="f-slab text-2xl mt-1 break-words">{fmtMoney(servedRows.length ? revenue / servedRows.length : 0)}</p>
        </div>
      </div>

      {rows.length === 0 ? (
        <div className="text-center py-16 text-[#3a1a0b]/60 border-2 border-dashed border-[#3a1a0b]/20">
          <p className="text-sm">No orders match these filters.</p>
        </div>
      ) : (
        <div className="bg-white shadow-sm overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead>
              <tr className="f-cond uppercase tracking-widest text-xs bg-[#3a1a0b] text-[#f2b632]">
                <th className="px-4 py-3">Order</th>
                <th className="px-4 py-3">Date &amp; time</th>
                <th className="px-4 py-3">Table</th>
                <th className="px-4 py-3">Items</th>
                <th className="px-4 py-3 text-right">Total</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3 w-10"></th>
              </tr>
            </thead>
            <tbody>
              {rows.slice(0, visible).map(o => {
                const st = getStage(o.status);
                return (
                  <tr key={o.id} className="border-t border-[#3a1a0b]/10 align-top">
                    <td className="px-4 py-3 font-mono text-xs whitespace-nowrap">#{orderNo(o)}</td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      {orderTime(o) ? (
                        <>
                          {new Date(orderTime(o)).toLocaleDateString('en-GB')}
                          <span className="block text-xs text-[#3a1a0b]/60">{new Date(orderTime(o)).toLocaleTimeString()}</span>
                        </>
                      ) : '–'}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">{o.tableName}</td>
                    <td className="px-4 py-3 min-w-[220px]">
                      {(o.items || []).map((it, i) => (
                        <div key={i}>
                          {it.qty} × {it.name}
                          {it.note && <span className="block text-xs italic text-[#d92b2b]">“{it.note}”</span>}
                        </div>
                      ))}
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap">{fmtMoney(orderTotal(o))}</td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <span className={`f-cond uppercase tracking-widest text-[10px] px-2 py-1 ${stageBadge(st)}`}>{STAGE_LABELS[st]}</span>
                    </td>
                    <td className="px-4 py-3">
                      <button
                        onClick={() => onDelete(o.id)}
                        className="p-1.5 text-[#d92b2b] hover:bg-[#d92b2b] hover:text-white transition-colors"
                        title="Delete record"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {rows.length > visible && (
        <div className="text-center">
          <button onClick={() => setVisible(v => v + 20)} className={btnLine}>
            Show more ({rows.length - visible} left)
          </button>
        </div>
      )}
    </div>
  );
}

export default function AdminPanel() {
  const [user, setUser] = useState(null);
  const [isAdmin, setIsAdmin] = useState(false); // true only when the account has the `admin` custom claim
  const [authLoading, setAuthLoading] = useState(true);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loginError, setLoginError] = useState('');

  const [activeTab, setActiveTab] = useState('dashboard');

  const [orders, setOrders] = useState([]);
  const [menuItems, setMenuItems] = useState([]);
  const [robotWeight, setRobotWeight] = useState(0);
  // Live orders filters
  const [liveStatus, setLiveStatus] = useState('active'); // 'active' | 'all' | '0'..'4'
  const [liveTable, setLiveTable] = useState('');
  const [liveNotesOnly, setLiveNotesOnly] = useState(false);
  const [liveSearch, setLiveSearch] = useState('');
  const [liveSort, setLiveSort] = useState('newest'); // 'newest' | 'oldest'
  const WEIGHT_LIMIT = 100; // below this = no food placed, this or more = food placed

  const [tableStatus, setTableStatus] = useState({});

  const [robotStatusData, setRobotStatusData] = useState({
    battery: 0,
    assignedTable: 'None',
    location: 'Charging Dock',
    roadblock: false,
    status: 'IDLE',
    selectedOrderId: null,
    currentOrderId: null,
    weightOverride: 'AUTO',
    lockCmd: null,
    lockCmdAt: null,
    container: 'CLOSED',
    containerOpenedAt: null,
    containerClosedAt: null
  });

  // Weight override (set from the Robot Status tab): the kitchen can tell the system that food IS on the robot
  // or that NO food is on it, whatever the load sensor says. 'AUTO' = use the real sensor.
  const weightOverride = ['FOOD', 'NONE'].includes(robotStatusData.weightOverride) ? robotStatusData.weightOverride : 'AUTO';
  const weightReady = weightOverride === 'FOOD' ? true : weightOverride === 'NONE' ? false : robotWeight >= WEIGHT_LIMIT;

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingFood, setEditingFood] = useState(null);
  const [foodForm, setFoodForm] = useState(EMPTY_FOOD);
  const [customTag, setCustomTag] = useState('');
  const [newCategoryMode, setNewCategoryMode] = useState(false);
  const [newCategoryText, setNewCategoryText] = useState('');
  const [uploading, setUploading] = useState(false);
  const [alertMessage, setAlertMessage] = useState(''); // Custom Alert Modal State
  // Custom confirm dialog (replaces the browser's plain window.confirm): { kind, title, body, chip, note, confirmLabel, danger, onConfirm }
  const [confirmDialog, setConfirmDialog] = useState(null);
  // some notices have a shortcut button that jumps to the Robot Status tab (where the override buttons are)
  const [alertGoRobot, setAlertGoRobot] = useState(false);
  // staff-issued unlock QR (for customers without a receipt email, and for testing the camera): { orderId, table, code }
  const [qrView, setQrView] = useState(null);
  const showRobotNotice = (msg) => { setAlertGoRobot(true); setAlertMessage(msg); };
  const [reviews, setReviews] = useState([]);
  const [subscribers, setSubscribers] = useState([]);

  // Auth state + admin claim check
  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (currentUser) => {
      setUser(currentUser);
      if (currentUser) {
        try {
          const tokenResult = await currentUser.getIdTokenResult(true); // force refresh so new claims are picked up
          setIsAdmin(tokenResult.claims.admin === true);
        } catch (err) {
          console.error(err);
          setIsAdmin(false);
        }
      } else {
        setIsAdmin(false);
      }
      setAuthLoading(false);
    });
    return () => unsubscribe();
  }, []);

  // Data listeners: only for admins
  useEffect(() => {
    if (!user || !isAdmin) return;

    const listFrom = (data) => (data ? Object.keys(data).map(key => ({ id: key, ...data[key] })) : []);
    // one place that knows how each database path is stored in React state
    const handlers = {
      orders: (data) => setOrders(listFrom(data).reverse()),
      menu: (data) => setMenuItems(listFrom(data)),
      'robotStatus/currentWeight': (w) => setRobotWeight(w !== null && w !== undefined ? Number(w) : 0),
      tableStatus: (data) => setTableStatus(data || {}),
      robotStatus: (data) => {
        if (data) {
          setRobotStatusData({
            battery: data.battery || 0,
            assignedTable: data.assignedTable || 'None',
            location: data.location || 'Charging Dock',
            roadblock: data.roadblock || false,
            status: data.status || 'IDLE',
            selectedOrderId: data.selectedOrderId || null,
            currentOrderId: data.currentOrderId || null,
            weightOverride: data.weightOverride || 'AUTO',
            lockCmd: data.lockCmd || null,
            lockCmdAt: data.lockCmdAt || null,
            container: data.container === 'OPEN' ? 'OPEN' : 'CLOSED',
            containerOpenedAt: data.containerOpenedAt || null,
            containerClosedAt: data.containerClosedAt || null
          });
        }
      },
      reviews: (data) => setReviews(listFrom(data).reverse()),
      newsletters: (data) => setSubscribers(listFrom(data).reverse()),
    };

    let cancelled = false;
    let sdkAlive = false; // becomes true once the live connection delivers anything
    const unsubs = Object.keys(handlers).map((path) =>
      onValue(
        ref(db, path),
        (snapshot) => { sdkAlive = true; handlers[path](snapshot.val()); },
        (err) => console.error(`Live read failed for ${path}:`, err)
      )
    );

    // HTTPS backup: if the live connection has not delivered by itself, load and refresh over HTTPS
    const pollOnce = async () => {
      if (cancelled || sdkAlive) return;
      await Promise.all(Object.keys(handlers).map(async (path) => {
        try {
          const data = await restReq('GET', path);
          if (!cancelled && !sdkAlive) handlers[path](data);
        } catch (err) {
          console.error(`HTTPS read failed for ${path}:`, err);
        }
      }));
    };
    const firstTimer = setTimeout(pollOnce, 2500);
    const pollTimer = setInterval(pollOnce, 5000);

    return () => {
      cancelled = true;
      clearTimeout(firstTimer);
      clearInterval(pollTimer);
      unsubs.forEach((u) => u());
    };
  }, [user, isAdmin]);

  const handleLogin = async (e) => {
    e.preventDefault();
    setLoginError('');
    try {
      await signInWithEmailAndPassword(auth, email, password);
    } catch (err) {
      console.error(err);
      setLoginError('Invalid email or password. Access denied.');
    }
  };

  const handleLogout = async () => {
    try {
      await signOut(auth);
    } catch (err) {
      console.error(err);
    }
  };

  const handleAdvanceOrder = async (order) => {
    const stage = getStage(order.status);
    const action = NEXT_ACTION[stage];
    if (!action) return;

    // only one order can be on the robot at a time
    const blocked = robotBlockReason(order);
    if (blocked) {
      if (/container|robot/i.test(blocked)) showRobotNotice(`⚠️ ${blocked}`);
      else setAlertMessage(`⚠️ ${blocked}`);
      return;
    }

    // warn before the kitchen starts on an order whose prices do not add up
    if (stage === 0) {
      const issues = checkOrder(order, menuItems);
      if (issues.length > 0 && !window.confirm(`⚠️ Price check failed:\n- ${issues.join('\n- ')}\n\nContinue anyway?`)) return;
    }

    const isDispatch = action.status === 'CONFIRMED & DISPATCHED';

    if (isDispatch && !weightReady) {
      showRobotNotice(
        weightOverride === 'NONE'
          ? '⚠️ Cannot dispatch! The weight override is set to "No food placed". Press "Food placed" or "Auto" in the Robot Status tab first.'
          : `⚠️ Cannot dispatch! Robot weight sensor reads ${robotWeight}g. Please place the food package onto the robot container first (it must read ${WEIGHT_LIMIT}g or more).`
      );
      return;
    }

    try {
      const updates = { [`orders/${order.id}/status`]: action.status };
      // save the time of this step
      const stepAt = Date.now();
      if (action.status === 'PREPARING') updates[`orders/${order.id}/preparingAt`] = stepAt;
      if (action.status === 'READY') updates[`orders/${order.id}/readyAt`] = stepAt;
      if (action.status === 'CONFIRMED & DISPATCHED') updates[`orders/${order.id}/dispatchedAt`] = stepAt;
      // keep the customer's private tracking record in step with the order
      if (order.trackKey) {
        updates[`orderTracking/${order.trackKey}/status`] = action.status;
      }
      if (action.status === 'SERVED') {
        const now = Date.now();
        updates[`orders/${order.id}/servedAt`] = now;
        if (!order.collectedAt) updates[`orders/${order.id}/collectedAt`] = now;
        if (order.trackKey) {
          updates[`orderTracking/${order.trackKey}/active`] = false; // the customer's link stops working once served
          updates[`orderTracking/${order.trackKey}/servedAt`] = now;
        }
        // the table stays locked until the robot is back in the kitchen
        if (tableStatus[order.tableName]?.orderId === order.id) {
          updates[`tableStatus/${order.tableName}/servedAt`] = now;
        }
        // the food has been handed over, so the robot is now driving back (its face stops saying "Delivering")
        if (robotStatusData.currentOrderId === order.id) {
          updates['robotStatus/status'] = 'RETURNING';
        }
      }
      if (action.status === 'READY') {
        // the robot's face shows and announces "<table> selected"
        updates['robotStatus/selectedTable'] = order.tableName;
        updates['robotStatus/selectedOrderId'] = order.id;
        updates['robotStatus/selectedAt'] = Date.now();
      }
      if (isDispatch) {
        // the table is now being served, so it is no longer just "selected"
        updates['robotStatus/selectedTable'] = null;
        updates['robotStatus/selectedOrderId'] = null;
        updates['robotStatus/selectedAt'] = null;
        updates['robotStatus/assignedTable'] = order.tableName;
        updates['robotStatus/status'] = ROBOT_DISPATCH_STATUS;
        updates['robotStatus/currentOrderId'] = order.id;
        // a new delivery starts with a closed container and no scan result
        updates['robotStatus/container'] = 'CLOSED';
        updates['robotStatus/containerOpenedAt'] = null;
        updates['robotStatus/containerClosedAt'] = null;
        updates['robotStatus/scan'] = null;
        // the robot needs this to close the customer's tracking link when the plate is collected
        updates['robotStatus/currentTrackKey'] = order.trackKey || null;
      }
      await dbMultiUpdate(updates);
    } catch (err) {
      console.error(err);
      setAlertMessage('Failed to update order status.');
    }
  };

  // Admin confirms the robot is back in the kitchen, which opens the table for new orders
  // Weight override buttons (Robot Status tab). Everything else reads robotStatus/weightOverride.
  const applyWeightMode = async (mode) => {
    try {
      await dbMultiUpdate({
        'robotStatus/weightOverride': mode === 'AUTO' ? null : mode,
        'robotStatus/weightOverrideAt': mode === 'AUTO' ? null : Date.now(),
        'robotStatus/weightOverrideBy': mode === 'AUTO' ? null : (user.email || null),
      });
    } catch (err) {
      console.error(err);
      setAlertMessage('Failed to change the weight override.');
    }
  };

  const handleWeightMode = (mode) => {
    if (mode === weightOverride) return;
    if (mode === 'AUTO') { applyWeightMode(mode); return; }
    setConfirmDialog({
      kind: 'weight',
      title: 'Override the load sensor?',
      body: 'The system will ignore the weight sensor and treat the robot as:',
      chip: mode === 'FOOD' ? 'Food placed' : 'No food placed',
      chipGood: mode === 'FOOD',
      note: `The sensor reads ${robotWeight}g right now. Press "Auto" to use the real sensor again (it also goes back to Auto after every completed delivery).`,
      confirmLabel: 'Yes, override',
      onConfirm: () => applyWeightMode(mode),
    });
  };

  // Show unlock QR: makes a NEW one-time secret for the order that is on the robot and shows it as a QR code.
  // Only the hash is saved (orderLocks/<id>), like for a customer's emailed QR. The old emailed QR of that order stops working.
  const handleShowQr = async () => {
    const orderId = robotStatusData.currentOrderId;
    if (!orderId) { setAlertMessage('There is no order on the robot.'); return; }
    try {
      const bytes = crypto.getRandomValues(new Uint8Array(16));
      const token = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
      const qrHash = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
      await dbPut(`orderLocks/${orderId}`, { qrHash, timestamp: Date.now() });
      const o = orders.find(x => x.id === orderId) || {};
      setQrView({ orderId, table: o.tableName || robotStatusData.assignedTable, code: `SB1.${orderId}.${token}` });
    } catch (err) {
      console.error(err);
      setAlertMessage('Failed to make the QR code.');
    }
  };

  // ---- Manual robot controls (Robot Status tab). Each one only writes to Firebase; the robot reads it from there. ----
  // The steps can not be skipped: every button below is only active in its own step (see robotStep).
  // Reach table (step 5 -> 6): the robot has arrived at the table.
  const handleReachTable = async () => {
    const orderId = robotStatusData.currentOrderId;
    if (!orderId) { setAlertMessage('There is no order on the robot.'); return; }
    try {
      const updates = { 'robotStatus/status': 'ARRIVED' };
      const o = orders.find(x => x.id === orderId);
      if (!o || !o.arrivedAt) updates[`orders/${orderId}/arrivedAt`] = Date.now();
      await dbMultiUpdate(updates);
    } catch (err) {
      console.error(err);
      setAlertMessage('Failed to send "Reach table".');
    }
  };

  // Unlock / Lock the food container. lockCmdAt changes on every press so the NodeMCU sees a NEW command each time.
  // "OPEN" keeps the container open until "CLOSE" is sent.
  const handleLockCmd = async (cmd) => {
    try {
      const now = Date.now();
      const orderId = robotStatusData.currentOrderId;
      const o = orders.find(x => x.id === orderId);
      // in the kitchen (loading the food) the order is not on the robot yet: only the container state is saved
      const atTable = robotStatusData.status === 'ARRIVED';
      const updates = {
        'robotStatus/lockCmd': cmd,
        'robotStatus/lockCmdAt': now,
        'robotStatus/lockCmdBy': user.email || null,
      };
      if (cmd === 'OPEN') {
        updates['robotStatus/container'] = 'OPEN';
        updates['robotStatus/containerOpenedAt'] = now;
        updates['robotStatus/containerClosedAt'] = null;
        if (atTable && orderId && !(o && o.openedAt)) updates[`orders/${orderId}/openedAt`] = now;
      } else {
        updates['robotStatus/container'] = 'CLOSED';
        updates['robotStatus/containerClosedAt'] = now;
        if (atTable && orderId) updates[`orders/${orderId}/closedAt`] = now;
      }
      await dbMultiUpdate(updates);
    } catch (err) {
      console.error(err);
      setAlertMessage('Failed to send the container command.');
    }
  };

  // Robot return (step 8 -> 9): the robot is back in the kitchen. Robot goes IDLE and its table is opened for new orders.
  const handleForceRobotReturn = async () => {
    try {
      const table = robotStatusData.assignedTable;
      const updates = {
        'robotStatus/status': 'IDLE',
        'robotStatus/currentOrderId': null,
        'robotStatus/currentTrackKey': null,
        'robotStatus/assignedTable': 'None',
        'robotStatus/container': 'CLOSED',
        'robotStatus/containerOpenedAt': null,
        'robotStatus/containerClosedAt': null,
        // the delivery is complete: the weight override goes back to AUTO for the next order
        'robotStatus/weightOverride': null,
        'robotStatus/weightOverrideAt': null,
        'robotStatus/weightOverrideBy': null,
      };
      if (table && table !== 'None') {
        updates[`tableStatus/${table}/busy`] = false;
        const orderId = robotStatusData.currentOrderId || (tableStatus[table] || {}).orderId;
        if (orderId) updates[`orders/${orderId}/robotReturnedAt`] = Date.now();
      }
      await dbMultiUpdate(updates);
    } catch (err) {
      console.error(err);
      setAlertMessage('Failed to send "Robot return".');
    }
  };

  const handleRobotReturned = async (tableName) => {
    try {
      const st = tableStatus[tableName] || {};
      const updates = { [`tableStatus/${tableName}/busy`]: false };
      if (st.orderId) updates[`orders/${st.orderId}/robotReturnedAt`] = Date.now();
      // the robot is back and free again: the face goes back to "Waiting for order"
      if (!robotStatusData.currentOrderId || robotStatusData.currentOrderId === st.orderId) {
        updates['robotStatus/status'] = 'IDLE';
        updates['robotStatus/currentOrderId'] = null;
        updates['robotStatus/currentTrackKey'] = null;
        updates['robotStatus/assignedTable'] = 'None';
        // the delivery is complete: the weight override goes back to AUTO for the next order
        updates['robotStatus/weightOverride'] = null;
        updates['robotStatus/weightOverrideAt'] = null;
        updates['robotStatus/weightOverrideBy'] = null;
      }
      await dbMultiUpdate(updates);
    } catch (err) {
      console.error(err);
      setAlertMessage('Failed to update the table.');
    }
  };

  const deleteOrderNow = async (orderId) => {
    try {
      const order = orders.find(o => o.id === orderId) || {};
      const updates = { [`orders/${orderId}`]: null, [`orderLocks/${orderId}`]: null };
      // a deleted order must not stay "selected" on the robot's face
      if (robotStatusData.selectedOrderId === orderId) {
        updates['robotStatus/selectedTable'] = null;
        updates['robotStatus/selectedOrderId'] = null;
        updates['robotStatus/selectedAt'] = null;
      }
      if (order.trackKey) updates[`orderTracking/${order.trackKey}`] = null;
      // deleting the order that holds a table frees that table
      if (order.tableName && tableStatus[order.tableName]?.orderId === orderId) {
        updates[`tableStatus/${order.tableName}/busy`] = false;
      }
      await dbMultiUpdate(updates);
    } catch (err) {
      console.error(err);
      setAlertMessage('Failed to delete order.');
    }
  };

  const handleDeleteOrder = (orderId) => {
    const order = orders.find(o => o.id === orderId) || {};
    setConfirmDialog({
      kind: 'delete',
      title: 'Delete this order?',
      body: 'This removes the order and its tracking link for good.',
      chip: `${order.tableName || 'Order'}${order.timestamp ? ` · #${orderNo(order)}` : ''}`,
      note: 'This cannot be undone.',
      confirmLabel: 'Yes, delete',
      danger: true,
      onConfirm: () => deleteOrderNow(orderId),
    });
  };

  const handleSaveFood = async (e) => {
    e.preventDefault();
    if (uploading) {
      setAlertMessage('Please wait for the image to finish uploading.');
      return;
    }
    if (!foodForm.name || !foodForm.price) {
      setAlertMessage('Please fill out name and price.');
      return;
    }

    const { id, ...payload } = foodForm;
    if (newCategoryMode) {
      const typed = cleanCategory(newCategoryText);
      if (!typed) {
        setAlertMessage('Please type a name for the new category.');
        return;
      }
      // reuse an existing category if the same name already exists (ignoring upper/lower case)
      payload.category = allCategories.find(c => c.toLowerCase() === typed.toLowerCase()) || typed;
    }
    payload.tags = normalizeTags(payload.tags);
    payload.soldOut = !!payload.soldOut;
    // remember when the price last changed, so orders placed before that are not flagged as mismatches
    if (!editingFood || Number(editingFood.price) !== Number(payload.price)) {
      payload.priceUpdatedAt = Date.now();
    }

    try {
      if (editingFood) {
        await dbPatch(`menu/${editingFood.id}`, payload);
      } else {
        const newKey = push(ref(db, 'menu')).key; // the key is made locally, no network needed
        await dbPut(`menu/${newKey}`, payload);
      }
      setIsModalOpen(false);
      setEditingFood(null);
      setFoodForm(EMPTY_FOOD);
      setCustomTag('');
    } catch (err) {
      console.error(err);
      setAlertMessage('Failed to save food item.');
    }
  };

  const handleToggleSoldOut = async (item) => {
    try {
      await dbPatch(`menu/${item.id}`, { soldOut: !item.soldOut });
    } catch (err) {
      console.error(err);
      setAlertMessage('Failed to update item.');
    }
  };

  const handleDeleteFood = async (id) => {
    if (window.confirm('Are you sure you want to delete this menu item?')) {
      try {
        await dbRemove(`menu/${id}`);
      } catch (err) {
        console.error(err);
        setAlertMessage('Failed to delete item.');
      }
    }
  };

  const handleDeleteReview = async (id) => {
    if (window.confirm('Delete this review?')) {
      try {
        await dbRemove(`reviews/${id}`);
      } catch (err) {
        console.error(err);
        setAlertMessage('Failed to delete review.');
      }
    }
  };

  const handleDeleteSubscriber = async (id) => {
    if (window.confirm('Remove this subscriber?')) {
      try {
        await dbRemove(`newsletters/${id}`);
      } catch (err) {
        console.error(err);
        setAlertMessage('Failed to remove subscriber.');
      }
    }
  };

  // Download subscribers as a CSV file (uses the shared helper, which also neutralises formula characters)
  const downloadSubscribers = () => {
    const rows = [['Email', 'Date of birth', 'Signed up']].concat(
      subscribers.map(s => [s.email, s.dob, s.timestamp ? new Date(s.timestamp).toLocaleString() : ''])
    );
    downloadCsv('newsletter-subscribers.csv', rows);
  };

  // Upload a dish photo to Cloudinary and put the returned URL in the form
  const handleImageUpload = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!/^image\/(jpeg|png|webp)$/.test(file.type)) {
      setAlertMessage('Please choose a JPG, PNG or WEBP image.');
      return;
    }
    if (file.size > MAX_IMAGE_MB * 1024 * 1024) {
      setAlertMessage(`Image is too large. Maximum size is ${MAX_IMAGE_MB} MB.`);
      return;
    }
    setUploading(true);
    try {
      const body = new FormData();
      body.append('file', file);
      body.append('upload_preset', UPLOAD_PRESET);
      const res = await fetch(`https://api.cloudinary.com/v1_1/${CLOUD_NAME}/image/upload`, { method: 'POST', body });
      const data = await res.json();
      if (!res.ok || !data.secure_url) throw new Error(data?.error?.message || 'Upload failed');
      // deliver a small, compressed version (max 800px wide) instead of the original file
      const optimized = data.secure_url.replace('/upload/', '/upload/w_800,c_limit,q_auto,f_auto/');
      setFoodForm(f => ({ ...f, image: optimized }));
    } catch (err) {
      console.error(err);
      setAlertMessage('Image upload failed. Please try again, or paste an image URL instead.');
    } finally {
      setUploading(false);
    }
  };

  const toggleFoodTag = (tag) => {
    setFoodForm(f => {
      const tags = normalizeTags(f.tags);
      return { ...f, tags: tags.includes(tag) ? tags.filter(t => t !== tag) : [...tags, tag] };
    });
  };

  const addCustomTag = () => {
    const t = customTag.trim().toLowerCase().replace(/[^a-z0-9\- ]/g, '').replace(/\s+/g, ' ').slice(0, 20);
    if (!t) return;
    setFoodForm(f => {
      const tags = normalizeTags(f.tags);
      return tags.includes(t) ? f : { ...f, tags: [...tags, t] };
    });
    setCustomTag('');
  };

  useEffect(() => { setNewCategoryMode(false); setNewCategoryText(''); }, [isModalOpen]);

  const allCategories = [...new Set([
    ...DEFAULT_CATEGORIES,
    ...menuItems.map(i => i.category).filter(Boolean),
    ...(foodForm.category && !newCategoryMode ? [foodForm.category] : []),
  ])];

  const allTagOptions = [...new Set([
    ...TAG_OPTIONS,
    ...menuItems.flatMap(i => normalizeTags(i.tags)),
    ...normalizeTags(foodForm.tags),
  ])];

  if (authLoading) {
    return (
      <div className="min-h-screen bg-[#f3ecdd] flex items-center justify-center text-[#3a1a0b]">
        <Fonts />
        <RefreshCw className="w-8 h-8 animate-spin" />
      </div>
    );
  }

  if (!user) {
    return (
      <div className="min-h-screen bg-[#f2b632] text-[#3a1a0b] f-body flex items-center justify-center p-4">
        <Fonts />
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          className="bg-white border-t-8 border-[#3a1a0b] p-8 max-w-md w-full space-y-6 shadow-2xl"
        >
          <div className="space-y-2">
            <img src="/logo.png" alt="SmartBistro logo" className="w-20 h-20 object-contain" />
            <h1 className="f-slab text-3xl">ADMIN LOGIN</h1>
            <p className="text-sm text-[#3a1a0b]/70">SmartBistro kitchen &amp; staff panel</p>
          </div>

          {loginError && (
            <div className="p-3 bg-[#d92b2b]/10 border border-[#d92b2b]/40 text-[#b82020] text-sm font-medium">
              {loginError}
            </div>
          )}

          <form onSubmit={handleLogin} className="space-y-4">
            <div>
              <label className={lbl}>Email</label>
              <div className="relative">
                <Mail className="w-4 h-4 text-[#3a1a0b]/50 absolute left-3 top-3.5" />
                <input
                  type="email"
                  required
                  placeholder="admin@example.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className={`${inp} pl-10`}
                />
              </div>
            </div>

            <div>
              <label className={lbl}>Password</label>
              <div className="relative">
                <Lock className="w-4 h-4 text-[#3a1a0b]/50 absolute left-3 top-3.5" />
                <input
                  type="password"
                  required
                  placeholder="••••••••"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className={`${inp} pl-10`}
                />
              </div>
            </div>

            <button type="submit" className={`${btnRed} w-full`}>Log in</button>
          </form>
        </motion.div>
      </div>
    );
  }

  // Logged in, but the account has no admin claim
  if (!isAdmin) {
    return (
      <div className="min-h-screen bg-[#f3ecdd] text-[#3a1a0b] f-body flex items-center justify-center p-4">
        <Fonts />
        <div className="bg-white border-t-8 border-[#d92b2b] p-8 max-w-sm w-full text-center space-y-4 shadow-xl">
          <Shield className="w-10 h-10 mx-auto text-[#d92b2b]" />
          <h1 className="f-slab text-2xl">ACCESS DENIED</h1>
          <p className="text-sm text-[#3a1a0b]/80">
            This account does not have admin access. Please log in with an admin account.
          </p>
          <button onClick={handleLogout} className={`${btnBrown} w-full`}>Logout</button>
        </div>
      </div>
    );
  }

  const activeOrders = orders.filter(o => getStage(o.status) < 4);
  // tables whose food was served but whose robot has not come back to the kitchen yet
  const waitingForRobot = Object.entries(tableStatus)
    .filter(([, st]) => st && st.busy && st.servedAt && Date.now() - Number(st.servedAt) < RETURN_MAX_MS)
    .map(([tableName, st]) => ({ tableName, orderId: st.orderId }));

  // The robot carries ONE order at a time. "Mark ready" (putting a plate on the robot) and "Dispatch"
  // stay locked while another order is on the robot, on its way, or the robot has not come back yet.
  // Orders older than 12 hours are ignored so an old forgotten test order cannot lock the robot forever.
  const robotBlockReason = (order) => {
    const next = NEXT_ACTION[getStage(order.status)];
    if (!next) return null;
    const isReady = next.status === 'READY';
    const isDispatch = next.status === 'CONFIRMED & DISPATCHED';
    // "Mark served" only after the container was opened and closed again at the table
    if (next.status === 'SERVED') {
      const rs = robotStatusData;
      if (!rs.currentOrderId) return null;                    // nothing on the robot (old order): allow clean-up
      if (rs.currentOrderId !== order.id) return `The robot is carrying another order (${rs.assignedTable}).`;
      if (rs.status === 'DELIVERING') return 'The robot has not reached the table yet.';
      if (rs.status === 'ARRIVED' && rs.container === 'OPEN') return 'The food container is still open. Lock it first.';
      if (rs.status === 'ARRIVED' && !rs.containerClosedAt) return 'The customer has not opened the food container yet.';
      return null;
    }
    if (!isReady && !isDispatch) return null;
    // the food is loaded with "Unlock container" -> place the food -> "Lock container"; the lid must be closed before the robot leaves
    if (isDispatch && robotStatusData.container === 'OPEN') return 'The food container is open. Press "Lock container" in the Robot Status tab first.';

    const recent = (o) => !o.timestamp || Date.now() - Number(o.timestamp) < ROBOT_HOLD_MAX_MS;
    const other = orders.find(o => o.id !== order.id && recent(o) &&
      (getStage(o.status) === 3 || (isReady && getStage(o.status) === 2)));
    if (other) {
      return getStage(other.status) === 3
        ? `The robot is delivering ${other.tableName}'s order. Wait until it is back in the kitchen.`
        : `${other.tableName}'s order is already on the robot. Dispatch it first.`;
    }
    const returning = waitingForRobot.find(w => w.orderId !== order.id);
    if (returning) {
      return `The robot is coming back from ${returning.tableName}. Press "Robot returned" when it is in the kitchen.`;
    }
    return null;
  };

  const statusFilters = [
    { id: 'active', label: 'Active', count: activeOrders.length },
    { id: 'all', label: 'All', count: orders.length },
    ...STAGE_LABELS.map((label, i) => ({
      id: String(i),
      label,
      count: orders.filter(o => getStage(o.status) === i).length,
    })),
  ];

  const liveQuery = liveSearch.trim().toLowerCase();
  const shownOrders = orders
    .filter(o => {
      const st = getStage(o.status);
      if (liveStatus === 'active' && st === 4) return false;
      if (/^[0-4]$/.test(liveStatus) && st !== Number(liveStatus)) return false;
      if (liveTable && o.tableName !== liveTable) return false;
      if (liveNotesOnly && !o.items?.some(it => it.note)) return false;
      if (liveQuery) {
        const hay = `${o.tableName || ''} ${orderNo(o)} ${(o.items || []).map(it => `${it.name} ${it.note || ''}`).join(' ')}`.toLowerCase();
        if (!hay.includes(liveQuery)) return false;
      }
      return true;
    })
    .sort((a, b) => (liveSort === 'oldest' ? orderTime(a) - orderTime(b) : orderTime(b) - orderTime(a)));

  const liveFiltersChanged = liveStatus !== 'active' || liveTable || liveNotesOnly || liveSearch || liveSort !== 'newest';
  const resetLiveFilters = () => {
    setLiveStatus('active');
    setLiveTable('');
    setLiveNotesOnly(false);
    setLiveSearch('');
    setLiveSort('newest');
  };
  const tabClass = (tab) => `f-cond uppercase tracking-widest text-xs flex items-center gap-2 px-4 py-2.5 border-2 transition-colors whitespace-nowrap ${
    activeTab === tab
      ? 'bg-[#3a1a0b] border-[#3a1a0b] text-[#f2b632]'
      : 'border-[#3a1a0b]/25 hover:border-[#3a1a0b]'
  }`;

  return (
    <div className="min-h-screen bg-[#f3ecdd] text-[#3a1a0b] f-body print:bg-white">
      <Fonts />

      <header className="bg-[#3a1a0b] text-white sticky top-0 z-40 print:hidden">
        <div className="max-w-7xl mx-auto px-4 md:px-8 h-16 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <img src="/logo.png" alt="SmartBistro logo" className="w-10 h-10 object-contain" />
            <div className="leading-tight">
              <h1 className="f-cond uppercase tracking-wide text-lg font-semibold text-[#f2b632]">Kitchen &amp; Admin</h1>
              <p className="text-[11px] text-white/60">{user.email}</p>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <div className={`hidden sm:flex items-center gap-2 px-3 py-1.5 text-xs f-cond uppercase tracking-wider ${
              weightReady ? 'bg-[#2e7d32] text-white' : 'bg-[#f2b632] text-[#3a1a0b]'
            }`}>
              <Scale className="w-4 h-4" />
              {weightOverride === 'AUTO'
                ? `Robot load ${robotWeight}g · ${weightReady ? 'ready' : 'empty'}`
                : `Override: ${weightOverride === 'FOOD' ? 'food placed' : 'no food'} (sensor ${robotWeight}g)`}
            </div>
            <button
              onClick={handleLogout}
              className="f-cond uppercase tracking-widest text-xs flex items-center gap-2 px-3 py-2 border border-white/30 hover:bg-white/10 transition-colors"
            >
              <LogOut className="w-4 h-4" /> Logout
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-7xl mx-auto p-4 md:p-8 space-y-6">

        <div className="flex items-center gap-2 overflow-x-auto pb-1 print:hidden">
          <button onClick={() => setActiveTab('dashboard')} className={tabClass('dashboard')}>
            <LayoutDashboard className="w-4 h-4" /> Dashboard
          </button>
          <button onClick={() => setActiveTab('orders')} className={tabClass('orders')}>
            <ClipboardList className="w-4 h-4" /> Live orders ({activeOrders.length})
          </button>
          <button onClick={() => setActiveTab('history')} className={tabClass('history')}>
            <HistoryIcon className="w-4 h-4" /> History
          </button>
          <button onClick={() => setActiveTab('robot')} className={tabClass('robot')}>
            <Navigation className="w-4 h-4" /> Robot
          </button>
          <button onClick={() => setActiveTab('menu')} className={tabClass('menu')}>
            <Utensils className="w-4 h-4" /> Foods ({menuItems.length})
          </button>
          <button onClick={() => setActiveTab('qr')} className={tabClass('qr')}>
            <QrCode className="w-4 h-4" /> Table QR codes
          </button>
          <button onClick={() => setActiveTab('reviews')} className={tabClass('reviews')}>
            <Star className="w-4 h-4" /> Reviews ({reviews.length})
          </button>
          <button onClick={() => setActiveTab('newsletter')} className={tabClass('newsletter')}>
            <Mail className="w-4 h-4" /> Newsletter ({subscribers.length})
          </button>
        </div>

        {activeTab === 'orders' && (
          <div className="space-y-5">
            <div className="bg-[#f2b632]/30 border border-[#f2b632] px-4 py-3 flex items-center justify-between flex-wrap gap-3">
              <div className="flex items-center gap-3 text-sm">
                <AlertTriangle className="w-4 h-4 flex-shrink-0" />
                <span>
                  The robot can only be dispatched when the load sensor reads <strong>{WEIGHT_LIMIT}g or more</strong>.
                  {weightOverride !== 'AUTO' && (
                    <strong className="text-[#d92b2b]"> Weight override is ON ({weightOverride === 'FOOD' ? 'food placed' : 'no food'}).</strong>
                  )}
                </span>
              </div>
              <div className="flex items-center gap-3">
                <span className="sm:hidden f-cond uppercase tracking-wider text-xs">
                  {weightOverride === 'AUTO' ? `Load ${robotWeight}g` : `Override: ${weightOverride === 'FOOD' ? 'food' : 'no food'}`}
                </span>
              </div>
            </div>

            {waitingForRobot.length > 0 && (
              <div className="bg-white border-l-4 border-[#1f5f8b] shadow-sm px-4 py-3 space-y-2">
                <p className="f-cond uppercase tracking-widest text-xs text-[#1f5f8b]">
                  Waiting for the robot to return to the kitchen ({waitingForRobot.length})
                </p>
                {waitingForRobot.map(o => (
                  <div key={o.tableName} className="flex flex-wrap items-center justify-between gap-3 text-sm">
                    <span>
                      <strong>{o.tableName}</strong> · served. This table stays locked for new orders.
                    </span>
                    <button
                      onClick={() => handleRobotReturned(o.tableName)}
                      className="f-cond uppercase tracking-widest text-xs px-4 py-2 bg-[#1f5f8b] text-white hover:bg-[#164a6e] transition-colors"
                    >
                      Robot returned
                    </button>
                  </div>
                ))}
              </div>
            )}

            {/* Filters */}
            <div className="bg-white border border-[#3a1a0b]/15 p-4 space-y-3">
              <div className="flex flex-wrap gap-2">
                {statusFilters.map(f => (
                  <button
                    key={f.id}
                    onClick={() => setLiveStatus(f.id)}
                    className={`f-cond uppercase tracking-widest text-xs px-3.5 py-1.5 rounded-full border-2 transition-colors ${
                      liveStatus === f.id
                        ? 'bg-[#3a1a0b] border-[#3a1a0b] text-[#f2b632]'
                        : 'border-[#3a1a0b]/25 hover:border-[#3a1a0b]'
                    }`}
                  >
                    {f.label} <span className="opacity-70">({f.count})</span>
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <div className="relative flex-1 min-w-[180px]">
                  <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-[#3a1a0b]/50" />
                  <input
                    type="text"
                    value={liveSearch}
                    onChange={(e) => setLiveSearch(e.target.value)}
                    placeholder="Search table, order no., dish or note…"
                    className={`${inp} pl-9`}
                  />
                </div>
                <select value={liveTable} onChange={(e) => setLiveTable(e.target.value)} className={`${inp} !w-auto`}>
                  <option value="">All tables</option>
                  {TABLES.map(t => <option key={t} value={t}>{t}</option>)}
                </select>
                <select value={liveSort} onChange={(e) => setLiveSort(e.target.value)} className={`${inp} !w-auto`}>
                  <option value="newest">Newest first</option>
                  <option value="oldest">Oldest first</option>
                </select>
                <label className="flex items-center gap-2 text-sm cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={liveNotesOnly}
                    onChange={(e) => setLiveNotesOnly(e.target.checked)}
                    className="w-4 h-4 accent-[#d92b2b]"
                  />
                  Has notes only
                </label>
                {liveFiltersChanged && (
                  <button onClick={resetLiveFilters} className="f-cond uppercase tracking-widest text-xs flex items-center gap-1.5 underline">
                    <RotateCcw className="w-3.5 h-3.5" /> Reset
                  </button>
                )}
              </div>
            </div>
            <p className="text-xs text-[#3a1a0b]/60">Showing {shownOrders.length} of {orders.length} orders</p>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
              {shownOrders.length === 0 ? (
                <div className="col-span-full text-center py-16 text-[#3a1a0b]/60 space-y-2 border-2 border-dashed border-[#3a1a0b]/20">
                  <ClipboardList className="w-9 h-9 mx-auto opacity-40" />
                  <p className="text-sm">{liveFiltersChanged ? 'No orders match these filters.' : 'No orders right now.'}</p>
                </div>
              ) : (
                shownOrders.map((order) => {
                  const stage = getStage(order.status);
                  const action = NEXT_ACTION[stage];
                  const hasNotes = order.items?.some(it => it.note);
                  const isDispatchStep = action?.status === 'CONFIRMED & DISPATCHED';
                  const blockReason = robotBlockReason(order);
                  const priceIssues = stage < 4 ? checkOrder(order, menuItems) : [];
                  return (
                    <motion.div
                      key={order.id}
                      initial={{ opacity: 0, y: 15 }}
                      animate={{ opacity: 1, y: 0 }}
                      className={`bg-white border-t-4 shadow-sm p-5 space-y-4 flex flex-col justify-between ${
                        stage === 4 ? 'border-[#3a1a0b]/30 opacity-60' : hasNotes ? 'border-[#d92b2b]' : 'border-[#3a1a0b]'
                      }`}
                    >
                      <div className="space-y-3">
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <p className="f-slab text-2xl leading-none">{order.tableName}</p>
                            {order.timestamp && (
                              <p className="text-xs text-[#3a1a0b]/60 mt-1">#{orderNo(order)} · {new Date(order.timestamp).toLocaleTimeString()}</p>
                            )}
                          </div>
                          <div className="flex flex-col items-end gap-1.5">
                            <span className={`f-cond uppercase tracking-widest text-[11px] px-2.5 py-1 ${stageBadge(stage)}`}>
                              {STAGE_LABELS[stage]}
                            </span>
                            {hasNotes && (
                              <span className="f-cond uppercase tracking-widest text-[10px] px-2 py-0.5 bg-[#d92b2b] text-white">
                                Has notes
                              </span>
                            )}
                            {priceIssues.length > 0 && (
                              <span
                                title={priceIssues.join('; ')}
                                className="f-cond uppercase tracking-widest text-[10px] px-2 py-0.5 bg-[#b82020] text-white"
                              >
                                Price mismatch
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="space-y-2.5 max-h-48 overflow-y-auto pr-1 border-t border-dashed border-[#3a1a0b]/30 pt-3">
                          {order.items && order.items.map((item, idx) => (
                            <div key={idx} className="text-sm">
                              <div className="flex justify-between">
                                <span>{item.qty} × {item.name}</span>
                                <span className="text-[#3a1a0b]/60">LKR {item.price * item.qty}</span>
                              </div>
                              {item.note && (
                                <p className="mt-1 px-2 py-1 bg-[#f2b632]/40 border-l-4 border-[#d92b2b] text-xs font-semibold">
                                  NOTE: {item.note}
                                </p>
                              )}
                            </div>
                          ))}
                        </div>
                      </div>

                      <div className="border-t border-dashed border-[#3a1a0b]/30 pt-4 space-y-3">
                        <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-[#3a1a0b]/60">
                          {TIMELINE.filter(([, k]) => order[k]).map(([label, k]) => (
                            <span key={k}>{label} {shortTime(order[k])}</span>
                          ))}
                        </div>
                        <div className="flex justify-between items-baseline">
                          <span className="f-cond uppercase tracking-widest text-xs">Total</span>
                          <span className="f-slab text-xl text-[#d92b2b]">LKR {order.total}</span>
                        </div>

                        {blockReason && (
                          <p className="text-xs px-3 py-2 bg-[#f2b632]/30 border-l-4 border-[#f2b632] text-[#3a1a0b]">
                            ⏳ {blockReason}
                          </p>
                        )}

                        <div className="flex gap-2">
                          {action && (
                            <button
                              onClick={() => handleAdvanceOrder(order)}
                              disabled={!!blockReason}
                              title={blockReason || undefined}
                              className={`flex-1 flex items-center justify-center gap-2 ${isDispatchStep ? btnRed : btnBrown} ${blockReason ? 'opacity-40 cursor-not-allowed' : ''}`}
                            >
                              {isDispatchStep ? <Navigation className="w-4 h-4" /> : <ArrowRight className="w-4 h-4" />}
                              {action.label}
                            </button>
                          )}
                          {stage === 4 && (
                            <div className="flex-1 py-3 text-xs flex items-center justify-center gap-1.5 text-[#3a1a0b]/60">
                              <CheckCircle className="w-4 h-4" />
                              {tableStatus[order.tableName]?.busy && tableStatus[order.tableName]?.orderId === order.id ? 'Served · waiting for robot' : 'Served · table is free'}
                            </div>
                          )}
                          <button
                            onClick={() => handleDeleteOrder(order.id)}
                            className="px-3 border-2 border-[#d92b2b]/40 text-[#d92b2b] hover:bg-[#d92b2b] hover:text-white transition-colors"
                            title="Delete order"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    </motion.div>
                  );
                })
              )}
            </div>
          </div>
        )}

        {activeTab === 'dashboard' && (
          <DashboardTab
            orders={orders}
            menuItems={menuItems}
            reviews={reviews}
            subscribers={subscribers}
            robot={robotStatusData}
            robotWeight={robotWeight}
            weightReady={weightReady}
            weightOverride={weightOverride}
            goTab={setActiveTab}
          />
        )}

        {activeTab === 'history' && (
          <HistoryTab orders={orders} onDelete={handleDeleteOrder} />
        )}

        {activeTab === 'robot' && (
          <div className="space-y-5">
            <div className="flex items-end justify-between flex-wrap gap-3">
              <div>
                <h2 className="f-slab text-3xl">ROBOT STATUS</h2>
                <p className="text-sm text-[#3a1a0b]/70 mt-1">Live readings from the delivery robot.</p>
              </div>
              <span className="f-cond uppercase tracking-widest text-xs flex items-center gap-2 px-3 py-1.5 bg-[#2e7d32] text-white">
                <Wifi className="w-3.5 h-3.5" /> Live
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="bg-white border-t-4 border-[#3a1a0b] p-5 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="f-cond uppercase tracking-widest text-xs">Battery</span>
                  <Battery className="w-5 h-5" />
                </div>
                <p className="f-slab text-4xl">{robotStatusData.battery}%</p>
                <p className={`text-xs font-semibold ${robotStatusData.battery > 20 ? 'text-[#2e7d32]' : 'text-[#d92b2b]'}`}>
                  {robotStatusData.battery > 20 ? 'Good' : 'Low power'}
                </p>
              </div>

              <div className="bg-white border-t-4 border-[#3a1a0b] p-5 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="f-cond uppercase tracking-widest text-xs">Going to</span>
                  <Navigation className="w-5 h-5" />
                </div>
                <p className="f-slab text-3xl">{robotStatusData.assignedTable}</p>
                <p className="text-xs font-semibold text-[#3a1a0b]/70">{robotStatusData.status}</p>
              </div>

              <div className="bg-white border-t-4 border-[#3a1a0b] p-5 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="f-cond uppercase tracking-widest text-xs">Location</span>
                  <MapPin className="w-5 h-5" />
                </div>
                <p className="f-slab text-2xl leading-tight">{robotStatusData.location}</p>
              </div>

              <div className={`bg-white border-t-4 p-5 space-y-2 ${robotStatusData.roadblock ? 'border-[#d92b2b]' : 'border-[#2e7d32]'}`}>
                <div className="flex items-center justify-between">
                  <span className="f-cond uppercase tracking-widest text-xs">Path</span>
                  {robotStatusData.roadblock
                    ? <AlertTriangle className="w-5 h-5 text-[#d92b2b]" />
                    : <CheckCircle className="w-5 h-5 text-[#2e7d32]" />}
                </div>
                <p className={`f-slab text-2xl ${robotStatusData.roadblock ? 'text-[#d92b2b]' : 'text-[#2e7d32]'}`}>
                  {robotStatusData.roadblock ? 'BLOCKED' : 'CLEAR'}
                </p>
              </div>
            </div>

            {/* ---- Robot overrides ---- */}
            <div className={`bg-white border-t-4 p-5 space-y-4 ${weightOverride === 'AUTO' ? 'border-[#3a1a0b]' : 'border-[#d92b2b]'}`}>
              <div className="flex items-center justify-between flex-wrap gap-2">
                <div className="flex items-center gap-2">
                  <Scale className="w-5 h-5" />
                  <span className="f-cond uppercase tracking-widest text-sm">Weight override</span>
                </div>
                <span className="text-sm">
                  Sensor reads <strong>{robotWeight}g</strong> · system sees{' '}
                  <strong className={weightReady ? 'text-[#2e7d32]' : 'text-[#3a1a0b]'}>
                    {weightReady ? 'food on the robot' : 'no food on the robot'}
                  </strong>
                </span>
              </div>

              {weightOverride !== 'AUTO' && (
                <div className="bg-[#d92b2b]/10 border-l-4 border-[#d92b2b] px-3 py-2 text-sm flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 mt-0.5 flex-shrink-0 text-[#d92b2b]" />
                  <span>
                    <strong>OVERRIDE ON:</strong> the load sensor is being ignored ({weightOverride === 'FOOD' ? 'food placed' : 'no food placed'}).
                    This applies to the Dispatch check, the plate-taken detection and the robot face. Press <strong>Auto</strong> to use the real sensor again.
                  </span>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                {[
                  { id: 'FOOD', title: 'Food placed', sub: 'weight detect override' },
                  { id: 'NONE', title: 'No food placed', sub: 'no weight override' },
                  { id: 'AUTO', title: 'Auto', sub: 'use the weight sensor' },
                ].map((b) => (
                  <button
                    key={b.id}
                    onClick={() => handleWeightMode(b.id)}
                    className={`px-4 py-3 text-left transition-colors border ${
                      weightOverride === b.id
                        ? 'bg-[#3a1a0b] text-white border-[#3a1a0b]'
                        : 'bg-white text-[#3a1a0b] border-[#3a1a0b]/30 hover:bg-[#f2b632]/30'
                    }`}
                  >
                    <span className="f-cond uppercase tracking-widest text-sm block">{b.title}</span>
                    <span className={`text-xs ${weightOverride === b.id ? 'text-white/70' : 'text-[#3a1a0b]/60'}`}>({b.sub})</span>
                  </button>
                ))}
              </div>
            </div>

            {/* ---- Manual robot controls ---- */}
            {(() => {
              const rsRaw = robotStatusData;
              const onRobot = rsRaw.currentOrderId ? orders.find(o => o.id === rsRaw.currentOrderId) : null;
              // the order on the robot is already SERVED but the robot status was not moved on (e.g. a failed write): treat the robot as "returning"
              // so that "Robot return" can free the robot and the table
              const servedButStuck = !!onRobot && onRobot.status === 'SERVED' && (rsRaw.status === 'ARRIVED' || rsRaw.status === 'DELIVERING');
              const rs = servedButStuck ? { ...rsRaw, status: 'RETURNING' } : rsRaw;
              const isOpen = rs.container === 'OPEN';
              const closedOnce = !!rs.containerClosedAt;
              const canReach = rs.status === 'DELIVERING' && !!rs.currentOrderId;
              // free to use in the kitchen (robot IDLE: loading the food) and at the table; locked while the robot drives
              const inKitchenOrTable = rs.status === 'IDLE' || rs.status === 'ARRIVED';
              const canUnlock = inKitchenOrTable && !isOpen;
              const canLock = inKitchenOrTable && isOpen;
              const canReturn = rs.status === 'RETURNING';
              // where the delivery is right now, and what happens next (the steps can not be skipped)
              let step = 'Robot is free';
              let next = 'Start preparing, Mark ready and Dispatch an order.';
              if (rs.status === 'IDLE' && rs.selectedOrderId) { step = '3. Loading the food'; next = 'Unlock container, place the food, Lock container, then Dispatch robot.'; }
              if (rs.status === 'IDLE' && isOpen) { step = 'Container open in the kitchen'; next = 'Place the food, then press Lock container.'; }
              if (rs.status === 'DELIVERING') { step = '5. Moving to the table'; next = 'Waiting for the robot to reach the table. (Override: Reach table)'; }
              else if (rs.status === 'ARRIVED' && !isOpen && !closedOnce) { step = '6. At the table'; next = 'Customer shows the QR code. (Override: Unlock container)'; }
              else if (rs.status === 'ARRIVED' && isOpen) { step = '6. Container open'; next = 'It closes by itself when the plate is taken. (Override: Lock container)'; }
              else if (rs.status === 'ARRIVED' && closedOnce) { step = '7. Container closed'; next = 'The order is served automatically. (Override: Mark served on the order)'; }
              else if (rs.status === 'RETURNING') { step = '8. Returning to the kitchen'; next = 'Robot is driving back. (Override: Robot return)'; }
              const ctl = 'px-4 py-3 text-left transition-colors border border-[#3a1a0b]/30 bg-white text-[#3a1a0b] hover:bg-[#f2b632]/30 disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-white';
              const hint = (on, text, off) => <span className="text-xs text-[#3a1a0b]/60">{on ? text : off}</span>;
              return (
                <div className="bg-white border-t-4 border-[#3a1a0b] p-5 space-y-4">
                  <div className="flex items-center justify-between flex-wrap gap-2">
                    <div className="flex items-center gap-2">
                      <Navigation className="w-5 h-5" />
                      <span className="f-cond uppercase tracking-widest text-sm">Manual robot controls</span>
                    </div>
                    <span className="text-sm">
                      Container is{' '}
                      <strong className={isOpen ? 'text-[#d92b2b]' : 'text-[#2e7d32]'}>{isOpen ? 'UNLOCKED' : 'LOCKED'}</strong>
                    </span>
                  </div>

                  <div className="bg-[#3a1a0b]/5 border-l-4 border-[#3a1a0b] px-3 py-2 text-sm">
                    <strong>{step}</strong>{onRobot ? ` · ${onRobot.tableName}` : ''}{servedButStuck ? ' (order already served)' : ''}
                    <span className="block text-xs text-[#3a1a0b]/70">Next: {next}</span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
                    <button onClick={handleReachTable} disabled={!canReach} className={ctl}>
                      <span className="f-cond uppercase tracking-widest text-sm flex items-center gap-2"><MapPin className="w-4 h-4" /> Reach table</span>
                      {hint(canReach, `robot arrived at ${rs.assignedTable}`, 'only while the robot is moving to the table')}
                    </button>
                    <button onClick={() => handleLockCmd('OPEN')} disabled={!canUnlock} className={ctl}>
                      <span className="f-cond uppercase tracking-widest text-sm flex items-center gap-2"><Unlock className="w-4 h-4" /> Unlock container</span>
                      {hint(canUnlock, 'stays open until you press Lock', 'not while the robot is driving')}
                    </button>
                    <button onClick={() => handleLockCmd('CLOSE')} disabled={!canLock} className={ctl}>
                      <span className="f-cond uppercase tracking-widest text-sm flex items-center gap-2"><Lock className="w-4 h-4" /> Lock container</span>
                      {hint(canLock, 'close the container now', isOpen ? 'not while the robot is driving' : 'only while the container is open')}
                    </button>
                    <button onClick={handleShowQr} disabled={!rs.currentOrderId} className={ctl}>
                      <span className="f-cond uppercase tracking-widest text-sm flex items-center gap-2"><QrCode className="w-4 h-4" /> Show unlock QR</span>
                      {hint(!!rs.currentOrderId, 'new one-time QR for this order (no email needed)', 'only while an order is on the robot')}
                    </button>
                    <button onClick={handleForceRobotReturn} disabled={!canReturn} className={ctl}>
                      <span className="f-cond uppercase tracking-widest text-sm flex items-center gap-2"><RotateCcw className="w-4 h-4" /> Robot return</span>
                      {hint(canReturn, 'robot is back in the kitchen: IDLE, table opened', 'only while the robot returns to the kitchen')}
                    </button>
                  </div>
                </div>
              );
            })()}
          </div>
        )}

        {activeTab === 'menu' && (
          <div className="space-y-5">
            <div className="flex justify-between items-center flex-wrap gap-3">
              <h2 className="f-slab text-3xl">MENU</h2>
              <button
                onClick={() => { setEditingFood(null); setFoodForm(EMPTY_FOOD); setCustomTag(''); setIsModalOpen(true); }}
                className={`${btnRed} flex items-center gap-2`}
              >
                <Plus className="w-4 h-4" /> Add food item
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
              {menuItems.map((item) => (
                <div key={item.id} className={`bg-white shadow-sm flex flex-col justify-between ${item.soldOut ? 'opacity-70' : ''}`}>
                  <div>
                    <div className="h-40 bg-[#e4dccb] relative overflow-hidden">
                      <img src={item.image} alt={item.name} className={`w-full h-full object-cover ${item.soldOut ? 'grayscale' : ''}`} />
                      <span className="absolute top-3 right-3 f-cond uppercase tracking-widest text-[10px] px-2 py-1 bg-white">
                        {item.category}
                      </span>
                      {item.soldOut && (
                        <span className="absolute top-3 left-3 f-cond uppercase tracking-widest text-[10px] px-2 py-1 bg-[#d92b2b] text-white">
                          Sold out
                        </span>
                      )}
                    </div>
                    <div className="p-4 space-y-1.5">
                      <h3 className="f-cond uppercase text-lg">{item.name}</h3>
                      <p className="text-xs text-[#3a1a0b]/65 line-clamp-2">{item.desc}</p>
                      {normalizeTags(item.tags).length > 0 && (
                        <div className="flex flex-wrap gap-1.5 pt-1">
                          {normalizeTags(item.tags).map(t => (
                            <span key={t} className="f-cond uppercase tracking-widest text-[10px] px-2 py-0.5 bg-[#f2b632]/50">
                              {t}
                            </span>
                          ))}
                        </div>
                      )}
                      <p className="f-slab text-lg text-[#d92b2b] pt-1">LKR {item.price}</p>
                    </div>
                  </div>

                  <div className="p-4 pt-3 flex gap-2 border-t border-dashed border-[#3a1a0b]/25">
                    <button onClick={() => handleToggleSoldOut(item)} className={`${btnLine} flex-1 !px-2`}>
                      {item.soldOut ? 'Available' : 'Sold out'}
                    </button>
                    <button
                      onClick={() => { setEditingFood(item); setFoodForm({ ...EMPTY_FOOD, ...item, tags: normalizeTags(item.tags), soldOut: !!item.soldOut }); setCustomTag(''); setIsModalOpen(true); }}
                      className={`${btnLine} flex items-center gap-1.5`}
                    >
                      <Edit3 className="w-3.5 h-3.5" /> Edit
                    </button>
                    <button
                      onClick={() => handleDeleteFood(item.id)}
                      className="px-3 border-2 border-[#d92b2b]/40 text-[#d92b2b] hover:bg-[#d92b2b] hover:text-white transition-colors"
                      title="Delete"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {activeTab === 'reviews' && (
          <div className="space-y-5">
            <div>
              <h2 className="f-slab text-3xl">REVIEWS</h2>
              <p className="text-sm text-[#3a1a0b]/70 mt-1">Reviews appear on the customer site straight away. Delete anything inappropriate.</p>
            </div>

            {reviews.length === 0 ? (
              <div className="text-center py-16 text-[#3a1a0b]/60 border-2 border-dashed border-[#3a1a0b]/20">
                <p className="text-sm">No reviews yet.</p>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {reviews.map((rev) => {
                  const stars = Math.min(5, Math.max(1, Math.round(Number(rev.rating)) || 5));
                  return (
                    <div key={rev.id} className="bg-white border-l-4 border-[#d92b2b] shadow-sm p-5 space-y-2">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <p className="f-cond uppercase text-base font-semibold break-words">{rev.name}</p>
                          <p className="text-xs text-[#3a1a0b]/50">{rev.timestamp ? new Date(rev.timestamp).toLocaleString() : ''}</p>
                        </div>
                        <div className="flex flex-shrink-0">
                          {[...Array(stars)].map((_, i) => (
                            <Star key={i} className="w-4 h-4 text-[#f2b632] fill-[#f2b632]" />
                          ))}
                        </div>
                      </div>
                      <p className="text-sm text-[#3a1a0b]/80 italic break-words">"{rev.comment}"</p>
                      <div className="pt-2 border-t border-dashed border-[#3a1a0b]/25">
                        <button
                          onClick={() => handleDeleteReview(rev.id)}
                          className="f-cond uppercase tracking-widest text-xs flex items-center gap-1.5 px-3 py-2 border-2 border-[#d92b2b]/40 text-[#d92b2b] hover:bg-[#d92b2b] hover:text-white transition-colors"
                        >
                          <Trash2 className="w-3.5 h-3.5" /> Delete
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {activeTab === 'newsletter' && (
          <div className="space-y-5">
            <div className="flex justify-between items-end flex-wrap gap-3">
              <div>
                <h2 className="f-slab text-3xl">NEWSLETTER</h2>
                <p className="text-sm text-[#3a1a0b]/70 mt-1">People who signed up on the customer site. Keep this list private.</p>
              </div>
              <button
                onClick={downloadSubscribers}
                disabled={subscribers.length === 0}
                className={`${btnRed} flex items-center gap-2 disabled:opacity-40 disabled:cursor-not-allowed`}
              >
                <Download className="w-4 h-4" /> Download CSV
              </button>
            </div>

            {subscribers.length === 0 ? (
              <div className="text-center py-16 text-[#3a1a0b]/60 border-2 border-dashed border-[#3a1a0b]/20">
                <p className="text-sm">No subscribers yet.</p>
              </div>
            ) : (
              <div className="bg-white shadow-sm overflow-x-auto">
                <table className="w-full text-sm text-left">
                  <thead>
                    <tr className="f-cond uppercase tracking-widest text-xs bg-[#3a1a0b] text-[#f2b632]">
                      <th className="px-4 py-3">Email</th>
                      <th className="px-4 py-3">Date of birth</th>
                      <th className="px-4 py-3">Signed up</th>
                      <th className="px-4 py-3 w-12"></th>
                    </tr>
                  </thead>
                  <tbody>
                    {subscribers.map((s) => (
                      <tr key={s.id} className="border-t border-[#3a1a0b]/10">
                        <td className="px-4 py-3 break-all">{s.email}</td>
                        <td className="px-4 py-3 whitespace-nowrap">{s.dob}</td>
                        <td className="px-4 py-3 whitespace-nowrap text-[#3a1a0b]/60">
                          {s.timestamp ? new Date(s.timestamp).toLocaleDateString() : ''}
                        </td>
                        <td className="px-4 py-3">
                          <button
                            onClick={() => handleDeleteSubscriber(s.id)}
                            className="p-1.5 text-[#d92b2b] hover:bg-[#d92b2b] hover:text-white transition-colors"
                            title="Remove"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {activeTab === 'qr' && (
          <div className="space-y-5">
            <div className="flex justify-between items-end flex-wrap gap-3 print:hidden">
              <div>
                <h2 className="f-slab text-3xl">TABLE QR CODES</h2>
                <p className="text-sm text-[#3a1a0b]/70 mt-1">
                  Each code opens the menu with that table already selected. Print one for every table.
                </p>
              </div>
              <button onClick={() => window.print()} className={`${btnRed} flex items-center gap-2`}>
                <Printer className="w-4 h-4" /> Print
              </button>
            </div>

            <div className="grid grid-cols-2 md:grid-cols-3 gap-5">
              {TABLES.map(table => {
                const link = `${window.location.origin}/${table.toLowerCase().replace(/\s+/g, '')}`; // e.g. /table01
                const qrSrc = `https://api.qrserver.com/v1/create-qr-code/?size=300x300&margin=10&data=${encodeURIComponent(link)}`;
                return (
                  <div key={table} className="bg-white border-2 border-[#3a1a0b] p-5 text-center space-y-3 break-inside-avoid">
                    <p className="f-slab text-2xl">{table}</p>
                    <img src={qrSrc} alt={`QR code for ${table}`} className="w-full max-w-[200px] mx-auto" />
                    <p className="f-cond uppercase tracking-widest text-xs">Scan to see the menu &amp; order</p>
                    <p className="text-[10px] text-[#3a1a0b]/50 break-all print:hidden">{link}</p>
                  </div>
                );
              })}
            </div>
          </div>
        )}

      </main>

      {/* Add / Edit Food Modal */}
      <AnimatePresence>
        {isModalOpen && (
          <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4 print:hidden">
            <motion.div
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 20 }}
              className="bg-white border-t-8 border-[#f2b632] max-w-lg w-full p-6 space-y-5 shadow-2xl max-h-[90vh] overflow-y-auto"
            >
              <div className="flex items-center justify-between">
                <h3 className="f-slab text-2xl">{editingFood ? 'EDIT FOOD' : 'NEW FOOD'}</h3>
                <button onClick={() => setIsModalOpen(false)} className="p-1 hover:bg-[#3a1a0b]/10">
                  <X className="w-5 h-5" />
                </button>
              </div>

              <form onSubmit={handleSaveFood} className="space-y-4">
                <div>
                  <label className={lbl}>Food name</label>
                  <input
                    type="text"
                    required
                    value={foodForm.name}
                    onChange={(e) => setFoodForm({ ...foodForm, name: e.target.value })}
                    className={inp}
                  />
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className={lbl}>Price (LKR)</label>
                    <input
                      type="number"
                      required
                      value={foodForm.price}
                      onChange={(e) => setFoodForm({ ...foodForm, price: Number(e.target.value) })}
                      className={inp}
                    />
                  </div>
                  <div>
                    <label className={lbl}>Category</label>
                    <select
                      value={newCategoryMode ? '__new__' : foodForm.category}
                      onChange={(e) => {
                        if (e.target.value === '__new__') {
                          setNewCategoryMode(true);
                          setNewCategoryText('');
                        } else {
                          setNewCategoryMode(false);
                          setFoodForm({ ...foodForm, category: e.target.value });
                        }
                      }}
                      className={inp}
                    >
                      {allCategories.map(c => <option key={c} value={c}>{c}</option>)}
                      <option value="__new__">+ New category…</option>
                    </select>
                    {newCategoryMode && (
                      <input
                        type="text"
                        autoFocus
                        maxLength={24}
                        value={newCategoryText}
                        onChange={(e) => setNewCategoryText(e.target.value)}
                        placeholder="e.g. Desserts"
                        className={`${inp} mt-2`}
                      />
                    )}
                  </div>
                </div>

                <div>
                  <label className={lbl}>Image</label>
                  {CLOUD_NAME && UPLOAD_PRESET && (
                    <div className="flex items-center gap-3 mb-2">
                      <label className={`${btnLine} cursor-pointer inline-block ${uploading ? 'opacity-50 pointer-events-none' : ''}`}>
                        {uploading ? 'Uploading…' : 'Choose image'}
                        <input
                          type="file"
                          accept="image/jpeg,image/png,image/webp"
                          onChange={handleImageUpload}
                          className="hidden"
                        />
                      </label>
                      {foodForm.image && (
                        <img src={foodForm.image} alt="" className="w-12 h-12 object-cover rounded-full border border-[#3a1a0b]/20" />
                      )}
                    </div>
                  )}
                  <input
                    type="text"
                    value={foodForm.image}
                    onChange={(e) => setFoodForm({ ...foodForm, image: e.target.value })}
                    placeholder="https://images.unsplash.com/..."
                    className={`${inp} text-xs`}
                  />
                </div>

                <div>
                  <label className={lbl}>Description</label>
                  <textarea
                    rows="3"
                    value={foodForm.desc}
                    onChange={(e) => setFoodForm({ ...foodForm, desc: e.target.value })}
                    className={inp}
                  />
                </div>

                {/* Tags */}
                <div className="space-y-2">
                  <label className={lbl}>Tags</label>
                  <div className="flex flex-wrap gap-2">
                    {allTagOptions.map(tag => {
                      const on = normalizeTags(foodForm.tags).includes(tag);
                      return (
                        <button
                          type="button"
                          key={tag}
                          onClick={() => toggleFoodTag(tag)}
                          className={`f-cond uppercase tracking-widest text-xs px-3.5 py-1.5 rounded-full border-2 transition-colors ${
                            on
                              ? 'bg-[#d92b2b] border-[#d92b2b] text-white'
                              : 'border-[#3a1a0b]/25 hover:border-[#3a1a0b]'
                          }`}
                        >
                          {tag}
                        </button>
                      );
                    })}
                  </div>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={customTag}
                      onChange={(e) => setCustomTag(e.target.value)}
                      onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addCustomTag(); } }}
                      placeholder="New tag, e.g. gluten-free"
                      maxLength={20}
                      className={`${inp} flex-1`}
                    />
                    <button type="button" onClick={addCustomTag} className={`${btnBrown} flex items-center gap-1.5`}>
                      <Plus className="w-3.5 h-3.5" /> Add tag
                    </button>
                  </div>
                  <p className="text-[11px] text-[#3a1a0b]/60">
                    New tags appear as filter buttons on the customer menu once a dish uses them.
                  </p>
                </div>

                {/* Sold out */}
                <label className="flex items-center gap-3 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={!!foodForm.soldOut}
                    onChange={(e) => setFoodForm({ ...foodForm, soldOut: e.target.checked })}
                    className="w-4 h-4 accent-[#d92b2b]"
                  />
                  <span className="text-sm">Mark as sold out (customers can't order it)</span>
                </label>

                <div className="pt-1 flex gap-3">
                  <button type="button" onClick={() => setIsModalOpen(false)} className={`${btnLine} flex-1`}>
                    Cancel
                  </button>
                  <button type="submit" className={`${btnRed} flex-1 flex items-center justify-center gap-2`}>
                    <Save className="w-4 h-4" /> Save item
                  </button>
                </div>
              </form>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* STAFF UNLOCK QR */}
      <AnimatePresence>
        {qrView && (
          <motion.div
            key="qrview"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 bg-[#2a1208]/70 backdrop-blur-sm flex items-center justify-center p-4 print:hidden"
            onClick={() => setQrView(null)}
          >
            <motion.div
              initial={{ opacity: 0, y: 16, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 16, scale: 0.96 }}
              onClick={(e) => e.stopPropagation()}
              className="bg-[#f6f0e3] border-t-8 border-[#f2b632] max-w-sm w-full shadow-2xl"
            >
              <div className="p-6 space-y-4 text-center">
                <h3 className="f-slab text-2xl text-[#3a1a0b]">Unlock QR · {qrView.table}</h3>
                <div className="bg-white p-4 inline-block border border-[#3a1a0b]/20">
                  <img
                    src={`/api/qr?d=${encodeURIComponent(qrView.code)}`}
                    alt="Unlock QR code"
                    className="w-64 h-64 object-contain"
                    style={{ imageRendering: 'pixelated' }}
                  />
                </div>
                <p className="text-xs text-[#3a1a0b]/70 leading-relaxed">
                  Show this to the robot's camera. It works <strong>once</strong>, for <strong>6 hours</strong>, and only after the robot has reached the table.
                  The QR in the customer's email for this order stops working. Turn the screen brightness up and hold it about 15–20 cm from the camera.
                </p>
                <button
                  onClick={() => setQrView(null)}
                  className="w-full py-3 bg-[#3a1a0b] text-[#f2b632] f-cond uppercase tracking-widest text-xs hover:bg-[#2a1208] transition-colors"
                >
                  Close
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* CUSTOM CONFIRM DIALOG */}
      <AnimatePresence>
        {confirmDialog && (
          <motion.div
            key="confirm"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 bg-[#2a1208]/70 backdrop-blur-sm flex items-center justify-center p-4 print:hidden"
            onClick={() => setConfirmDialog(null)}
          >
            <motion.div
              initial={{ opacity: 0, y: 16, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 16, scale: 0.96 }}
              transition={{ type: 'spring', stiffness: 380, damping: 30 }}
              onClick={(e) => e.stopPropagation()}
              role="dialog"
              aria-modal="true"
              className={`bg-[#f6f0e3] border-t-8 ${confirmDialog.danger ? 'border-[#d92b2b]' : 'border-[#f2b632]'} max-w-md w-full shadow-2xl`}
            >
              <div className="p-6 space-y-4">
                <div className="flex items-start gap-4">
                  <div className={`w-12 h-12 flex-shrink-0 flex items-center justify-center ${confirmDialog.danger ? 'bg-[#d92b2b] text-white' : 'bg-[#3a1a0b] text-[#f2b632]'}`}>
                    {confirmDialog.kind === 'delete' ? <Trash2 className="w-6 h-6" /> : <Scale className="w-6 h-6" />}
                  </div>
                  <div className="min-w-0">
                    <h3 className="f-slab text-2xl text-[#3a1a0b] leading-tight">{confirmDialog.title}</h3>
                    <p className="text-sm text-[#3a1a0b]/75 mt-1">{confirmDialog.body}</p>
                  </div>
                </div>

                {confirmDialog.chip && (
                  <div className={`px-4 py-3 border-l-4 f-cond uppercase tracking-widest text-sm ${
                    confirmDialog.danger
                      ? 'border-[#d92b2b] bg-[#d92b2b]/10 text-[#d92b2b]'
                      : confirmDialog.chipGood
                        ? 'border-[#2e7d32] bg-[#2e7d32]/10 text-[#2e7d32]'
                        : 'border-[#3a1a0b] bg-[#3a1a0b]/10 text-[#3a1a0b]'
                  }`}>
                    {confirmDialog.chip}
                  </div>
                )}

                {confirmDialog.note && (
                  <p className="text-xs text-[#3a1a0b]/60 leading-relaxed border-t border-dashed border-[#3a1a0b]/30 pt-3">
                    {confirmDialog.note}
                  </p>
                )}

                <div className="flex gap-3 pt-1">
                  <button
                    autoFocus
                    onClick={() => setConfirmDialog(null)}
                    className="flex-1 py-3 border-2 border-[#3a1a0b]/30 text-[#3a1a0b] f-cond uppercase tracking-widest text-xs hover:bg-[#3a1a0b]/10 transition-colors"
                  >
                    Cancel
                  </button>
                  <button
                    onClick={() => { const run = confirmDialog.onConfirm; setConfirmDialog(null); run(); }}
                    className={`flex-1 py-3 f-cond uppercase tracking-widest text-xs transition-colors ${
                      confirmDialog.danger
                        ? 'bg-[#d92b2b] text-white hover:bg-[#b82020]'
                        : 'bg-[#3a1a0b] text-[#f2b632] hover:bg-[#2a1208]'
                    }`}
                  >
                    {confirmDialog.confirmLabel || 'Confirm'}
                  </button>
                </div>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* CUSTOM ALERT MODAL */}
      <AnimatePresence>
        {alertMessage && (
          <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4 print:hidden">
            <motion.div
              initial={{ opacity: 0, scale: 0.9 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.9 }}
              className="bg-white border-t-8 border-[#d92b2b] max-w-sm w-full p-6 space-y-4 shadow-2xl rounded-lg text-center"
            >
              <div className="w-12 h-12 bg-[#d92b2b]/10 rounded-full flex items-center justify-center mx-auto text-[#d92b2b]">
                <AlertIcon className="w-6 h-6" />
              </div>
              <h3 className="f-slab text-xl text-[#3a1a0b]">Notice</h3>
              <p className="text-sm text-[#3a1a0b]/80 leading-relaxed font-medium">
                {alertMessage}
              </p>
              {alertGoRobot && (
                <button
                  onClick={() => { setAlertMessage(''); setAlertGoRobot(false); setActiveTab('robot'); window.scrollTo({ top: 0, behavior: 'smooth' }); }}
                  className="w-full py-2.5 bg-[#d92b2b] text-white f-cond uppercase tracking-widest text-xs hover:bg-[#b82020] transition-colors flex items-center justify-center gap-2"
                >
                  <Navigation className="w-4 h-4" /> Go to robot overrides
                </button>
              )}
              <button
                onClick={() => { setAlertMessage(''); setAlertGoRobot(false); }}
                className={`w-full py-2.5 f-cond uppercase tracking-widest text-xs transition-colors ${
                  alertGoRobot
                    ? 'border-2 border-[#3a1a0b]/30 text-[#3a1a0b] hover:bg-[#3a1a0b]/10'
                    : 'bg-[#3a1a0b] text-[#f2b632] hover:bg-[#2a1208]'
                }`}
              >
                {alertGoRobot ? 'Close' : 'OK'}
              </button>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

    </div>
  );
}