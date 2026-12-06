// Vercel serverless function: POST /api/unlock   body {"code":"SB1.<orderId>.<secret>"}   header X-Device-Key
// The ESP32-CAM calls this when it reads the QR code on the customer's receipt.
// It runs on Vercel, so your PC does NOT have to be switched on.
//
// Vercel -> Settings -> Environment Variables (add all three, tick "Sensitive" for the first two):
//   FIREBASE_SERVICE_ACCOUNT_B64   your serviceAccountKey.json converted to one line of base64
//   ROBOT_DEVICE_KEY               long random key (min 24 chars), same one that is in the ESP32-CAM code
//   FIREBASE_DATABASE_URL          https://test-5b6ed-default-rtdb.firebaseio.com   (optional, this is the default)
import crypto from 'node:crypto';
import { initializeApp, cert, getApps } from 'firebase-admin/app';
import { getDatabase, ServerValue } from 'firebase-admin/database';

const CODE_RE = /^SB1\.([A-Za-z0-9_-]{10,40})\.([a-f0-9]{32})$/;
const UNLOCK_VALID_MS = 6 * 60 * 60 * 1000;   // a QR code works for 6 hours
const DATABASE_URL = process.env.FIREBASE_DATABASE_URL || 'https://test-5b6ed-default-rtdb.firebaseio.com';

const sha256Hex = (s) => crypto.createHash('sha256').update(s).digest('hex');
const safeEqual = (a, b) => {
  const x = crypto.createHash('sha256').update(String(a)).digest();
  const y = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
};

function getDb() {
  if (!getApps().length) {
    const raw = process.env.FIREBASE_SERVICE_ACCOUNT_B64;
    if (!raw) throw new Error('FIREBASE_SERVICE_ACCOUNT_B64 is not set');
    const serviceAccount = JSON.parse(Buffer.from(raw, 'base64').toString('utf8'));
    initializeApp({ credential: cert(serviceAccount), databaseURL: DATABASE_URL });
  }
  return getDatabase();
}

// best-effort limiter (each serverless instance keeps its own counter); the device key is the real protection
const hits = new Map();
function tooMany(ip) {
  const now = Date.now();
  const rec = hits.get(ip) || { n: 0, t: now };
  if (now - rec.t > 60_000) { rec.n = 0; rec.t = now; }
  rec.n += 1;
  hits.set(ip, rec);
  if (hits.size > 500) hits.clear();
  return rec.n > 20;
}

// tells the robot's face screen how the scan went (robotStatus/scan). Never stores the QR text.
async function reportScan(db, result, reason, table) {
  try {
    await db.ref('robotStatus/scan').set({
      result, reason: reason || null, table: table || null, at: ServerValue.TIMESTAMP,
    });
  } catch (err) {
    console.error('reportScan error:', err.message);
  }
}
const reasonCode = (text) => {
  const t = String(text || '').toLowerCase();
  if (t.includes('already used')) return 'USED';
  if (t.includes('expired')) return 'EXPIRED';
  if (t.includes('finished')) return 'FINISHED';
  if (t.includes('not arrived')) return 'NOT_READY';
  return 'INVALID';
};

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });

  const deviceKey = process.env.ROBOT_DEVICE_KEY || '';
  if (deviceKey.length < 24) {
    console.error('ROBOT_DEVICE_KEY is missing or too short (min 24 chars)');
    return res.status(503).json({ error: 'Not configured' });
  }
  if (!safeEqual(req.headers['x-device-key'] || '', deviceKey)) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown';
  if (tooMany(ip)) return res.status(429).json({ error: 'Too many tries' });

  let db;
  try {
    db = getDb();
  } catch (err) {
    console.error('Firebase admin setup failed:', err.message);
    return res.status(503).json({ error: 'Not configured' });
  }

  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = {}; } }
  const code = String((body || {}).code || '').trim();
  const m = CODE_RE.exec(code);
  if (!m) {
    await reportScan(db, 'FAIL', 'INVALID');
    return res.status(400).json({ error: 'Invalid code' });
  }
  const [, orderId, token] = m;

  try {
    const order = (await db.ref(`orders/${orderId}`).once('value')).val();
    if (!order) {
      await reportScan(db, 'FAIL', 'INVALID');
      return res.status(403).json({ error: 'Invalid code' });
    }

    const status = String(order.status || '').toUpperCase();
    if (status.includes('CANCEL') || status.includes('SERVED') || status.includes('COMPLETED')) {
      await reportScan(db, 'FAIL', 'FINISHED', order.tableName);
      return res.status(403).json({ error: 'Order already finished' });
    }

    // the steps cannot be skipped: the QR only works while THIS order is on the robot and the robot has reached the table.
    // (checked before the code is used up, so the customer can scan again once the robot has arrived)
    const robot = (await db.ref('robotStatus').once('value')).val() || {};
    if (String(robot.status || '').toUpperCase() !== 'ARRIVED' || robot.currentOrderId !== orderId) {
      await reportScan(db, 'FAIL', 'NOT_READY', order.tableName);
      return res.status(409).json({ error: 'Robot has not arrived yet' });
    }

    const wantHash = sha256Hex(token);
    const now = Date.now();
    let reason = null;
    // transaction: the "used" flag is set atomically, so a code can never open the box twice.
    // Firebase may first call this with null (before it has the real data): returning it unchanged makes it retry.
    const result = await db.ref(`orderLocks/${orderId}`).transaction((lock) => {
      reason = null;
      if (lock === null) return lock;
      if (lock.usedAt) { reason = 'Code already used'; return; }
      if (!safeEqual(lock.qrHash, wantHash)) { reason = 'Invalid code'; return; }
      if (now - Number(lock.timestamp || 0) > UNLOCK_VALID_MS) { reason = 'Code expired'; return; }
      return { ...lock, usedAt: now };
    });

    const saved = result.snapshot.val();
    if (!result.committed || !saved || saved.usedAt !== now) {
      await reportScan(db, 'FAIL', reasonCode(reason), order.tableName);
      return res.status(403).json({ error: reason || 'Invalid code' });
    }

    // the NodeMCU watches robot/unlockSeq and opens the lock when it changes
    await db.ref('robot').update({
      unlockSeq: ServerValue.increment(1),
      unlockOrder: orderId,
      unlockAt: ServerValue.TIMESTAMP,
    });
    // step 6: the container is now open. The robot face, the Admin Panel and the order timeline read this.
    await db.ref('robotStatus').update({
      container: 'OPEN',
      containerOpenedAt: ServerValue.TIMESTAMP,
      containerClosedAt: null,
    });
    await db.ref(`orders/${orderId}/openedAt`).set(ServerValue.TIMESTAMP);
    await reportScan(db, 'OK', null, order.tableName);
    return res.status(200).json({ status: 'Unlocked', table: order.tableName });
  } catch (err) {
    console.error('unlock error:', err);
    return res.status(500).json({ error: 'Server error' });
  }
}