const columns = `
        hour TIMESTAMPTZ PRIMARY KEY,
        first_at TIMESTAMPTZ NOT NULL,
        minutes BIGINT NOT NULL,
        data BYTEA NOT NULL,
        checksum TEXT NOT NULL
`;

export default `
    CREATE TABLE IF NOT EXISTS item_probability_blocks (${columns});
    CREATE TABLE IF NOT EXISTS item_probability_block_copies (${columns});
    ALTER TABLE item_probability_blocks ALTER COLUMN data SET STORAGE EXTERNAL;
    ALTER TABLE item_probability_block_copies ALTER COLUMN data SET STORAGE EXTERNAL;
`;
