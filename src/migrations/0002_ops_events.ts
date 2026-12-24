export default `
    CREATE TABLE IF NOT EXISTS ops_events (
        id BIGSERIAL PRIMARY KEY,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        source TEXT NOT NULL,
        kind TEXT NOT NULL,
        level TEXT NOT NULL DEFAULT 'info' CHECK (level IN ('info', 'error')),
        title TEXT NOT NULL,
        body TEXT NOT NULL DEFAULT '',
        push BOOLEAN GENERATED ALWAYS AS (level = 'error' OR kind IN ('guild_join', 'vote', 'test')) STORED,
        pushed_at TIMESTAMPTZ
    );
    CREATE INDEX IF NOT EXISTS ops_events_unpushed ON ops_events (id) WHERE push AND pushed_at IS NULL;
    CREATE TABLE IF NOT EXISTS ops_push_subscriptions (
        endpoint TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        p256dh TEXT NOT NULL,
        auth TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
`;
