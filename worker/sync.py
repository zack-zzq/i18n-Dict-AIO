"""
i18n-Dict-AIO Cron Worker
Periodically syncs Dict-Sqlite.db from the latest GitHub release
of VM-Chinese-translate-group/i18n-Dict-Extender into PostgreSQL.
Supports Gotify push notifications on sync success or failure.
"""

import os
import sys
import time
import sqlite3
import tempfile
import logging
import traceback
from datetime import datetime, timezone

import requests
import psycopg2
from psycopg2.extras import execute_values

# ---------------------------------------------------------------------------
# Configuration
# ---------------------------------------------------------------------------

DATABASE_URL = os.environ.get(
    "DATABASE_URL",
    "postgresql://postgres:postgres@db:5432/i18n_dict",
)
SYNC_INTERVAL = int(os.environ.get("SYNC_INTERVAL", "3600"))  # seconds
GITHUB_TOKEN = os.environ.get("GITHUB_TOKEN", "")

REPO = "VM-Chinese-translate-group/i18n-Dict-Extender"
API_URL = f"https://api.github.com/repos/{REPO}/releases/latest"
ASSET_NAME = "Dict-Sqlite.db"

BATCH_SIZE = 5000

# --- Gotify ---
GOTIFY_URL = os.environ.get("GOTIFY_URL", "")  # e.g. https://gotify.example.com
GOTIFY_TOKEN = os.environ.get("GOTIFY_TOKEN", "")  # application token
# Title template — available placeholders: {status}, {tag}, {timestamp}
GOTIFY_TITLE_TEMPLATE = os.environ.get(
    "GOTIFY_TITLE_TEMPLATE",
    "[i18n-Dict] {status}",
)
GOTIFY_PRIORITY = int(os.environ.get("GOTIFY_PRIORITY", "5"))

# ---------------------------------------------------------------------------
# Logging
# ---------------------------------------------------------------------------

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    datefmt="%Y-%m-%d %H:%M:%S",
)
log = logging.getLogger("sync")

# ---------------------------------------------------------------------------
# Gotify notification helper
# ---------------------------------------------------------------------------


def _format_title(status: str, tag: str = "") -> str:
    """Render the Gotify title template with available variables."""
    now = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
    return GOTIFY_TITLE_TEMPLATE.format(
        status=status,
        tag=tag or "N/A",
        timestamp=now,
    )


def notify_gotify(title: str, message: str, priority: int | None = None):
    """Send a push notification via Gotify. Silently ignores if unconfigured."""
    if not GOTIFY_URL or not GOTIFY_TOKEN:
        return
    url = f"{GOTIFY_URL.rstrip('/')}/message?token={GOTIFY_TOKEN}"
    payload = {
        "title": title,
        "message": message,
        "priority": priority if priority is not None else GOTIFY_PRIORITY,
        "extras": {
            "client::display": {"contentType": "text/markdown"},
        },
    }
    try:
        resp = requests.post(url, json=payload, timeout=15)
        resp.raise_for_status()
        log.info("Gotify notification sent: %s", title)
    except Exception:
        log.warning("Failed to send Gotify notification", exc_info=True)


def notify_success(old_tag: str, new_tag: str, row_count: int):
    """Push a success notification."""
    title = _format_title("同步成功", new_tag)
    message = (
        f"### ✅ 词典同步完成\n\n"
        f"- **旧版本**: `{old_tag or '(首次同步)'}`\n"
        f"- **新版本**: `{new_tag}`\n"
        f"- **导入词条数**: {row_count:,}\n"
        f"- **时间**: {datetime.now(timezone.utc).strftime('%Y-%m-%d %H:%M UTC')}"
    )
    notify_gotify(title, message)


def notify_failure(tag: str, error: str):
    """Push a failure notification."""
    title = _format_title("同步失败", tag)
    # Truncate error to avoid overly long messages
    error_short = error[:500] + ("…" if len(error) > 500 else "")
    message = (
        f"### ❌ 词典同步失败\n\n"
        f"- **目标版本**: `{tag or 'N/A'}`\n"
        f"- **时间**: {datetime.now(timezone.utc).strftime('%Y-%m-%d %H:%M UTC')}\n"
        f"- **错误信息**:\n```\n{error_short}\n```"
    )
    notify_gotify(title, message, priority=8)


# ---------------------------------------------------------------------------
# Database & download helpers
# ---------------------------------------------------------------------------


def get_pg_connection():
    """Create a new PostgreSQL connection with retries."""
    for attempt in range(1, 11):
        try:
            conn = psycopg2.connect(DATABASE_URL)
            conn.autocommit = False
            return conn
        except psycopg2.OperationalError:
            wait = min(attempt * 2, 30)
            log.warning("DB not ready, retrying in %ds (attempt %d/10)…", wait, attempt)
            time.sleep(wait)
    log.error("Could not connect to PostgreSQL after 10 attempts.")
    sys.exit(1)


def get_local_release_tag(conn) -> str | None:
    """Read the currently synced release tag from metadata table."""
    with conn.cursor() as cur:
        cur.execute("SELECT release_tag FROM sync_metadata WHERE id = 1")
        row = cur.fetchone()
        return row[0] if row else None


