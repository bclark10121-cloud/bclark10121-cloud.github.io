#!/usr/bin/env python3
"""Daily backup of the play counts (BC, 2026-12-15: "track how many times each game has been played overall").

    python3 .github/plays_backup.py [--dry]

Run from the root of The Game Shelf. The GitHub job .github/workflows/plays-backup.yml runs it every day.
For every card on the Shelf (its data-repo) it reads the live count at Abacus and saves it in plays.json:
    "games": { "<repo>": { "base": <plays Abacus lost before>, "last": <the live count this run saw> } }
A live count below "last" means Abacus lost the key, so "last" moves into "base" and nothing is lost.
One low read is not enough (BC, 2027-01-01): a bad read would count old plays twice for good. The job reads a
low count again RECHECKS times, RECHECK_WAIT seconds apart. One read back at "last" or higher means the low one
was bad. A recheck that cannot be read, or a count that is still moving down, keeps the saved numbers until the
next run. Only a count that stays low every time counts as lost.
plays.js shows base + live (or base + last while the live count reads lower than last).
A count that cannot be read keeps its saved numbers.

It also opens each game page, follows Play in your browser and checks the play page loads /plays.js.
"missing_tag" lists the games whose play page does not, and the run then exits 1 so GitHub emails the
owner: plays of those games are not being counted. Reading a count also keeps its Abacus key alive.
plays.json is written only when a number or the missing list changes. --dry prints and writes nothing.
"""
import json, os, re, sys, time, urllib.error, urllib.parse, urllib.request

API = "https://abacus.jasoncameron.dev"
NS = "bc-game-shelf"
SITE = "https://bclark10121-cloud.github.io/"
RECHECKS = 4
RECHECK_WAIT = 180   # seconds. Only a run with a low count waits
UA = {"User-Agent": "game-shelf-plays-backup"}
NOTE = ("Saved play counts, written every day by .github/plays_backup.py. plays.js shows base + the live Abacus "
        "count, or base + last while the live count reads lower than last. Never edit by hand.")


def fetch(url, tries=3):
    """(status, body) or (None, error text) after a few tries."""
    err = ""
    for i in range(tries):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=20) as r:
                return r.status, r.read().decode("utf-8", "replace")
        except urllib.error.HTTPError as e:
            if e.code == 404: return 404, ""
            err = "HTTP %d" % e.code
        except Exception as e:   # noqa: BLE001  network trouble: try again
            err = str(e)
        time.sleep(2 * (i + 1))
    return None, err


def live(repo):
    """The live count, 0 for a key Abacus does not hold, None when Abacus cannot be read."""
    st, body = fetch("%s/get/%s/%s" % (API, NS, repo))
    if st == 404: return 0
    if st != 200: return None
    try: v = json.loads(body).get("value")
    except ValueError: return None
    return v if isinstance(v, int) and v >= 0 else None


def recheck(low):
    """Reads each low count again. low is {repo: (count, last)}. Returns {repo: count to trust, or None to keep the saved one}."""
    reads = {r: [v] for r, (v, _) in low.items()}
    out = {}
    for i in range(RECHECKS):
        todo = [r for r in low if r not in out]
        if not todo: break
        print("note  low count for %s: check %d of %d in %d seconds" % (", ".join(todo), i + 1, RECHECKS, RECHECK_WAIT), flush=True)
        time.sleep(RECHECK_WAIT)
        for r in todo:
            v = live(r)
            if v is None or v < reads[r][-1]: out[r] = None      # no answer or still dropping: not sure, so change nothing
            elif v >= low[r][1]: out[r] = v                      # back to normal: the low read was bad
            else: reads[r].append(v)
            time.sleep(0.5)
    for r in low:
        if r not in out: out[r] = reads[r][-1]
    return out


def tagged(repo):
    """True when the game's play page loads /plays.js, False when it does not, None when a page cannot be read."""
    page = SITE + repo + "/"
    st, html = fetch(page)
    if st != 200: return None
    m = re.search(r'<a\b[^>]*href="([^"]+)"[^>]*>\s*Play in your browser\s*</a>', html)
    if not m: return False
    st, play = fetch(urllib.parse.urljoin(page, m.group(1)))
    if st != 200: return None
    return 'src="/plays.js"' in play


def main(argv):
    dry = "--dry" in argv
    html = open("index.html", encoding="utf-8").read()
    repos = list(dict.fromkeys(re.findall(r'class="card" data-repo="([a-z0-9-]{3,64})"', html)))
    if not repos: print("PLAYS FAIL: no cards with a data-repo in index.html"); return 1
    old = json.load(open("plays.json", encoding="utf-8")) if os.path.isfile("plays.json") else {}
    games = {k: dict(v) for k, v in (old.get("games") or {}).items()}
    counts, low = {}, {}
    for repo in repos:
        v = counts[repo] = live(repo)
        last = games.setdefault(repo, {"base": 0, "last": 0})["last"]
        if v is not None and v < last: low[repo] = (v, last)
        time.sleep(0.5)   # Abacus allows 30 requests per 10 s
    counts.update(recheck(low))
    for repo in repos:
        v, g = counts[repo], games[repo]
        if v is None and repo in low:
            print("note  %s: a low count of %d that the checks could not settle, the saved %d stays" % (repo, low[repo][0], g["base"] + g["last"]))
        elif v is None:
            print("note  %s: Abacus did not answer, the saved %d stays" % (repo, g["base"] + g["last"]))
        elif v >= g["last"]:
            g["last"] = v
            print("ok    %s: %d" % (repo, g["base"] + v))
        else:
            print("ok    %s: Abacus lost %d plays, kept them: %d" % (repo, g["last"], g["base"] + g["last"] + v))
            g["base"] += g["last"]; g["last"] = v
    missing, unread = [], []
    for repo in repos:
        t = tagged(repo)
        if t is False: missing.append(repo)
        if t is None: unread.append(repo)
    for r in unread: print("note  %s: the game page or play page did not answer, not checked" % r)
    for r in missing: print("FAIL  %s: the play page does not load /plays.js, its plays are not counted" % r)
    new = {"note": NOTE, "games": {r: games[r] for r in repos} | {r: g for r, g in games.items() if r not in repos},
           "missing_tag": missing}
    if new != {k: old.get(k) for k in new}:
        if not dry:
            rows = ",\n".join('  %s: {"base": %d, "last": %d}' % (json.dumps(r), g["base"], g["last"]) for r, g in new["games"].items())
            text = '{\n "note": %s,\n "games": {\n%s\n },\n "missing_tag": %s\n}\n' % (json.dumps(new["note"]), rows, json.dumps(missing))
            assert json.loads(text) == new
            with open("plays.json", "w", encoding="utf-8", newline="\n") as f:
                f.write(text)
        print("PLAYS saved plays.json" + (" (dry run, not written)" if dry else ""))
    else:
        print("PLAYS no change")
    print("PLAYS ok" if not missing else "PLAYS FAIL: %d play page(s) without the play count" % len(missing))
    return 1 if missing else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
