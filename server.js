/**
 * AUREX Hub - Central REST API & Dual-Website Server
 * Node.js HTTP Server + Real SQLite Database
 * - Website 2 (Public Hub):       http://localhost:3000/
 * - Website 1 (Admin Dashboard):  http://localhost:3000/admin/
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { URL } = require('url');

const Database = require('./db');
const { initDatabase, loadEnv } = require('./init-db');
const {
  hashPassword,
  verifyPassword,
  generateSessionToken,
  hashToken,
  generateApiKey,
  sanitizeUser,
  extractBearerToken,
  slugify,
} = require('./auth');
const { obfuscateCode } = require('./obfuscator');
const { generateScriptTemplate, reviewCode, explainScript } = require('./ai');

loadEnv();

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const DB_PATH = process.env.DB_PATH
  ? path.resolve(process.cwd(), process.env.DB_PATH)
  : path.resolve(__dirname, 'data', 'aurex.db');
const TOKEN_TTL_HOURS = Number(process.env.TOKEN_TTL_HOURS || 24);
const CORS_ORIGIN = process.env.CORS_ORIGIN || '*';

const PUBLIC_DIR = path.resolve(__dirname, '..', 'public-site');
const ADMIN_DIR = path.resolve(__dirname, '..', 'admin-site');
const UPLOADS_DIR = path.resolve(__dirname, 'data', 'uploads');
fs.mkdirSync(UPLOADS_DIR, { recursive: true });

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

let db;

function setSecurityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Access-Control-Allow-Origin', CORS_ORIGIN);
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-API-Key');
}

function sendJson(res, status, data, extraHeaders = {}) {
  setSecurityHeaders(res);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...extraHeaders });
  res.end(JSON.stringify(data));
}

function sendError(res, status, message) {
  sendJson(res, status, { ok: false, error: message });
}

function parseJsonBody(req, maxBytes = 6 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('ขนาดข้อมูลเกินกำหนด'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (_) {
        reject(new Error('รูปแบบ JSON ไม่ถูกต้อง'));
      }
    });
    req.on('error', reject);
  });
}

function getClientIp(req) {
  return (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').toString().split(',')[0].trim();
}

async function logActivity(userId, action, targetType = '', targetId = '', details = '', ip = '') {
  try {
    await db.run(
      `INSERT INTO activity_logs (user_id, action, target_type, target_id, details, ip_address)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [userId || null, action, targetType, String(targetId || ''), String(details || ''), ip]
    );
  } catch (err) {
    console.error('[LOG] Failed to record activity:', err.message);
  }
}

async function getSessionUser(req) {
  const token = extractBearerToken(req);
  if (!token) return null;
  const tokenHash = hashToken(token);
  const row = await db.get(
    `SELECT u.*, s.id AS session_id, s.expires_at
     FROM sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ? AND datetime(s.expires_at) > datetime('now')`,
    [tokenHash]
  );
  if (!row || row.status !== 'active') return null;
  return row;
}

async function requireAuth(req, res) {
  const user = await getSessionUser(req);
  if (!user) {
    sendError(res, 401, 'กรุณาเข้าสู่ระบบก่อนใช้งาน');
    return null;
  }
  return user;
}

async function requireAdmin(req, res) {
  const user = await getSessionUser(req);
  if (!user) {
    sendError(res, 401, 'กรุณาเข้าสู่ระบบผู้ดูแลระบบ (Admin)');
    return null;
  }
  if (user.role !== 'admin') {
    sendError(res, 403, 'ไม่มีสิทธิ์เข้าถึงส่วนผู้ดูแลระบบ');
    return null;
  }
  return user;
}

async function saveDataUrlAvatar(dataUrl, userId) {
  if (!dataUrl || typeof dataUrl !== 'string') return null;
  const match = dataUrl.match(/^data:image\/(png|jpeg|jpg|webp|gif);base64,([A-Za-z0-9+/=]+)$/);
  if (!match) return null;
  const ext = match[1] === 'jpeg' ? 'jpg' : match[1];
  const buf = Buffer.from(match[2], 'base64');
  if (buf.length > 3 * 1024 * 1024) {
    throw new Error('ขนาดรูปภาพต้องไม่เกิน 3MB');
  }
  const filename = `avatar_${userId}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.${ext}`;
  const fullPath = path.join(UPLOADS_DIR, filename);
  fs.writeFileSync(fullPath, buf);
  return `/uploads/${filename}`;
}

function serveStaticFile(res, baseDir, relPath) {
  const cleanRel = relPath === '/' ? 'index.html' : relPath.replace(/^\/+/, '');
  const fullPath = path.resolve(baseDir, cleanRel);
  if (!fullPath.startsWith(baseDir)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  let target = fullPath;
  if (!fs.existsSync(target) || fs.statSync(target).isDirectory()) {
    target = path.join(baseDir, 'index.html');
  }
  if (!fs.existsSync(target)) {
    res.writeHead(404);
    res.end('Not found');
    return;
  }
  const ext = path.extname(target).toLowerCase();
  const mime = MIME_TYPES[ext] || 'application/octet-stream';
  setSecurityHeaders(res);
  res.writeHead(200, { 'Content-Type': mime });
  fs.createReadStream(target).pipe(res);
}

async function handleApi(req, res, urlObj) {
  const method = req.method;
  const pathname = urlObj.pathname;
  const ip = getClientIp(req);

  if (method === 'OPTIONS') {
    setSecurityHeaders(res);
    res.writeHead(204);
    res.end();
    return;
  }

  // ---------- Health & Public Status ----------
  if (method === 'GET' && pathname === '/api/health') {
    const ping = await db.get('SELECT 1 as ok');
    return sendJson(res, 200, {
      ok: true,
      service: 'AUREX Hub REST API',
      dbDriver: db.driver,
      dbConnected: !!(ping && ping.ok === 1),
      timestamp: new Date().toISOString(),
    });
  }

  if (method === 'POST' && pathname === '/api/heartbeat') {
    const body = await parseJsonBody(req);
    const ua = (req.headers['user-agent'] || '').toLowerCase();
    const isMobile = /android|iphone|ipad|ipod|mobile/.test(ua) || body.device_type === 'mobile';
    const sessionKey = String(body.session_key || crypto.createHash('sha256').update(ip + ua).digest('hex').slice(0, 24));
    const region = String(body.region || 'TH').slice(0, 8);
    const lat = Number.isFinite(Number(body.lat)) ? Number(body.lat) : 14.97;
    const lng = Number.isFinite(Number(body.lng)) ? Number(body.lng) : 102.09;

    await db.run(
      `INSERT INTO visitor_heartbeats (session_key, device_type, region, lat, lng, last_seen_at)
       VALUES (?, ?, ?, ?, ?, datetime('now'))
       ON CONFLICT(session_key) DO UPDATE SET
         device_type = excluded.device_type,
         region = excluded.region,
         last_seen_at = datetime('now')`,
      [sessionKey, isMobile ? 'mobile' : 'web', region, lat, lng]
    );
    return sendJson(res, 200, { ok: true, session_key: sessionKey, device_type: isMobile ? 'mobile' : 'web' });
  }

  if (method === 'GET' && pathname === '/api/status') {
    const activeOnline = await db.get(
      `SELECT
         COUNT(*) AS total,
         SUM(CASE WHEN device_type = 'web' THEN 1 ELSE 0 END) AS web,
         SUM(CASE WHEN device_type = 'mobile' THEN 1 ELSE 0 END) AS mobile
       FROM visitor_heartbeats
       WHERE datetime(last_seen_at) >= datetime('now', '-5 minutes')`
    );
    const scriptsCount = await db.get(`SELECT COUNT(*) AS cnt FROM scripts WHERE is_published = 1`);
    const membersCount = await db.get(`SELECT COUNT(*) AS cnt FROM users WHERE status = 'active'`);
    const recentRegions = await db.all(
      `SELECT region, device_type, lat, lng, last_seen_at
       FROM visitor_heartbeats
       WHERE datetime(last_seen_at) >= datetime('now', '-30 minutes')
       ORDER BY last_seen_at DESC LIMIT 30`
    );
    const settingsRows = await db.all(`SELECT key, value FROM settings WHERE key IN ('site_name', 'site_tagline', 'brand_handle', 'maintenance_mode', 'allow_registration', 'allow_faq_comments')`);
    const settings = {};
    for (const r of settingsRows) settings[r.key] = r.value;

    return sendJson(res, 200, {
      ok: true,
      status: 'operational',
      api_signal: 'CONNECTED',
      database: 'SQLite Central (Online)',
      online: {
        total: activeOnline?.total || 0,
        web: activeOnline?.web || 0,
        mobile: activeOnline?.mobile || 0,
      },
      totals: {
        published_scripts: scriptsCount?.cnt || 0,
        active_members: membersCount?.cnt || 0,
      },
      nodes: recentRegions,
      settings,
      checked_at: new Date().toISOString(),
    });
  }

  if (method === 'GET' && pathname === '/api/brand') {
    const user = await getSessionUser(req);
    const handle = await db.get(`SELECT value FROM settings WHERE key = 'brand_handle'`);
    const siteName = await db.get(`SELECT value FROM settings WHERE key = 'site_name'`);
    const stats = await db.get(`SELECT COUNT(*) AS published FROM scripts WHERE is_published = 1`);
    return sendJson(res, 200, {
      ok: true,
      brand: handle?.value || '@aurexhub2026',
      site_name: siteName?.value || 'AUREX Hub',
      api_signal: 'ACTIVE',
      published_scripts: stats?.published || 0,
      logged_in_as: user ? { username: user.username, role: user.role, nickname: user.nickname } : null,
      timestamp: new Date().toISOString(),
    });
  }

  // ---------- Auth ----------
  if (method === 'POST' && pathname === '/api/auth/register') {
    const allowRow = await db.get(`SELECT value FROM settings WHERE key = 'allow_registration'`);
    if (allowRow && allowRow.value === 'false') {
      return sendError(res, 403, 'ระบบปิดรับสมัครสมาชิกชั่วคราว');
    }
    const body = await parseJsonBody(req);
    const username = String(body.username || '').trim();
    const email = body.email ? String(body.email).trim().toLowerCase() : null;
    const password = String(body.password || '');
    const realName = String(body.real_name || '').trim();
    const nickname = String(body.nickname || '').trim() || username;

    if (username.length < 3) return sendError(res, 400, 'ชื่อผู้ใช้ต้องมีอย่างน้อย 3 ตัวอักษร');
    if (password.length < 6) return sendError(res, 400, 'รหัสผ่านต้องมีอย่างน้อย 6 ตัวอักษร');

    const exists = await db.get(`SELECT id FROM users WHERE username = ? OR (? IS NOT NULL AND email = ?)`, [username, email, email]);
    if (exists) return sendError(res, 409, 'ชื่อผู้ใช้หรืออีเมลนี้ถูกใช้งานแล้ว');

    const { hash, salt } = hashPassword(password);
    const resIns = await db.run(
      `INSERT INTO users (username, email, password_hash, password_salt, role, status, real_name, nickname, balance)
       VALUES (?, ?, ?, ?, 'user', 'active', ?, ?, 0.00)`,
      [username, email, hash, salt, realName, nickname]
    );
    const newUser = await db.get(`SELECT * FROM users WHERE id = ?`, [resIns.lastInsertRowid]);
    const token = generateSessionToken();
    const tokenHash = hashToken(token);
    await db.run(
      `INSERT INTO sessions (user_id, token_hash, ip_address, user_agent, expires_at)
       VALUES (?, ?, ?, ?, datetime('now', '+${TOKEN_TTL_HOURS} hours'))`,
      [newUser.id, tokenHash, ip, String(req.headers['user-agent'] || '').slice(0, 200)]
    );
    await logActivity(newUser.id, 'auth.register', 'user', newUser.id, `สมัครสมาชิกใหม่: ${username}`, ip);

    return sendJson(
      res,
      201,
      { ok: true, token, user: sanitizeUser(newUser) },
      { 'Set-Cookie': `aurex_token=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${TOKEN_TTL_HOURS * 3600}` }
    );
  }

  if (method === 'POST' && pathname === '/api/auth/login') {
    const body = await parseJsonBody(req);
    const identifier = String(body.username || body.identifier || '').trim();
    const password = String(body.password || '');
    if (!identifier) return sendError(res, 400, 'กรุณากรอกชื่อผู้ใช้หรืออีเมล');
    if (password.length < 6) return sendError(res, 400, 'รหัสผ่านต้องมีอย่างน้อย 6 ตัวอักษรเพื่อปลดล็อค');

    const user = await db.get(
      `SELECT * FROM users WHERE username = ? OR email = ?`,
      [identifier, identifier.toLowerCase()]
    );
    if (!user || !verifyPassword(password, user.password_hash, user.password_salt)) {
      await logActivity(null, 'auth.login_failed', 'user', identifier, 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง', ip);
      return sendError(res, 401, 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง');
    }
    if (user.status !== 'active') {
      return sendError(res, 403, 'บัญชีนี้ถูกระงับการใช้งาน กรุณาติดต่อผู้ดูแลระบบ');
    }

    const token = generateSessionToken();
    const tokenHash = hashToken(token);
    await db.run(
      `INSERT INTO sessions (user_id, token_hash, ip_address, user_agent, expires_at)
       VALUES (?, ?, ?, ?, datetime('now', '+${TOKEN_TTL_HOURS} hours'))`,
      [user.id, tokenHash, ip, String(req.headers['user-agent'] || '').slice(0, 200)]
    );
    await db.run(`UPDATE users SET last_login_at = datetime('now') WHERE id = ?`, [user.id]);
    await logActivity(user.id, 'auth.login', 'user', user.id, `เข้าสู่ระบบสำเร็จ (${user.role})`, ip);

    return sendJson(
      res,
      200,
      { ok: true, token, user: sanitizeUser(user) },
      { 'Set-Cookie': `aurex_token=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${TOKEN_TTL_HOURS * 3600}` }
    );
  }

  if (method === 'POST' && pathname === '/api/auth/logout') {
    const token = extractBearerToken(req);
    if (token) {
      await db.run(`DELETE FROM sessions WHERE token_hash = ?`, [hashToken(token)]);
    }
    return sendJson(
      res,
      200,
      { ok: true },
      { 'Set-Cookie': 'aurex_token=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0' }
    );
  }

  if (method === 'GET' && pathname === '/api/auth/me') {
    const user = await requireAuth(req, res);
    if (!user) return;
    return sendJson(res, 200, { ok: true, user: sanitizeUser(user) });
  }

  if (method === 'PUT' && pathname === '/api/auth/profile') {
    const user = await requireAuth(req, res);
    if (!user) return;
    const body = await parseJsonBody(req);
    const realName = body.real_name !== undefined ? String(body.real_name).trim() : user.real_name;
    const nickname = body.nickname !== undefined ? String(body.nickname).trim() : user.nickname;
    const bio = body.bio !== undefined ? String(body.bio).trim() : user.bio;
    let avatarUrl = user.avatar_url;

    if (body.avatar_data_url) {
      try {
        const saved = await saveDataUrlAvatar(body.avatar_data_url, user.id);
        if (saved) avatarUrl = saved;
      } catch (err) {
        return sendError(res, 400, err.message);
      }
    }

    await db.run(
      `UPDATE users SET real_name = ?, nickname = ?, bio = ?, avatar_url = ?, updated_at = datetime('now') WHERE id = ?`,
      [realName, nickname, bio, avatarUrl, user.id]
    );
    await logActivity(user.id, 'profile.update', 'user', user.id, 'อัปเดตข้อมูลโปรไฟล์', ip);
    const updated = await db.get(`SELECT * FROM users WHERE id = ?`, [user.id]);
    return sendJson(res, 200, { ok: true, user: sanitizeUser(updated) });
  }

  // ---------- Public Categories & Scripts ----------
  if (method === 'GET' && pathname === '/api/categories') {
    const rows = await db.all(
      `SELECT c.*,
         (SELECT COUNT(*) FROM scripts s WHERE s.category_id = c.id AND s.is_published = 1) AS script_count
       FROM categories c
       ORDER BY c.sort_order ASC, c.name ASC`
    );
    return sendJson(res, 200, { ok: true, categories: rows });
  }

  if (method === 'GET' && pathname === '/api/scripts') {
    const q = (urlObj.searchParams.get('q') || '').trim();
    const cat = (urlObj.searchParams.get('category') || '').trim();
    const recent = urlObj.searchParams.get('recent') === '1';

    let sql = `
      SELECT s.id, s.title, s.slug, s.description, s.language, s.category_id,
             s.author_id, s.logo_url, s.version, s.views_count, s.copies_count,
             s.published_at, s.created_at, s.updated_at,
             c.name AS category_name, c.slug AS category_slug,
             u.username AS author_username, u.nickname AS author_nickname
      FROM scripts s
      LEFT JOIN categories c ON c.id = s.category_id
      LEFT JOIN users u ON u.id = s.author_id
      WHERE s.is_published = 1
    `;
    const params = [];
    if (q) {
      sql += ` AND (s.title LIKE ? OR s.description LIKE ? OR s.language LIKE ?)`;
      const like = `%${q}%`;
      params.push(like, like, like);
    }
    if (cat && cat !== 'all') {
      sql += ` AND (c.slug = ? OR c.id = ?)`;
      params.push(cat, Number(cat) || -1);
    }
    sql += ` ORDER BY s.published_at DESC, s.id DESC`;
    if (recent) sql += ` LIMIT 6`;

    const scripts = await db.all(sql, params);
    return sendJson(res, 200, { ok: true, scripts });
  }

  const scriptDetailMatch = pathname.match(/^\/api\/scripts\/(\d+)$/);
  if (method === 'GET' && scriptDetailMatch) {
    const id = Number(scriptDetailMatch[1]);
    const script = await db.get(
      `SELECT s.*, c.name AS category_name, c.slug AS category_slug,
              u.username AS author_username, u.nickname AS author_nickname
       FROM scripts s
       LEFT JOIN categories c ON c.id = s.category_id
       LEFT JOIN users u ON u.id = s.author_id
       WHERE s.id = ? AND s.is_published = 1`,
      [id]
    );
    if (!script) return sendError(res, 404, 'ไม่พบสคริปต์ที่ต้องการ หรือยังไม่ถูกเผยแพร่');
    await db.run(`UPDATE scripts SET views_count = views_count + 1 WHERE id = ?`, [id]);
    script.views_count += 1;
    return sendJson(res, 200, { ok: true, script });
  }

  const scriptCopyMatch = pathname.match(/^\/api\/scripts\/(\d+)\/copy$/);
  if (method === 'POST' && scriptCopyMatch) {
    const id = Number(scriptCopyMatch[1]);
    const script = await db.get(`SELECT id, title, code FROM scripts WHERE id = ? AND is_published = 1`, [id]);
    if (!script) return sendError(res, 404, 'ไม่พบสคริปต์');
    await db.run(`UPDATE scripts SET copies_count = copies_count + 1 WHERE id = ?`, [id]);
    return sendJson(res, 200, { ok: true, code: script.code });
  }

  // ---------- Updates (Admin posts only, NO public comments) ----------
  if (method === 'GET' && pathname === '/api/updates') {
    const updates = await db.all(
      `SELECT up.*, u.username AS author_username, u.nickname AS author_nickname
       FROM updates up
       LEFT JOIN users u ON u.id = up.author_id
       ORDER BY up.is_pinned DESC, up.created_at DESC`
    );
    return sendJson(res, 200, { ok: true, updates });
  }

  // ---------- FAQ & Public Comments ----------
  if (method === 'GET' && pathname === '/api/faq') {
    const items = await db.all(`SELECT * FROM faq_items ORDER BY id ASC`);
    const comments = await db.all(
      `SELECT id, faq_id, user_id, display_name, content, created_at
       FROM faq_comments
       WHERE status = 'visible'
       ORDER BY created_at DESC LIMIT 100`
    );
    return sendJson(res, 200, { ok: true, items, comments });
  }

  if (method === 'POST' && pathname === '/api/faq/comments') {
    const allow = await db.get(`SELECT value FROM settings WHERE key = 'allow_faq_comments'`);
    if (allow && allow.value === 'false') {
      return sendError(res, 403, 'ปิดรับความคิดเห็นชั่วคราว');
    }
    const body = await parseJsonBody(req);
    const user = await getSessionUser(req);
    const content = String(body.content || '').trim();
    const displayName = user
      ? user.nickname || user.username
      : String(body.display_name || 'Guest').trim().slice(0, 40);
    const faqId = body.faq_id ? Number(body.faq_id) : null;

    if (content.length < 2) return sendError(res, 400, 'กรุณากรอกข้อความอย่างน้อย 2 ตัวอักษร');
    if (content.length > 600) return sendError(res, 400, 'ข้อความต้องไม่เกิน 600 ตัวอักษร');

    const resIns = await db.run(
      `INSERT INTO faq_comments (faq_id, user_id, display_name, content, status)
       VALUES (?, ?, ?, ?, 'visible')`,
      [faqId, user ? user.id : null, displayName || 'Guest', content]
    );
    await logActivity(user ? user.id : null, 'faq.comment', 'faq_comment', resIns.lastInsertRowid, `${displayName}: ${content.slice(0, 60)}`, ip);
    const created = await db.get(`SELECT id, faq_id, user_id, display_name, content, created_at FROM faq_comments WHERE id = ?`, [resIns.lastInsertRowid]);
    return sendJson(res, 201, { ok: true, comment: created });
  }

  // ---------- Obfuscator Lua / HTML ----------
  if (method === 'POST' && pathname === '/api/obfuscate') {
    const body = await parseJsonBody(req);
    const user = await getSessionUser(req);
    const language = String(body.language || 'lua').toLowerCase();
    const level = String(body.level || 'high').toLowerCase();
    const source = String(body.code || '');
    const label = String(body.label || `${language.toUpperCase()} Shield`).trim().slice(0, 80);

    try {
      const output = obfuscateCode(language, source, level);
      const resIns = await db.run(
        `INSERT INTO obfuscations (user_id, language, level, source_length, output_length, output_code, label)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [user ? user.id : null, language, level, source.length, output.length, output, label]
      );
      await logActivity(user ? user.id : null, 'obfuscator.run', 'obfuscation', resIns.lastInsertRowid, `${language}/${level} (${source.length} -> ${output.length} bytes)`, ip);
      return sendJson(res, 200, {
        ok: true,
        id: resIns.lastInsertRowid,
        language,
        level,
        source_length: source.length,
        output_length: output.length,
        output,
      });
    } catch (err) {
      return sendError(res, 400, err.message);
    }
  }

  if (method === 'GET' && pathname === '/api/obfuscations/mine') {
    const user = await requireAuth(req, res);
    if (!user) return;
    const rows = await db.all(
      `SELECT id, language, level, source_length, output_length, label, output_code, created_at
       FROM obfuscations WHERE user_id = ? ORDER BY created_at DESC LIMIT 20`,
      [user.id]
    );
    return sendJson(res, 200, { ok: true, items: rows });
  }

  // ---------- Public AI Search & Explain ----------
  if (method === 'POST' && pathname === '/api/ai/search-explain') {
    const body = await parseJsonBody(req);
    const query = String(body.query || '').trim();
    const scriptId = body.script_id ? Number(body.script_id) : null;

    if (scriptId) {
      const script = await db.get(`SELECT * FROM scripts WHERE id = ? AND is_published = 1`, [scriptId]);
      if (!script) return sendError(res, 404, 'ไม่พบสคริปต์');
      return sendJson(res, 200, { ok: true, mode: 'explain', explanation: explainScript(script) });
    }

    const like = `%${query}%`;
    const matches = await db.all(
      `SELECT s.id, s.title, s.description, s.language, s.version, c.name AS category_name
       FROM scripts s
       LEFT JOIN categories c ON c.id = s.category_id
       WHERE s.is_published = 1 AND (? = '' OR s.title LIKE ? OR s.description LIKE ? OR s.language LIKE ? OR c.name LIKE ?)
       ORDER BY s.copies_count DESC, s.published_at DESC LIMIT 5`,
      [query, like, like, like, like]
    );
    return sendJson(res, 200, {
      ok: true,
      mode: 'search',
      query,
      message: matches.length
        ? `AUREX AI พบสคริปต์ที่ตรงกับ "${query || 'ทั้งหมด'}" จำนวน ${matches.length} รายการ`
        : `ไม่พบสคริปต์ที่ตรงกับ "${query}" ลองค้นหาด้วยคำว่า Lua, HTML, HUD หรือ Security`,
      matches,
    });
  }

  // ==========================================================
  // ADMIN APIs (STRICT BACKEND ROLE VERIFICATION REQUIRED)
  // ==========================================================
  if (pathname.startsWith('/api/admin/')) {
    const admin = await requireAdmin(req, res);
    if (!admin) return;

    // Dashboard stats
    if (method === 'GET' && pathname === '/api/admin/dashboard') {
      const [totalScripts, pubScripts, totalUsers, activeUsers, totalCopies, totalKeys, online] = await Promise.all([
        db.get(`SELECT COUNT(*) AS cnt FROM scripts`),
        db.get(`SELECT COUNT(*) AS cnt FROM scripts WHERE is_published = 1`),
        db.get(`SELECT COUNT(*) AS cnt FROM users`),
        db.get(`SELECT COUNT(*) AS cnt FROM users WHERE status = 'active'`),
        db.get(`SELECT COALESCE(SUM(copies_count), 0) AS cnt FROM scripts`),
        db.get(`SELECT COUNT(*) AS cnt FROM api_keys WHERE is_active = 1`),
        db.get(`SELECT COUNT(*) AS total, SUM(CASE WHEN device_type='web' THEN 1 ELSE 0 END) AS web, SUM(CASE WHEN device_type='mobile' THEN 1 ELSE 0 END) AS mobile FROM visitor_heartbeats WHERE datetime(last_seen_at) >= datetime('now', '-5 minutes')`),
      ]);
      const recentLogs = await db.all(
        `SELECT l.*, u.username FROM activity_logs l LEFT JOIN users u ON u.id = l.user_id ORDER BY l.created_at DESC LIMIT 12`
      );
      return sendJson(res, 200, {
        ok: true,
        stats: {
          total_scripts: totalScripts?.cnt || 0,
          published_scripts: pubScripts?.cnt || 0,
          hidden_scripts: (totalScripts?.cnt || 0) - (pubScripts?.cnt || 0),
          total_users: totalUsers?.cnt || 0,
          active_users: activeUsers?.cnt || 0,
          total_copies: totalCopies?.cnt || 0,
          active_api_keys: totalKeys?.cnt || 0,
          online_total: online?.total || 0,
          online_web: online?.web || 0,
          online_mobile: online?.mobile || 0,
        },
        recent_logs: recentLogs,
      });
    }

    // Scripts CRUD
    if (method === 'GET' && pathname === '/api/admin/scripts') {
      const scripts = await db.all(
        `SELECT s.*, c.name AS category_name, u.username AS author_username
         FROM scripts s
         LEFT JOIN categories c ON c.id = s.category_id
         LEFT JOIN users u ON u.id = s.author_id
         ORDER BY s.updated_at DESC, s.id DESC`
      );
      return sendJson(res, 200, { ok: true, scripts });
    }

    if (method === 'POST' && pathname === '/api/admin/scripts') {
      const body = await parseJsonBody(req);
      const title = String(body.title || '').trim();
      const description = String(body.description || '').trim();
      const code = String(body.code || '');
      const language = String(body.language || 'lua').toLowerCase();
      const categoryId = body.category_id ? Number(body.category_id) : null;
      const version = String(body.version || '1.0.0').trim();
      const isPublished = body.is_published ? 1 : 0;

      if (!title || !code) return sendError(res, 400, 'กรุณากรอกชื่อสคริปต์และโค้ดให้ครบถ้วน');
      const slug = `${slugify(title)}-${crypto.randomBytes(2).toString('hex')}`;

      const resIns = await db.run(
        `INSERT INTO scripts (title, slug, description, code, language, category_id, author_id, version, is_published, published_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [title, slug, description, code, language, categoryId, admin.id, version, isPublished, isPublished ? new Date().toISOString() : null]
      );
      const scriptId = resIns.lastInsertRowid;
      await db.run(
        `INSERT INTO edit_history (script_id, editor_id, change_summary, previous_version, new_version)
         VALUES (?, ?, 'สร้างสคริปต์ใหม่', '', ?)`,
        [scriptId, admin.id, version]
      );
      if (isPublished) {
        await db.run(
          `INSERT INTO publish_history (script_id, actor_id, action, note) VALUES (?, ?, 'publish', 'เผยแพร่ทันทีเมื่อสร้างสคริปต์')`,
          [scriptId, admin.id]
        );
      }
      await logActivity(admin.id, 'script.create', 'script', scriptId, `เพิ่มสคริปต์: ${title}`, ip);
      const created = await db.get(`SELECT * FROM scripts WHERE id = ?`, [scriptId]);
      return sendJson(res, 201, { ok: true, script: created });
    }

    const adminScriptMatch = pathname.match(/^\/api\/admin\/scripts\/(\d+)$/);
    if (adminScriptMatch) {
      const id = Number(adminScriptMatch[1]);
      const existing = await db.get(`SELECT * FROM scripts WHERE id = ?`, [id]);
      if (!existing) return sendError(res, 404, 'ไม่พบสคริปต์');

      if (method === 'PUT') {
        const body = await parseJsonBody(req);
        const title = body.title !== undefined ? String(body.title).trim() : existing.title;
        const description = body.description !== undefined ? String(body.description).trim() : existing.description;
        const code = body.code !== undefined ? String(body.code) : existing.code;
        const language = body.language !== undefined ? String(body.language).toLowerCase() : existing.language;
        const categoryId = body.category_id !== undefined ? (body.category_id ? Number(body.category_id) : null) : existing.category_id;
        const version = body.version !== undefined ? String(body.version).trim() : existing.version;
        const isPublished = body.is_published !== undefined ? (body.is_published ? 1 : 0) : existing.is_published;
        const publishedAt = isPublished && !existing.published_at ? new Date().toISOString() : existing.published_at;

        await db.run(
          `UPDATE scripts
           SET title = ?, description = ?, code = ?, language = ?, category_id = ?, version = ?,
               is_published = ?, published_at = ?, updated_at = datetime('now')
           WHERE id = ?`,
          [title, description, code, language, categoryId, version, isPublished, publishedAt, id]
        );
        await db.run(
          `INSERT INTO edit_history (script_id, editor_id, change_summary, previous_version, new_version)
           VALUES (?, ?, ?, ?, ?)`,
          [id, admin.id, String(body.change_summary || 'แก้ไขรายละเอียด/โค้ด'), existing.version, version]
        );
        if (isPublished !== existing.is_published) {
          await db.run(
            `INSERT INTO publish_history (script_id, actor_id, action, note) VALUES (?, ?, ?, ?)`,
            [id, admin.id, isPublished ? 'publish' : 'unpublish', isPublished ? 'เผยแพร่ไปยังเว็บไซต์สาธารณะ' : 'ซ่อนจากเว็บไซต์สาธารณะ']
          );
        }
        await logActivity(admin.id, 'script.update', 'script', id, `แก้ไขสคริปต์: ${title}`, ip);
        const updated = await db.get(`SELECT * FROM scripts WHERE id = ?`, [id]);
        return sendJson(res, 200, { ok: true, script: updated });
      }

      if (method === 'DELETE') {
        await db.run(`DELETE FROM scripts WHERE id = ?`, [id]);
        await logActivity(admin.id, 'script.delete', 'script', id, `ลบสคริปต์: ${existing.title}`, ip);
        return sendJson(res, 200, { ok: true });
      }
    }

    const adminPubMatch = pathname.match(/^\/api\/admin\/scripts\/(\d+)\/publish$/);
    if (method === 'POST' && adminPubMatch) {
      const id = Number(adminPubMatch[1]);
      const body = await parseJsonBody(req);
      const existing = await db.get(`SELECT * FROM scripts WHERE id = ?`, [id]);
      if (!existing) return sendError(res, 404, 'ไม่พบสคริปต์');
      const targetState = body.is_published !== undefined ? (body.is_published ? 1 : 0) : (existing.is_published ? 0 : 1);
      await db.run(
        `UPDATE scripts SET is_published = ?, published_at = ?, updated_at = datetime('now') WHERE id = ?`,
        [targetState, targetState ? new Date().toISOString() : existing.published_at, id]
      );
      await db.run(
        `INSERT INTO publish_history (script_id, actor_id, action, note) VALUES (?, ?, ?, ?)`,
        [id, admin.id, targetState ? 'publish' : 'unpublish', String(body.note || (targetState ? 'เผยแพร่ไปยัง AUREX Hub Public' : 'ซ่อนจากหน้าสาธารณะ'))]
      );
      await logActivity(admin.id, targetState ? 'script.publish' : 'script.unpublish', 'script', id, existing.title, ip);
      return sendJson(res, 200, { ok: true, is_published: targetState });
    }

    // Users / Members CRUD & Suspend
    if (method === 'GET' && pathname === '/api/admin/users') {
      const users = await db.all(`SELECT * FROM users ORDER BY created_at DESC`);
      return sendJson(res, 200, { ok: true, users: users.map(sanitizeUser) });
    }

    if (method === 'POST' && pathname === '/api/admin/users') {
      const body = await parseJsonBody(req);
      const username = String(body.username || '').trim();
      const email = body.email ? String(body.email).trim().toLowerCase() : null;
      const password = String(body.password || '');
      const role = body.role === 'admin' ? 'admin' : 'user';
      const realName = String(body.real_name || '').trim();
      const nickname = String(body.nickname || username).trim();
      const balance = Number(body.balance || 0);

      if (username.length < 3 || password.length < 6) {
        return sendError(res, 400, 'ชื่อผู้ใช้ >= 3 ตัว และรหัสผ่าน >= 6 ตัวอักษร');
      }
      const { hash, salt } = hashPassword(password);
      const resIns = await db.run(
        `INSERT INTO users (username, email, password_hash, password_salt, role, status, real_name, nickname, balance)
         VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?)`,
        [username, email, hash, salt, role, realName, nickname, balance]
      );
      await logActivity(admin.id, 'user.create', 'user', resIns.lastInsertRowid, `เพิ่มสมาชิก: ${username} (${role})`, ip);
      const created = await db.get(`SELECT * FROM users WHERE id = ?`, [resIns.lastInsertRowid]);
      return sendJson(res, 201, { ok: true, user: sanitizeUser(created) });
    }

    const adminUserMatch = pathname.match(/^\/api\/admin\/users\/(\d+)$/);
    if (adminUserMatch) {
      const id = Number(adminUserMatch[1]);
      const target = await db.get(`SELECT * FROM users WHERE id = ?`, [id]);
      if (!target) return sendError(res, 404, 'ไม่พบสมาชิก');

      if (method === 'PUT') {
        const body = await parseJsonBody(req);
        const role = body.role === 'admin' ? 'admin' : body.role === 'user' ? 'user' : target.role;
        const status = body.status === 'suspended' ? 'suspended' : body.status === 'active' ? 'active' : target.status;
        const realName = body.real_name !== undefined ? String(body.real_name).trim() : target.real_name;
        const nickname = body.nickname !== undefined ? String(body.nickname).trim() : target.nickname;
        const balance = body.balance !== undefined ? Number(body.balance) : target.balance;

        await db.run(
          `UPDATE users SET role = ?, status = ?, real_name = ?, nickname = ?, balance = ?, updated_at = datetime('now') WHERE id = ?`,
          [role, status, realName, nickname, balance, id]
        );
        if (body.password && String(body.password).length >= 6) {
          const { hash, salt } = hashPassword(body.password);
          await db.run(`UPDATE users SET password_hash = ?, password_salt = ? WHERE id = ?`, [hash, salt, id]);
        }
        await logActivity(admin.id, 'user.update', 'user', id, `แก้ไขสมาชิก: ${target.username}`, ip);
        const updated = await db.get(`SELECT * FROM users WHERE id = ?`, [id]);
        return sendJson(res, 200, { ok: true, user: sanitizeUser(updated) });
      }

      if (method === 'DELETE') {
        if (id === admin.id) return sendError(res, 400, 'ไม่สามารถลบบัญชีแอดมินที่กำลังใช้งานอยู่ได้');
        await db.run(`DELETE FROM users WHERE id = ?`, [id]);
        await logActivity(admin.id, 'user.delete', 'user', id, `ลบสมาชิก: ${target.username}`, ip);
        return sendJson(res, 200, { ok: true });
      }
    }

    const adminSuspendMatch = pathname.match(/^\/api\/admin\/users\/(\d+)\/suspend$/);
    if (method === 'POST' && adminSuspendMatch) {
      const id = Number(adminSuspendMatch[1]);
      if (id === admin.id) return sendError(res, 400, 'ไม่สามารถระงับบัญชีตัวเองได้');
      const target = await db.get(`SELECT * FROM users WHERE id = ?`, [id]);
      if (!target) return sendError(res, 404, 'ไม่พบสมาชิก');
      const newStatus = target.status === 'active' ? 'suspended' : 'active';
      await db.run(`UPDATE users SET status = ?, updated_at = datetime('now') WHERE id = ?`, [newStatus, id]);
      if (newStatus === 'suspended') {
        await db.run(`DELETE FROM sessions WHERE user_id = ?`, [id]);
      }
      await logActivity(admin.id, newStatus === 'suspended' ? 'user.suspend' : 'user.activate', 'user', id, `${target.username} -> ${newStatus}`, ip);
      return sendJson(res, 200, { ok: true, status: newStatus });
    }

    // Categories CRUD
    if (method === 'GET' && pathname === '/api/admin/categories') {
      const cats = await db.all(`SELECT * FROM categories ORDER BY sort_order ASC, id ASC`);
      return sendJson(res, 200, { ok: true, categories: cats });
    }

    if (method === 'POST' && pathname === '/api/admin/categories') {
      const body = await parseJsonBody(req);
      const name = String(body.name || '').trim();
      const description = String(body.description || '').trim();
      const icon = String(body.icon || 'code').trim();
      if (!name) return sendError(res, 400, 'กรุณากรอกชื่อหมวดหมู่');
      const slug = slugify(name);
      const resIns = await db.run(
        `INSERT INTO categories (name, slug, description, icon, sort_order) VALUES (?, ?, ?, ?, ?)`,
        [name, slug, description, icon, Number(body.sort_order || 0)]
      );
      await logActivity(admin.id, 'category.create', 'category', resIns.lastInsertRowid, name, ip);
      const created = await db.get(`SELECT * FROM categories WHERE id = ?`, [resIns.lastInsertRowid]);
      return sendJson(res, 201, { ok: true, category: created });
    }

    const adminCatMatch = pathname.match(/^\/api\/admin\/categories\/(\d+)$/);
    if (adminCatMatch) {
      const id = Number(adminCatMatch[1]);
      if (method === 'PUT') {
        const body = await parseJsonBody(req);
        const existing = await db.get(`SELECT * FROM categories WHERE id = ?`, [id]);
        if (!existing) return sendError(res, 404, 'ไม่พบหมวดหมู่');
        const name = body.name ? String(body.name).trim() : existing.name;
        await db.run(
          `UPDATE categories SET name = ?, slug = ?, description = ?, icon = ?, sort_order = ? WHERE id = ?`,
          [name, slugify(name), body.description !== undefined ? String(body.description) : existing.description, body.icon || existing.icon, Number(body.sort_order ?? existing.sort_order), id]
        );
        const updated = await db.get(`SELECT * FROM categories WHERE id = ?`, [id]);
        return sendJson(res, 200, { ok: true, category: updated });
      }
      if (method === 'DELETE') {
        await db.run(`DELETE FROM categories WHERE id = ?`, [id]);
        await logActivity(admin.id, 'category.delete', 'category', id, `ลบหมวดหมู่ #${id}`, ip);
        return sendJson(res, 200, { ok: true });
      }
    }

    // API Keys Management
    if (method === 'GET' && pathname === '/api/admin/api-keys') {
      const keys = await db.all(
        `SELECT k.id, k.name, k.key_prefix, k.permissions, k.is_active, k.last_used_at, k.created_at, u.username AS owner_username
         FROM api_keys k
         LEFT JOIN users u ON u.id = k.owner_id
         ORDER BY k.created_at DESC`
      );
      return sendJson(res, 200, { ok: true, api_keys: keys });
    }

    if (method === 'POST' && pathname === '/api/admin/api-keys') {
      const body = await parseJsonBody(req);
      const name = String(body.name || 'AUREX Integration Key').trim();
      const permissions = String(body.permissions || 'read:scripts').trim();
      const { fullKey, prefix, hash } = generateApiKey();
      const resIns = await db.run(
        `INSERT INTO api_keys (name, key_prefix, key_hash, owner_id, permissions, is_active)
         VALUES (?, ?, ?, ?, ?, 1)`,
        [name, prefix, hash, admin.id, permissions]
      );
      await logActivity(admin.id, 'apikey.create', 'api_key', resIns.lastInsertRowid, `สร้าง API Key: ${name}`, ip);
      return sendJson(res, 201, {
        ok: true,
        api_key: {
          id: resIns.lastInsertRowid,
          name,
          key_prefix: prefix,
          permissions,
          is_active: 1,
          plain_key_once: fullKey, // แสดงเพียงครั้งเดียวตอนสร้าง ไม่เก็บ plaintext ใน DB
        },
      });
    }

    const adminKeyMatch = pathname.match(/^\/api\/admin\/api-keys\/(\d+)$/);
    if (adminKeyMatch) {
      const id = Number(adminKeyMatch[1]);
      if (method === 'PATCH') {
        const existing = await db.get(`SELECT * FROM api_keys WHERE id = ?`, [id]);
        if (!existing) return sendError(res, 404, 'ไม่พบ API Key');
        const nextActive = existing.is_active ? 0 : 1;
        await db.run(`UPDATE api_keys SET is_active = ? WHERE id = ?`, [nextActive, id]);
        await logActivity(admin.id, nextActive ? 'apikey.enable' : 'apikey.revoke', 'api_key', id, existing.name, ip);
        return sendJson(res, 200, { ok: true, is_active: nextActive });
      }
      if (method === 'DELETE') {
        await db.run(`DELETE FROM api_keys WHERE id = ?`, [id]);
        await logActivity(admin.id, 'apikey.delete', 'api_key', id, `ลบ API Key #${id}`, ip);
        return sendJson(res, 200, { ok: true });
      }
    }

    // Logs & History
    if (method === 'GET' && pathname === '/api/admin/logs') {
      const [activity, publishHistory, editHistory] = await Promise.all([
        db.all(`SELECT l.*, u.username FROM activity_logs l LEFT JOIN users u ON u.id = l.user_id ORDER BY l.created_at DESC LIMIT 60`),
        db.all(`SELECT p.*, s.title AS script_title, u.username AS actor_username FROM publish_history p LEFT JOIN scripts s ON s.id = p.script_id LEFT JOIN users u ON u.id = p.actor_id ORDER BY p.created_at DESC LIMIT 40`),
        db.all(`SELECT e.*, s.title AS script_title, u.username AS editor_username FROM edit_history e LEFT JOIN scripts s ON s.id = e.script_id LEFT JOIN users u ON u.id = e.editor_id ORDER BY e.created_at DESC LIMIT 40`),
      ]);
      return sendJson(res, 200, { ok: true, activity, publish_history: publishHistory, edit_history: editHistory });
    }

    // Updates Publisher (Admin only)
    if (method === 'POST' && pathname === '/api/admin/updates') {
      const body = await parseJsonBody(req);
      const title = String(body.title || '').trim();
      const content = String(body.content || '').trim();
      const tag = String(body.tag || 'update').trim();
      const version = String(body.version || '1.0.0').trim();
      const isPinned = body.is_pinned ? 1 : 0;
      if (!title || !content) return sendError(res, 400, 'กรุณากรอกหัวข้อและเนื้อหาการอัพเดท');
      const resIns = await db.run(
        `INSERT INTO updates (title, content, tag, version, author_id, is_pinned) VALUES (?, ?, ?, ?, ?, ?)`,
        [title, content, tag, version, admin.id, isPinned]
      );
      await logActivity(admin.id, 'update.publish', 'update', resIns.lastInsertRowid, title, ip);
      const created = await db.get(`SELECT * FROM updates WHERE id = ?`, [resIns.lastInsertRowid]);
      return sendJson(res, 201, { ok: true, update: created });
    }

    const adminUpdateMatch = pathname.match(/^\/api\/admin\/updates\/(\d+)$/);
    if (method === 'DELETE' && adminUpdateMatch) {
      await db.run(`DELETE FROM updates WHERE id = ?`, [Number(adminUpdateMatch[1])]);
      return sendJson(res, 200, { ok: true });
    }

    // FAQ moderation
    if (method === 'POST' && pathname === '/api/admin/faq') {
      const body = await parseJsonBody(req);
      const question = String(body.question || '').trim();
      const answer = String(body.answer || '').trim();
      if (!question || !answer) return sendError(res, 400, 'กรุณากรอกคำถามและคำตอบ');
      const resIns = await db.run(`INSERT INTO faq_items (question, answer, category) VALUES (?, ?, ?)`, [question, answer, String(body.category || 'general')]);
      return sendJson(res, 201, { ok: true, id: resIns.lastInsertRowid });
    }

    const adminFaqCommentMatch = pathname.match(/^\/api\/admin\/faq\/comments\/(\d+)$/);
    if (method === 'DELETE' && adminFaqCommentMatch) {
      await db.run(`DELETE FROM faq_comments WHERE id = ?`, [Number(adminFaqCommentMatch[1])]);
      await logActivity(admin.id, 'faq.comment_delete', 'faq_comment', adminFaqCommentMatch[1], 'ลบความคิดเห็นใน FAQ', ip);
      return sendJson(res, 200, { ok: true });
    }

    // Settings
    if (method === 'GET' && pathname === '/api/admin/settings') {
      const rows = await db.all(`SELECT * FROM settings ORDER BY key ASC`);
      return sendJson(res, 200, { ok: true, settings: rows });
    }

    if (method === 'PUT' && pathname === '/api/admin/settings') {
      const body = await parseJsonBody(req);
      const entries = body.settings || {};
      for (const [k, v] of Object.entries(entries)) {
        await db.run(
          `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
           ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`,
          [String(k), String(v)]
        );
      }
      await logActivity(admin.id, 'settings.update', 'settings', 'system', Object.keys(entries).join(', '), ip);
      return sendJson(res, 200, { ok: true });
    }

    // Admin AI Helper
    if (method === 'POST' && pathname === '/api/admin/ai/generate') {
      const body = await parseJsonBody(req);
      const result = generateScriptTemplate(body.prompt || '', body.language || 'lua');
      await logActivity(admin.id, 'ai.generate', 'script', '', `สร้างสคริปต์ด้วย AI (${result.language})`, ip);
      return sendJson(res, 200, { ok: true, result });
    }

    if (method === 'POST' && pathname === '/api/admin/ai/review') {
      const body = await parseJsonBody(req);
      const report = reviewCode(body.code || '', body.language || 'lua');
      await logActivity(admin.id, 'ai.review', 'script', '', `ตรวจโค้ดด้วย AI (score ${report.securityScore})`, ip);
      return sendJson(res, 200, { ok: true, report });
    }

    return sendError(res, 404, 'ไม่พบ Admin API endpoint');
  }

  return sendError(res, 404, 'ไม่พบ API endpoint');
}

async function startServer() {
  db = new Database(DB_PATH);
  await initDatabase(db);

  const server = http.createServer(async (req, res) => {
    try {
      const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      const pathname = urlObj.pathname;

      if (pathname.startsWith('/api/')) {
        return await handleApi(req, res, urlObj);
      }

      if (pathname.startsWith('/uploads/')) {
        const filename = path.basename(pathname);
        return serveStaticFile(res, UPLOADS_DIR, filename);
      }

      // Website 1: AUREX Admin Dashboard (/admin/*)
      if (pathname === '/admin') {
        res.writeHead(302, { Location: '/admin/' });
        res.end();
        return;
      }
      if (pathname.startsWith('/admin/')) {
        const rel = pathname.slice('/admin/'.length) || 'index.html';
        return serveStaticFile(res, ADMIN_DIR, rel);
      }

      // Website 2: AUREX Hub Public (/)
      const rel = pathname === '/' ? 'index.html' : pathname.slice(1);
      return serveStaticFile(res, PUBLIC_DIR, rel);
    } catch (err) {
      console.error('[SERVER ERROR]', err);
      sendError(res, 500, 'เกิดข้อผิดพลาดภายในเซิร์ฟเวอร์');
    }
  });

  server.listen(PORT, HOST, () => {
    console.log('=====================================================');
    console.log(` AUREX Hub Central Server Running (${db.driver})`);
    console.log(` Website 2 (Public Hub):      http://localhost:${PORT}/`);
    console.log(` Website 1 (Admin Dashboard): http://localhost:${PORT}/admin/`);
    console.log(` REST API Health:             http://localhost:${PORT}/api/health`);
    console.log(` SQLite Database:             ${DB_PATH}`);
    console.log('=====================================================');
  });

  process.on('SIGINT', async () => {
    await db.close();
    process.exit(0);
  });
}

startServer().catch((err) => {
  console.error('[FATAL]', err);
  process.exit(1);
});