def get_latest_release() -> dict:
    """Fetch the latest release info from GitHub API."""
    headers = {"Accept": "application/vnd.github+json"}
    if GITHUB_TOKEN:
        headers["Authorization"] = f"Bearer {GITHUB_TOKEN}"
    resp = requests.get(API_URL, headers=headers, timeout=30)
    resp.raise_for_status()
    return resp.json()


def download_asset(download_url: str, dest_path: str):
    """Stream-download a release asset to a local file."""
    headers = {}
    if GITHUB_TOKEN:
        headers["Authorization"] = f"Bearer {GITHUB_TOKEN}"
    log.info("Downloading %s …", ASSET_NAME)
    with requests.get(download_url, headers=headers, stream=True, timeout=600) as resp:
        resp.raise_for_status()
        total = int(resp.headers.get("content-length", 0))
        downloaded = 0
        with open(dest_path, "wb") as f:
            for chunk in resp.iter_content(chunk_size=1024 * 1024):  # 1 MB chunks
                f.write(chunk)
                downloaded += len(chunk)
                if total:
                    pct = downloaded * 100 // total
                    log.info("  … %d%% (%d / %d bytes)", pct, downloaded, total)
    log.info("Download complete: %s (%d bytes)", dest_path, downloaded)


def import_sqlite_to_pg(sqlite_path: str, pg_conn):
    """Read all rows from the SQLite dict table and bulk-insert into PostgreSQL."""
    sqlite_conn = sqlite3.connect(sqlite_path)
    sqlite_cur = sqlite_conn.cursor()
    sqlite_cur.execute(
        "SELECT ORIGIN_NAME, TRANS_NAME, MODID, KEY, VERSION, CURSEFORGE FROM dict"
    )

    pg_cur = pg_conn.cursor()

    # Truncate existing data
    pg_cur.execute("TRUNCATE TABLE dict RESTART IDENTITY")
    log.info("Truncated dict table.")

    inserted = 0
    while True:
        rows = sqlite_cur.fetchmany(BATCH_SIZE)
        if not rows:
            break
        execute_values(
            pg_cur,
            "INSERT INTO dict (origin_name, trans_name, modid, key, version, curseforge) "
            "VALUES %s",
            rows,
            page_size=BATCH_SIZE,
        )
        inserted += len(rows)
        log.info("  … inserted %d rows so far", inserted)

    pg_conn.commit()
    sqlite_conn.close()
    log.info("Import complete: %d total rows.", inserted)
    return inserted


def update_metadata(conn, tag: str):
    """Update the sync_metadata row with the new release tag."""
    with conn.cursor() as cur:
        cur.execute(
            "UPDATE sync_metadata SET release_tag = %s, synced_at = NOW() WHERE id = 1",
            (tag,),
        )
    conn.commit()


# ---------------------------------------------------------------------------
# Main loop
# ---------------------------------------------------------------------------


def sync_once():
    """Perform a single sync cycle."""
    remote_tag = ""
    local_tag = ""
    conn = get_pg_connection()
    try:
        local_tag = get_local_release_tag(conn)
        log.info("Local release tag: %s", local_tag or "(none)")

        release = get_latest_release()
        remote_tag = release["tag_name"]
        log.info("Remote release tag: %s", remote_tag)

        if local_tag == remote_tag:
            log.info("Already up-to-date. Skipping download.")
            return

        # Find the Dict-Sqlite.db asset
        asset_url = None
        for asset in release.get("assets", []):
            if asset["name"] == ASSET_NAME:
                asset_url = asset["browser_download_url"]
                break

        if not asset_url:
            error_msg = f"Asset '{ASSET_NAME}' not found in release {remote_tag}"
            log.error(error_msg)
            notify_failure(remote_tag, error_msg)
            return

        # Download to temp file
        with tempfile.NamedTemporaryFile(suffix=".db", delete=False) as tmp:
            tmp_path = tmp.name

        try:
            download_asset(asset_url, tmp_path)
            row_count = import_sqlite_to_pg(tmp_path, conn)
            update_metadata(conn, remote_tag)
            log.info(
                "Sync complete: %s → %s (%d rows)",
                local_tag or "(none)",
                remote_tag,
                row_count,
            )
            # 🔔 Notify success
            notify_success(local_tag, remote_tag, row_count)
        finally:
            if os.path.exists(tmp_path):
                os.unlink(tmp_path)
    except Exception:
        error_msg = traceback.format_exc()
        log.exception("Sync failed")
        # 🔔 Notify failure
        notify_failure(remote_tag or "unknown", error_msg)
        raise
    finally:
        conn.close()


def main():
    log.info("i18n-Dict-AIO Worker starting (interval=%ds)", SYNC_INTERVAL)
    if GOTIFY_URL and GOTIFY_TOKEN:
        log.info("Gotify notifications enabled → %s", GOTIFY_URL)
    else:
        log.info("Gotify notifications disabled (GOTIFY_URL/GOTIFY_TOKEN not set)")
    while True:
        try:
            sync_once()
        except Exception:
            log.exception("Sync failed, will retry next cycle.")
        log.info("Sleeping %ds until next sync…", SYNC_INTERVAL)
        time.sleep(SYNC_INTERVAL)


if __name__ == "__main__":
    main()
