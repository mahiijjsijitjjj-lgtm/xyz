/**
 * AUREX Hub - Database Initializer & Seeder
 * Run manually via: node backend/init-db.js
 * Also invoked automatically by backend/server.js on first startup.
 */

const fs = require('fs');
const path = require('path');
const Database = require('./db');
const { hashPassword } = require('./auth');

function loadEnv() {
  const envPath = path.resolve(__dirname, '..', '.env');
  if (!fs.existsSync(envPath)) return;
  const content = fs.readFileSync(envPath, 'utf8');
  for (const line of content.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    const val = trimmed.slice(eqIdx + 1).trim();
    if (!(key in process.env)) {
      process.env[key] = val;
    }
  }
}

async function initDatabase(db) {
  loadEnv();
  const schemaPath = path.resolve(__dirname, '..', 'database.sql');
  const schemaSql = fs.readFileSync(schemaPath, 'utf8');
  await db.exec(schemaSql);

  // Ensure default admin account exists
  const adminUsername = process.env.ADMIN_USERNAME || 'admin';
  const adminEmail = process.env.ADMIN_EMAIL || 'admin@aurexhub.local';
  const adminPassword = process.env.ADMIN_PASSWORD || 'AurexAdmin!2026';

  let adminUser = await db.get('SELECT * FROM users WHERE username = ?', [adminUsername]);
  if (!adminUser) {
    const { hash, salt } = hashPassword(adminPassword);
    const res = await db.run(
      `INSERT INTO users (username, email, password_hash, password_salt, role, status, real_name, nickname, bio, balance)
       VALUES (?, ?, ?, ?, 'admin', 'active', 'AUREX Administrator', 'Admin', 'ผู้ดูแลระบบหลักของ AUREX Hub', 9999.00)`,
      [adminUsername, adminEmail, hash, salt]
    );
    adminUser = { id: res.lastInsertRowid, username: adminUsername };
    console.log(`[INIT] Created default admin account: username="${adminUsername}"`);
  }

  // Seed initial real scripts ONLY if scripts table is empty
  const scriptCountRow = await db.get('SELECT COUNT(*) as cnt FROM scripts');
  if (scriptCountRow && scriptCountRow.cnt === 0) {
    const cats = await db.all('SELECT id, slug FROM categories');
    const catMap = {};
    for (const c of cats) catMap[c.slug] = c.id;

    const starters = [
      {
        title: 'AUREX Sentinel Anti-Tamper',
        slug: 'aurex-sentinel-anti-tamper',
        description: 'สคริปต์ Lua สำหรับตรวจสอบความสมบูรณ์ของโค้ดและป้องกันการแก้ไขโดยไม่ได้รับอนุญาต พร้อมระบบแจ้งเตือนผ่าน Log',
        language: 'lua',
        category_id: catMap['security'] || null,
        version: '2.6.0',
        is_published: 1,
        code: `-- AUREX Sentinel Anti-Tamper v2.6.0\nlocal Sentinel = { Signature = "AUREX-2026" }\n\nfunction Sentinel:Verify(checksum, expected)\n    if tostring(checksum) ~= tostring(expected) then\n        warn("[AUREX Sentinel] Integrity mismatch detected!")\n        return false\n    end\n    return true\nend\n\nfunction Sentinel:Heartbeat()\n    return os.time(), self.Signature\nend\n\nreturn Sentinel`,
      },
      {
        title: 'AUREX Liquid HUD Panel',
        slug: 'aurex-liquid-hud-panel',
        description: 'คอมโพเนนต์ HTML/CSS สไตล์ Glassmorphism สีดำ-ขาว-เงิน รองรับมือถือ Android และหน้าจอเดสก์ท็อป',
        language: 'html',
        category_id: catMap['ui-hud'] || null,
        version: '1.4.2',
        is_published: 1,
        code: `<div style="padding:20px;border-radius:20px;background:rgba(15,15,18,.78);border:1px solid rgba(255,255,255,.16);backdrop-filter:blur(18px);color:#f4f4f5;font-family:system-ui,sans-serif;">\n  <div style="display:flex;justify-content:space-between;align-items:center;">\n    <strong>AUREX HUD</strong>\n    <span style="padding:4px 10px;border-radius:999px;background:#fff;color:#000;font-size:12px;">ONLINE</span>\n  </div>\n  <p style="opacity:.75;margin:10px 0 0;">พร้อมเชื่อมต่อ REST API กลางจาก @aurexhub2026</p>\n</div>`,
      },
      {
        title: 'AUREX Auto Sync Scheduler',
        slug: 'aurex-auto-sync-scheduler',
        description: 'เครื่องมือ Lua สำหรับตั้งเวลาดึงข้อมูลอัปเดตล่าสุดและจัดการคิวงานอัตโนมัติแบบไม่บล็อกเธรดหลัก',
        language: 'lua',
        category_id: catMap['automation'] || null,
        version: '1.2.0',
        is_published: 1,
        code: `-- AUREX Auto Sync Scheduler\nlocal Scheduler = { tasks = {} }\n\nfunction Scheduler:Register(name, intervalSec, callback)\n    self.tasks[name] = { interval = intervalSec, last = 0, fn = callback }\nend\n\nfunction Scheduler:Tick(now)\n    for name, task in pairs(self.tasks) do\n        if now - task.last >= task.interval then\n            task.last = now\n            local ok, err = pcall(task.fn)\n            if not ok then print("[AUREX Sync Error]", name, err) end\n        end\n    end\nend\n\nreturn Scheduler`,
      },
      {
        title: 'AUREX Map Inspector Utility',
        slug: 'aurex-map-inspector-utility',
        description: 'สคริปต์ช่วยสแกนโครงสร้างแมพและรายงานสถานะโหนดสำคัญสำหรับนักพัฒนา',
        language: 'lua',
        category_id: catMap['game-tools'] || null,
        version: '1.0.5',
        is_published: 1,
        code: `-- AUREX Map Inspector Utility\nlocal Inspector = {}\n\nfunction Inspector:Scan(nodes)\n    local total, active = 0, 0\n    for _, node in ipairs(nodes or {}) do\n        total = total + 1\n        if node.enabled ~= false then active = active + 1 end\n    end\n    return { total = total, active = active, ratio = total > 0 and (active / total) or 0 }\nend\n\nreturn Inspector`,
      },
    ];

    for (const s of starters) {
      const res = await db.run(
        `INSERT INTO scripts (title, slug, description, code, language, category_id, author_id, version, is_published, views_count, copies_count, published_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))`,
        [s.title, s.slug, s.description, s.code, s.language, s.category_id, adminUser.id, s.version, s.is_published, 0, 0]
      );
      await db.run(
        `INSERT INTO publish_history (script_id, actor_id, action, note) VALUES (?, ?, 'publish', 'เผยแพร่สคริปต์เริ่มต้นจากการติดตั้งระบบ')`,
        [res.lastInsertRowid, adminUser.id]
      );
    }
    console.log(`[INIT] Seeded ${starters.length} published scripts into SQLite database.`);
  }

  // Seed initial system update announcement ONLY if updates table is empty
  const updateCountRow = await db.get('SELECT COUNT(*) as cnt FROM updates');
  if (updateCountRow && updateCountRow.cnt === 0) {
    await db.run(
      `INSERT INTO updates (title, content, tag, version, author_id, is_pinned)
       VALUES (?, ?, 'release', '2.6.0', ?, 1)`,
      [
        'เปิดตัว AUREX Hub v2.6 เชื่อมต่อ 2 เว็บไซต์ผ่านฐานข้อมูล SQLite กลาง',
        'ระบบ AUREX Hub เปิดใช้งานอย่างเป็นทางการแล้ว โดยรวม AUREX Admin Dashboard และ AUREX Hub Public เข้ากับ Node.js REST API และ SQLite Database ชุดเดียวกัน พร้อมระบบ Obfuscator Lua / HTML และตัวติดตามสถานะออนไลน์ทั่วโลกแบบเรียลไทม์',
        adminUser.id,
      ]
    );
    await db.run(
      `INSERT INTO updates (title, content, tag, version, author_id, is_pinned)
       VALUES (?, ?, 'security', '2.6.1', ?, 0)`,
      [
        'อัปเกรดระบบความปลอดภัย API Key & Session Scrypt',
        'ปรับปรุงการจัดเก็บรหัสผ่านด้วย Scrypt + Random Salt และการเก็บ API Key แบบ SHA-256 Hash เท่านั้น เพื่อป้องกันการรั่วไหลของข้อมูลสำคัญในฝั่ง Client',
        adminUser.id,
      ]
    );
  }
}

if (require.main === module) {
  loadEnv();
  const dbPath = process.env.DB_PATH || path.resolve(__dirname, 'data', 'aurex.db');
  const db = new Database(dbPath);
  initDatabase(db)
    .then(() => {
      console.log(`[INIT] SQLite database ready at ${dbPath} (driver: ${db.driver})`);
      return db.close();
    })
    .catch((err) => {
      console.error('[INIT] Failed:', err);
      process.exit(1);
    });
}

module.exports = { initDatabase, loadEnv };
