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

// Serve static files with cache headers (1 hour)
app.use(express.static(path.join(__dirname, "public"), {
    maxAge: '1h',
    etag: true,
}));

// --- Allowed filter columns (whitelist to prevent SQL injection) ---
const ALLOWED_FILTER_COLUMNS = [
    "origin_name",
    "trans_name",
    "modid",
    "key",
    "version",
];

/**
 * Parse filter parameters from request query.
 * Filter params are named filter_<column> and contain a JSON array of allowed values.
 * Returns { conditions: string[], params: any[], nextParamIndex: number }
 */
function parseFilters(query, startParamIndex) {
    const conditions = [];
    const params = [];
    let idx = startParamIndex;

    for (const col of ALLOWED_FILTER_COLUMNS) {
        const raw = query[`filter_${col}`];
        if (!raw) continue;

        try {
            const values = JSON.parse(raw);
            if (!Array.isArray(values) || values.length === 0) continue;

            // Use ANY($N) with an array parameter for efficient IN matching
            conditions.push(`${col} = ANY($${idx})`);
            params.push(values);
            idx++;
        } catch {
            // Ignore malformed filter values
        }
    }

    return { conditions, params, nextParamIndex: idx };
}

/**
 * GET /api/search
 * Fuzzy search across origin_name and trans_name.
 * Query params: q (search term), page (1-based), pageSize (default 20)
 * Optional filter params: filter_origin_name, filter_trans_name, filter_modid, filter_key, filter_version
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
        const startsWithPattern = `${q}%`;

        // Build WHERE clause
        let whereParts = [
            "(origin_name ILIKE $1 OR trans_name ILIKE $1 OR modid ILIKE $1)",
        ];
        let queryParams = [likePattern];

        // Parse column filters (start at param index 2 since $1 is likePattern)
        const filters = parseFilters(req.query, 2);
        if (filters.conditions.length > 0) {
            whereParts = whereParts.concat(filters.conditions);
            queryParams = queryParams.concat(filters.params);
        }

        const whereClause = whereParts.join(" AND ");
        const nextIdx = filters.nextParamIndex;

        // Run capped count + data queries in parallel for maximum speed
        const COUNT_CAP = 10001;

        const countQuery = pool.query(
            `SELECT COUNT(*) AS total FROM (
               SELECT 1 FROM dict WHERE ${whereClause} LIMIT ${COUNT_CAP}
             ) sub`,
            queryParams
        );

        const dataQuery = pool.query(
            `SELECT id, origin_name, trans_name, modid, key, version, curseforge
             FROM dict
             WHERE ${whereClause}
             ORDER BY
               CASE
                 WHEN origin_name ILIKE $${nextIdx} OR trans_name ILIKE $${nextIdx} THEN 0
                 WHEN origin_name ILIKE $${nextIdx + 1} OR trans_name ILIKE $${nextIdx + 1} THEN 1
                 ELSE 2
               END,
               id ASC
             LIMIT $${nextIdx + 2} OFFSET $${nextIdx + 3}`,
            [...queryParams, startsWithPattern, likePattern, pageSize, offset]
        );

        const [countResult, dataResult] = await Promise.all([countQuery, dataQuery]);
        const total = parseInt(countResult.rows[0].total, 10);

        res.json({
            data: dataResult.rows,
            total,
            totalCapped: total >= COUNT_CAP,
            page,
            pageSize,
        });
    } catch (err) {
        console.error("Search error:", err);
        res.status(500).json({ error: "Internal server error" });
    }
});

/**
 * GET /api/filter-values
 * Returns distinct values and their counts for a given column,
 * optionally filtered by the current search query and other active filters.
 * Query params: column (required), q (optional search term),
 *   and optional filter_<col> for cross-filter context.
 */
app.get("/api/filter-values", async (req, res) => {
    try {
        const column = (req.query.column || "").trim();

        // Validate column name against whitelist
        if (!ALLOWED_FILTER_COLUMNS.includes(column)) {
            return res.status(400).json({ error: "Invalid column name" });
        }

        const q = (req.query.q || "").trim();

        let whereParts = [];
        let queryParams = [];
        let paramIdx = 1;

        // Apply search query filter (same as search endpoint)
        if (q) {
            const likePattern = `%${q}%`;
            whereParts.push(
                `(origin_name ILIKE $${paramIdx} OR trans_name ILIKE $${paramIdx} OR modid ILIKE $${paramIdx})`
            );
            queryParams.push(likePattern);
            paramIdx++;
        }

        // Apply other column filters (cross-filtering: exclude the target column itself)
        for (const col of ALLOWED_FILTER_COLUMNS) {
            if (col === column) continue;
            const raw = req.query[`filter_${col}`];
            if (!raw) continue;

            try {
                const values = JSON.parse(raw);
                if (!Array.isArray(values) || values.length === 0) continue;

                whereParts.push(`${col} = ANY($${paramIdx})`);
                queryParams.push(values);
                paramIdx++;
            } catch {
                // Ignore malformed
            }
        }

        const whereClause =
            whereParts.length > 0 ? "WHERE " + whereParts.join(" AND ") : "";

        const result = await pool.query(
            `SELECT ${column} AS value, COUNT(*)::int AS count
       FROM dict
       ${whereClause}
       GROUP BY ${column}
       ORDER BY count DESC, ${column} ASC
       LIMIT 500`,
            queryParams
        );

        res.json({
            column,
            values: result.rows,
        });
    } catch (err) {
        console.error("Filter values error:", err);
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
