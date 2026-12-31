/**
 * Supabase Cloud Sync Configuration (Public Client Settings)
 * ----------------------------------------------------------
 * Safe to commit to a Public GitHub repo:
 *   - Only put the public Project URL and public `anon` (publishable) key here.
 *   - NEVER put a `service_role` / secret key in frontend code!
 *   - Real security is enforced by Postgres Row Level Security (supabase/schema.sql)
 *     and disabling public sign-ups in Supabase Authentication settings.
 *
 * Leave empty to run in local guest mode until your Supabase project is ready.
 * Full 3-minute setup guide: `supabase/setup-guide.md`
 */
window.TOEIC_CONFIG = {
  supabaseUrl: "https://cesilrgpffxccicahxrg.supabase.co",
  supabaseAnonKey: "sb_publishable_L0T37nKq08z47O85V1hojw__6Nk0R5E",
  // Short usernames without `@` automatically map to `<username>@<usernameDomain>`
  usernameDomain: "toeic.local",
};
