-- The profile names one existing owner. It grants no rights and contains no password.
CREATE TABLE IF NOT EXISTS desktop_login_profile (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    login_id text CHECK (char_length(login_id) BETWEEN 3 AND 32)
);
INSERT INTO desktop_login_profile(singleton) VALUES(true) ON CONFLICT DO NOTHING;

-- Do not include these authorizations in an export or a recovery. The last
-- refresh proof is only accepted for logout racing a rotation, never for login.
CREATE TABLE IF NOT EXISTS desktop_sessions (
    id uuid PRIMARY KEY,
    device_hash text NOT NULL UNIQUE CHECK (device_hash ~ '^[a-f0-9]{64}$'),
    access_hash text NOT NULL UNIQUE CHECK (access_hash ~ '^[a-f0-9]{64}$'),
    refresh_hash text CHECK (refresh_hash ~ '^[a-f0-9]{64}$'),
    prior_refresh_hash text CHECK (prior_refresh_hash ~ '^[a-f0-9]{64}$'),
    created_at timestamptz NOT NULL,
    last_used_at timestamptz NOT NULL,
    expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS desktop_session_expiry ON desktop_sessions(expires_at);
