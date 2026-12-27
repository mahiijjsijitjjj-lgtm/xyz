# AUREX Hub — คู่มือติดตั้งและใช้งานจริง (Full-Stack Dual Website)

ระบบ **AUREX Hub** ประกอบด้วย 2 เว็บไซต์ที่เชื่อมต่อกับ **Node.js REST API** และฐานข้อมูล **SQLite** กลางชุดเดียวกัน:

1. **Website 1: AUREX Admin Dashboard** (`http://localhost:3000/admin/`)
2. **Website 2: AUREX Hub Public** (`http://localhost:3000/`)
3. **Database Schema**: `database.sql` (SQLite พร้อม Foreign Keys, Indexes และข้อมูลตั้งต้น)

---

## โครงสร้างไฟล์

```text
aurex-hub/
├── .env.example          # ตัวอย่างไฟล์ตั้งค่าความลับ (คัดลอกเป็น .env ก่อนรัน)
├── package.json          # รายละเอียดโปรเจกต์ Node.js
├── database.sql          # โครงสร้างตารางฐานข้อมูล SQLite ทั้งหมด 14 ตาราง
├── README.md             # คู่มือนี้
├── backend/
│   ├── server.js         # REST API Server และ Static Server ของทั้ง 2 เว็บไซต์
│   ├── db.js             # ตัวเชื่อมต่อ SQLite จริง (รองรับ better-sqlite3 และ Python sqlite3 อัตโนมัติ)
│   ├── auth.js           # ระบบเข้ารหัสรหัสผ่าน Scrypt + Session Token + SHA-256 API Key
│   ├── obfuscator.js     # ระบบป้องกันโค้ด Lua & HTML
│   ├── ai.js             # ระบบ AI ช่วยสร้าง/ตรวจสอบโค้ด และค้นหา/อธิบายสคริปต์
│   ├── init-db.js        # สคริปต์สร้างและเตรียมฐานข้อมูลเริ่มต้น
│   └── data/             # โฟลเดอร์เก็บไฟล์ aurex.db และรูปโปรไฟล์ที่อัปโหลด
├── public-site/          # เว็บไซต์ที่ 2: AUREX Hub Public (Hash Routing, TH/EN, Glassmorphism)
│   ├── index.html
│   ├── styles.css
│   ├── i18n.js
│   └── app.js
└── admin-site/           # เว็บไซต์ที่ 1: AUREX Admin Dashboard
    ├── index.html
    ├── styles.css
    └── app.js
```

---

## วิธีติดตั้งและเปิดใช้งานทีละขั้นตอน

### ขั้นที่ 1: เตรียมเครื่องมือ
ติดตั้ง **Node.js เวอร์ชัน 18 ขึ้นไป** (และแนะนำให้มี `python3` หรือติดตั้งแพ็กเกจ `better-sqlite3` ผ่าน npm)

### ขั้นที่ 2: ตั้งค่าไฟล์ความลับ `.env`
คัดลอกไฟล์ `.env.example` เป็น `.env` แล้วแก้ไขค่าสำคัญ:

```bash
cp .env.example .env
```

> **ข้อควรระวังด้านความปลอดภัย:** เปลี่ยนค่า `SESSION_SECRET` และ `ADMIN_PASSWORD` ในไฟล์ `.env` ให้เป็นรหัสสุ่มที่คาดเดายาก และห้ามนำไฟล์ `.env` ขึ้น Git หรือเผยแพร่ใน HTML/JS ฝั่งผู้ใช้

### ขั้นที่ 3: (ทางเลือก) ติดตั้ง Native Driver
ระบบสามารถรันได้ทันทีโดยไม่ต้องติดตั้งแพ็กเกจเสริม (จะใช้ `python3 sqlite3` อัตโนมัติ) หรือหากต้องการความเร็วสูงสุดบน Production ให้รัน:

```bash
npm install
```

### ขั้นที่ 4: สร้างฐานข้อมูล SQLite จาก `database.sql`
```bash
npm run init-db
```

สคริปต์จะสร้างไฟล์ `backend/data/aurex.db` พร้อมบัญชีผู้ดูแลระบบเริ่มต้นตามค่าใน `.env` (ค่าเริ่มต้นหากไม่ได้แก้: `admin` / `AurexAdmin!2026` — กรุณาเปลี่ยนทันทีเมื่อใช้งานจริง)

### ขั้นที่ 5: เปิดใช้งานเซิร์ฟเวอร์
```bash
npm start
```

จากนั้นเปิดเบราว์เซอร์ไปที่:
- **เว็บไซต์ที่ 2 (Public Hub):** `http://localhost:3000/`
- **เว็บไซต์ที่ 1 (Admin Dashboard):** `http://localhost:3000/admin/`
- **ตรวจสอบสถานะ API:** `http://localhost:3000/api/health`

---

## การทดสอบการเชื่อมต่อทั้ง 2 เว็บไซต์

1. เข้า `http://localhost:3000/admin/` และเข้าสู่ระบบด้วยบัญชี Admin
2. ไปที่เมนู **จัดการ Script** → เพิ่ม Script ใหม่และติ๊ก **เผยแพร่ไปยังเว็บไซต์ที่ 2**
3. เปิด `http://localhost:3000/#/scripts` → สคริปต์ที่เพิ่งเผยแพร่จะแสดงบนเว็บไซต์ที่ 2 อัตโนมัติจากฐานข้อมูล SQLite กลาง

---

## ฟีเจอร์ความปลอดภัยหลัก
- เข้ารหัสรหัสผ่านด้วย **Scrypt + Random 16-byte Salt** และเปรียบเทียบด้วย `crypto.timingSafeEqual`
- ตรวจสอบสิทธิ์ `role === 'admin'` ที่ฝั่ง **Backend ทุกครั้ง** สำหรับ `/api/admin/*`
- **API Key** ถูกเก็บเฉพาะค่า **SHA-256 Hash** และแสดง Plain Key เพียงครั้งเดียวตอนสร้าง
- แยกค่าความลับไว้ใน `.env` ไม่เปิดเผยใน HTML หรือ JavaScript ฝั่งผู้ใช้
- ป้องกัน Path Traversal สำหรับไฟล์อัปโหลดและ Static Assets
