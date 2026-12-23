#!/usr/bin/env python3
"""Apply the admin-button review queue (pending-additions.json) to the catalog.

The "Add to catalog" button on the site never edits index.html directly: the
catalog is curated, so the button appends a request to pending-additions.json
(via the GitHub contents API). This script turns each request into a full
catalog card using the same honest rules as the rankings feed:

  * a curated knowledge-base row (catalog-candidates.json) is preferred - it
    carries bilingual descriptions and vendor facts;
  * a request that already carries the full card fields is applied as-is;
  * a request that is missing too much to build a truthful card stays in the
    queue with a written reason - nothing is invented to force it through.

Rows that are already in the catalog are dropped from the queue. Applied rows
are tagged added_at=today so the UI badges them as new, and the auxiliary id /
spec files are synced so CI stays green.

Usage:  python3 apply_pending.py [--dry-run]
Exit code 0 when the queue was handled, 1 on failure.
"""

import datetime
import json
import re
import sys

from fetch_rankings import AUTO_MARKER, LINE_KEYS, infer_entry, load_catalog, norm, slugify
from rankings_helpers import sync_aux_files

PENDING_FILE = "pending-additions.json"
CATALOG_FILE = "index.html"
CANDIDATES_FILE = "catalog-candidates.json"
ADDED_MARKER = "            // --- ADDED via the admin button ---"
REQUIRED_CARD_FIELDS = (
    "type", "category", "access_level", "desc_en", "desc_ru", "url",
    "developer", "developer_country",
)


def load_json(path, default):
    try:
        with open(path, encoding="utf-8") as handle:
            return json.load(handle)
    except FileNotFoundError:
        return default
    except ValueError as exc:
        raise SystemExit(f"! {path} is not valid JSON: {exc}")


def kb_match(entries, name):
    """Match a queue name against the curated knowledge base (name or alias)."""
    key = norm(name)
    if not key:
        return None
    for candidate in entries:
        aliases = [norm(a) for a in candidate.get("aliases", [])]
        aliases.append(norm(candidate.get("name")))
        if any(alias and (alias == key or alias in key or key in alias) for alias in aliases):
            return candidate
    return None


def build_entry(request, kb_entry):
    """Full card-ready entry, or None when the row cannot be built honestly.

    Order of preference: the request itself when it already carries the full
    card fields, then the curated knowledge base, then the same conservative
    inference the rankings feed uses (known vendor country, no invented facts).
    """
    src = request if all(request.get(f) for f in REQUIRED_CARD_FIELDS) else kb_entry
    if src:
        name = request.get("name") or src.get("name")
        if not name:
            return None
        entry = {key: src.get(key) for key in LINE_KEYS if src.get(key) is not None}
        entry["name"] = name
        entry.setdefault("url", request.get("url") or src.get("url"))
        # has_video / has_audio живут вне LINE_KEYS, но их нельзя терять:
        # KB может описывать видеомодель (Seedance, Vidu) или аудио-инструмент.
        for flag in ("has_video", "has_audio"):
            if src.get(flag) is None:
                continue
            entry[flag] = bool(src[flag])
        entry["id"] = slugify(entry["name"])
        return entry
    # No KB row and an incomplete request: let the feed builder decide. It only
    # accepts rows whose vendor country is known, so nothing is invented here.
    try:
        candidate = infer_entry(request)
    except Exception:
        candidate = None
    if not candidate:
        return None
    return candidate


def insert_services_queued(html, lines):
    """Insert generated card lines without repeating fetch_rankings' marker."""
    if not lines:
        return html
    block = "".join("\n" + line for line in lines)
    if ADDED_MARKER in html:
        at = html.index(ADDED_MARKER) + len(ADDED_MARKER)
        return html[:at] + block + html[at:]
    if AUTO_MARKER in html:
        at = html.index(AUTO_MARKER) + len(AUTO_MARKER)
        return html[:at] + "\n" + ADDED_MARKER + block + html[at:]
    end = html.find("\n        ];", html.find("const services = ["))
    return html[:end] + "\n" + ADDED_MARKER + block + html[end:]


def service_line(entry, added_at):
    """Same shape fetch_rankings writes, so every card passes the same checks."""
    parts = [f"{key}: {json.dumps(entry.get(key), ensure_ascii=False)}"
             for key in LINE_KEYS if entry.get(key) is not None]
    parts.append("aa_score_unverified: null")
    parts.append("arena_elo_unverified: null")
    parts.append(f"has_video: {json.dumps(bool(entry.get('has_video')))}")
    parts.append(f"has_audio: {json.dumps(bool(entry.get('has_audio')))}")
    parts.append(f"added_at: {json.dumps(added_at)}")
    return "            { " + ", ".join(parts) + " },"


def main():
    dry_run = "--dry-run" in sys.argv
    print("AI Compass - apply pending admin additions")

    pending = load_json(PENDING_FILE, {"requests": []})
    requests = pending.get("requests") or []
    if not requests:
        print("  queue is empty - nothing to do")
        return 0

    html = open(CATALOG_FILE, encoding="utf-8").read()
    cat_names, cat_devs, cat_ids = load_catalog(html)
    kb = load_json(CANDIDATES_FILE, {}).get("candidates", [])

    applied, dropped, kept, reasons = [], [], [], {}
    used_ids = set(cat_ids)

    for req in requests:
        name = (req.get("name") or "").strip()
        if not name:
            kept.append(req)
            reasons["<unnamed>"] = "missing name"
            continue
        if name in cat_names or norm(name) in {norm(n) for n in cat_names}:
            dropped.append(name)
            reasons[name] = "already in catalog"
            continue
        entry = build_entry(req, kb_match(kb, name))
        if not entry:
            kept.append(req)
            reasons[name] = "no curated KB entry and the request lacks full card fields"
            continue
        if entry["id"] in used_ids:
            kept.append(req)
            reasons[name] = "id already taken"
            continue
        used_ids.add(entry["id"])
        added_at = datetime.date.today().isoformat()
        entry["added_at"] = added_at
        applied.append((entry, added_at))
        print(f"  + {entry['name']} (id={entry['id']})")

    for name in dropped:
        print(f"  ~ {name}: {reasons[name]} (removed from the queue)")
    for name in kept:
        why = reasons.get((name.get('name') or '').strip(), 'cannot build a truthful card')
        print(f"  ! {name.get('name', '?')}: kept in the queue - {why}")

    if not applied and not dropped:
        print("  nothing to apply, queue unchanged")
        return 0

    if applied and not dry_run:
        html_new = insert_services_queued(html, [service_line(e, d) for e, d in applied])
        sync_aux_files([e for e, d in applied])
        with open(CATALOG_FILE, "w", encoding="utf-8") as handle:
            handle.write(html_new)

    # Rewrite the queue without the applied/dropped rows. Requests that stayed
    # keep their slot so a later run (or a human) can finish them.
    pending["requests"] = kept
    pending["last_updated"] = datetime.datetime.now().strftime("%Y-%m-%d %H:%M")
    if not dry_run:
        with open(PENDING_FILE, "w", encoding="utf-8") as handle:
            json.dump(pending, handle, ensure_ascii=False, indent=2)
            handle.write("\n")

    if dry_run:
        print(f"  dry run: would add {len(applied)}, queue left with {len(kept)}")
    else:
        print(f"OK  applied={len(applied)}  dropped={len(dropped)}  kept={len(kept)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
