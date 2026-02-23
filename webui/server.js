/**
 * i18n-Dict-AIO WebUI Server
 * Express server providing search API and static frontend.
 */

const express = require("express");
const { Pool } = require("pg");
const path = require("path");

const app = express();
const PORT = parseInt(process.env.PORT || "3000", 10);

// PostgreSQL connection pool
const pool = new Pool({
    connectionString:
        process.env.DATABASE_URL ||
        "postgresql://postgres:postgres@db:5432/i18n_dict",
    max: 10,
});

// Serve static files
app.use(express.static(path.join(__dirname, "public")));

/**
 * GET /api/search
 * Fuzzy search across origin_name and trans_name.
 * Query params: q (search term), page (1-based), pageSize (default 20)
 */
app.get("/api/search", async (req, res) => {
    try {
        const q = (req.query.q || "").trim();
        const page = Math.max(1, parseInt(req.query.page || "1", 10));
        const pageSize = Math.min(
            100,
            Math.max(1, parseInt(req.query.pageSize || "20", 10))
        );
        const offset = (page - 1) * pageSize;

        if (!q) {
            return res.json({ data: [], total: 0, page, pageSize });
        }

        const likePattern = `%${q}%`;

        // Count total matches
        const countResult = await pool.query(
            `SELECT COUNT(*) AS total FROM dict
       WHERE origin_name ILIKE $1 OR trans_name ILIKE $1 OR modid ILIKE $1`,
            [likePattern]
        );
        const total = parseInt(countResult.rows[0].total, 10);

        // Fetch page of results, ordered by similarity
        const dataResult = await pool.query(
            `SELECT id, origin_name, trans_name, modid, key, version, curseforge
       FROM dict
       WHERE origin_name ILIKE $1 OR trans_name ILIKE $1 OR modid ILIKE $1
       ORDER BY
         GREATEST(
           similarity(origin_name, $2),
           similarity(trans_name, $2)
         ) DESC,
         id ASC
       LIMIT $3 OFFSET $4`,
            [likePattern, q, pageSize, offset]
        );

        res.json({
            data: dataResult.rows,
            total,
            page,
            pageSize,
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
