#!/usr/bin/env python3
"""Vault context for the daily fun fact (fun-fact.yaml). Copy to /config/scripts/fun_fact_context.py.

Prints the household's core notes (profiles, the dog, family, travel, hobbies, goals), then the notes
updated in the last RECENT_DAYS days (where agents like Muse and Copilot write down what was
discussed), newest first, each cut to a budget so the prompt stays under the agent's limit.
Areas a guest shouldn't see on a kitchen wall display (money, health, work, immigration, the job
search) are never read. Front matter and History sections (superseded facts) are dropped.
Usage: fun_fact_context.py [vault dir]
"""
import os
import re
import sys
import time

VAULT = sys.argv[1] if len(sys.argv) > 1 else "/share/obsidian/harsh-memory"
TOTAL = 19000
RECENT_DAYS = 10
RECENT = (10, 1000)  # at most 10 recently updated notes, 1000 characters each
# Read in this order; "RECENT" is where the recently updated notes go.
ORDER = [
    ("About Harsh.md", 2000),
    ("About Ambuja.md", 1500),
    ("Areas/People/Maya.md", 3000),
    ("Areas/Travel/*", 1800),
    ("RECENT", 0),
    ("Areas/Hobbies/Hobbies.md", 800),
    ("Areas/Goals/Goals.md", 600),
    ("Areas/People/*", 400),
]
SKIP = re.compile(
    r"^(Areas/(Finances|Health|Work)/|Areas/Projects/(Job Search|Work Items)/|_System/|Areas/Household/Maya Walk Log\.md$"
    r"|Areas/Projects/Household Finance Model\.md$|Areas/Goals/Canada Move and House\.md$|Areas/People/Maya Feeding Chart\.md$)"
)


def clean(text):
    text = re.sub(r"\A---\n.*?\n---\n", "", text, flags=re.S)
    text = re.sub(r"\n## History\b.*", "", text, flags=re.S)
    text = re.sub(r"<!--.*?-->", "", text, flags=re.S)
    return re.sub(r"\n{3,}", "\n\n", text).strip()


def files(pattern):
    if pattern.endswith("/*"):
        d = os.path.join(VAULT, pattern[:-2])
        if not os.path.isdir(d):
            return []
        return sorted(os.path.join(pattern[:-2], f) for f in os.listdir(d) if f.endswith(".md"))
    return [pattern]


def main():
    seen, out, left = set(), [], TOTAL

    def add(rel, budget, note=""):
        nonlocal left
        if rel in seen or SKIP.search(rel) or left <= 200:
            return
        seen.add(rel)
        try:
            with open(os.path.join(VAULT, rel), encoding="utf-8") as f:
                text = clean(f.read())
        except OSError:
            return
        if not text:
            return
        text = text[: min(budget, left)]
        out.append(f"=== {rel}{note} ===\n{text}")
        left -= len(text) + len(rel) + 12

    cutoff = time.time() - RECENT_DAYS * 86400
    recent = []
    for root, dirs, names in os.walk(VAULT):
        dirs[:] = [d for d in dirs if not d.startswith(".")]
        for n in names:
            p = os.path.join(root, n)
            rel = os.path.relpath(p, VAULT)
            if n.endswith(".md") and not SKIP.search(rel) and os.path.getmtime(p) >= cutoff:
                recent.append((os.path.getmtime(p), rel))
    recent.sort(reverse=True)

    for pattern, budget in ORDER:
        if pattern == "RECENT":
            for m, rel in recent[: RECENT[0]]:
                add(rel, RECENT[1], " (updated " + time.strftime("%b %-d", time.localtime(m)) + ")")
            continue
        for rel in files(pattern):
            add(rel, budget)

    print("\n\n".join(out))


if __name__ == "__main__":
    main()
