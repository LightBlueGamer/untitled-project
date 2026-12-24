export default `
    CREATE TABLE IF NOT EXISTS casino_cashback (
        user_id TEXT NOT NULL,
        day DATE NOT NULL,
        net_loss BIGINT NOT NULL DEFAULT 0,
        rate DOUBLE PRECISION NOT NULL,
        paid_amount BIGINT,
        paid_at TIMESTAMPTZ,
        PRIMARY KEY (user_id, day)
    );
    CREATE INDEX IF NOT EXISTS casino_cashback_unpaid_idx ON casino_cashback (day) WHERE paid_at IS NULL;
`;
