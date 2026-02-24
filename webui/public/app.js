/**
 * i18n-Dict AIO — Frontend Application
 * Handles search, client-side filtering, pagination, stats, and keyboard shortcuts.
 * All filtering and pagination happens locally on data fetched from the server.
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

    // Filter elements
    const filterDropdown = document.getElementById("filterDropdown");
    const filterDropdownTitle = document.getElementById("filterDropdownTitle");
    const filterDropdownClose = document.getElementById("filterDropdownClose");
    const filterSearchInput = document.getElementById("filterSearchInput");
    const filterSelectAll = document.getElementById("filterSelectAll");
    const filterDeselectAll = document.getElementById("filterDeselectAll");
    const filterOptionsList = document.getElementById("filterOptionsList");
    const filterApplyBtn = document.getElementById("filterApplyBtn");
    const filterClearBtn = document.getElementById("filterClearBtn");
    const activeFiltersBar = document.getElementById("activeFiltersBar");
    const activeFiltersList = document.getElementById("activeFiltersList");
    const clearAllFiltersBtn = document.getElementById("clearAllFiltersBtn");

    // --- Column label map ---
    const COLUMN_LABELS = {
        origin_name: "英文原文",
        trans_name: "中文译文",
        modid: "模组 ID",
        key: "Translation Key",
        version: "版本",
    };

    // --- State ---
    let currentQuery = "";
    let currentPage = 1;
    let currentPageSize = 20;
    let debounceTimer = null;
    let abortController = null;

    // All rows from the last server search (full dataset for current query)
    let allSearchResults = [];
    // Rows after applying local column filters
    let filteredResults = [];

    // Filter state: { column: Set of selected values }
    let activeFilters = {};

    // Current filter dropdown state
    let filterState = {
        column: null,
        allValues: [],    // [{value, count}]
        selected: new Set(),
    };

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
        renderCurrentPage();
    });

    // Keyboard shortcut: "/" to focus search
    document.addEventListener("keydown", (e) => {
        if (e.key === "/" && document.activeElement !== searchInput && !isFilterDropdownOpen()) {
            e.preventDefault();
            searchInput.focus();
            searchInput.select();
        }
        if (e.key === "Escape") {
            if (isFilterDropdownOpen()) {
                closeFilterDropdown();
            } else if (document.activeElement === searchInput) {
                searchInput.blur();
            }
        }
    });

    // Hide kbd hint when focused
    searchInput.addEventListener("focus", () => {
        searchKbd.style.display = "none";
    });
    searchInput.addEventListener("blur", () => {
        if (!searchInput.value) searchKbd.style.display = "";
    });

    // --- Filter: close dropdown on outside click ---
    document.addEventListener("mousedown", (e) => {
        if (!isFilterDropdownOpen()) return;
        if (filterDropdown.contains(e.target)) return;
        // If target was detached from DOM by a re-render, it was inside the dropdown
        if (!document.body.contains(e.target)) return;
        if (e.target.closest(".filter-btn")) return;
        closeFilterDropdown();
    });

    // Prevent ALL mouse events inside dropdown from bubbling to document
    filterDropdown.addEventListener("mousedown", (e) => e.stopPropagation());
    filterDropdown.addEventListener("click", (e) => e.stopPropagation());

    // --- Filter button clicks (event delegation) ---
    document.addEventListener("click", (e) => {
        const filterBtn = e.target.closest(".filter-btn");
        if (filterBtn) {
            e.stopPropagation();
            e.preventDefault();
            const column = filterBtn.dataset.column;
            if (isFilterDropdownOpen() && filterState.column === column) {
                closeFilterDropdown();
            } else {
                openFilterDropdown(column, filterBtn);
            }
        }
    });

    // Filter dropdown internal events
    filterDropdownClose.addEventListener("click", closeFilterDropdown);

    filterSearchInput.addEventListener("input", () => {
        renderFilterOptions();
    });

    filterSelectAll.addEventListener("click", () => {
        const searchTerm = filterSearchInput.value.trim().toLowerCase();
        for (const item of filterState.allValues) {
            if (!searchTerm || item.value.toLowerCase().includes(searchTerm)) {
                filterState.selected.add(item.value);
            }
        }
        renderFilterOptions();
    });

    filterDeselectAll.addEventListener("click", () => {
        const searchTerm = filterSearchInput.value.trim().toLowerCase();
        for (const item of filterState.allValues) {
            if (!searchTerm || item.value.toLowerCase().includes(searchTerm)) {
                filterState.selected.delete(item.value);
            }
        }
        renderFilterOptions();
    });

    filterApplyBtn.addEventListener("click", () => {
        applyFilter();
    });

    filterClearBtn.addEventListener("click", () => {
        clearColumnFilter(filterState.column);
        closeFilterDropdown();
    });

    clearAllFiltersBtn.addEventListener("click", () => {
        activeFilters = {};
        updateFilterBtnStates();
        updateActiveFiltersBar();
        currentPage = 1;
        applyLocalFilters();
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
            allSearchResults = [];
            filteredResults = [];
            return;
        }

        searchHint.style.display = "none";

        // Cancel previous request
        if (abortController) abortController.abort();
        abortController = new AbortController();

        searchSpinner.classList.add("active");

        try {
            const params = new URLSearchParams({ q: currentQuery });

            const resp = await fetch(`/api/search?${params}`, {
                signal: abortController.signal,
            });
            const data = await resp.json();

            // Store all results locally
            allSearchResults = data.data || [];

            // Reset filters on new search
            activeFilters = {};
            updateFilterBtnStates();
            updateActiveFiltersBar();

            currentPage = 1;
            applyLocalFilters();
        } catch (err) {
            if (err.name !== "AbortError") {
                console.error("Search error:", err);
            }
        } finally {
            searchSpinner.classList.remove("active");
        }
    }

    // --- Local filtering ---

    function applyLocalFilters() {
        const filterEntries = Object.entries(activeFilters);
        if (filterEntries.length === 0) {
            filteredResults = allSearchResults;
        } else {
            filteredResults = allSearchResults.filter(row => {
                for (const [col, values] of filterEntries) {
                    if (!values.has(row[col])) return false;
                }
                return true;
            });
        }
        renderCurrentPage();
    }

    // --- Rendering ---

    function renderCurrentPage() {
        if (allSearchResults.length === 0) {
            resultsSection.style.display = "none";
            emptyState.style.display = currentQuery ? "" : "none";
            return;
        }

        emptyState.style.display = "none";
        resultsSection.style.display = "";

        const total = filteredResults.length;
        const totalPages = Math.ceil(total / currentPageSize) || 1;
        if (currentPage > totalPages) currentPage = totalPages;

        const start = total > 0 ? (currentPage - 1) * currentPageSize + 1 : 0;
        const end = Math.min(currentPage * currentPageSize, total);

        if (total > 0) {
            const filterActive = Object.keys(activeFilters).length > 0;
            const suffix = filterActive
                ? `（原始 ${formatNumber(allSearchResults.length)} 条）`
                : '';
            resultsCount.textContent =
                `显示 ${formatNumber(start)}–${formatNumber(end)}，共 ${formatNumber(total)} 条结果${suffix}`;
        } else {
            resultsCount.textContent =
                `共 0 条结果（已筛选，原始结果 ${formatNumber(allSearchResults.length)} 条）`;
        }

        // Table body — build all HTML in one pass, single innerHTML write
        const pageRows = filteredResults.slice(
            (currentPage - 1) * currentPageSize,
            currentPage * currentPageSize
        );
        const htmlParts = [];
        for (const row of pageRows) {
            htmlParts.push(
                '<tr><td class="cell-origin">', escapeHtml(row.origin_name),
                '</td><td class="cell-trans">', escapeHtml(row.trans_name),
                '</td><td class="cell-modid">', escapeHtml(row.modid),
                '</td><td class="cell-key hide-mobile" title="', escapeHtml(row.key), '">', escapeHtml(row.key),
                '</td><td class="cell-version"><span class="version-badge">', escapeHtml(row.version),
                '</span></td></tr>'
            );
        }
        resultsBody.innerHTML = htmlParts.join('');

        // Pagination
        renderPagination(total, currentPage, currentPageSize);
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
                renderCurrentPage();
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

    // --- Filter Dropdown Logic ---

    function isFilterDropdownOpen() {
        return filterDropdown.style.display !== "none";
    }

    function openFilterDropdown(column, anchorBtn) {
        // Close any existing dropdown
        closeFilterDropdown();

        filterState.column = column;
        filterState.selected = new Set(activeFilters[column] || []);

        // Set title
        filterDropdownTitle.textContent = `筛选: ${COLUMN_LABELS[column] || column}`;

        // Clear search
        filterSearchInput.value = "";

        // Extract unique values from ALL search results (locally, instant)
        const valueCounts = {};
        for (const row of allSearchResults) {
            const val = row[column] || "";
            valueCounts[val] = (valueCounts[val] || 0) + 1;
        }
        filterState.allValues = Object.entries(valueCounts)
            .map(([value, count]) => ({ value, count }))
            .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));

        // If no active filter for this column, select all by default
        if (!activeFilters[column]) {
            filterState.selected = new Set(filterState.allValues.map(v => v.value));
        }

        // Position & show
        positionDropdown(anchorBtn);
        filterDropdown.style.display = "flex";

        // Focus search
        setTimeout(() => filterSearchInput.focus(), 50);

        renderFilterOptions();
    }

    function positionDropdown(anchorBtn) {
        const rect = anchorBtn.getBoundingClientRect();
        const dropdownWidth = 280;
        const dropdownMaxHeight = 400;

        let left = rect.left;
        let top = rect.bottom + 6;

        // Keep within viewport bounds
        if (left + dropdownWidth > window.innerWidth - 12) {
            left = window.innerWidth - dropdownWidth - 12;
        }
        if (left < 12) left = 12;

        if (top + dropdownMaxHeight > window.innerHeight - 12) {
            top = rect.top - dropdownMaxHeight - 6;
            if (top < 12) {
                top = 12;
            }
        }

        filterDropdown.style.left = left + "px";
        filterDropdown.style.top = top + "px";
    }

    function closeFilterDropdown() {
        filterDropdown.style.display = "none";
        filterState.column = null;
    }

    function renderFilterOptions() {
        const searchTerm = filterSearchInput.value.trim().toLowerCase();
        const filtered = filterState.allValues.filter(item =>
            !searchTerm || item.value.toLowerCase().includes(searchTerm)
        );

        if (filtered.length === 0) {
            filterOptionsList.innerHTML = '<div class="filter-options-empty">没有匹配的值</div>';
            return;
        }

        // Batch build with DocumentFragment
        const frag = document.createDocumentFragment();
        for (const item of filtered) {
            const label = document.createElement("label");
            label.className = "filter-option";

            const checkbox = document.createElement("input");
            checkbox.type = "checkbox";
            checkbox.checked = filterState.selected.has(item.value);
            checkbox.addEventListener("change", () => {
                if (checkbox.checked) {
                    filterState.selected.add(item.value);
                } else {
                    filterState.selected.delete(item.value);
                }
            });

            const textSpan = document.createElement("span");
            textSpan.className = "filter-option-label";
            textSpan.textContent = item.value || "(空)";
            textSpan.title = item.value;

            const countSpan = document.createElement("span");
            countSpan.className = "filter-option-count";
            countSpan.textContent = formatNumber(item.count);

            label.appendChild(checkbox);
            label.appendChild(textSpan);
            label.appendChild(countSpan);
            frag.appendChild(label);
        }
        filterOptionsList.innerHTML = "";
        filterOptionsList.appendChild(frag);
    }

    function applyFilter() {
        const column = filterState.column;
        if (!column) return;

        const searchTerm = filterSearchInput.value.trim().toLowerCase();

        // Key behavior: only VISIBLE items (matching dropdown search) and CHECKED count.
        // This way, user can type a search term and click Apply to filter by it.
        const effectiveSelected = new Set();
        for (const item of filterState.allValues) {
            const isVisible = !searchTerm || item.value.toLowerCase().includes(searchTerm);
            if (isVisible && filterState.selected.has(item.value)) {
                effectiveSelected.add(item.value);
            }
        }

        // All values selected = no filter; otherwise store selection (including empty = show nothing)
        if (effectiveSelected.size >= filterState.allValues.length) {
            delete activeFilters[column];
        } else {
            activeFilters[column] = effectiveSelected;
        }

        updateFilterBtnStates();
        updateActiveFiltersBar();
        closeFilterDropdown();

        currentPage = 1;
        applyLocalFilters();
    }

    function clearColumnFilter(column) {
        if (!column) return;
        delete activeFilters[column];
        updateFilterBtnStates();
        updateActiveFiltersBar();
        currentPage = 1;
        applyLocalFilters();
    }

    function updateFilterBtnStates() {
        document.querySelectorAll(".filter-btn").forEach(btn => {
            const col = btn.dataset.column;
            if (col in activeFilters) {
                btn.classList.add("active");
            } else {
                btn.classList.remove("active");
            }
        });
    }

    function updateActiveFiltersBar() {
        const hasFilters = Object.keys(activeFilters).length > 0;
        activeFiltersBar.style.display = hasFilters ? "" : "none";

        if (!hasFilters) return;

        activeFiltersList.innerHTML = "";
        for (const [col, values] of Object.entries(activeFilters)) {
            const count = values.size;
            const label = COLUMN_LABELS[col] || col;

            const chip = document.createElement("div");
            chip.className = "active-filter-chip";

            const chipLabel = document.createElement("span");
            chipLabel.className = "chip-label";
            chipLabel.textContent = label;

            const chipText = document.createTextNode(
                count === 0
                    ? `: (空选择)`
                    : count <= 3
                        ? `: ${[...values].join(", ")}`
                        : `: ${count} 项已选`
            );

            const removeBtn = document.createElement("button");
            removeBtn.className = "chip-remove";
            removeBtn.textContent = "×";
            removeBtn.title = `清除 ${label} 筛选`;
            removeBtn.addEventListener("click", () => {
                clearColumnFilter(col);
            });

            chip.appendChild(chipLabel);
            chip.appendChild(chipText);
            chip.appendChild(removeBtn);
            activeFiltersList.appendChild(chip);
        }
    }

    // --- Utilities ---

    // Lookup table for HTML escape — avoids creating a DOM element per call
    const _escapeMap = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
    const _escapeRe = /[&<>"']/g;
    function escapeHtml(str) {
        if (!str) return '';
        return String(str).replace(_escapeRe, ch => _escapeMap[ch]);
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
