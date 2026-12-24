#!/usr/bin/env python3
"""Auto-apply closed-product watchlist hits to the catalog.

detect_news_candidates.py writes `watchlist_hits` (products from
novelties-watchlist.json mentioned anywhere in the news feed). This script turns
those hits into real catalog cards, WITHOUT a manual review step, because the
user chose fully automatic closed-novelties:

  * every hit is matched against the curated knowledge base
    (catalog-candidates.json). Only rows with a complete, honest card there are
    added - a hit whose product has no KB row (or no full data) is reported and
    left for a human, so nothing with invented facts gets published.
  * a product already in the catalog is skipped (dedup by name), so re-runs
    never duplicate cards.
  * each added card carries added_at=today, so the UI badges it as new and the
    "New" chip sorts it to the front.

The watchlist (novelties-watchlist.json) is the source of truth for what to
track; catalog-candidates.json is where the full bilingual card data lives.

Usage: python3 apply_watchlist.py [--dry-run]
Exit 0 when the queue was handled, 1 on failure.
"""

import datetime
import json
import sys

from fetch_rankings import AUTO_MARKER, load_catalog, norm, service_line, insert_services
from rankings_helpers import sync_aux_files

CANDIDATES_FILE = "news-candidates.json"
KB_FILE = "catalog-candidates.json"
WATCHLIST_FILE = "novelties-watchlist.json"
CATALOG_FILE = "index.html"


def load_json(path, default):
    try:
        with open(path, encoding="utf-8") as handle:
            return json.load(handle)
    except FileNotFoundError:
        return default
    except ValueError as exc:
        raise SystemExit(f"! {path} is not valid JSON: {exc}")


def kb_by_name(kb_candidates):
    """Normalized name -> KB candidate row (name or any alias)."""
    by_name = {}
    for cand in kb_candidates:
        for key in [cand.get("name")] + list(cand.get("aliases") or []):
            k = norm(key)
            if k:
                by_name[k] = cand
    return by_name


def kb_for_hit(hit, by_name):
    """Return the KB row for a watchlist hit, or None when no full card exists."""
    name = norm(hit.get("name") or "")
    if not name:
        return None
    if name in by_name:
        return by_name[name]
    # fall back to any alias substring match (e.g. "Hailuo" -> "MiniMax (Hailuo AI)")
    for k, cand in by_name.items():
        if name in k or k in name:
            return cand
    return None


def main():
    dry_run = "--dry-run" in sys.argv
    print("AI Compass - auto-apply closed-product watchlist hits")

    candidates_data = load_json(CANDIDATES_FILE, {})
    hits = candidates_data.get("watchlist_hits") or []
    if not hits:
        print("  no watchlist hits - nothing to add")
        return 0

    kb = load_json(KB_FILE, {}).get("candidates") or []
    by_name = kb_by_name(kb)

    html = open(CATALOG_FILE, encoding="utf-8").read()
    cat_names, _, cat_ids = load_catalog(html)
    norm_cats = set(norm(n) for n in cat_names)

    today = datetime.date.today().isoformat()
    added = []
    skipped = []  # (name, reason)

    for hit in hits:
        name = hit.get("name") or ""
        if not name:
            skipped.append(("?", "missing name"))
            continue
        if norm(name) in norm_cats:
            skipped.append((name, "already in catalog"))
            continue
        cand = kb_for_hit(hit, by_name)
        if not cand:
            skipped.append((name, "no curated card in catalog-candidates.json"))
            continue
        entry = {k: cand.get(k) for k in
                 ["name", "type", "category", "access_level", "access_note_ru", "access_note_en",
                  "desc_en", "desc_ru", "vpn", "images", "code", "search", "agents", "servers",
                  "payment", "free", "url", "developer", "developer_country",
                  "released", "updated", "rank_note_en", "rank_note_ru", "has_video", "has_audio"]
                 if cand.get(k) is not None}
        entry["name"] = name
        entry.setdefault("url", hit.get("url") or cand.get("url"))
        entry["has_video"] = bool(entry.get("has_video"))
        entry["has_audio"] = bool(entry.get("has_audio"))
        added.append(entry)
        print(f"  + {name} (added_at={today})")

    if not added:
        print("  nothing new to add")
        for name, reason in skipped:
            print(f"  - {name}: {reason}")
        return 0

    for name, reason in skipped:
        print(f"  - {name}: {reason}")

    if dry_run:
        print(f"  dry run - would add {len(added)} card(s)")
        return 0

    html_new = insert_services(html, [service_line(e, today) for e in added])
    sync_aux_files(added)
    with open(CATALOG_FILE, "w", encoding="utf-8") as handle:
        handle.write(html_new)
    print(f"OK added {len(added)} closed novelty card(s)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())