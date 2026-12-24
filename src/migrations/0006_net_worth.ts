export default `
    CREATE TABLE IF NOT EXISTS player_daily_worth (
        player_id TEXT NOT NULL,
        day DATE NOT NULL,
        wallet NUMERIC NOT NULL,
        items NUMERIC NOT NULL,
        companions NUMERIC NOT NULL,
        base_money NUMERIC NOT NULL,
        base_items NUMERIC NOT NULL,
        base_companions NUMERIC NOT NULL,
        total_experience NUMERIC NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY (player_id, day)
    );
    CREATE TABLE IF NOT EXISTS weekly_recaps (
        week_start DATE PRIMARY KEY,
        sent_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
`;
