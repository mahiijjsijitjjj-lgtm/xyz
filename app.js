/* AUREX Hub Public - Real REST API Client & Hash Router */
const state = {
  lang: localStorage.getItem('aurex_lang') || 'th',
  token: localStorage.getItem('aurex_token') || '',
  user: null,
  category: 'all',
  authMode: 'login',
  obfLang: 'lua',
  currentScript: null,
  loaderTimer: null,
};

const qs = (s) => document.querySelector(s);
const qsa = (s) => Array.from(document.querySelectorAll(s));

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function toast(msg) {
  const el = qs('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(window._toastTimer);
  window._toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}

async function api(url, opts = {}) {
  const headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
  if (state.token) headers['Authorization'] = `Bearer ${state.token}`;
  const res = await fetch(url, { ...opts, headers });
  const data = await res.json().catch(() => ({ ok: false, error: 'Invalid response' }));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function applyLang(lang) {
  state.lang = lang;
  localStorage.setItem('aurex_lang', lang);
  const dict = window.AUREX_I18N[lang] || window.AUREX_I18N.th;
  qsa('[data-i18n]').forEach((el) => {
    const key = el.getAttribute('data-i18n');
    if (dict[key]) el.textContent = dict[key];
  });
  const search = qs('#scriptSearchInput');
  if (search) search.placeholder = dict.search_ph;
  qsa('.lang-btn').forEach((b) => b.classList.toggle('active', b.dataset.lang === lang));
}

function showLoader(onDone) {
  const ov = qs('#loaderOverlay');
  ov.classList.add('open');
  const finish = () => {
    clearTimeout(state.loaderTimer);
    ov.classList.remove('open');
    if (onDone) onDone();
  };
  qs('#loaderSkipBtn').onclick = finish;
  state.loaderTimer = setTimeout(finish, 1100);
}

function routeTo(hash) {
  const clean = (hash || '#/').replace(/^#/, '') || '/';
  const viewMap = {
    '/': 'view-home',
    '/scripts': 'view-scripts',
    '/obfuscator': 'view-obfuscator',
    '/updates': 'view-updates',
    '/status': 'view-status',
    '/faq': 'view-faq',
    '/profile': 'view-profile',
  };
  const targetId = viewMap[clean] || 'view-home';
  qsa('.page-section').forEach((sec) => sec.classList.toggle('active', sec.id === targetId));
  qsa('.nav-link').forEach((a) => a.classList.toggle('active', a.dataset.route === clean));

  closeDrawer();
  if (clean === '/') { loadStatus(); loadRecentScripts(); }
  if (clean === '/scripts') { loadCategories(); loadAllScripts(); }
  if (clean === '/updates') loadUpdates();
  if (clean === '/status') loadStatus();
  if (clean === '/faq') loadFaq();
  if (clean === '/profile') renderProfile();
}

function closeDrawer() {
  qs('#drawerPanel').classList.remove('open');
  qs('#drawerBackdrop').classList.remove('open');
}

function renderScriptCards(container, scripts) {
  if (!scripts || !scripts.length) {
    container.innerHTML = `<div class="glass-card" style="grid-column:1/-1;text-align:center;color:var(--text-muted);">ไม่พบสคริปต์ที่เผยแพร่</div>`;
    return;
  }
  container.innerHTML = scripts
    .map(
      (s) => `
    <article class="script-card">
      <div>
        <div class="script-logo-banner">
          <span style="font-weight:800;letter-spacing:0.12em;font-size:12px;">AUREX</span>
          <span class="lang-tag">${escapeHtml(s.language)}</span>
        </div>
        <h3>${escapeHtml(s.title)}</h3>
        <p>${escapeHtml(s.description)}</p>
      </div>
      <div>
        <div class="script-meta">
          <span>โดย ${escapeHtml(s.author_nickname || s.author_username || 'Admin')}</span>
          <span>v${escapeHtml(s.version)} · ${(s.published_at || s.created_at || '').slice(0, 10)}</span>
        </div>
        <div class="script-actions">
          <button class="btn btn-sm" data-open-script="${s.id}">รายละเอียด</button>
          <button class="btn btn-primary btn-sm" data-copy-script="${s.id}">คัดลอก (${s.copies_count || 0})</button>
        </div>
      </div>
    </article>`
    )
    .join('');

  container.querySelectorAll('[data-open-script]').forEach((btn) =>
    btn.addEventListener('click', () => openScriptDetail(btn.dataset.openScript))
  );
  container.querySelectorAll('[data-copy-script]').forEach((btn) =>
    btn.addEventListener('click', () => copyScriptById(btn.dataset.copyScript))
  );
}

async function loadStatus() {
  try {
    const data = await api('/api/status');
    qs('#statScripts').textContent = data.totals.published_scripts;
    qs('#statOnline').textContent = data.online.total;
    qs('#statMembers').textContent = data.totals.active_members;
    qs('#statusApiState').textContent = data.api_signal;
    qs('#statusDbState').textContent = data.database;
    qs('#statusWebCount').textContent = data.online.web;
    qs('#statusMobileCount').textContent = data.online.mobile;
  } catch (err) {
    console.error(err);
  }
}

async function sendHeartbeat() {
  try {
    let key = localStorage.getItem('aurex_hb_key');
    if (!key) {
      key = 'hb_' + Math.random().toString(36).slice(2) + Date.now().toString(36);
      localStorage.setItem('aurex_hb_key', key);
    }
    const isMobile = /android|iphone|ipad|mobile/i.test(navigator.userAgent);
    await api('/api/heartbeat', {
      method: 'POST',
      body: JSON.stringify({ session_key: key, device_type: isMobile ? 'mobile' : 'web', region: 'TH' }),
    });
  } catch (_) {}
}

async function loadRecentScripts() {
  try {
    const data = await api('/api/scripts?recent=1');
    renderScriptCards(qs('#recentScriptsGrid'), data.scripts);
  } catch (err) {
    toast(err.message);
  }
}

async function loadCategories() {
  try {
    const data = await api('/api/categories');
    const pills = qs('#categoryPills');
    const html = [
      `<button class="cat-pill ${state.category === 'all' ? 'active' : ''}" data-cat="all">ทั้งหมด</button>`,
      ...data.categories.map(
        (c) => `<button class="cat-pill ${state.category === c.slug ? 'active' : ''}" data-cat="${escapeHtml(c.slug)}">${escapeHtml(c.name)} (${c.script_count})</button>`
      ),
    ];
    pills.innerHTML = html.join('');
    pills.querySelectorAll('.cat-pill').forEach((btn) =>
      btn.addEventListener('click', () => {
        state.category = btn.dataset.cat;
        loadCategories();
        loadAllScripts();
      })
    );
  } catch (err) {
    console.error(err);
  }
}

async function loadAllScripts() {
  try {
    const q = encodeURIComponent(qs('#scriptSearchInput').value.trim());
    const cat = encodeURIComponent(state.category);
    const data = await api(`/api/scripts?q=${q}&category=${cat}`);
    renderScriptCards(qs('#allScriptsGrid'), data.scripts);
  } catch (err) {
    toast(err.message);
  }
}

async function openScriptDetail(id) {
  try {
    const data = await api(`/api/scripts/${id}`);
    const s = data.script;
    state.currentScript = s;
    qs('#smTitle').textContent = s.title;
    qs('#smMeta').textContent = `ภาษา: ${String(s.language).toUpperCase()} · ผู้เผยแพร่: ${s.author_nickname || s.author_username} · วันที่เผยแพร่: ${(s.published_at || s.created_at || '').slice(0, 10)} · ดู ${s.views_count} ครั้ง · คัดลอก ${s.copies_count} ครั้ง`;
    qs('#smDesc').textContent = s.description;
    qs('#smCode').textContent = s.code;
    qs('#smAiExplain').style.display = 'none';
    qs('#scriptModal').classList.add('open');
  } catch (err) {
    toast(err.message);
  }
}

async function copyScriptById(id) {
  try {
    const data = await api(`/api/scripts/${id}/copy`, { method: 'POST' });
    await navigator.clipboard.writeText(data.code).catch(() => {});
    toast('คัดลอก Script เรียบร้อยแล้ว!');
    loadRecentScripts();
    if (location.hash === '#/scripts') loadAllScripts();
  } catch (err) {
    toast(err.message);
  }
}

async function loadUpdates() {
  try {
    const data = await api('/api/updates');
    const el = qs('#updatesList');
    el.innerHTML = data.updates
      .map(
        (u) => `
      <div class="glass-card">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:8px;">
          <span class="lang-tag">${escapeHtml(u.tag)} · v${escapeHtml(u.version)}</span>
          <span style="font-size:12px;color:var(--text-muted);">${(u.created_at || '').slice(0, 16)}</span>
        </div>
        <h3 style="margin-bottom:6px;">${u.is_pinned ? '📌 ' : ''}${escapeHtml(u.title)}</h3>
        <p style="font-size:13.5px;color:var(--text-silver);line-height:1.65;">${escapeHtml(u.content)}</p>
        <div style="font-size:11.5px;color:var(--text-muted);margin-top:10px;">ประกาศโดย ${escapeHtml(u.author_nickname || u.author_username || 'Admin')} · ปิดคอมเมนต์</div>
      </div>`
      )
      .join('');
  } catch (err) {
    toast(err.message);
  }
}

async function loadFaq() {
  try {
    const data = await api('/api/faq');
    qs('#faqItemsList').innerHTML = data.items
      .map(
        (f) => `
      <div class="glass-card">
        <h3 style="font-size:15.5px;margin-bottom:6px;">Q: ${escapeHtml(f.question)}</h3>
        <p style="font-size:13.5px;color:var(--text-silver);line-height:1.6;">A: ${escapeHtml(f.answer)}</p>
      </div>`
      )
      .join('');
    qs('#faqCommentsList').innerHTML = data.comments.length
      ? data.comments
          .map(
            (c) => `
        <div style="padding:12px 14px;border-radius:14px;background:rgba(255,255,255,0.04);border:1px solid var(--border-silver);">
          <div style="display:flex;justify-content:space-between;font-size:12px;color:var(--text-muted);margin-bottom:4px;">
            <strong style="color:#fff;">${escapeHtml(c.display_name)}</strong>
            <span>${(c.created_at || '').slice(0, 16)}</span>
          </div>
          <div style="font-size:13.5px;color:var(--text-silver);">${escapeHtml(c.content)}</div>
        </div>`
          )
          .join('')
      : `<div style="font-size:13px;color:var(--text-muted);">ยังไม่มีความคิดเห็น</div>`;
  } catch (err) {
    toast(err.message);
  }
}

async function refreshAuthUser() {
  if (!state.token) {
    state.user = null;
    updateNavAvatar();
    return;
  }
  try {
    const data = await api('/api/auth/me');
    state.user = data.user;
  } catch (_) {
    state.token = '';
    state.user = null;
    localStorage.removeItem('aurex_token');
  }
  updateNavAvatar();
}

function updateNavAvatar() {
  const btn = qs('#navProfileBtn');
  if (state.user && state.user.avatar_url) {
    btn.innerHTML = `<img src="${escapeHtml(state.user.avatar_url)}" alt="avatar" />`;
  } else {
    btn.innerHTML = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="8" r="4"></circle><path d="M4 20c0-4 3.6-7 8-7s8 3 8 7"></path></svg>`;
  }
}

async function renderProfile() {
  await refreshAuthUser();
  if (!state.user) {
    qs('#profileGuestBox').style.display = 'block';
    qs('#profileAuthBox').style.display = 'none';
    qs('#myObfHistoryBox').style.display = 'none';
    return;
  }
  qs('#profileGuestBox').style.display = 'none';
  qs('#profileAuthBox').style.display = 'grid';
  qs('#myObfHistoryBox').style.display = 'block';

  const u = state.user;
  qs('#profileDisplayHeading').textContent = u.nickname || u.username;
  qs('#profileRoleBadge').textContent = u.role === 'admin' ? 'ADMIN · Verified' : 'Member';
  qs('#profileBalance').textContent = `฿${Number(u.balance || 0).toLocaleString('th-TH', { minimumFractionDigits: 2 })}`;
  qs('#profRealName').value = u.real_name || '';
  qs('#profNickname').value = u.nickname || '';
  qs('#profBio').value = u.bio || '';

  if (u.avatar_url) {
    qs('#profileAvatarPreview').src = u.avatar_url;
    qs('#profileAvatarPreview').style.display = 'block';
    qs('#profileAvatarPlaceholder').style.display = 'none';
  } else {
    qs('#profileAvatarPreview').style.display = 'none';
    qs('#profileAvatarPlaceholder').style.display = 'inline';
  }

  try {
    const hist = await api('/api/obfuscations/mine');
    qs('#myObfHistoryList').innerHTML = hist.items.length
      ? hist.items
          .map(
            (h) => `
        <div style="padding:12px;border-radius:14px;background:rgba(255,255,255,0.04);border:1px solid var(--border-silver);display:flex;justify-content:space-between;align-items:center;gap:10px;">
          <div>
            <strong>${escapeHtml(h.label || h.language.toUpperCase())}</strong>
            <div style="font-size:12px;color:var(--text-muted);">${h.language.toUpperCase()} · ${h.level} · ${h.source_length}→${h.output_length} bytes · ${(h.created_at || '').slice(0, 16)}</div>
          </div>
          <button class="btn btn-sm" data-copy-obf="${h.id}">คัดลอก</button>
        </div>`
          )
          .join('')
      : `<div style="font-size:13px;color:var(--text-muted);">ยังไม่มีประวัติการ Obfuscate</div>`;

    qs('#myObfHistoryList').querySelectorAll('[data-copy-obf]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const found = hist.items.find((x) => String(x.id) === btn.dataset.copyObf);
        if (found) {
          navigator.clipboard.writeText(found.output_code).catch(() => {});
          toast('คัดลอกโค้ดที่ป้องกันแล้ว!');
        }
      });
    });
  } catch (_) {}
}

function updatePasswordLock() {
  const pwd = qs('#authPassword').value || '';
  const btn = qs('#authSubmitBtn');
  const text = qs('#authSubmitText');
  if (pwd.length >= 6) {
    btn.disabled = false;
    btn.querySelector('span').textContent = '🔓';
    text.textContent = state.authMode === 'login' ? 'เข้าสู่ระบบ' : 'สมัครสมาชิก';
  } else {
    btn.disabled = true;
    btn.querySelector('span').textContent = '🔒';
    text.textContent = `ล็อค (${pwd.length}/6 ตัวอักษร)`;
  }
}

// Event Bindings
document.addEventListener('DOMContentLoaded', async () => {
  applyLang(state.lang);
  await sendHeartbeat();
  await refreshAuthUser();
  routeTo(location.hash);

  window.addEventListener('hashchange', () => routeTo(location.hash));
  setInterval(sendHeartbeat, 60000);

  // Language switcher
  qsa('.lang-btn').forEach((btn) =>
    btn.addEventListener('click', () => applyLang(btn.dataset.lang))
  );

  // Drawer
  qs('#drawerOpenBtn').addEventListener('click', () => {
    qs('#drawerPanel').classList.add('open');
    qs('#drawerBackdrop').classList.add('open');
  });
  qs('#drawerCloseBtn').addEventListener('click', closeDrawer);
  qs('#drawerBackdrop').addEventListener('click', closeDrawer);
  qsa('[data-toggle-group]').forEach((btn) =>
    btn.addEventListener('click', () => {
      const grp = qs('#' + btn.dataset.toggleGroup);
      if (grp) grp.classList.toggle('open');
    })
  );
  qsa('[data-obf-lang]').forEach((a) =>
    a.addEventListener('click', () => {
      state.obfLang = a.dataset.obfLang;
      qsa('[data-obf-tab]').forEach((b) => b.classList.toggle('active', b.dataset.obfTab === state.obfLang));
    })
  );

  // Top-left Profile button
  qs('#navProfileBtn').addEventListener('click', () => {
    if (state.user) location.hash = '#/profile';
    else qs('#authModal').classList.add('open');
  });
  qs('#profileOpenLoginBtn').addEventListener('click', () => qs('#authModal').classList.add('open'));
  qs('#closeAuthModal').addEventListener('click', () => qs('#authModal').classList.remove('open'));

  // Auth mode tabs
  qsa('[data-auth-mode]').forEach((btn) =>
    btn.addEventListener('click', () => {
      state.authMode = btn.dataset.authMode;
      qsa('[data-auth-mode]').forEach((b) => b.classList.toggle('active', b === btn));
      qs('#authEmail').style.display = state.authMode === 'register' ? 'block' : 'none';
      updatePasswordLock();
    })
  );

  qs('#authPassword').addEventListener('input', updatePasswordLock);
  qs('#togglePwdBtn').addEventListener('click', () => {
    const inp = qs('#authPassword');
    inp.type = inp.type === 'password' ? 'text' : 'password';
  });

  qs('#authForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = qs('#authError');
    errEl.style.display = 'none';
    const username = qs('#authUsername').value.trim();
    const password = qs('#authPassword').value;
    const email = qs('#authEmail').value.trim();
    try {
      const endpoint = state.authMode === 'login' ? '/api/auth/login' : '/api/auth/register';
      const data = await api(endpoint, {
        method: 'POST',
        body: JSON.stringify({ username, password, email: email || undefined }),
      });
      state.token = data.token;
      state.user = data.user;
      localStorage.setItem('aurex_token', data.token);
      qs('#authModal').classList.remove('open');
      updateNavAvatar();
      showLoader(() => {
        location.hash = '#/profile';
        toast('เข้าสู่ระบบสำเร็จ');
      });
    } catch (err) {
      errEl.textContent = err.message;
      errEl.style.display = 'block';
    }
  });

  // Logout & Profile update
  qs('#logoutBtn').addEventListener('click', async () => {
    await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
    state.token = '';
    state.user = null;
    localStorage.removeItem('aurex_token');
    updateNavAvatar();
    renderProfile();
    toast('ออกจากระบบแล้ว');
  });

  qs('#profileForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const data = await api('/api/auth/profile', {
        method: 'PUT',
        body: JSON.stringify({
          real_name: qs('#profRealName').value.trim(),
          nickname: qs('#profNickname').value.trim(),
          bio: qs('#profBio').value.trim(),
        }),
      });
      state.user = data.user;
      renderProfile();
      toast('บันทึกโปรไฟล์เรียบร้อย');
    } catch (err) {
      toast(err.message);
    }
  });

  qs('#avatarFileInput').addEventListener('change', (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const data = await api('/api/auth/profile', {
          method: 'PUT',
          body: JSON.stringify({ avatar_data_url: reader.result }),
        });
        state.user = data.user;
        updateNavAvatar();
        renderProfile();
        toast('อัพโหลดรูปโปรไฟล์สำเร็จ!');
      } catch (err) {
        toast(err.message);
      }
    };
    reader.readAsDataURL(file);
  });

  // Scripts search & refresh
  qs('#scriptSearchInput').addEventListener('input', () => {
    clearTimeout(window._searchDeb);
    window._searchDeb = setTimeout(loadAllScripts, 250);
  });
  qs('#refreshScriptsBtn').addEventListener('click', loadAllScripts);
  qs('#scriptSearchAiBtn').addEventListener('click', () => {
    qs('#aiQueryInput').value = qs('#scriptSearchInput').value.trim();
    qs('#aiModal').classList.add('open');
  });

  // Script modal actions
  qs('#closeScriptModal').addEventListener('click', () => qs('#scriptModal').classList.remove('open'));
  qs('#smCopyBtn').addEventListener('click', () => state.currentScript && copyScriptById(state.currentScript.id));
  qs('#smExplainBtn').addEventListener('click', async () => {
    if (!state.currentScript) return;
    try {
      const data = await api('/api/ai/search-explain', {
        method: 'POST',
        body: JSON.stringify({ script_id: state.currentScript.id }),
      });
      const ex = data.explanation;
      const box = qs('#smAiExplain');
      box.innerHTML = `<strong>AUREX AI Explanation:</strong><br>${escapeHtml(ex.summary)}<ul style="margin:8px 0 6px 18px;">${ex.highlights.map((h) => `<li>${escapeHtml(h)}</li>`).join('')}</ul><div style="color:var(--accent-yellow);">${escapeHtml(ex.usageTip)}</div>`;
      box.style.display = 'block';
    } catch (err) {
      toast(err.message);
    }
  });

  // Obfuscator
  qsa('[data-obf-tab]').forEach((btn) =>
    btn.addEventListener('click', () => {
      state.obfLang = btn.dataset.obfTab;
      qsa('[data-obf-tab]').forEach((b) => b.classList.toggle('active', b === btn));
    })
  );
  qs('#runObfBtn').addEventListener('click', async () => {
    try {
      const code = qs('#obfInput').value;
      const level = qs('#obfLevel').value;
      const data = await api('/api/obfuscate', {
        method: 'POST',
        body: JSON.stringify({ language: state.obfLang, level, code }),
      });
      qs('#obfOutput').value = data.output;
      qs('#obfMeta').textContent = `ป้องกันสำเร็จ · ${data.language.toUpperCase()} (${data.level}) · ${data.source_length} → ${data.output_length} bytes (บันทึกในฐานข้อมูล SQLite แล้ว)`;
      toast('ป้องกันโค้ดสำเร็จ!');
    } catch (err) {
      toast(err.message);
    }
  });
  qs('#copyObfBtn').addEventListener('click', () => {
    const out = qs('#obfOutput').value;
    if (!out) return;
    navigator.clipboard.writeText(out).catch(() => {});
    toast('คัดลอกผลลัพธ์แล้ว');
  });

  // FAQ comment submit
  qs('#faqCommentForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/faq/comments', {
        method: 'POST',
        body: JSON.stringify({
          display_name: qs('#faqNameInput').value.trim(),
          content: qs('#faqContentInput').value.trim(),
        }),
      });
      qs('#faqContentInput').value = '';
      loadFaq();
      toast('ส่งความคิดเห็นเรียบร้อย');
    } catch (err) {
      toast(err.message);
    }
  });

  // AI Assistant Modal
  qs('#openAiBtn').addEventListener('click', () => qs('#aiModal').classList.add('open'));
  qs('#closeAiModal').addEventListener('click', () => qs('#aiModal').classList.remove('open'));
  qs('#aiSearchForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const data = await api('/api/ai/search-explain', {
        method: 'POST',
        body: JSON.stringify({ query: qs('#aiQueryInput').value.trim() }),
      });
      const box = qs('#aiResultBox');
      box.innerHTML = `<div style="margin-bottom:10px;">${escapeHtml(data.message)}</div>` +
        data.matches
          .map(
            (m) => `<div style="padding:10px;border-radius:12px;background:rgba(255,255,255,0.05);border:1px solid var(--border-silver);margin-bottom:8px;display:flex;justify-content:space-between;align-items:center;">
              <div><strong>${escapeHtml(m.title)}</strong><div style="font-size:11.5px;color:var(--text-muted);">${escapeHtml(m.language)} · v${escapeHtml(m.version)}</div></div>
              <button class="btn btn-sm" data-ai-open="${m.id}">เปิดดู</button>
            </div>`
          )
          .join('');
      box.querySelectorAll('[data-ai-open]').forEach((b) =>
        b.addEventListener('click', () => {
          qs('#aiModal').classList.remove('open');
          openScriptDetail(b.dataset.aiOpen);
        })
      );
    } catch (err) {
      toast(err.message);
    }
  });

  // @aurexhub2026 live API signal
  qs('#brandFooterBtn').addEventListener('click', async () => {
    qs('#brandModal').classList.add('open');
    try {
      const data = await api('/api/brand');
      qs('#brandJsonBox').textContent = JSON.stringify(data, null, 2);
    } catch (err) {
      qs('#brandJsonBox').textContent = err.message;
    }
  });
  qs('#closeBrandModal').addEventListener('click', () => qs('#brandModal').classList.remove('open'));
});
