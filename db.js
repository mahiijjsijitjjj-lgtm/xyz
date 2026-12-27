/**
 * AUREX Hub - Real SQLite Database Adapter
 * Automatically uses `better-sqlite3` if installed via npm.
 * Otherwise falls back seamlessly to a real persistent Python 3 `sqlite3` worker process
 * so the server runs out-of-the-box with zero mandatory native build steps.
 */

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const PY_WORKER = `
import sys, json, sqlite3, os

db_path = sys.argv[1]
os.makedirs(os.path.dirname(os.path.abspath(db_path)), exist_ok=True)
conn = sqlite3.connect(db_path, timeout=30.0)
conn.row_factory = sqlite3.Row
conn.execute("PRAGMA foreign_keys = ON;")
conn.execute("PRAGMA journal_mode = WAL;")

def send(obj):
    sys.stdout.write(json.dumps(obj, ensure_ascii=False) + "\\n")
    sys.stdout.flush()

for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    req_id = None
    try:
        req = json.loads(line)
        req_id = req.get("id")
        op = req.get("op")
        sql = req.get("sql", "")
        params = req.get("params", [])

        if op == "exec":
            conn.executescript(sql)
            conn.execute("PRAGMA foreign_keys = ON;")
            conn.commit()
            send({"id": req_id, "ok": True, "result": True})
        elif op == "get":
            cur = conn.execute(sql, params)
            row = cur.fetchone()
            send({"id": req_id, "ok": True, "result": dict(row) if row else None})
        elif op == "all":
            cur = conn.execute(sql, params)
            rows = [dict(r) for r in cur.fetchall()]
            send({"id": req_id, "ok": True, "result": rows})
        elif op == "run":
            cur = conn.execute(sql, params)
            conn.commit()
            send({"id": req_id, "ok": True, "result": {"changes": cur.rowcount, "lastInsertRowid": cur.lastrowid}})
        elif op == "ping":
            send({"id": req_id, "ok": True, "result": "pong"})
        else:
            send({"id": req_id, "ok": False, "error": f"Unknown op: {op}"})
    except Exception as e:
        send({"id": req_id, "ok": False, "error": str(e)})
`;

class Database {
  constructor(dbPath) {
    this.dbPath = path.resolve(dbPath);
    fs.mkdirSync(path.dirname(this.dbPath), { recursive: true });
    this.driver = null;
    this.betterDb = null;
    this.worker = null;
    this.pending = new Map();
    this.nextId = 1;
    this.buffer = '';

    try {
      const BetterSqlite3 = require('better-sqlite3');
      this.betterDb = new BetterSqlite3(this.dbPath);
      this.betterDb.pragma('foreign_keys = ON');
      this.betterDb.pragma('journal_mode = WAL');
      this.driver = 'better-sqlite3';
    } catch (_) {
      this._startPythonWorker();
      this.driver = 'python-sqlite3';
    }
  }

  _startPythonWorker() {
    const pyBin = process.platform === 'win32' ? 'python' : 'python3';
    this.worker = spawn(pyBin, ['-u', '-c', PY_WORKER, this.dbPath], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    this.worker.stdout.on('data', (chunk) => {
      this.buffer += chunk.toString('utf8');
      let idx;
      while ((idx = this.buffer.indexOf('\n')) !== -1) {
        const line = this.buffer.slice(0, idx).trim();
        this.buffer = this.buffer.slice(idx + 1);
        if (!line) continue;
        try {
          const msg = JSON.parse(line);
          const entry = this.pending.get(msg.id);
          if (entry) {
            this.pending.delete(msg.id);
            if (msg.ok) entry.resolve(msg.result);
            else entry.reject(new Error(msg.error || 'SQLite error'));
          }
        } catch (err) {
          console.error('[DB] Failed parsing worker response:', err.message);
        }
      }
    });

    this.worker.stderr.on('data', (chunk) => {
      const msg = chunk.toString('utf8').trim();
      if (msg) console.error('[DB Worker stderr]', msg);
    });

    this.worker.on('exit', (code) => {
      for (const [, entry] of this.pending) {
        entry.reject(new Error(`SQLite worker exited with code ${code}`));
      }
      this.pending.clear();
    });
  }

  _rpc(op, sql, params = []) {
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      this.pending.set(id, { resolve, reject });
      const payload = JSON.stringify({ id, op, sql, params }) + '\n';
      this.worker.stdin.write(payload, 'utf8');
    });
  }

  async exec(sql) {
    if (this.driver === 'better-sqlite3') {
      this.betterDb.exec(sql);
      return true;
    }
    return this._rpc('exec', sql, []);
  }

  async get(sql, params = []) {
    if (this.driver === 'better-sqlite3') {
      return this.betterDb.prepare(sql).get(...params) || null;
    }
    return this._rpc('get', sql, params);
  }

  async all(sql, params = []) {
    if (this.driver === 'better-sqlite3') {
      return this.betterDb.prepare(sql).all(...params);
    }
    return this._rpc('all', sql, params);
  }

  async run(sql, params = []) {
    if (this.driver === 'better-sqlite3') {
      const info = this.betterDb.prepare(sql).run(...params);
      return { changes: info.changes, lastInsertRowid: Number(info.lastInsertRowid) };
    }
    return this._rpc('run', sql, params);
  }

  async close() {
    if (this.driver === 'better-sqlite3' && this.betterDb) {
      this.betterDb.close();
    } else if (this.worker) {
      this.worker.kill();
    }
  }
}

module.exports = Database;
