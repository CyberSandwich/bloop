-- An external sign-in identity (Google, Microsoft) linked to a member. The identity is (issuer, subject): the provider's
-- stable id, never an address. Microsoft's issuer carries the tenant, so one person in two tenants is two identities.
-- email_at_link is what the provider asserted when the member linked it, for display only; hd is Google's Workspace
-- domain claim when present. The row dies with its member (AUTH-29). Additive only (ADR 0012).
CREATE TABLE IF NOT EXISTS oidc_identity (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  issuer TEXT NOT NULL, subject TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  email_at_link TEXT, hd TEXT,
  created_at INTEGER NOT NULL, last_used_at INTEGER);
CREATE UNIQUE INDEX IF NOT EXISTS idx_oidc_identity_key ON oidc_identity(issuer, subject);
CREATE INDEX IF NOT EXISTS idx_oidc_identity_user ON oidc_identity(user_id);
