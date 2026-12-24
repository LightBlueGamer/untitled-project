export default `
    CREATE TABLE IF NOT EXISTS account_deletion_requests (
        id BIGSERIAL PRIMARY KEY,
        player_id TEXT,
        reason TEXT,
        note TEXT,
        status TEXT NOT NULL DEFAULT 'pending'
            CHECK (status IN ('pending', 'approved', 'declined', 'cancelled', 'cleaning', 'completed')),
        message TEXT,
        reviewed_by TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
        reviewed_at TIMESTAMPTZ,
        delete_after TIMESTAMPTZ,
        blocked_at TIMESTAMPTZ,
        completed_at TIMESTAMPTZ,
        CHECK (player_id IS NOT NULL OR status IN ('declined', 'cancelled', 'completed')),
        CHECK (status <> 'approved' OR delete_after IS NOT NULL)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS account_deletion_requests_open_idx
        ON account_deletion_requests (player_id) WHERE status IN ('pending', 'approved');
    CREATE INDEX IF NOT EXISTS account_deletion_requests_player_idx ON account_deletion_requests (player_id, id DESC);
    CREATE TABLE IF NOT EXISTS mall_companions (
        instance_id BIGINT PRIMARY KEY REFERENCES companion_instances(id) ON DELETE CASCADE,
        listed_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
    );
`;
