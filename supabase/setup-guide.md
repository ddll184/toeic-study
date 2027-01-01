# Supabase 免费云同步 & 多用户配置指南（约 3 分钟）

> **为什么用 Supabase？**
> - 永久免费额度（500 MB 数据库 + 50,000 月活用户），2–10 个朋友一起背 TOEIC 绰绰有余。
> - **Region 可选东京（Northeast Asia / Tokyo）**，在日本访问延迟极低、秒级同步。
> - **安全放心**：`docs/assets/config.js` 里只放公开的 `Project URL` 和 `anon` key（Supabase 官方设计给浏览器公开使用）；真正的数据隔离靠 `schema.sql` 里的 **Postgres RLS（行级安全策略）** + **关闭公开注册** 保障，陌生人既不能注册、也无法读取或修改你们的任何数据。

---

## Step 1：创建免费 Supabase 项目（1 分钟）

1. 打开 https://supabase.com 并使用 GitHub 登录。
2. 点击 **New project**：
   - **Name**：`toeic-study`
   - **Database Password**：随机生成即可（记好或不用管，前端不会用到）
   - **Region**：选择 **`Northeast Asia (Tokyo)`**（日本访问最快！）
3. 点击 **Create new project**，等待约 1 分钟初始化完成。

---

## Step 2：一键建表与开启安全策略 + 实时同步（30 秒）

1. 在左侧菜单点击 **SQL Editor** → **New query**。
2. 复制本仓库 `supabase/schema.sql` 的全部内容粘贴进去（包含双表 RLS 权限策略 + **Supabase Realtime 实时推送**）。
3. 点击右下角 **Run**（看到 `Success. No rows returned` 即成功）。
   - 如果你之前已经跑过旧版 `schema.sql`，重新完整跑一次也完全安全（脚本是幂等的），或者单独执行 `schema.sql` 最底部的 Realtime 开启语句即可。

---

## Step 3：关闭公开注册 + 给你和朋友建 2 个账号（1 分钟）

1. 左侧菜单点击 **Authentication** → **Sign In / Providers**（或 **Settings**）：
   - 关闭 **Allow new users to sign up**（防止陌生人自行注册）。
2. 左侧菜单点击 **Authentication** → **Users** → 右上角 **Add user** → **Create new user**：
   - **你的账号**：
     - Email：例如 `ddll@toeic.local`（或你的真实邮箱）
     - Password：设置一个登录密码
     - **务必勾选 `Auto Confirm User`**（这样不需要收验证邮件，立刻可登录！）
   - **朋友的账号**：
     - Email：例如 `friend@toeic.local`（你可以换成朋友的昵称，比如 `tom@toeic.local`）
     - Password：设置初始密码发给朋友
     - **务必勾选 `Auto Confirm User`**

> 💡 **小技巧**：因为网页配置了默认后缀 `toeic.local`，如果你建的是 `tom@toeic.local`，朋友在网页登录框里**直接输入短用户名 `tom` + 密码**就能登录，连 `@toeic.local` 都不用打！

---

## Step 4：填入配置并推送上线（30 秒）

1. 左侧菜单点击 **Project Settings**（左下角齿轮）：
   - 在 **Data API** 页面复制 **Project URL**（形如 `https://xxxxxx.supabase.co`）
   - 在 **API Keys** 页面复制 **Publishable key**（以 `sb_publishable_...` 开头；⚠️ **千万不要复制 `Secret keys`**！）
2. 打开本仓库 `docs/assets/config.js`，填进这两行（或直接发给 AI 导师帮你填好并推送）：
   ```js
   window.TOEIC_CONFIG = {
     supabaseUrl: "https://xxxxxx.supabase.co",
     supabaseAnonKey: "sb_publishable_...",
     usernameDomain: "toeic.local",
   };
   ```
3. 执行 `git add docs/assets/config.js && git commit -m "chore(auth): enable Supabase cloud sync" && git push`。
4. 等待 30 秒刷新 https://ddll184.github.io/toeic-study/ ，点击右上角 **「👤 登录」** 即可体验跨设备云同步 + 学习搭子进度榜！
