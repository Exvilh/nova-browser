-- NOVA Sync. Everything readable here is random, hashed or encrypted by the client.
CREATE TABLE IF NOT EXISTS accounts (
  user TEXT PRIMARY KEY,            -- SHA-256 of the account name
  salt TEXT NOT NULL,
  iterations INTEGER NOT NULL,
  login_hash TEXT NOT NULL,         -- SHA-256 of a 256-bit derived secret
  envelope TEXT NOT NULL,           -- account key, encrypted with the password
  bytes INTEGER NOT NULL DEFAULT 0,
  created INTEGER NOT NULL
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user TEXT NOT NULL,
  expires INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS sessions_user ON sessions (user);

CREATE TABLE IF NOT EXISTS objects (
  user TEXT NOT NULL,
  id TEXT NOT NULL,
  revision TEXT NOT NULL,
  size INTEGER NOT NULL,
  PRIMARY KEY (user, id)
) WITHOUT ROWID;

-- D1 rows hold up to 2 MB, so larger objects span several.
CREATE TABLE IF NOT EXISTS chunks (
  revision TEXT NOT NULL,
  part INTEGER NOT NULL,
  data BLOB NOT NULL,
  PRIMARY KEY (revision, part)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS attempts (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  resets INTEGER NOT NULL
) WITHOUT ROWID;
