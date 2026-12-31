# 2027 TOEIC L&R Study Hub (目标 730–800)

> 一名在日车载软件工程师的 2027 年英语重启计划：以 **GitHub 仓库 + AI 导师** 为核心，每周 6–8 小时高 ROI 推进，从零散记忆（~450）稳步冲向 **TOEIC L&R 730–800**。

## 目标与核心节点

| 项目 | 设定 |
| :--- | :--- |
| **当前基准（预估）** | 400–500（大学四六级底子，工作后长期使用日语导致遗忘） |
| **里程碑 1（2027 年 6–7 月首考）** | **600–650+**（完成英语唤醒，打通基础词汇、核心语法与短对话） |
| **里程碑 2（2027 年 11–12 月二考）** | **730–800**（保底 730，冲刺 780–800；L 400–430 / R 330–370） |
| **周学习节奏** | 工作日 30–45 min/天 + 周末 1.5–2 h/天（周均 6–8 h，全年 ~350–420 h） |
| **学习模式** | 本仓库 Markdown 资料 + AI 交互式带练 + 自动更新进度 + 模考阶段配合官方题集 |

---

## 在线学习网页（GitHub Pages + 多人组队云同步）

- **在线访问地址**：`https://ddll184.github.io/toeic-study/`
- **核心功能**：手机通勤一键磨耳朵（美音→英音→中文→短语连播 + 点击单字精准发声 + 0.8x–1.2x 倍速/单句循环）、Part 1/2 盲听模式、Part 5/7 即时判分、**分账号自动错题本** & 日语避坑清单、以及「一键复制今日战报」回传给 AI 导师同步进度。
- **朋友一起学（邀请制云同步）**：教材由仓库维护者统一更新；按 [supabase/setup-guide.md](./supabase/setup-guide.md) 3 分钟配置免费 Supabase 后，你和朋友各自用邀请账号登录，即可**跨设备自动同步进度**并在看板查看**「🤝 学习搭子进度榜」**（各自错题细节由数据库 RLS 严格隔离私密）。
- **手机端类 App 体验**：iOS Safari 点击「分享 → 添加到主屏幕」，即可像原生 App 一样全屏打开通勤学习。

---

## 目录导航

- **[docs/](./docs/)** — GitHub Pages 在线学习网页（含 `audio/` 真人级神经语音 MP3、`assets/config.js` 云同步配置）
- **[supabase/](./supabase/)** — 免费云端多账号数据库脚本（`schema.sql`）与 3 分钟配置指南（`setup-guide.md`）
- **[AGENTS.md](./AGENTS.md)** — AI 导师规则（换电脑克隆仓库后打开 Antigravity 即可无缝续学）
- **[plan/2027-roadmap.md](./plan/2027-roadmap.md)** — 2027 全年四阶段备考路线图与日本考位报名指南
- **[progress/dashboard.md](./progress/dashboard.md)** — 当前进度看板（阶段、周数、学时、里程碑）
- **[progress/study-log.md](./progress/study-log.md)** — 每日学习打卡记录
- **[progress/score-history.csv](./progress/score-history.csv)** — 模考与正式考试分数追踪表
- **[notes/vocabulary/core-600.md](./notes/vocabulary/core-600.md)** — 第一阶段核心高频词汇库
- **[notes/vocabulary/jp-en-traps.md](./notes/vocabulary/jp-en-traps.md)** — 留日工程师专属：和制英语与カタカナ发音避坑清单
- **[notes/grammar/part5-cheatsheet.md](./notes/grammar/part5-cheatsheet.md)** — Part 5 高频语法速查表
- **[notes/mistakes/mistake-notebook.md](./notes/mistakes/mistake-notebook.md)** — 个人错题本（带艾宾浩斯复习标记）
- **[practice/diagnostic/2027-01-baseline-test.md](./practice/diagnostic/2027-01-baseline-test.md)** — 15 分钟快速摸底自测卷
- **[practice/weeks/week-01/](./practice/weeks/week-01/)** — 第 1 周完整学习包
- **[scripts/generate_audio.py](./scripts/generate_audio.py)** — 跨平台（macOS / Windows）多口音听力 & 双语背词音频生成工具（默认使用 `edge-tts` 神经语音，自动输出 `docs/audio/` 与 `timestamps.json`）
- **[scripts/build_site.py](./scripts/build_site.py)** — 零依赖静态网页数据构建脚本（将 Markdown 讲义、错题本与音频时间戳编译为 `docs/data/study-data.json`）

---

## 日常使用方式（常用口令）

打开本仓库直接对 AI 导师说：

- **「做摸底测试」**：先用 15 分钟完成 `practice/diagnostic/2027-01-baseline-test.md` 并校准首月起点
- **「今天学习」**：按今天是工作日/周末，自动拉取旧词复习 + 今日任务并互动带练
- **「批改答案」**：自动批改、讲解错题、记入错题本并更新进度看板
- **「周复盘」**：总结本周投入与薄弱环节，动态生成下一周学习包
- **「同步进度」**：整理变更并执行 `git commit` & `git push`

---

## 多电脑同步指南

```bash
# 1. 开始学习前（在另一台电脑上拉取最新进度）
git pull

# 2. 结束学习后（提交当天记录与错题本）
git add .
git commit -m "study(week-01): complete day 1 practice"
git push
```

> 网页版音频已直接存放在 `docs/audio/` 中随仓库一起同步，换到 Windows 电脑克隆后即可直接本地或在线播放。
> 后续新增学习周（如 Week 2）后，只需运行两步即可更新音频与网页：
> ```bash
> # 1. 生成真人级多口音音频 + 精确时间戳（macOS / Windows 通用）
> uv run --with edge-tts python scripts/generate_audio.py practice/weeks/week-01/vocab-and-grammar.md
> uv run --with edge-tts python scripts/generate_audio.py practice/weeks/week-01/reading-listening.md
>
> # 2. 编译网页数据（纯 Python 标准库，零 Node.js 依赖）
> python scripts/build_site.py
>
> # 本地预览网页（可选）：
> python -m http.server 8000 -d docs
> ```
> （Windows 如需最自然的词间停顿衔接，可选运行一次 `winget install Gyan.FFmpeg` 安装 `ffmpeg`。）
