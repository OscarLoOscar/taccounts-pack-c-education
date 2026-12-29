-- Platform database (one file shared by all companies).
-- Holds company registry, users/roles, WhatsApp group bindings, invites,
-- Dropbox connections and integration credentials.

CREATE TABLE IF NOT EXISTS companies (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  company_no TEXT,
  legal_name TEXT NOT NULL,
  display_name TEXT,
  br_number TEXT,
  address TEXT,
  phone TEXT,
  email TEXT,
  fiscal_year_start_month INTEGER NOT NULL DEFAULT 1
    CHECK (fiscal_year_start_month BETWEEN 1 AND 12),
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'disabled')),
  bank_name TEXT,
  bank_account_name TEXT,
  bank_account_number TEXT,
  fps_id TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  phone_e164 TEXT,
  email TEXT,
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'disabled')),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS company_users (
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'disabled')),
  created_at TEXT NOT NULL,
  PRIMARY KEY (company_id, user_id)
);

CREATE TABLE IF NOT EXISTS company_channels (
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  channel TEXT NOT NULL,
  account_id TEXT NOT NULL,
  phone_e164 TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL,
  PRIMARY KEY (channel, account_id)
);

CREATE TABLE IF NOT EXISTS platform_audit (
  id TEXT PRIMARY KEY,
  actor_user_id TEXT,
  action TEXT NOT NULL,
  company_id TEXT,
  payload_json TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS user_invites (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  phone_e164 TEXT NOT NULL,
  name TEXT,
  role TEXT NOT NULL,
  token TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'accepted', 'revoked', 'expired')),
  invited_by TEXT,
  expires_at TEXT NOT NULL,
  accepted_at TEXT,
  revoked_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS group_bindings (
  id TEXT PRIMARY KEY,
  channel TEXT NOT NULL DEFAULT 'whatsapp',
  account_id TEXT NOT NULL,
  group_jid TEXT NOT NULL,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  label TEXT,
  customer_name TEXT,
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'paused', 'disabled')),
  onboarding_prompted_at TEXT,
  onboarding_completed_at TEXT,
  invite_url TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (channel, account_id, group_jid)
);

CREATE TABLE IF NOT EXISTS group_roles (
  id TEXT PRIMARY KEY,
  channel TEXT NOT NULL DEFAULT 'whatsapp',
  account_id TEXT NOT NULL,
  group_jid TEXT NOT NULL DEFAULT '',
  external_id TEXT NOT NULL,
  phone_e164 TEXT,
  display_name TEXT,
  role TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'disabled')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (channel, account_id, group_jid, external_id)
);

CREATE TABLE IF NOT EXISTS dropbox_connections (
  company_id TEXT PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
  dropbox_account_id TEXT NOT NULL,
  encrypted_refresh_token TEXT NOT NULL,
  root_path TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  connected_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS company_integrations (
  company_id TEXT PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
  provider TEXT NOT NULL DEFAULT 'flowauto',
  base_url TEXT NOT NULL,
  external_company_code TEXT,
  remote_company_id TEXT,
  key_id TEXT NOT NULL,
  secret_encrypted TEXT NOT NULL,
  webhook_url TEXT,
  notify_account TEXT NOT NULL DEFAULT 'test01',
  notify_target TEXT,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  require_approval INTEGER NOT NULL DEFAULT 0 CHECK (require_approval IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_companies_company_no ON companies(company_no);
CREATE INDEX IF NOT EXISTS idx_users_phone ON users(phone_e164);
CREATE INDEX IF NOT EXISTS idx_company_users_company ON company_users(company_id);
CREATE INDEX IF NOT EXISTS idx_company_channels_company ON company_channels(company_id);
CREATE INDEX IF NOT EXISTS idx_platform_audit_action ON platform_audit(action, created_at);
CREATE INDEX IF NOT EXISTS idx_platform_audit_company ON platform_audit(company_id, created_at);
CREATE INDEX IF NOT EXISTS idx_user_invites_company ON user_invites(company_id, status);
CREATE INDEX IF NOT EXISTS idx_group_bindings_company ON group_bindings(company_id);
CREATE INDEX IF NOT EXISTS idx_group_roles_lookup ON group_roles(account_id, group_jid, external_id);
