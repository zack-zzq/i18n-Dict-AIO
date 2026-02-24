/**
 * i18n-Dict-AIO WebUI Server
 * Express server providing search API, column filter API, and static frontend.
 */

const express = require("express");
const { Pool } = require("pg");
const path = require("path");
const compression = require("compression");

const app = express();
const PORT = parseInt(process.env.PORT || "3000", 10);

// Enable gzip/deflate compression for all responses
app.use(compression());

// PostgreSQL connection pool
const pool = new Pool({
    connectionString:
        process.env.DATABASE_URL ||
        "postgresql://postgres:postgres@db:5432/i18n_dict",
    max: 10,
});

// Serve static files (etag for cache validation, no aggressive caching)
app.use(express.static(path.join(__dirname, "public"), {
    etag: true,
    lastModified: true,
    maxAge: 0,
}));

/**
 * GET /api/search
 * Returns ALL matching rows for client-side filtering and pagination.
 * Query params: q (search term)
 */
app.get("/api/search", async (req, res) => {
    try {
        const q = (req.query.q || "").trim();

        if (!q) {
            return res.json({ data: [], total: 0 });
        }

        const likePattern = `%${q}%`;
        const startsWithPattern = `${q}%`;

        const result = await pool.query(
            `SELECT id, origin_name, trans_name, modid, key, version, curseforge
             FROM dict
             WHERE origin_name ILIKE $1 OR trans_name ILIKE $1 OR modid ILIKE $1
             ORDER BY
               CASE
                 WHEN origin_name ILIKE $2 OR trans_name ILIKE $2 THEN 0
                 WHEN origin_name ILIKE $1 OR trans_name ILIKE $1 THEN 1
                 ELSE 2
               END,
               id ASC`,
            [likePattern, startsWithPattern]
        );

        res.json({
            data: result.rows,
            total: result.rows.length,
        });
    } catch (err) {
        console.error("Search error:", err);
        res.status(500).json({ error: "Internal server error" });
    }
});

/**
 * GET /api/stats
 * Return summary statistics about the dictionary.
 */
app.get("/api/stats", async (req, res) => {
    try {
        const statsResult = await pool.query(`
      SELECT
        COUNT(*)::int AS total_entries,
        COUNT(DISTINCT modid)::int AS total_mods,
        COUNT(DISTINCT version)::int AS total_versions
      FROM dict
    `);

        const metaResult = await pool.query(
            "SELECT release_tag, synced_at FROM sync_metadata WHERE id = 1"
        );

        const stats = statsResult.rows[0];
        const meta = metaResult.rows[0] || {};

        res.json({
            totalEntries: stats.total_entries,
            totalMods: stats.total_mods,
            totalVersions: stats.total_versions,
            releaseTag: meta.release_tag || null,
            syncedAt: meta.synced_at || null,
        });
    } catch (err) {
        console.error("Stats error:", err);
        res.status(500).json({ error: "Internal server error" });
    }
});

// Health check
app.get("/api/health", (req, res) => {
    res.json({ status: "ok" });
});

app.listen(PORT, "0.0.0.0", () => {
    console.log(`i18n-Dict WebUI listening on port ${PORT}`);
});
