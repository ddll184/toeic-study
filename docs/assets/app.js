(() => {
  const STORAGE_KEY = "toeic_2027_state_v1";
  const SPEEDS = [0.8, 0.9, 1.0, 1.1, 1.2];

  let DATA = null;
  let state = loadState();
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
    notesSub: "mistakes",
    mistakeTag: "all",
    trapQuery: "",
  };

  function loadState() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}");
      return {
        theme: saved.theme || (window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"),
        masteredWords: saved.masteredWords || {},
        hardWords: saved.hardWords || {},
        checkedTasks: saved.checkedTasks || {},
        quizAnswers: saved.quizAnswers || {},
        mistakeReviews: saved.mistakeReviews || {},
      };
    } catch {
      return {
        theme: "light",
        masteredWords: {},
        hardWords: {},
        checkedTasks: {},
        quizAnswers: {},
        mistakeReviews: {},
      };
    }
  }

  function saveState() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  }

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

  function showToast(msg) {
    const el = document.getElementById("toast");
    el.textContent = msg;
    el.classList.remove("hidden");
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => el.classList.add("hidden"), 2200);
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
    activeCue: null, // if non-null, stop or loop within [start, end]
    loop: false,
    speedIdx: 2, // 1.0x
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
    if (target) {
      target.classList.add("playing-now");
    }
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

  /* ---------------- Helpers ---------------- */
  function currentWeek() {
    return DATA.weeks[ui.weekIdx] || DATA.weeks[0];
  }

  function applyTheme() {
    document.documentElement.setAttribute("data-theme", state.theme);
  }

  /* ---------------- Render: Dashboard ---------------- */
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

    return `
      <div class="grid-stats">
        <div class="stat-box">
          <div class="stat-label">当前校准基准</div>
          <div class="stat-val">400–450</div>
          <div class="stat-sub">首考 600+ · 二考 730–800</div>
        </div>
        <div class="stat-box">
          <div class="stat-label">本周词汇掌握（本机）</div>
          <div class="stat-val">${masteredInWeek} / ${allWeekWords.length}</div>
          <div class="progress-track"><div class="progress-fill" style="width:${vocabPct}%"></div></div>
        </div>
        <div class="stat-box">
          <div class="stat-label">本周任务打卡</div>
          <div class="stat-val">${doneTasks} / ${totalTasks}</div>
          <div class="progress-track"><div class="progress-fill" style="width:${taskPct}%"></div></div>
        </div>
        <div class="stat-box">
          <div class="stat-label">错题本待复习</div>
          <div class="stat-val">${DATA.mistakes.length} 组</div>
          <div class="stat-sub">仓库更新：${esc(d.lastUpdated)}</div>
        </div>
      </div>

      <div class="card">
        <div class="card-title">
          <span>🚀 通勤快捷入口（${esc(week.id.toUpperCase())}）</span>
        </div>
        <div class="toolbar" style="margin-bottom:0">
          <button class="btn btn-primary" data-jump="vocab">🎧 听词磨耳朵</button>
          <button class="btn btn-soft" data-jump="listening">👂 盲听 Part 1/2</button>
          <button class="btn btn-soft" data-jump="practice">✍️ 在线刷 Part 5/7</button>
          <button class="btn btn-amber" data-jump="notes">⚠️ 日语避坑速查</button>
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
        <div class="card-title"><span>🎯 2027 全年里程碑</span></div>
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

  /* ---------------- Render: Practice (Part 5 & Part 7) ---------------- */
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
                    : `<span class="pill pill-red">❌ 选了 ${esc(picked)} · 正确 ${esc(q.answer)}</span>`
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

  /* ---------------- Render: Notes (Mistakes + JP Traps + Cheatsheet) ---------------- */
  function renderNotes() {
    const tabsHtml = `
      <div class="subtabs">
        <button class="subtab ${ui.notesSub === "mistakes" ? "active" : ""}" data-notes-sub="mistakes">📕 错题本 (${DATA.mistakes.length})</button>
        <button class="subtab ${ui.notesSub === "traps" ? "active" : ""}" data-notes-sub="traps">⚠️ 日语避坑清单</button>
        <button class="subtab ${ui.notesSub === "grammar" ? "active" : ""}" data-notes-sub="grammar">⚡ Part 5 速查</button>
      </div>
    `;

    if (ui.notesSub === "mistakes") {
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
                <div class="card-title">
                  <span>${esc(m.header)}</span>
                </div>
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

    const lines = [
      `【TOEIC 网页打卡战报】${today} | ${week.id.toUpperCase()}`,
      `- 词汇掌握：${mastered.length}/${allWords.length}${mastered.length ? `（${mastered.join(", ")}）` : ""}`,
      `- 标记难词：${hard.length ? hard.join(", ") : "无"}`,
      `- Part 2 听力：${p2Line}`,
      `- Part 5 语法：${fmtQuiz(p5)}`,
      `- Part 7 阅读：${fmtQuiz(p7)}`,
      ``,
      `请帮我把本次打卡更新到 progress/study-log.md、progress/dashboard.md，并将错题记入 mistake-notebook.md！`,
    ];
    return lines.join("\n");
  }

  /* ---------------- Main Render & Event Delegation ---------------- */
  function render() {
    document.querySelectorAll("[data-tab]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.tab === ui.tab);
    });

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

    // Dashboard jump buttons & task checkboxes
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

    // Vocab batch switching & controls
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

    // Listening events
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

    // Quiz answer buttons (Part 2 / Part 5 / Part 7)
    main.querySelectorAll("[data-quiz-key]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const key = btn.dataset.quizKey;
        state.quizAnswers[key] = btn.dataset.quizOpt;
        saveState();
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

    // Notes events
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
    state.theme = state.theme === "dark" ? "light" : "dark";
    saveState();
    applyTheme();
  });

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
    .then((json) => {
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
