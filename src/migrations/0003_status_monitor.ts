export default `
    CREATE TABLE IF NOT EXISTS status_daily (
        component TEXT NOT NULL,
        day DATE NOT NULL,
        up_minutes INTEGER NOT NULL DEFAULT 0,
        down_minutes INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (component, day)
    );
    CREATE TABLE IF NOT EXISTS status_monitor (
        component TEXT PRIMARY KEY,
        last_checked TIMESTAMPTZ,
        down_since TIMESTAMPTZ,
        alerted BOOLEAN NOT NULL DEFAULT false
    );
`;
