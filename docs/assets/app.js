(() => {
  const LEGACY_STORAGE_KEY = "toeic_2027_state_v1";
  const STORAGE_PREFIX = "toeic_2027_state_v2:";
  const THEME_KEY = "toeic_2027_theme";
  const SUPABASE_CDN = "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/dist/umd/supabase.min.js";
  const SPEEDS = [0.8, 0.9, 1.0, 1.1, 1.2];
  const CFG = window.TOEIC_CONFIG || {};

  let DATA = null;
  let theme = loadTheme();

  // Auth & Cloud Sync state
  const auth = {
    configured: Boolean(CFG.supabaseUrl && CFG.supabaseAnonKey),
    client: null,
    user: null, // Supabase User object when logged in
    syncStatus: "local", // "local" | "syncing" | "synced" | "offline"
    buddies: [],
    buddiesLoading: false,
    syncTimer: null,
  };

  let state = loadLocalState("guest");

  let ui = {
    tab: "dashboard",
    weekIdx: 0,
    vocabBatchIdx: 0,
    hideMeaning: false,
    onlyUnmastered: false,
    listeningClipIdx: 0,
    blindMode: true,
    revealedListening: {},
    practiceSub: "part5",
    notesSub: "my-mistakes",
    mistakeTag: "all",
    trapQuery: "",
  };

  /* ---------------- Local State Management (Per-User Isolated) ---------------- */
  function loadTheme() {
    try {
      const saved = localStorage.getItem(THEME_KEY);
      if (saved === "dark" || saved === "light") return saved;
      const legacy = JSON.parse(localStorage.getItem(LEGACY_STORAGE_KEY) || "{}");
      if (legacy.theme) return legacy.theme;
    } catch {}
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }

  function defaultState(defaultName = "游客") {
    return {
      updatedAt: 0,
      profile: {
        displayName: defaultName,
        targetScore: "730–800",
      },
      masteredWords: {},
      hardWords: {},
      checkedTasks: {},
      quizAnswers: {},
      mistakeReviews: {},
      personalMistakes: {}, // { [key]: { id, weekId, part, num, stem, picked, answer, explain, addedAt, reviews } }
    };
  }

  function normalizeState(raw, fallbackName = "游客") {
    const base = defaultState(fallbackName);
    if (!raw || typeof raw !== "object") return base;
    return {
      updatedAt: Number(raw.updatedAt) || 0,
      profile: {
        displayName: (raw.profile && raw.profile.displayName) || fallbackName,
        targetScore: (raw.profile && raw.profile.targetScore) || "730–800",
      },
      masteredWords: raw.masteredWords || {},
      hardWords: raw.hardWords || {},
      checkedTasks: raw.checkedTasks || {},
      quizAnswers: raw.quizAnswers || {},
      mistakeReviews: raw.mistakeReviews || {},
      personalMistakes: raw.personalMistakes || {},
    };
  }

  function storageKeyFor(scope) {
    return STORAGE_PREFIX + scope;
  }

  function currentScope() {
    return auth.user ? auth.user.id : "guest";
  }

  function loadLocalState(scope, fallbackName = "游客") {
    try {
      const raw = localStorage.getItem(storageKeyFor(scope));
      if (raw) return normalizeState(JSON.parse(raw), fallbackName);
      // Migrate v1 guest data automatically once
      if (scope === "guest") {
        const legacyRaw = localStorage.getItem(LEGACY_STORAGE_KEY);
        if (legacyRaw) {
          const migrated = normalizeState(JSON.parse(legacyRaw), "游客");
          migrated.updatedAt = Date.now();
          localStorage.setItem(storageKeyFor("guest"), JSON.stringify(migrated));
          return migrated;
        }
      }
    } catch {}
    return defaultState(fallbackName);
  }

  function saveState({ skipCloud = false } = {}) {
    state.updatedAt = Date.now();
    try {
      localStorage.setItem(storageKeyFor(currentScope()), JSON.stringify(state));
    } catch {}
    if (!skipCloud && auth.user && auth.client) {
      scheduleCloudSync();
    }
  }

  /* ---------------- Supabase Cloud Sync ---------------- */
  function loadScriptOnce(src) {
    return new Promise((resolve, reject) => {
      if (window.supabase && typeof window.supabase.createClient === "function") {
        resolve();
        return;
      }
      const existing = document.querySelector(`script[src="${src}"]`);
      if (existing) {
        existing.addEventListener("load", resolve, { once: true });
        existing.addEventListener("error", reject, { once: true });
        return;
      }
      const s = document.createElement("script");
      s.src = src;
      s.async = true;
      s.onload = resolve;
      s.onerror = reject;
      document.head.appendChild(s);
    });
  }

  function defaultDisplayNameFromUser(user) {
    if (!user || !user.email) return "学习者";
    const metaName = user.user_metadata && user.user_metadata.display_name;
    if (metaName) return metaName;
    return user.email.split("@")[0];
  }

  function updateAuthButton() {
    const btn = document.getElementById("authBtn");
    if (!btn) return;
    if (auth.user) {
      const name = state.profile.displayName || defaultDisplayNameFromUser(auth.user);
      const icon = auth.syncStatus === "syncing" ? "⏳" : auth.syncStatus === "offline" ? "📴" : "☁️";
      btn.textContent = `${icon} ${name}`;
      btn.classList.add("authed");
      btn.title = `已登录：${name}（状态：${auth.syncStatus}）`;
    } else {
      btn.textContent = auth.configured ? "👤 登录" : "👤 游客";
      btn.classList.remove("authed");
      btn.title = auth.configured ? "登录同步进度 & 查看学习搭子" : "本地游客模式（配置 Supabase 后可登录同步）";
    }
  }

  async function initSupabase() {
    updateAuthButton();
    if (!auth.configured) return;
    try {
      await loadScriptOnce(SUPABASE_CDN);
      auth.client = window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseAnonKey, {
        auth: {
          persistSession: true,
          autoRefreshToken: true,
        },
      });
      const { data } = await auth.client.auth.getSession();
      if (data && data.session && data.session.user) {
        await onSignedIn(data.session.user);
      }
      auth.client.auth.onAuthStateChange(async (event, session) => {
        if (event === "SIGNED_IN" && session && session.user) {
          if (!auth.user || auth.user.id !== session.user.id) {
            await onSignedIn(session.user);
          }
        } else if (event === "SIGNED_OUT") {
          onSignedOut();
        }
      });
    } catch {
      auth.syncStatus = "offline";
      updateAuthButton();
    }
  }

  async function onSignedIn(user) {
    auth.user = user;
    const fallbackName = defaultDisplayNameFromUser(user);
    const localUserState = loadLocalState(user.id, fallbackName);
    state = localUserState;
    auth.syncStatus = "syncing";
    updateAuthButton();

    try {
      const { data: row, error } = await auth.client
        .from("user_study_state")
        .select("state_json, updated_at")
        .eq("user_id", user.id)
        .maybeSingle();

      if (error) throw error;

      if (row && row.state_json && Object.keys(row.state_json).length > 0) {
        const remoteState = normalizeState(row.state_json, fallbackName);
        if (remoteState.updatedAt >= localUserState.updatedAt) {
          state = remoteState;
          localStorage.setItem(storageKeyFor(user.id), JSON.stringify(state));
        } else {
          await pushStateToCloud();
        }
      } else {
        // First login for this user: initialize cloud row
        await pushStateToCloud();
      }

      auth.syncStatus = "synced";
      await fetchBuddies();
    } catch {
      auth.syncStatus = "offline";
    }

    updateAuthButton();
    if (DATA) render();
  }

  function onSignedOut() {
    clearTimeout(auth.syncTimer);
    auth.user = null;
    auth.buddies = [];
    auth.syncStatus = "local";
    state = loadLocalState("guest", "游客");
    updateAuthButton();
    if (DATA) render();
  }

  function scheduleCloudSync() {
    auth.syncStatus = "syncing";
    updateAuthButton();
    clearTimeout(auth.syncTimer);
    auth.syncTimer = setTimeout(() => {
      pushStateToCloud();
    }, 1000);
  }

  function computeSummaryPayload() {
    const week = currentWeek();
    const allWords = week ? week.vocabBatches.flatMap((b) => b.words) : [];
    const masteredCount = allWords.filter((w) => state.masteredWords[`${week.id}:${w.id}`]).length;
    const tasksTotal = week ? week.days.reduce((a, d) => a + d.tasks.length, 0) : 0;
    const tasksDone = week
      ? week.days.reduce(
          (a, d, di) =>
            a +
            d.tasks.filter((t, ti) => state.checkedTasks[`${week.id}:d${di}:t${ti}`] ?? t.done).length,
          0
        )
      : 0;

    let quizCorrect = 0;
    let quizAnswered = 0;
    if (week) {
      const p5 = calcQuizScore(`${week.id}:part5`, week.part5);
      const p7 = calcQuizScore(`${week.id}:part7`, week.part7.flatMap((p) => p.questions));
      quizCorrect += p5.correct + p7.correct;
      quizAnswered += p5.answered + p7.answered;
      const p2 = week.listening.find((c) => c.type === "part2");
      if (p2) {
        for (const item of p2.items) {
          const v = state.quizAnswers[`${week.id}:${p2.id}:${item.id}`];
          if (v) {
            quizAnswered++;
            if (v === item.answer) quizCorrect++;
          }
        }
      }
    }

    return {
      user_id: auth.user.id,
      display_name: state.profile.displayName || defaultDisplayNameFromUser(auth.user),
      target_score: state.profile.targetScore || "730–800",
      current_week: week ? week.id : "week-01",
      mastered_count: masteredCount,
      total_words: allWords.length,
      tasks_done: tasksDone,
      tasks_total: tasksTotal,
      quiz_correct: quizCorrect,
      quiz_answered: quizAnswered,
      updated_at: new Date().toISOString(),
    };
  }

  async function pushStateToCloud() {
    if (!auth.user || !auth.client) return false;
    auth.syncStatus = "syncing";
    updateAuthButton();
    try {
      const nowIso = new Date().toISOString();
      const { error: e1 } = await auth.client.from("user_study_state").upsert(
        {
          user_id: auth.user.id,
          state_json: state,
          updated_at: nowIso,
        },
        { onConflict: "user_id" }
      );
      if (e1) throw e1;

      if (DATA) {
        const { error: e2 } = await auth.client
          .from("study_buddy_summary")
          .upsert(computeSummaryPayload(), { onConflict: "user_id" });
        if (e2) throw e2;
      }

      auth.syncStatus = "synced";
      updateAuthButton();
      return true;
    } catch {
      auth.syncStatus = "offline";
      updateAuthButton();
      return false;
    }
  }

  async function fetchBuddies() {
    if (!auth.user || !auth.client) return;
    auth.buddiesLoading = true;
    try {
      const { data, error } = await auth.client
        .from("study_buddy_summary")
        .select("*")
        .order("mastered_count", { ascending: false })
        .order("updated_at", { ascending: false });
      if (!error && Array.isArray(data)) {
        auth.buddies = data;
      }
    } catch {}
    auth.buddiesLoading = false;
  }

  /* ---------------- Utilities ---------------- */
  function esc(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function formatInlineMd(str) {
    return esc(str)
      .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
      .replace(/`([^`]+)`/g, "<code>$1</code>");
  }

  function fmtTime(sec) {
    if (!Number.isFinite(sec) || sec < 0) return "0:00";
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${m}:${String(s).padStart(2, "0")}`;
  }

  function fmtRelativeTime(iso) {
    if (!iso) return "刚刚";
    const diffSec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
    if (diffSec < 60) return "刚刚活跃";
    if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
    if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
    return `${Math.floor(diffSec / 86400)} 天前`;
  }

  function showToast(msg) {
    const el = document.getElementById("toast");
    el.textContent = msg;
    el.classList.remove("hidden");
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => el.classList.add("hidden"), 2300);
  }

  function currentWeek() {
    return DATA && (DATA.weeks[ui.weekIdx] || DATA.weeks[0]);
  }

  function applyTheme() {
    document.documentElement.setAttribute("data-theme", theme);
  }

  function guestHasProgress() {
    const g = loadLocalState("guest", "游客");
    return (
      Object.keys(g.masteredWords).length > 0 ||
      Object.keys(g.quizAnswers).length > 0 ||
      Object.keys(g.personalMistakes).length > 0
    );
  }

  function mergeGuestIntoCurrentUser() {
    const g = loadLocalState("guest", "游客");
    state.masteredWords = { ...g.masteredWords, ...state.masteredWords };
    state.hardWords = { ...g.hardWords, ...state.hardWords };
    state.checkedTasks = { ...g.checkedTasks, ...state.checkedTasks };
    state.quizAnswers = { ...g.quizAnswers, ...state.quizAnswers };
    state.mistakeReviews = { ...g.mistakeReviews, ...state.mistakeReviews };
    state.personalMistakes = { ...g.personalMistakes, ...state.personalMistakes };
    saveState();
    showToast("✅ 已将本机游客记录合并到当前账号并开始云同步");
    render();
  }

  /* ---------------- Audio Sprite Controller ---------------- */
  const audioEl = document.getElementById("globalAudio");
  const audioBar = document.getElementById("audioBar");
  const audioTitleEl = document.getElementById("audioTitle");
  const audioModeTag = document.getElementById("audioModeTag");
  const audioTimeEl = document.getElementById("audioTime");
  const audioSeek = document.getElementById("audioSeek");
  const audioPlayBtn = document.getElementById("audioPlayBtn");
  const audioSpeedBtn = document.getElementById("audioSpeedBtn");
  const audioLoopBtn = document.getElementById("audioLoopBtn");

  const player = {
    src: null,
    clipId: null,
    cues: [],
    activeCue: null,
    loop: false,
    speedIdx: 2,
    currentHighlightedId: null,
  };

  function openAudioBar() {
    audioBar.classList.remove("hidden");
    document.body.classList.add("has-audio-bar");
  }

  function updatePlayButton() {
    audioPlayBtn.textContent = audioEl.paused ? "▶ 播放" : "⏸ 暂停";
  }

  function updateLoopButton() {
    audioLoopBtn.textContent = player.loop ? (player.activeCue ? "🔂 单曲" : "🔁 循环") : "🔁 关";
    audioLoopBtn.classList.toggle("active", player.loop);
  }

  function highlightPlayingCard(cueId) {
    if (player.currentHighlightedId === cueId) return;
    document.querySelectorAll(".playing-now").forEach((el) => el.classList.remove("playing-now"));
    player.currentHighlightedId = cueId;
    if (!cueId) return;
    const target = document.querySelector(`[data-cue-id="${CSS.escape(cueId)}"]`);
    if (target) target.classList.add("playing-now");
  }

  function playAudio({ src, clipId, title, cues, singleCue = null, forceLoop = null }) {
    if (!src) {
      showToast("当前内容暂无音频文件");
      return;
    }
    openAudioBar();
    player.clipId = clipId;
    player.cues = cues || [];
    player.activeCue = singleCue;
    if (forceLoop !== null) player.loop = forceLoop;
    audioTitleEl.textContent = title;
    audioModeTag.textContent = singleCue ? "单段精听" : "整段连播";
    updateLoopButton();

    const seekTarget = singleCue ? singleCue.start : 0;
    const startPlayback = () => {
      audioEl.playbackRate = SPEEDS[player.speedIdx];
      audioEl.currentTime = seekTarget;
      audioEl.play().catch(() => showToast("请再次点击播放按钮启动音频"));
      updatePlayButton();
      if (singleCue) highlightPlayingCard(singleCue.id);
    };

    if (player.src !== src) {
      player.src = src;
      audioEl.src = src;
      audioEl.load();
      audioEl.addEventListener("loadedmetadata", startPlayback, { once: true });
    } else {
      startPlayback();
    }
  }

  audioEl.addEventListener("timeupdate", () => {
    const t = audioEl.currentTime;
    const d = audioEl.duration || 0;
    audioTimeEl.textContent = `${fmtTime(t)} / ${fmtTime(d)}`;
    if (d > 0) audioSeek.value = String((t / d) * 100);

    if (player.activeCue) {
      if (t >= player.activeCue.end) {
        if (player.loop) {
          audioEl.currentTime = player.activeCue.start;
        } else {
          audioEl.pause();
          updatePlayButton();
        }
      }
      highlightPlayingCard(player.activeCue.id);
    } else if (player.cues.length > 0 && !audioEl.paused) {
      const hit = player.cues.find((c) => t >= c.start && t <= c.end + 0.35);
      highlightPlayingCard(hit ? hit.id : null);
    }
  });

  audioEl.addEventListener("ended", () => {
    if (player.loop && !player.activeCue) {
      audioEl.currentTime = 0;
      audioEl.play();
    } else {
      updatePlayButton();
      highlightPlayingCard(null);
    }
  });

  audioEl.addEventListener("play", updatePlayButton);
  audioEl.addEventListener("pause", updatePlayButton);

  audioPlayBtn.addEventListener("click", () => {
    if (!player.src) return;
    if (audioEl.paused) {
      if (player.activeCue && audioEl.currentTime >= player.activeCue.end - 0.05) {
        audioEl.currentTime = player.activeCue.start;
      }
      audioEl.play();
    } else {
      audioEl.pause();
    }
  });

  document.getElementById("audioBackBtn").addEventListener("click", () => {
    audioEl.currentTime = Math.max(0, audioEl.currentTime - 5);
  });

  document.getElementById("audioFwdBtn").addEventListener("click", () => {
    audioEl.currentTime = Math.min(audioEl.duration || 0, audioEl.currentTime + 5);
  });

  audioSpeedBtn.addEventListener("click", () => {
    player.speedIdx = (player.speedIdx + 1) % SPEEDS.length;
    const rate = SPEEDS[player.speedIdx];
    audioEl.playbackRate = rate;
    audioSpeedBtn.textContent = `${rate.toFixed(1)}x`;
  });

  audioLoopBtn.addEventListener("click", () => {
    player.loop = !player.loop;
    updateLoopButton();
  });

  audioSeek.addEventListener("input", () => {
    if (!audioEl.duration) return;
    player.activeCue = null;
    audioModeTag.textContent = "整段连播";
    audioEl.currentTime = (Number(audioSeek.value) / 100) * audioEl.duration;
  });

  document.getElementById("audioCloseBtn").addEventListener("click", () => {
    audioEl.pause();
    audioBar.classList.add("hidden");
    document.body.classList.remove("has-audio-bar");
    highlightPlayingCard(null);
  });

  /* ---------------- Auth Modal ---------------- */
  const authModal = document.getElementById("authModal");
  const authModalBody = document.getElementById("authModalBody");

  function openAuthModal() {
    renderAuthModal();
    authModal.classList.remove("hidden");
  }

  function closeAuthModal() {
    authModal.classList.add("hidden");
  }

  function renderAuthModal(errorMsg = "") {
    if (!auth.configured) {
      authModalBody.innerHTML = `
        <p style="margin-top:0;font-size:14px">当前为<strong>本地游客模式</strong>（进度保存在本机浏览器），尚未配置 Supabase 云同步密钥。</p>
        <div class="explain-box" style="margin-bottom:12px">
          <strong>3 分钟开启多人账号 + 学习搭子榜：</strong><br/>
          1. 按仓库内 <code>supabase/setup-guide.md</code> 创建免费 Supabase 项目并运行 <code>supabase/schema.sql</code>。<br/>
          2. 在 <code>docs/assets/config.js</code> 填入 <code>supabaseUrl</code> 和公开的 <code>supabaseAnonKey</code> 并 <code>git push</code>。<br/>
          3. 之后你和朋友即可用邀请账号登录，跨设备自动同步并互看打卡榜！
        </div>
        <div class="modal-foot">
          <button class="btn btn-primary" id="authDoneCloseBtn">知道了</button>
        </div>
      `;
      document.getElementById("authDoneCloseBtn").addEventListener("click", closeAuthModal);
      return;
    }

    if (auth.user) {
      const syncLabel =
        auth.syncStatus === "synced"
          ? "☁️ 已与云端同步"
          : auth.syncStatus === "syncing"
          ? "⏳ 正在同步..."
          : "📴 当前离线（已存本机缓存）";
      const showImportGuest = guestHasProgress();
      authModalBody.innerHTML = `
        <div class="sync-banner" style="margin-bottom:14px">
          <span><strong>${esc(auth.user.email)}</strong> · ${syncLabel}</span>
          <button class="btn btn-soft btn-sm" id="manualSyncBtn">🔄 立即同步</button>
        </div>
        <form id="profileForm">
          <div class="form-group">
            <label class="form-label" for="profName">显示昵称（学习搭子榜可见）</label>
            <input id="profName" class="form-input" type="text" maxlength="20" value="${esc(state.profile.displayName)}" required />
          </div>
          <div class="form-group">
            <label class="form-label" for="profTarget">个人 2027 目标分数</label>
            <input id="profTarget" class="form-input" type="text" maxlength="20" placeholder="例如 600+ / 730–800 / 860+" value="${esc(state.profile.targetScore)}" required />
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;justify-content:space-between;margin-top:14px">
            <div style="display:flex;gap:8px;flex-wrap:wrap">
              <button type="submit" class="btn btn-primary">保存资料</button>
              ${showImportGuest ? `<button type="button" class="btn btn-amber" id="importGuestBtn">导入游客记录</button>` : ""}
            </div>
            <button type="button" class="btn btn-ghost" id="signOutBtn" style="color:var(--red)">退出登录</button>
          </div>
        </form>
      `;

      document.getElementById("manualSyncBtn").addEventListener("click", async () => {
        const ok = await pushStateToCloud();
        if (ok) {
          await fetchBuddies();
          render();
          renderAuthModal();
          showToast("✅ 云同步完成！");
        } else {
          showToast("⚠️ 同步失败，请检查网络或 Supabase 配置");
        }
      });

      document.getElementById("profileForm").addEventListener("submit", async (e) => {
        e.preventDefault();
        state.profile.displayName = document.getElementById("profName").value.trim() || "学习者";
        state.profile.targetScore = document.getElementById("profTarget").value.trim() || "730–800";
        saveState({ skipCloud: true });
        await pushStateToCloud();
        await fetchBuddies();
        updateAuthButton();
        render();
        closeAuthModal();
        showToast("✅ 个人资料已更新");
      });

      const importBtn = document.getElementById("importGuestBtn");
      if (importBtn) {
        importBtn.addEventListener("click", () => {
          mergeGuestIntoCurrentUser();
          closeAuthModal();
        });
      }

      document.getElementById("signOutBtn").addEventListener("click", async () => {
        if (auth.client) await auth.client.auth.signOut();
        onSignedOut();
        closeAuthModal();
        showToast("已退出登录，切换回本地游客模式");
      });
      return;
    }

    const domain = CFG.usernameDomain || "toeic.local";
    authModalBody.innerHTML = `
      ${errorMsg ? `<div class="form-error">${esc(errorMsg)}</div>` : ""}
      <form id="loginForm">
        <div class="form-group">
          <label class="form-label" for="loginId">用户名或邮箱（邀请制账号）</label>
          <input id="loginId" class="form-input" type="text" autocomplete="username" placeholder="例如 ddll 或 friend（也可输完整邮箱）" required />
          <div class="form-hint">不带 @ 的短用户名会自动补全为 <code>@${esc(domain)}</code></div>
        </div>
        <div class="form-group">
          <label class="form-label" for="loginPwd">密码</label>
          <input id="loginPwd" class="form-input" type="password" autocomplete="current-password" placeholder="输入管理员分配的密码" required />
        </div>
        <div class="modal-foot">
          <button type="button" class="btn btn-ghost" id="cancelLoginBtn">继续游客浏览</button>
          <button type="submit" class="btn btn-primary" id="submitLoginBtn">登录并云同步</button>
        </div>
      </form>
    `;

    document.getElementById("cancelLoginBtn").addEventListener("click", closeAuthModal);
    document.getElementById("loginForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!auth.client) {
        renderAuthModal("云同步组件尚未加载完成，请稍后重试。");
        return;
      }
      const rawId = document.getElementById("loginId").value.trim();
      const password = document.getElementById("loginPwd").value;
      const email = rawId.includes("@") ? rawId : `${rawId}@${domain}`;
      const btn = document.getElementById("submitLoginBtn");
      btn.disabled = true;
      btn.textContent = "登录中...";

      const { data, error } = await auth.client.auth.signInWithPassword({ email, password });
      if (error) {
        renderAuthModal("登录失败：用户名/邮箱或密码不正确（请确认管理员已在后台开通账号）。");
        return;
      }
      if (data && data.user) {
        await onSignedIn(data.user);
        closeAuthModal();
        showToast(`🎉 欢迎回来，${state.profile.displayName}！`);
      }
    });
  }

  /* ---------------- Personal Mistake Recorder ---------------- */
  function recordQuizAttempt(qKey, picked, qMeta) {
    state.quizAnswers[qKey] = picked;
    if (qMeta && qMeta.answer) {
      if (picked !== qMeta.answer) {
        const existing = state.personalMistakes[qKey];
        state.personalMistakes[qKey] = {
          id: qKey,
          weekId: qMeta.weekId,
          part: qMeta.part,
          num: qMeta.num,
          stem: qMeta.stem,
          picked,
          answer: qMeta.answer,
          explain: qMeta.explain || "",
          addedAt: new Date().toISOString().slice(0, 10),
          reviews: existing ? existing.reviews || {} : {},
        };
      }
    }
    saveState();
  }

  function findQuestionMeta(qKey) {
    const week = currentWeek();
    if (!week) return null;
    if (qKey.startsWith(`${week.id}:part5:q`)) {
      const num = Number(qKey.split(":q")[1]);
      const q = week.part5.find((x) => x.num === num);
      if (q) return { weekId: week.id, part: "Part 5", num: q.num, stem: q.stem, answer: q.answer, explain: q.explain };
    }
    if (qKey.startsWith(`${week.id}:part7:q`)) {
      const num = Number(qKey.split(":q")[1]);
      for (const p of week.part7) {
        const q = p.questions.find((x) => x.num === num);
        if (q) return { weekId: week.id, part: "Part 7", num: q.num, stem: q.stem, answer: q.answer, explain: q.explain };
      }
    }
    for (const clip of week.listening) {
      const prefix = `${week.id}:${clip.id}:`;
      if (qKey.startsWith(prefix)) {
        const itemId = qKey.slice(prefix.length);
        const it = clip.items.find((x) => x.id === itemId);
        if (it) {
          return {
            weekId: week.id,
            part: clip.type === "part2" ? "Part 2 听力" : "Part 1 听力",
            num: it.num,
            stem: it.prompt,
            answer: it.answer,
            explain: it.explain,
          };
        }
      }
    }
    return null;
  }

  /* ---------------- Render: Dashboard ---------------- */
  function renderBuddyBoard() {
    if (!auth.user) {
      return `
        <div class="card">
          <div class="card-title">
            <span>🤝 学习搭子进度榜</span>
            <span class="pill pill-accent">${auth.configured ? "需登录" : "待配置"}</span>
          </div>
          <div class="sync-banner">
            <span>${
              auth.configured
                ? "登录后自动云同步手机/电脑进度，并和你朋友互相查看打卡动态！"
                : "目前为本地游客模式；按 <code>supabase/setup-guide.md</code> 填好配置后即可和朋友组队打卡。"
            }</span>
            <button class="btn btn-primary btn-sm" id="openAuthFromDashBtn">${auth.configured ? "👤 立即登录" : "⚙️ 查看配置"}</button>
          </div>
        </div>
      `;
    }

    const rowsHtml = auth.buddies.length
      ? auth.buddies
          .map((b) => {
            const isMe = auth.user && b.user_id === auth.user.id;
            const initial = (b.display_name || "?").slice(0, 1).toUpperCase();
            const vPct = b.total_words ? Math.round((b.mastered_count / b.total_words) * 100) : 0;
            const tPct = b.tasks_total ? Math.round((b.tasks_done / b.tasks_total) * 100) : 0;
            const qText = b.quiz_answered
              ? `刷题 ${b.quiz_correct}/${b.quiz_answered} (${Math.round((b.quiz_correct / b.quiz_answered) * 100)}%)`
              : "暂未刷题";
            return `
              <div class="buddy-row ${isMe ? "is-me" : ""}">
                <div class="buddy-avatar">${esc(initial)}</div>
                <div class="buddy-info">
                  <div class="buddy-top">
                    <div class="buddy-name">
                      <span>${esc(b.display_name)}</span>
                      ${isMe ? `<span class="pill pill-accent">我</span>` : ""}
                      <span class="pill pill-green">目标 ${esc(b.target_score)}</span>
                    </div>
                    <span style="font-size:11.5px;color:var(--text-muted)">${esc(fmtRelativeTime(b.updated_at))}</span>
                  </div>
                  <div class="buddy-stats">
                    <span>📚 ${esc((b.current_week || "week-01").toUpperCase())}</span>
                    <span>🎧 背词 <strong>${b.mastered_count}/${b.total_words}</strong> (${vPct}%)</span>
                    <span>📅 打卡 <strong>${tPct}%</strong></span>
                    <span>✍️ ${esc(qText)}</span>
                  </div>
                  <div class="progress-track" style="height:6px;margin-top:6px">
                    <div class="progress-fill" style="width:${vPct}%"></div>
                  </div>
                </div>
              </div>
            `;
          })
          .join("")
      : `<div style="font-size:13px;color:var(--text-muted)">正在拉取学习搭子进度...</div>`;

    return `
      <div class="card">
        <div class="card-title">
          <span>🤝 学习搭子进度榜（${auth.buddies.length} 人）</span>
          <button class="btn btn-ghost btn-sm" id="refreshBuddiesBtn">🔄 刷新</button>
        </div>
        <div class="buddy-list">${rowsHtml}</div>
      </div>
    `;
  }

  function renderDashboard() {
    const d = DATA.dashboard;
    const week = currentWeek();
    const allWeekWords = week.vocabBatches.flatMap((b) => b.words);
    const masteredInWeek = allWeekWords.filter((w) => state.masteredWords[`${week.id}:${w.id}`]).length;
    const totalTasks = week.days.reduce((acc, day) => acc + day.tasks.length, 0);
    const doneTasks = week.days.reduce(
      (acc, day, di) =>
        acc +
        day.tasks.filter((t, ti) => {
          const key = `${week.id}:d${di}:t${ti}`;
          return state.checkedTasks[key] ?? t.done;
        }).length,
      0
    );

    const vocabPct = allWeekWords.length ? Math.round((masteredInWeek / allWeekWords.length) * 100) : 0;
    const taskPct = totalTasks ? Math.round((doneTasks / totalTasks) * 100) : 0;
    const myMistakeCount = Object.keys(state.personalMistakes).length;

    return `
      <div class="grid-stats">
        <div class="stat-box">
          <div class="stat-label">${esc(state.profile.displayName)} · 目标分</div>
          <div class="stat-val">${esc(state.profile.targetScore)}</div>
          <div class="stat-sub">${auth.user ? "☁️ 云端多端同步中" : "💻 本地游客模式"}</div>
        </div>
        <div class="stat-box">
          <div class="stat-label">本周词汇掌握</div>
          <div class="stat-val">${masteredInWeek} / ${allWeekWords.length}</div>
          <div class="progress-track"><div class="progress-fill" style="width:${vocabPct}%"></div></div>
        </div>
        <div class="stat-box">
          <div class="stat-label">本周任务打卡</div>
          <div class="stat-val">${doneTasks} / ${totalTasks}</div>
          <div class="progress-track"><div class="progress-fill" style="width:${taskPct}%"></div></div>
        </div>
        <div class="stat-box">
          <div class="stat-label">我的错题本</div>
          <div class="stat-val">${myMistakeCount} 题</div>
          <div class="stat-sub">精选库 ${DATA.mistakes.length} 组 · 教材 ${esc(d.lastUpdated)}</div>
        </div>
      </div>

      ${renderBuddyBoard()}

      <div class="card">
        <div class="card-title">
          <span>🚀 通勤快捷入口（${esc(week.id.toUpperCase())}）</span>
        </div>
        <div class="toolbar" style="margin-bottom:0">
          <button class="btn btn-primary" data-jump="vocab">🎧 听词磨耳朵</button>
          <button class="btn btn-soft" data-jump="listening">👂 盲听 Part 1/2</button>
          <button class="btn btn-soft" data-jump="practice">✍️ 在线刷 Part 5/7</button>
          <button class="btn btn-amber" data-jump="notes">📕 错题 & 日语避坑</button>
        </div>
      </div>

      <div class="card">
        <div class="card-title">
          <span>📅 ${esc(week.title)}</span>
          <span class="pill pill-accent">${taskPct}%</span>
        </div>
        ${week.days
          .map((day, di) => {
            const items = day.tasks
              .map((t, ti) => {
                const key = `${week.id}:d${di}:t${ti}`;
                const checked = state.checkedTasks[key] ?? t.done;
                return `
                  <label class="check-item ${checked ? "done" : ""}">
                    <input type="checkbox" data-task-key="${esc(key)}" ${checked ? "checked" : ""} />
                    <span>${esc(t.text)}</span>
                  </label>
                `;
              })
              .join("");
            return `<div style="margin-bottom:12px"><div style="font-weight:700;font-size:14px;color:var(--accent);margin-bottom:4px">${esc(day.heading)}</div>${items}</div>`;
          })
          .join("")}
      </div>

      <div class="card">
        <div class="card-title"><span>🎯 2027 全年备考里程碑</span></div>
        ${d.milestones
          .map(
            (m) => `
          <div class="check-item ${m.done ? "done" : ""}" style="cursor:default">
            <span>${m.done ? "✅" : "⬜"}</span>
            <span>${esc(m.text)}</span>
          </div>`
          )
          .join("")}
      </div>
    `;
  }

  /* ---------------- Render: Vocab ---------------- */
  function renderVocab() {
    const week = currentWeek();
    const batches = week.vocabBatches || [];
    if (!batches.length) return `<div class="card">本周暂无词汇数据。</div>`;
    if (ui.vocabBatchIdx >= batches.length) ui.vocabBatchIdx = 0;
    const batch = batches[ui.vocabBatchIdx];

    const tabsHtml = batches
      .map((b, idx) => {
        const done = b.words.filter((w) => state.masteredWords[`${week.id}:${w.id}`]).length;
        const shortTitle = b.title.split("（")[0].trim();
        return `<button class="subtab ${idx === ui.vocabBatchIdx ? "active" : ""}" data-vocab-batch="${idx}">${esc(shortTitle)} (${done}/${b.words.length})</button>`;
      })
      .join("");

    const visibleWords = batch.words.filter((w) =>
      ui.onlyUnmastered ? !state.masteredWords[`${week.id}:${w.id}`] : true
    );

    const cardsHtml = visibleWords.length
      ? visibleWords
          .map((w) => {
            const key = `${week.id}:${w.id}`;
            const isMastered = !!state.masteredWords[key];
            const isHard = !!state.hardWords[key];
            return `
              <article class="word-card ${isMastered ? "mastered" : ""}" data-cue-id="${esc(w.id)}">
                <div class="word-head">
                  <div class="word-main">
                    <span class="word-en">${w.num}. ${esc(w.word)}</span>
                    <span class="word-ipa">${esc(w.ipa)}</span>
                  </div>
                  ${w.hasJpTrap ? `<span class="pill pill-amber">⚠️ 日语避坑</span>` : ""}
                </div>
                <div class="word-stress">重音：${formatInlineMd(w.stress)}</div>
                <div class="word-meaning ${ui.hideMeaning ? "masked" : ""}" data-peek="1" title="点击显示/隐藏中文">
                  ${esc(w.meaning)}
                </div>
                <div class="word-note">${formatInlineMd(w.note)}</div>
                <div class="word-actions">
                  ${
                    batch.audio && w.cue
                      ? `<button class="btn btn-soft btn-sm" data-play-word="${esc(w.id)}">🔊 读单词+短语</button>
                         <button class="btn btn-ghost btn-sm" data-loop-word="${esc(w.id)}">🔂 单词循环</button>`
                      : ""
                  }
                  <button class="btn btn-sm ${isMastered ? "btn-green" : "btn-ghost"}" data-toggle-master="${esc(key)}">
                    ${isMastered ? "✅ 已掌握" : "⬜ 标记掌握"}
                  </button>
                  <button class="btn btn-sm ${isHard ? "btn-amber" : "btn-ghost"}" data-toggle-hard="${esc(key)}">
                    ${isHard ? "⭐ 重点难词" : "☆ 标难词"}
                  </button>
                </div>
              </article>
            `;
          })
          .join("")
      : `<div class="card" style="text-align:center">🎉 这一批词已经全部标记掌握！</div>`;

    return `
      <div class="subtabs">${tabsHtml}</div>
      <div class="card" style="padding:12px 14px">
        <div style="font-weight:700;font-size:14px;margin-bottom:8px">${esc(batch.title)}</div>
        <div class="toolbar" style="margin-bottom:0">
          ${
            batch.audio
              ? `<button class="btn btn-primary" id="playBatchBtn">🎧 整批磨耳朵连播 (${fmtTime(batch.duration)})</button>`
              : ""
          }
          <button class="btn ${ui.hideMeaning ? "btn-amber" : "btn-ghost"}" id="toggleMaskBtn">
            ${ui.hideMeaning ? "👁️ 显示全部中文" : "🙈 遮住中文自测"}
          </button>
          <button class="btn ${ui.onlyUnmastered ? "btn-soft" : "btn-ghost"}" id="toggleUnmasteredBtn">
            ${ui.onlyUnmastered ? "📋 看全部词" : "🎯 只看未掌握"}
          </button>
        </div>
      </div>
      ${cardsHtml}
    `;
  }

  /* ---------------- Render: Listening ---------------- */
  function renderListening() {
    const week = currentWeek();
    const clips = week.listening || [];
    if (!clips.length) return `<div class="card">本周暂无听力数据。</div>`;
    if (ui.listeningClipIdx >= clips.length) ui.listeningClipIdx = 0;
    const clip = clips[ui.listeningClipIdx];

    const tabsHtml = clips
      .map(
        (c, idx) =>
          `<button class="subtab ${idx === ui.listeningClipIdx ? "active" : ""}" data-listen-clip="${idx}">${esc(c.title)}</button>`
      )
      .join("");

    const itemsHtml = clip.items
      .map((item) => {
        const qKey = `${week.id}:${clip.id}:${item.id}`;
        const picked = state.quizAnswers[qKey];
        const showTranscript = !ui.blindMode || !!ui.revealedListening[qKey];

        let part2Controls = "";
        if (clip.type === "part2") {
          part2Controls = `
            <div class="options-inline">
              ${["A", "B", "C"]
                .map((opt) => {
                  let cls = "opt-btn";
                  if (picked) {
                    if (opt === item.answer) cls += " correct";
                    else if (opt === picked) cls += " wrong";
                  }
                  return `<button class="${cls}" style="justify-content:center;font-weight:700" data-quiz-key="${esc(qKey)}" data-quiz-opt="${opt}">${opt}</button>`;
                })
                .join("")}
            </div>
          `;
        }

        const transcriptHtml = showTranscript
          ? `
            <div class="transcript-box">
              ${item.lines
                .map(
                  (l) =>
                    `<div class="transcript-line"><span class="pill pill-accent">${esc(l.accent)}</span> ${esc(l.text)}</div>`
                )
                .join("")}
            </div>
            ${
              item.explain && (picked || showTranscript)
                ? `<div class="explain-box"><strong>答案 ${esc(item.answer)}：</strong>${esc(item.explain)}</div>`
                : ""
            }
          `
          : `<div class="transcript-box" style="color:var(--text-muted);text-align:center">🙈 盲听模式：先点 🔊 听题作答，再展开原文核对</div>`;

        return `
          <article class="q-card" data-cue-id="${esc(item.id)}">
            <div class="q-head">
              <div>
                <strong>第 ${item.num} 题</strong>
                <span class="pill pill-accent">${esc(item.accent)}</span>
                ${
                  picked && item.answer
                    ? picked === item.answer
                      ? `<span class="pill pill-green">✅ 正确</span>`
                      : `<span class="pill pill-red">❌ 选了 ${esc(picked)} · 正确 ${esc(item.answer)}</span>`
                    : ""
                }
              </div>
              <div style="display:flex;gap:6px">
                ${
                  clip.audio && item.cue
                    ? `<button class="btn btn-soft btn-sm" data-play-listen="${esc(item.id)}">🔊 听这题</button>
                       <button class="btn btn-ghost btn-sm" data-loop-listen="${esc(item.id)}">🔁 循环</button>`
                    : ""
                }
                <button class="btn btn-ghost btn-sm" data-reveal-listen="${esc(qKey)}">${showTranscript ? "🙈 藏原文" : "👁️ 看原文"}</button>
              </div>
            </div>
            ${part2Controls}
            ${transcriptHtml}
          </article>
        `;
      })
      .join("");

    return `
      <div class="subtabs">${tabsHtml}</div>
      <div class="card" style="padding:12px 14px">
        <div class="toolbar" style="margin-bottom:0">
          ${
            clip.audio
              ? `<button class="btn btn-primary" id="playFullListenBtn">🎧 播放整段音频 (${fmtTime(clip.duration)})</button>`
              : ""
          }
          <button class="btn ${ui.blindMode ? "btn-amber" : "btn-ghost"}" id="toggleBlindBtn">
            ${ui.blindMode ? "🙈 盲听模式：开" : "👁️ 盲听模式：关"}
          </button>
          <button class="btn btn-ghost btn-sm" id="resetListenBtn">重置作答</button>
        </div>
      </div>
      ${itemsHtml}
    `;
  }

  /* ---------------- Render: Practice ---------------- */
  function renderQuestionBlock(qKeyPrefix, questions) {
    return questions
      .map((q) => {
        const qKey = `${qKeyPrefix}:q${q.num}`;
        const picked = state.quizAnswers[qKey];
        const optsHtml = q.options
          .map((o) => {
            let cls = "opt-btn";
            if (picked) {
              if (o.key === q.answer) cls += " correct";
              else if (o.key === picked) cls += " wrong";
            }
            return `
              <button class="${cls}" data-quiz-key="${esc(qKey)}" data-quiz-opt="${esc(o.key)}">
                <strong>(${esc(o.key)})</strong>
                <span>${esc(o.text)}</span>
              </button>
            `;
          })
          .join("");

        return `
          <article class="q-card">
            <div class="q-head">
              <strong>Q${q.num}</strong>
              ${
                picked && q.answer
                  ? picked === q.answer
                    ? `<span class="pill pill-green">✅ 正确</span>`
                    : `<span class="pill pill-red">❌ 选了 ${esc(picked)} · 正确 ${esc(q.answer)}（已自动记入我的错题本）</span>`
                  : `<span class="pill pill-accent">点击选项即时判分</span>`
              }
            </div>
            <div class="q-stem">${esc(q.stem)}</div>
            <div class="options-list">${optsHtml}</div>
            ${
              picked && q.explain
                ? `<div class="explain-box"><strong>解析（答案 ${esc(q.answer)}）：</strong>${esc(q.explain)}</div>`
                : ""
            }
          </article>
        `;
      })
      .join("");
  }

  function renderPractice() {
    const week = currentWeek();
    const p5Score = calcQuizScore(`${week.id}:part5`, week.part5);
    const p7Questions = week.part7.flatMap((p) => p.questions);
    const p7Score = calcQuizScore(`${week.id}:part7`, p7Questions);

    const tabsHtml = `
      <div class="subtabs">
        <button class="subtab ${ui.practiceSub === "part5" ? "active" : ""}" data-practice-sub="part5">Part 5 语法专项 (${p5Score.correct}/${p5Score.total})</button>
        <button class="subtab ${ui.practiceSub === "part7" ? "active" : ""}" data-practice-sub="part7">Part 7 短篇阅读 (${p7Score.correct}/${p7Score.total})</button>
      </div>
    `;

    if (ui.practiceSub === "part5") {
      return `
        ${tabsHtml}
        <div class="toolbar">
          <span class="pill pill-accent">已答 ${p5Score.answered}/${p5Score.total} · 正确 ${p5Score.correct}</span>
          <button class="btn btn-ghost btn-sm" data-reset-quiz="${week.id}:part5">重做 Part 5</button>
        </div>
        ${renderQuestionBlock(`${week.id}:part5`, week.part5)}
      `;
    }

    const passagesHtml = week.part7
      .map(
        (p) => `
        <div class="card">
          <div class="card-title"><span>📄 ${esc(p.title)}</span></div>
          <div class="passage-box">${esc(p.body)}</div>
          ${renderQuestionBlock(`${week.id}:part7`, p.questions)}
        </div>
      `
      )
      .join("");

    return `
      ${tabsHtml}
      <div class="toolbar">
        <span class="pill pill-accent">已答 ${p7Score.answered}/${p7Score.total} · 正确 ${p7Score.correct}</span>
        <button class="btn btn-ghost btn-sm" data-reset-quiz="${week.id}:part7">重做 Part 7</button>
      </div>
      ${passagesHtml}
    `;
  }

  function calcQuizScore(prefix, questions) {
    let answered = 0;
    let correct = 0;
    const wrong = [];
    for (const q of questions) {
      const val = state.quizAnswers[`${prefix}:q${q.num}`];
      if (val) {
        answered++;
        if (val === q.answer) correct++;
        else wrong.push({ num: q.num, picked: val, answer: q.answer });
      }
    }
    return { total: questions.length, answered, correct, wrong };
  }

  /* ---------------- Render: Notes (Personal Mistakes + Shared Classics + JP Traps + Cheatsheet) ---------------- */
  function renderNotes() {
    const myMistakes = Object.values(state.personalMistakes);
    const tabsHtml = `
      <div class="subtabs">
        <button class="subtab ${ui.notesSub === "my-mistakes" ? "active" : ""}" data-notes-sub="my-mistakes">📝 我的错题本 (${myMistakes.length})</button>
        <button class="subtab ${ui.notesSub === "shared-mistakes" ? "active" : ""}" data-notes-sub="shared-mistakes">⭐ 精选易错库 (${DATA.mistakes.length})</button>
        <button class="subtab ${ui.notesSub === "traps" ? "active" : ""}" data-notes-sub="traps">⚠️ 日语避坑</button>
        <button class="subtab ${ui.notesSub === "grammar" ? "active" : ""}" data-notes-sub="grammar">⚡ Part 5 速查</button>
      </div>
    `;

    if (ui.notesSub === "my-mistakes") {
      if (!myMistakes.length) {
        return `
          ${tabsHtml}
          <div class="card" style="text-align:center;padding:26px 16px">
            <div style="font-size:28px;margin-bottom:6px">✨</div>
            <strong>我的错题本目前为空</strong>
            <p style="font-size:13px;color:var(--text-muted);margin:6px 0 0">
              你在「👂 听力」或「✍️ 刷题」里做错的任何题都会自动收录到这里（按个人账号独立保存、不与他人混淆）。<br/>
              也可以先去隔壁「⭐ 精选易错库」提前避坑！
            </p>
          </div>
        `;
      }

      return `
        ${tabsHtml}
        ${myMistakes
          .map((m) => {
            const rev = m.reviews || {};
            return `
              <article class="card">
                <div class="card-title">
                  <span>${esc((m.weekId || "").toUpperCase())} · ${esc(m.part)} Q${m.num}</span>
                  <span class="pill pill-red">曾选 ${esc(m.picked)} → 正解 ${esc(m.answer)}</span>
                </div>
                <div class="q-stem" style="margin-top:4px">${esc(m.stem)}</div>
                ${m.explain ? `<div class="explain-box">${esc(m.explain)}</div>` : ""}
                <div class="toolbar" style="margin-top:10px;margin-bottom:0;justify-content:space-between">
                  <div style="display:flex;gap:6px">
                    ${["D+1", "D+3", "D+7"]
                      .map(
                        (step) =>
                          `<button class="btn btn-sm ${rev[step] ? "btn-green" : "btn-ghost"}" data-pmrev="${esc(m.id)}|${step}">${rev[step] ? "✅" : "⬜"} ${step}</button>`
                      )
                      .join("")}
                  </div>
                  <button class="btn btn-ghost btn-sm" data-pmclear="${esc(m.id)}">🗑️ 已掌握移出</button>
                </div>
              </article>
            `;
          })
          .join("")}
      `;
    }

    if (ui.notesSub === "shared-mistakes") {
      const allTags = Array.from(new Set(DATA.mistakes.flatMap((m) => m.tags)));
      const filtered =
        ui.mistakeTag === "all" ? DATA.mistakes : DATA.mistakes.filter((m) => m.tags.includes(ui.mistakeTag));

      return `
        ${tabsHtml}
        <div class="subtabs">
          <button class="subtab ${ui.mistakeTag === "all" ? "active" : ""}" data-mtag="all">全部 (${DATA.mistakes.length})</button>
          ${allTags
            .map(
              (t) =>
                `<button class="subtab ${ui.mistakeTag === t ? "active" : ""}" data-mtag="${esc(t)}">${esc(t)}</button>`
            )
            .join("")}
        </div>
        ${filtered
          .map((m) => {
            const rev = state.mistakeReviews[m.id] || {};
            return `
              <article class="card">
                <div class="card-title"><span>${esc(m.header)}</span></div>
                <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px">
                  ${m.tags.map((t) => `<span class="pill pill-amber">${esc(t)}</span>`).join("")}
                </div>
                ${m.lines
                  .filter((l) => !l.startsWith("复习打卡"))
                  .map((l) => `<div style="font-size:13.5px;margin:4px 0">${esc(l)}</div>`)
                  .join("")}
                <div class="toolbar" style="margin-top:10px;margin-bottom:0">
                  ${["D+1", "D+3", "D+7"]
                    .map(
                      (step) =>
                        `<button class="btn btn-sm ${rev[step] ? "btn-green" : "btn-ghost"}" data-mrev="${esc(m.id)}:${step}">${rev[step] ? "✅" : "⬜"} ${step}</button>`
                    )
                    .join("")}
                </div>
              </article>
            `;
          })
          .join("")}
      `;
    }

    if (ui.notesSub === "traps") {
      const q = ui.trapQuery.trim().toLowerCase();
      const filterRow = (r) =>
        !q || [r.word, r.jp, r.real, r.tip].some((v) => v.toLowerCase().includes(q));
      const sem = DATA.jpTraps.semantic.filter(filterRow);
      const pron = DATA.jpTraps.pronunciation.filter(filterRow);

      return `
        ${tabsHtml}
        <input id="trapSearch" class="search-input" type="search" placeholder="搜索英文词或カタカナ（如 claim, schedule, マンション）..." value="${esc(ui.trapQuery)}" />
        <h3 style="margin:6px 0 8px;font-size:15px">一、语义陷阱（和制英语 ≠ TOEIC 词义）</h3>
        ${sem
          .map(
            (r) => `
          <div class="trap-card">
            <div class="trap-row">
              <strong style="font-size:16px">${esc(r.word)}</strong>
              <span class="pill pill-red">❌ ${esc(r.jp)}</span>
              <span class="pill pill-green">✅ ${esc(r.real)}</span>
            </div>
            <div style="font-size:13px;color:var(--text-muted)">${esc(r.tip)}</div>
          </div>`
          )
          .join("")}
        <h3 style="margin:14px 0 8px;font-size:15px">二、听力发音陷阱（カタカナ vs 真实重音）</h3>
        ${pron
          .map(
            (r) => `
          <div class="trap-card">
            <div class="trap-row">
              <strong style="font-size:16px">${esc(r.word)}</strong>
              <span class="pill pill-amber">脑内：${esc(r.jp)}</span>
              <span class="pill pill-accent">${esc(r.real)}</span>
            </div>
            <div style="font-size:13px;color:var(--text-muted)">${esc(r.tip)}</div>
          </div>`
          )
          .join("")}
      `;
    }

    return `
      ${tabsHtml}
      ${DATA.cheatsheet
        .map(
          (r) => `
        <div class="card">
          <div class="card-title"><span>${esc(r.title)}</span></div>
          <div class="cheatsheet-body">${esc(r.body)}</div>
        </div>`
        )
        .join("")}
    `;
  }

  /* ---------------- Export Study Report for AI ---------------- */
  function buildReportText() {
    const week = currentWeek();
    const today = new Date().toISOString().slice(0, 10);
    const allWords = week.vocabBatches.flatMap((b) => b.words);
    const mastered = allWords.filter((w) => state.masteredWords[`${week.id}:${w.id}`]).map((w) => w.word);
    const hard = allWords.filter((w) => state.hardWords[`${week.id}:${w.id}`]).map((w) => w.word);

    const p5 = calcQuizScore(`${week.id}:part5`, week.part5);
    const p7Qs = week.part7.flatMap((p) => p.questions);
    const p7 = calcQuizScore(`${week.id}:part7`, p7Qs);

    const p2Clip = week.listening.find((c) => c.type === "part2");
    let p2Line = "未作答";
    if (p2Clip) {
      let ans = 0;
      let ok = 0;
      const wrong = [];
      for (const item of p2Clip.items) {
        const v = state.quizAnswers[`${week.id}:${p2Clip.id}:${item.id}`];
        if (v) {
          ans++;
          if (v === item.answer) ok++;
          else wrong.push(`Q${item.num}(选${v}/正${item.answer})`);
        }
      }
      p2Line = ans ? `${ok}/${ans}${wrong.length ? "，错题：" + wrong.join(", ") : "（全对）"}` : "未作答";
    }

    const fmtQuiz = (s) =>
      s.answered
        ? `${s.correct}/${s.answered}${s.wrong.length ? "，错题：" + s.wrong.map((w) => `Q${w.num}(选${w.picked}/正${w.answer})`).join(", ") : "（全对）"}`
        : "未作答";

    return [
      `【TOEIC 网页打卡战报】${today} | ${state.profile.displayName} | ${week.id.toUpperCase()}`,
      `- 词汇掌握：${mastered.length}/${allWords.length}${mastered.length ? `（${mastered.join(", ")}）` : ""}`,
      `- 标记难词：${hard.length ? hard.join(", ") : "无"}`,
      `- Part 2 听力：${p2Line}`,
      `- Part 5 语法：${fmtQuiz(p5)}`,
      `- Part 7 阅读：${fmtQuiz(p7)}`,
      `- 个人错题本待复习：${Object.keys(state.personalMistakes).length} 题`,
      ``,
      `请帮我把本次打卡更新到 progress/study-log.md、progress/dashboard.md，并将重点错题记入 mistake-notebook.md！`,
    ].join("\n");
  }

  /* ---------------- Main Render & Event Delegation ---------------- */
  function render() {
    document.querySelectorAll("[data-tab]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.tab === ui.tab);
    });

    const headerSub = document.getElementById("headerSub");
    if (headerSub) {
      headerSub.textContent = auth.user
        ? `${state.profile.displayName} · 目标 ${state.profile.targetScore}`
        : `目标 ${state.profile.targetScore}`;
    }

    const main = document.getElementById("appMain");
    if (ui.tab === "dashboard") main.innerHTML = renderDashboard();
    else if (ui.tab === "vocab") main.innerHTML = renderVocab();
    else if (ui.tab === "listening") main.innerHTML = renderListening();
    else if (ui.tab === "practice") main.innerHTML = renderPractice();
    else if (ui.tab === "notes") main.innerHTML = renderNotes();

    bindDynamicEvents();
  }

  function bindDynamicEvents() {
    const main = document.getElementById("appMain");

    const openAuthDash = document.getElementById("openAuthFromDashBtn");
    if (openAuthDash) openAuthDash.addEventListener("click", openAuthModal);

    const refreshBuddiesBtn = document.getElementById("refreshBuddiesBtn");
    if (refreshBuddiesBtn) {
      refreshBuddiesBtn.addEventListener("click", async () => {
        await pushStateToCloud();
        await fetchBuddies();
        render();
        showToast("✅ 已刷新学习搭子进度");
      });
    }

    main.querySelectorAll("[data-jump]").forEach((btn) => {
      btn.addEventListener("click", () => {
        ui.tab = btn.dataset.jump;
        render();
        window.scrollTo({ top: 0, behavior: "smooth" });
      });
    });

    main.querySelectorAll("[data-task-key]").forEach((cb) => {
      cb.addEventListener("change", () => {
        state.checkedTasks[cb.dataset.taskKey] = cb.checked;
        saveState();
        render();
      });
    });

    // Vocab
    main.querySelectorAll("[data-vocab-batch]").forEach((btn) => {
      btn.addEventListener("click", () => {
        ui.vocabBatchIdx = Number(btn.dataset.vocabBatch);
        render();
      });
    });

    const week = currentWeek();
    const batch = week.vocabBatches[ui.vocabBatchIdx];

    const playBatchBtn = document.getElementById("playBatchBtn");
    if (playBatchBtn && batch) {
      playBatchBtn.addEventListener("click", () => {
        const cues = batch.words.map((w) => w.cue).filter(Boolean);
        playAudio({
          src: batch.audio,
          clipId: batch.id,
          title: batch.title,
          cues,
          singleCue: null,
          forceLoop: true,
        });
      });
    }

    const toggleMaskBtn = document.getElementById("toggleMaskBtn");
    if (toggleMaskBtn) {
      toggleMaskBtn.addEventListener("click", () => {
        ui.hideMeaning = !ui.hideMeaning;
        render();
      });
    }

    const toggleUnmasteredBtn = document.getElementById("toggleUnmasteredBtn");
    if (toggleUnmasteredBtn) {
      toggleUnmasteredBtn.addEventListener("click", () => {
        ui.onlyUnmastered = !ui.onlyUnmastered;
        render();
      });
    }

    main.querySelectorAll("[data-peek]").forEach((el) => {
      el.addEventListener("click", () => el.classList.toggle("masked"));
    });

    main.querySelectorAll("[data-play-word]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const w = batch.words.find((x) => x.id === btn.dataset.playWord);
        if (!w || !w.cue) return;
        playAudio({
          src: batch.audio,
          clipId: batch.id,
          title: `${w.word} — ${w.meaning}`,
          cues: batch.words.map((x) => x.cue).filter(Boolean),
          singleCue: w.cue,
          forceLoop: false,
        });
      });
    });

    main.querySelectorAll("[data-loop-word]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const w = batch.words.find((x) => x.id === btn.dataset.loopWord);
        if (!w || !w.cue) return;
        playAudio({
          src: batch.audio,
          clipId: batch.id,
          title: `单曲循环：${w.word}`,
          cues: batch.words.map((x) => x.cue).filter(Boolean),
          singleCue: w.cue,
          forceLoop: true,
        });
      });
    });

    main.querySelectorAll("[data-toggle-master]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const key = btn.dataset.toggleMaster;
        state.masteredWords[key] = !state.masteredWords[key];
        if (!state.masteredWords[key]) delete state.masteredWords[key];
        saveState();
        render();
      });
    });

    main.querySelectorAll("[data-toggle-hard]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const key = btn.dataset.toggleHard;
        state.hardWords[key] = !state.hardWords[key];
        if (!state.hardWords[key]) delete state.hardWords[key];
        saveState();
        render();
      });
    });

    // Listening
    main.querySelectorAll("[data-listen-clip]").forEach((btn) => {
      btn.addEventListener("click", () => {
        ui.listeningClipIdx = Number(btn.dataset.listenClip);
        render();
      });
    });

    const clip = week.listening[ui.listeningClipIdx];
    const playFullListenBtn = document.getElementById("playFullListenBtn");
    if (playFullListenBtn && clip) {
      playFullListenBtn.addEventListener("click", () => {
        playAudio({
          src: clip.audio,
          clipId: clip.id,
          title: clip.title,
          cues: clip.items.map((x) => x.cue).filter(Boolean),
          singleCue: null,
          forceLoop: false,
        });
      });
    }

    const toggleBlindBtn = document.getElementById("toggleBlindBtn");
    if (toggleBlindBtn) {
      toggleBlindBtn.addEventListener("click", () => {
        ui.blindMode = !ui.blindMode;
        ui.revealedListening = {};
        render();
      });
    }

    const resetListenBtn = document.getElementById("resetListenBtn");
    if (resetListenBtn && clip) {
      resetListenBtn.addEventListener("click", () => {
        const prefix = `${week.id}:${clip.id}:`;
        Object.keys(state.quizAnswers).forEach((k) => {
          if (k.startsWith(prefix)) delete state.quizAnswers[k];
        });
        saveState();
        render();
      });
    }

    main.querySelectorAll("[data-play-listen]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const item = clip.items.find((x) => x.id === btn.dataset.playListen);
        if (!item || !item.cue) return;
        playAudio({
          src: clip.audio,
          clipId: clip.id,
          title: `${clip.title} · 第 ${item.num} 题`,
          cues: clip.items.map((x) => x.cue).filter(Boolean),
          singleCue: item.cue,
          forceLoop: false,
        });
      });
    });

    main.querySelectorAll("[data-loop-listen]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const item = clip.items.find((x) => x.id === btn.dataset.loopListen);
        if (!item || !item.cue) return;
        playAudio({
          src: clip.audio,
          clipId: clip.id,
          title: `单题循环：第 ${item.num} 题`,
          cues: clip.items.map((x) => x.cue).filter(Boolean),
          singleCue: item.cue,
          forceLoop: true,
        });
      });
    });

    main.querySelectorAll("[data-reveal-listen]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const k = btn.dataset.revealListen;
        ui.revealedListening[k] = !ui.revealedListening[k];
        render();
      });
    });

    // Quizzes
    main.querySelectorAll("[data-quiz-key]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const key = btn.dataset.quizKey;
        const opt = btn.dataset.quizOpt;
        const meta = findQuestionMeta(key);
        recordQuizAttempt(key, opt, meta);
        render();
      });
    });

    main.querySelectorAll("[data-practice-sub]").forEach((btn) => {
      btn.addEventListener("click", () => {
        ui.practiceSub = btn.dataset.practiceSub;
        render();
      });
    });

    main.querySelectorAll("[data-reset-quiz]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const prefix = btn.dataset.resetQuiz + ":";
        Object.keys(state.quizAnswers).forEach((k) => {
          if (k.startsWith(prefix)) delete state.quizAnswers[k];
        });
        saveState();
        render();
      });
    });

    // Notes
    main.querySelectorAll("[data-notes-sub]").forEach((btn) => {
      btn.addEventListener("click", () => {
        ui.notesSub = btn.dataset.notesSub;
        render();
      });
    });

    main.querySelectorAll("[data-mtag]").forEach((btn) => {
      btn.addEventListener("click", () => {
        ui.mistakeTag = btn.dataset.mtag;
        render();
      });
    });

    main.querySelectorAll("[data-mrev]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const [mid, step] = btn.dataset.mrev.split(":");
        state.mistakeReviews[mid] = state.mistakeReviews[mid] || {};
        state.mistakeReviews[mid][step] = !state.mistakeReviews[mid][step];
        saveState();
        render();
      });
    });

    main.querySelectorAll("[data-pmrev]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const [mid, step] = btn.dataset.pmrev.split("|");
        if (!state.personalMistakes[mid]) return;
        state.personalMistakes[mid].reviews = state.personalMistakes[mid].reviews || {};
        state.personalMistakes[mid].reviews[step] = !state.personalMistakes[mid].reviews[step];
        saveState();
        render();
      });
    });

    main.querySelectorAll("[data-pmclear]").forEach((btn) => {
      btn.addEventListener("click", () => {
        delete state.personalMistakes[btn.dataset.pmclear];
        saveState();
        render();
        showToast("✅ 已从我的错题本移出");
      });
    });

    const trapSearch = document.getElementById("trapSearch");
    if (trapSearch) {
      trapSearch.addEventListener("input", (e) => {
        ui.trapQuery = e.target.value;
        const pos = e.target.selectionStart;
        render();
        const nextInput = document.getElementById("trapSearch");
        if (nextInput) {
          nextInput.focus();
          nextInput.setSelectionRange(pos, pos);
        }
      });
    }
  }

  /* ---------------- Global Shell Events & Bootstrap ---------------- */
  document.querySelectorAll("[data-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      ui.tab = btn.dataset.tab;
      render();
      window.scrollTo({ top: 0, behavior: "smooth" });
    });
  });

  document.getElementById("themeBtn").addEventListener("click", () => {
    theme = theme === "dark" ? "light" : "dark";
    localStorage.setItem(THEME_KEY, theme);
    applyTheme();
  });

  document.getElementById("authBtn").addEventListener("click", openAuthModal);
  document.getElementById("closeAuthModalBtn").addEventListener("click", closeAuthModal);

  const reportModal = document.getElementById("reportModal");
  const reportText = document.getElementById("reportText");
  document.getElementById("exportBtn").addEventListener("click", () => {
    reportText.value = buildReportText();
    reportModal.classList.remove("hidden");
  });
  ["closeModalBtn", "closeModalBtn2"].forEach((id) => {
    document.getElementById(id).addEventListener("click", () => reportModal.classList.add("hidden"));
  });
  document.getElementById("copyReportBtn").addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(reportText.value);
      showToast("✅ 战报已复制，直接发给 AI 即可！");
    } catch {
      reportText.select();
      document.execCommand("copy");
      showToast("✅ 战报已复制！");
    }
  });

  applyTheme();

  fetch("data/study-data.json")
    .then((r) => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.json();
    })
    .then(async (json) => {
      DATA = json;
      const weekSelect = document.getElementById("weekSelect");
      weekSelect.innerHTML = DATA.weeks
        .map((w, i) => `<option value="${i}">${w.id.toUpperCase()}</option>`)
        .join("");
      weekSelect.addEventListener("change", () => {
        ui.weekIdx = Number(weekSelect.value);
        ui.vocabBatchIdx = 0;
        ui.listeningClipIdx = 0;
        render();
      });
      render();
      await initSupabase();
    })
    .catch((err) => {
      document.getElementById("appMain").innerHTML = `
        <div class="card">
          <h3>⚠️ 无法加载学习数据</h3>
          <p>请通过 GitHub Pages 或本地 HTTP 服务器打开本页面（不要直接双击 <code>file://</code>）。</p>
          <pre>${esc(err.message)}</pre>
        </div>
      `;
    });
})();
