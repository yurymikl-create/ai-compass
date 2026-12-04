"""Helpers for fetch_rankings.py: ranking facts on cards + aux-file sync."""
import json
import re


def norm_key(text):
    text = re.sub(r"\s*\([^)]*\)\s*$", "", text or "")
    return re.sub(r"[^a-z0-9]", "", text.lower())


def rank_note(item):
    """Observed ranking facts -> bilingual note, None when absent."""
    en, ru = None, None
    source = item.get("source") or "the public rankings"
    if item.get("rank"):
        en = "#%s in the %s usage ranking" % (item["rank"], source)
        ru = "№%s в рейтинге использования %s" % (item["rank"], source)
    elif item.get("downloads"):
        en = format(int(item["downloads"]), ",") + " downloads on Hugging Face"
        ru = format(int(item["downloads"]), ",") + " скачиваний на Hugging Face"
    return {"rank_note_en": en, "rank_note_ru": ru}

def catalog_match(item, names, ids):
    """Map a detected ranking item to an existing catalog service id."""
    author = (item.get("author") or "").strip().lower()
    alias_map = {
        "openai": "ChatGPT", "anthropic": "Claude", "google": "Gemini",
        "deepseek": "DeepSeek", "alibaba": "Qwen (Alibaba)", "qwen": "Qwen (Alibaba)",
        "moonshotai": "Kimi (Moonshot AI)", "minimax": "MiniMax (Hailuo AI)",
        "tencent": "Tencent Hunyuan (Yuanbao)", "stepfun": "StepFun (Step 5)",
        "xiaomi": "Xiaomi MiMo", "baidu": "Baidu ERNIE", "meta": "Meta Llama",
        "nvidia": "NVIDIA Nemotron", "mistral": "Mistral Vibe (Le Chat)",
        "xai": "Grok (xAI)", "perplexity": "Perplexity", "zhipu": "Zhipu AI (GLM)",
    }
    if author:
        for alias, catname in alias_map.items():
            if alias in author and catname in names:
                return ids[names.index(catname)]
    key = norm_key(item.get("name"))
    for i, cn in enumerate(names):
        c = norm_key(cn)
        if len(key) >= 5 and c and (c == key or c in key or key in c):
            return ids[i]
    return None

def update_card_fields(html, service_id, fields):
    """Insert or replace the given fields on one catalog card row."""
    marker = "{ id: \"" + service_id + "\","
    pos = html.find(marker)
    if pos < 0:
        return html
    l0 = html.rfind("\n", 0, pos) + 1
    l1i = html.find("\n", pos)
    l1 = l1i if l1i > 0 else len(html)
    line = html[l0:l1]
    nl = line
    for key in fields:
        pat = re.compile(r",?\s*" + re.escape(key) + r":\s*(\"[^\"]*\"|null|true|false|[0-9]+)\s*")
        nl = pat.sub("", nl)
    add = [k + ": " + json.dumps(v, ensure_ascii=False) for k, v in fields.items() if v is not None]
    if add:
        end = nl.rfind("}")
        if end < 0:
            return html
        nl = nl[:end] + ", " + ", ".join(add) + nl[end:]
    if nl == line:
        return html
    return html[:l0] + nl + html[l1:]

def sync_aux_files(added):
    """Register auto-added cards in the id/specs index so CI stays green."""
    with open("service-ids.json", encoding="utf-8") as fh:
        sid = json.load(fh)
    for e in added:
        sid["ids"][e["name"]] = e["id"]
    with open("service-ids.json", "w", encoding="utf-8") as fh:
        json.dump(sid, fh, ensure_ascii=False, indent=2)

    with open("specs-mapping.json", encoding="utf-8") as fh:
        smap = json.load(fh)
    for e in added:
        if e.get("type") == "model" and e.get("id") not in smap["services"]:
            smap["services"][e["id"]] = {
                "openrouter": None,
                "match": "none",
                "why": "Auto-added from the rankings feed; no stable OpenRouter row to read yet.",
            }
    with open("specs-mapping.json", "w", encoding="utf-8") as fh:
        json.dump(smap, fh, ensure_ascii=False, indent=2)

    with open("model-specs.json", encoding="utf-8") as fh:
        ms = json.load(fh)
    nc = sum(1 for s in smap["services"].values() if not s.get("openrouter"))
    ms["counts"]["unmapped"] = nc
    ms["counts"]["total"] = ms["counts"]["mapped"] + nc + len(ms.get("missing", []))
    with open("model-specs.json", "w", encoding="utf-8") as fh:
        json.dump(ms, fh, ensure_ascii=False, indent=2)
