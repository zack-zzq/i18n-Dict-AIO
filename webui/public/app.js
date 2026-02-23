/**
 * i18n-Dict AIO — Frontend Application
 * Handles search, pagination, stats, and keyboard shortcuts.
 */

(function () {
    "use strict";

    // --- DOM refs ---
    const searchInput = document.getElementById("searchInput");
    const searchSpinner = document.getElementById("searchSpinner");
    const searchKbd = document.getElementById("searchKbd");
    const searchHint = document.getElementById("searchHint");
    const resultsSection = document.getElementById("resultsSection");
    const resultsBody = document.getElementById("resultsBody");
    const resultsCount = document.getElementById("resultsCount");
    const pagination = document.getElementById("pagination");
    const emptyState = document.getElementById("emptyState");
    const pageSizeSelect = document.getElementById("pageSizeSelect");

    // Stat elements
    const statEntries = document.getElementById("statEntries");
    const statMods = document.getElementById("statMods");
    const statSync = document.getElementById("statSync");

    // --- State ---
    let currentQuery = "";
    let currentPage = 1;
    let currentPageSize = 20;
    let debounceTimer = null;
    let abortController = null;

    // --- Init ---
    loadStats();
    searchInput.focus();

    // --- Events ---
    searchInput.addEventListener("input", () => {
        clearTimeout(debounceTimer);
        debounceTimer = setTimeout(() => {
            const q = searchInput.value.trim();
            if (q !== currentQuery) {
                currentQuery = q;
                currentPage = 1;
                performSearch();
            }
        }, 300);
    });

    pageSizeSelect.addEventListener("change", () => {
        currentPageSize = parseInt(pageSizeSelect.value, 10);
        currentPage = 1;
        performSearch();
    });

    // Keyboard shortcut: "/" to focus search
    document.addEventListener("keydown", (e) => {
        if (e.key === "/" && document.activeElement !== searchInput) {
            e.preventDefault();
            searchInput.focus();
            searchInput.select();
        }
        if (e.key === "Escape" && document.activeElement === searchInput) {
            searchInput.blur();
        }
    });

    // Hide kbd hint when focused
    searchInput.addEventListener("focus", () => {
        searchKbd.style.display = "none";
    });
    searchInput.addEventListener("blur", () => {
        if (!searchInput.value) searchKbd.style.display = "";
    });

    // --- API calls ---

    async function loadStats() {
        try {
            const resp = await fetch("/api/stats");
            const data = await resp.json();

            statEntries.querySelector("span").textContent = formatNumber(
                data.totalEntries
            );
            statMods.querySelector("span").textContent = formatNumber(
                data.totalMods
            );

            if (data.syncedAt) {
                const d = new Date(data.syncedAt);
                statSync.querySelector("span").textContent = formatRelativeTime(d);
                statSync.title = `Release: ${data.releaseTag || "—"}\n同步于: ${d.toLocaleString("zh-CN")}`;
            }
        } catch (err) {
            console.error("Failed to load stats:", err);
        }
    }

    async function performSearch() {
        if (!currentQuery) {
            resultsSection.style.display = "none";
            emptyState.style.display = "none";
            searchHint.style.display = "";
            return;
        }

        searchHint.style.display = "none";

        // Cancel previous request
        if (abortController) abortController.abort();
        abortController = new AbortController();

        searchSpinner.classList.add("active");

        try {
            const params = new URLSearchParams({
                q: currentQuery,
                page: currentPage,
                pageSize: currentPageSize,
            });
            const resp = await fetch(`/api/search?${params}`, {
                signal: abortController.signal,
            });
            const data = await resp.json();

            renderResults(data);
        } catch (err) {
            if (err.name !== "AbortError") {
                console.error("Search error:", err);
            }
        } finally {
            searchSpinner.classList.remove("active");
        }
    }

    // --- Rendering ---

    function renderResults(data) {
        const { data: rows, total, page, pageSize } = data;

        if (total === 0) {
            resultsSection.style.display = "none";
            emptyState.style.display = "";
            return;
        }

        emptyState.style.display = "none";
        resultsSection.style.display = "";

        // Count
        const start = (page - 1) * pageSize + 1;
        const end = Math.min(page * pageSize, total);
        resultsCount.textContent = `显示 ${formatNumber(start)}–${formatNumber(end)}，共 ${formatNumber(total)} 条结果`;

        // Table body
        resultsBody.innerHTML = "";
        for (const row of rows) {
            const tr = document.createElement("tr");
            tr.innerHTML = `
        <td class="cell-origin">${escapeHtml(row.origin_name)}</td>
        <td class="cell-trans">${escapeHtml(row.trans_name)}</td>
        <td class="cell-modid">${escapeHtml(row.modid)}</td>
        <td class="cell-key hide-mobile" title="${escapeHtml(row.key)}">${escapeHtml(row.key)}</td>
        <td class="cell-version"><span class="version-badge">${escapeHtml(row.version)}</span></td>
      `;
            resultsBody.appendChild(tr);
        }

        // Pagination
        renderPagination(total, page, pageSize);
    }

    function renderPagination(total, page, pageSize) {
        const totalPages = Math.ceil(total / pageSize);
        pagination.innerHTML = "";

        if (totalPages <= 1) return;

        // Prev button
        addPageBtn("«", page - 1, page <= 1);

        // Page numbers with ellipsis
        const pages = getPageNumbers(page, totalPages);
        for (const p of pages) {
            if (p === "...") {
                const span = document.createElement("span");
                span.className = "page-ellipsis";
                span.textContent = "…";
                pagination.appendChild(span);
            } else {
                addPageBtn(String(p), p, false, p === page);
            }
        }

        // Next button
        addPageBtn("»", page + 1, page >= totalPages);
    }

    function addPageBtn(label, targetPage, disabled, active) {
        const btn = document.createElement("button");
        btn.className = "page-btn" + (active ? " active" : "");
        btn.textContent = label;
        btn.disabled = disabled;
        if (!disabled && !active) {
            btn.addEventListener("click", () => {
                currentPage = targetPage;
                performSearch();
                window.scrollTo({ top: 0, behavior: "smooth" });
            });
        }
        pagination.appendChild(btn);
    }

    function getPageNumbers(current, total) {
        if (total <= 7) {
            return Array.from({ length: total }, (_, i) => i + 1);
        }
        const pages = [];
        pages.push(1);
        if (current > 3) pages.push("...");

        const start = Math.max(2, current - 1);
        const end = Math.min(total - 1, current + 1);
        for (let i = start; i <= end; i++) pages.push(i);

        if (current < total - 2) pages.push("...");
        pages.push(total);
        return pages;
    }

    // --- Utilities ---

    function escapeHtml(str) {
        const div = document.createElement("div");
        div.textContent = str || "";
        return div.innerHTML;
    }

    function formatNumber(n) {
        return Number(n).toLocaleString("zh-CN");
    }

    function formatRelativeTime(date) {
        const now = Date.now();
        const diff = now - date.getTime();
        const mins = Math.floor(diff / 60000);
        if (mins < 1) return "刚刚同步";
        if (mins < 60) return `${mins} 分钟前`;
        const hours = Math.floor(mins / 60);
        if (hours < 24) return `${hours} 小时前`;
        const days = Math.floor(hours / 24);
        if (days < 30) return `${days} 天前`;
        return date.toLocaleDateString("zh-CN");
    }
})();
