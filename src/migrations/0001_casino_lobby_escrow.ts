export default `
    CREATE TABLE IF NOT EXISTS casino_lobby_escrow (
        lobby_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        amount NUMERIC NOT NULL CHECK (amount > 0),
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY (lobby_id, user_id)
    )
`;
