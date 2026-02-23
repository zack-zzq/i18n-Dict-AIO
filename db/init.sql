-- Enable pg_trgm extension for fuzzy search
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- Main dictionary table (mirrors upstream SQLite schema)
CREATE TABLE IF NOT EXISTS dict (
    id          SERIAL PRIMARY KEY,
    origin_name TEXT NOT NULL,
    trans_name  TEXT NOT NULL,
    modid       TEXT NOT NULL,
    key         TEXT NOT NULL,
    version     TEXT NOT NULL,
    curseforge  TEXT NOT NULL
);

-- GIN trigram indexes for fuzzy search on origin_name and trans_name
CREATE INDEX IF NOT EXISTS idx_dict_origin_trgm ON dict USING GIN (origin_name gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_dict_trans_trgm ON dict USING GIN (trans_name gin_trgm_ops);

-- B-tree indexes for exact/filter queries
CREATE INDEX IF NOT EXISTS idx_dict_modid ON dict (modid);
CREATE INDEX IF NOT EXISTS idx_dict_version ON dict (version);

-- Sync metadata table (single-row) to track the currently synced release
CREATE TABLE IF NOT EXISTS sync_metadata (
    id          INTEGER PRIMARY KEY DEFAULT 1,
    release_tag TEXT,
    synced_at   TIMESTAMPTZ,
    CONSTRAINT single_row CHECK (id = 1)
);

-- Insert default row
INSERT INTO sync_metadata (id, release_tag, synced_at)
VALUES (1, NULL, NULL)
ON CONFLICT (id) DO NOTHING;
