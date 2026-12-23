#!/usr/bin/env python3
"""Weekly novelty report for AI Compass.

Collects everything the automated pipelines detected this week into one
markdown file, so closed-product novelties are impossible to miss:

  * candidates from the news feed (news-candidates.json), incl. watchlist hits
  * recently added catalog cards (added_at within the window)
  * the novelty quota backlog & what is planned next (catalog-candidates.json)
  * watched closed products that are still missing from the catalog
    (novelties-watchlist.json vs index.html)

The report is a summary only: it never edits the catalog. The weekly
novelty-report workflow commits it next to the other feeds.

Usage: python3 build_novelty_report.py [--days 7]
Exit: 0 when the report was written, 1 on a hard failure.
"""

import datetime
import json
import re
import sys

CATALOG_FILE = "index.html"
CANDIDATES_FILE = "news-candidates.json"
KB_FILE = "catalog-candidates.json"
WATCHLIST_FILE = "novelties-watchlist.json"
REPORT_FILE = "novelties-report.md"

DEFAULT_DAYS = 7


def _read_json(path, default):
    try:
        with open(path, encoding="utf-8") as handle:
            return json.load(handle)
    except (OSError, ValueError):
        return default


def _read_catalog_names():
    try:
        with open(CATALOG_FILE, encoding="utf-8") as handle:
            html = handle.read()
    except OSError:
        return []
    start = html.find("const services = [")
    end = html.find("\n        ];", start)
    block = html[start:end] if start >= 0 and end > start else html
    return re.findall(r'name:\s*"([^"]+)"', block)


def _read_added_dates():
    """ISO dates of recently added cards (added_at literal values)."""
    try:
        with open(CATALOG_FILE, encoding="utf-8") as handle:
            html = handle.read()
    except OSError:
        return []
    return re.findall(r'added_at:\s*"(\d{4}-\d{2}-\d{2})"', html)


def _name_words(name):
    """Significant lowercase words of a display name (min length 4)."""
    return {w for w in re.findall(r"[0-9a-zа-яё]{4,}", (name or "").lower())}


def _catalog_match(watch_name, catalog_names):
    """True if the watched name overlaps with a catalog name on any significant word.

    Handles cross-worded names like 'Hailuo (MiniMax)' vs 'MiniMax (Hailuo AI)':
    a plain substring check misses them, but they share the words hailuo + minimax.
    """
    words = _name_words(watch_name)
    if not words:
        return False
    for n in catalog_names:
        if words & _name_words(n):
            return True
    return False


def main():
    days = DEFAULT_DAYS
    if "--days" in sys.argv:
        try:
            days = max(1, int(sys.argv[sys.argv.index("--days") + 1]))
        except (ValueError, IndexError):
            days = DEFAULT_DAYS

    today = datetime.date.today()
    cutoff = (today - datetime.timedelta(days=days)).isoformat()
    cutoff_date = (today - datetime.timedelta(days=days)).strftime("%Y-%m-%d")

    candidates_data = _read_json(CANDIDATES_FILE, {})
    candidates = candidates_data.get("candidates") or []
    watch_hits = candidates_data.get("watchlist_hits") or []
    kb = _read_json(KB_FILE, {})
    kb_candidates = kb.get("candidates") or []
    planned = kb.get("planned_for_next") or []
    watch = _read_json(WATCHLIST_FILE, {}).get("watchlist") or []
    catalog_names = _read_catalog_names()

    fresh_candidates = [c for c in candidates if (c.get("date") or "") >= cutoff]
    added_dates = [d for d in _read_added_dates() if d >= cutoff]
    added_dates.sort(reverse=True)

    missing_watched = []
    for entry in watch:
        name = entry.get("name", "")
        if not name:
            continue
        if not _catalog_match(name, catalog_names):
            missing_watched.append(entry)

    missing_kb = [c for c in kb_candidates
                  if not _catalog_match(c["name"], catalog_names)]

    lines = []
    lines.append("# AI Compass — weekly novelty report")
    lines.append("")
    lines.append(f"_Generated {today.isoformat()} (window: last {days} days, from {cutoff_date})._")
    lines.append("")
    lines.append("> This report is a summary only. Nothing here edits the catalog: closed")
    lines.append("> products are always reviewed by a human before they are added.")
    lines.append("")

    lines.append("## 1. New launch candidates (news feed)")
    lines.append("")
    if fresh_candidates:
        lines.append("| Vendor | Date | Headline |")
        lines.append("|---|---|---|")
        for c in fresh_candidates:
            lines.append(f"| {c['vendor']} | {c['date']} | {c['headline']} |")
    else:
        lines.append("_No new launch candidates in the window._")
    lines.append("")

    lines.append("## 2. Closed-product watchlist mentions")
    lines.append("")
    if watch_hits:
        lines.append("| Product | Date | Headline |")
        lines.append("|---|---|---|")
        for h in watch_hits:
            lines.append(f"| {h['name']} ({h['vendor']}) | {h['date']} | {h['headline']} |")
    else:
        lines.append("_No watchlist mentions in the window._")
    lines.append("")

    lines.append("## 3. Watched closed products still missing from the catalog")
    lines.append("")
    if missing_watched:
        lines.append("| Product | Vendor | URL |")
        lines.append("|---|---|---|")
        for m in missing_watched:
            lines.append(f"| {m['name']} | {m['vendor']} | {m.get('url', '')} |")
    else:
        lines.append("_All watched products are in the catalog._")
    lines.append("")

    lines.append("## 4. Novelty quota backlog")
    lines.append("")
    lines.append(f"- Planned next: {', '.join(planned) if planned else '_(empty)_'}")
    lines.append(f"- Knowledge-base candidates not yet in the catalog: {len(missing_kb)}")
    lines.append(f"- Catalog cards added in the window: {len(added_dates)}"
                 f" ({', '.join(added_dates[:10]) or 'none'})")
    lines.append("")

    lines.append("## 5. What to do")
    lines.append("")
    lines.append("- Review `news-candidates.json` and move worthwhile closed products")
    lines.append("  (`catalog-candidates.json` or the admin button) before they go cold.")
    lines.append("- Keep `novelties-watchlist.json` current: add products you want to track,")
    lines.append("  remove ones already covered by the catalog.")
    lines.append("")

    report = "\n".join(lines)
    with open(REPORT_FILE, "w", encoding="utf-8") as handle:
        handle.write(report)
    print(f"OK wrote {REPORT_FILE} ({len(report)} bytes, window={days} days)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())