/* Play counts for The Game Shelf, every game page and every browser game.
   BC, 2026-11-21: show how many times each game has been played, for everyone, on the
   Game Shelf cards and on each game page (G1.10, G1.13).
   BC, 2026-12-15: count every play in the browser, and keep the total for good.
   - One play is one opening of the browser game: its play page loads this script
     (html/head_include in the game's Web export preset, or build_html.py for a plain HTML
     game). A reload in the same tab within 30 minutes is the same play. Opening the
     game from a bookmark, a direct link or an installed web app counts too. The game
     page's Play in your browser button no longer counts by itself. Android plays do
     not count: the APK sends nothing (G6.13).
   - The live count lives at Abacus (abacus.jasoncameron.dev), a free counting service
     with no account. Namespace bc-game-shelf, one key per game repo. A play sends the
     game's repo name and nothing else: no name, no account, no cookie and no player ID.
   - A daily GitHub job (.github/workflows/plays-backup.yml) saves every count into
     /plays.json. The total shown is the plays the job saved from lost counts plus the live
     count, and the saved total shows while Abacus is down.
   BC, 2026-12-28: a total never drops. Abacus refuses more than 30 requests in 10 seconds
   from one connection, and the shelf alone asks one per game. A refused read or play now
   waits and tries again. Until it works the page shows the last total this browser saw, never
   the older saved one in its place.
   BC, 2027-01-01: a low read never adds plays. A live count under the backup's used to have the
   backup added on top, so one bad read showed 43 plays for a game with 30. Now the page shows the
   saved total, and only the daily job decides that Abacus lost a count.

   No play is counted:
   - on a ?test page (G7.8) or in an automated browser,
   - in a browser where BC turned his own plays off. Open
     https://bclark10121-cloud.github.io/?plays=off once to leave this browser out,
     and ?plays=on to count it again. */
(() => {
  "use strict";
  const API = "https://abacus.jasoncameron.dev";
  const NS = "bc-game-shelf";
  const SAVED = "/plays.json";
  const CACHE_MS = 60 * 1000;        // Abacus allows 30 requests per 10 s per connection. The shelf asks one per game
  const RETRIES = 3;                 // tries after the first, each past the end of Abacus's 10 s window
  const AGAIN_MS = 30 * 60 * 1000;   // a reload in the same tab within this time is the same play
  const OFF = "bc-plays-off";

  const store = (s) => { try { return window[s]; } catch (e) { return null; } };
  const local = store("localStorage"), session = store("sessionStorage");

  // ?plays=off and ?plays=on set or clear this browser's opt-out
  try {
    const p = new URLSearchParams(location.search).get("plays");
    if (local && p === "off") local.setItem(OFF, "1");
    if (local && p === "on") local.removeItem(OFF);
  } catch (e) {}

  const skip = () => {
    try {
      if (/[?&]test(?:[=&]|$)/.test(location.search)) return true;
      if (navigator.webdriver) return true;
      return !!local && local.getItem(OFF) === "1";
    } catch (e) { return false; }
  };
  const okKey = (k) => /^[a-z0-9-]{3,64}$/.test(k || "");
  const fmt = (n) => n.toLocaleString("en-US") + (n === 1 ? " play" : " plays");

  function cached(slug) {
    try {
      const c = JSON.parse(session.getItem("bc-plays:" + slug));
      if (c && Date.now() - c.t < CACHE_MS) return c.v;
    } catch (e) {}
    return undefined;
  }
  function remember(slug, v) {
    try { session.setItem("bc-plays:" + slug, JSON.stringify({ t: Date.now(), v })); } catch (e) {}
  }
  function forget(slug) {
    try { session.removeItem("bc-plays:" + slug); } catch (e) {}
  }

  // The last total this browser showed for a game, or null. The key was bc-total: until 2027-01-01.
  // Those totals may hold plays counted twice, so they are dropped
  function seen(slug) {
    try {
      local.removeItem("bc-total:" + slug);
      const v = JSON.parse(local.getItem("bc-total2:" + slug));
      return Number.isInteger(v) && v >= 0 ? v : null;
    } catch (e) { return null; }
  }
  function see(slug, v) {
    try { local.setItem("bc-total2:" + slug, String(v)); } catch (e) {}
  }

  const pause = () => new Promise((ok) => setTimeout(ok, 10500 + Math.random() * 3000));

  // The live count at Abacus, or null when it still cannot be read after a few tries
  async function live(slug) {
    for (let i = 0; ; i++) {
      const n = await ask(slug);
      if (n !== null || i >= RETRIES) return n;
      await pause();
    }
  }

  // One read of the live count, or null when it fails. A key Abacus does not hold is 0
  async function ask(slug) {
    const c = cached(slug);
    if (c !== undefined) return c;
    try {
      const r = await fetch(`${API}/get/${NS}/${slug}`, { credentials: "omit", cache: "no-store" });
      if (r.status === 404) { remember(slug, 0); return 0; }
      if (!r.ok) return null;
      const n = Number((await r.json()).value);
      if (!Number.isInteger(n) || n < 0) return null;
      remember(slug, n);
      return n;
    } catch (e) { return null; }
  }

  // The saved counts from the daily backup, read once per page: { repo: { base, last } }
  let savedOnce = null;
  function saved() {
    if (!savedOnce) {
      savedOnce = fetch(SAVED, { credentials: "omit", cache: "no-cache" })
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => (j && typeof j.games === "object" && j.games) || null)
        .catch(() => null);
    }
    return savedOnce;
  }
  const whole = (n) => (Number.isInteger(n) && n >= 0 ? n : 0);

  // The total plays for one game, or null when neither count can be read.
  // base holds every count Abacus lost before the last backup. last is the live count that backup saw.
  // A live count below last is a bad read or a count Abacus lost since then. Either way the saved total
  // shows. If it was lost, the next backup moves last into base and new plays show again.
  async function get(slug) {
    if (!okKey(slug)) return null;
    const [n, all] = await Promise.all([live(slug), saved()]);
    const s = all && all[slug];
    const base = whole(s && s.base), last = whole(s && s.last);
    // One of the two could not be read: the highest total known, so the number never drops
    if (n === null || !all) {
      const known = [seen(slug), s ? base + last : null, n].filter((v) => v !== null);
      return known.length ? Math.max(...known) : null;
    }
    const total = base + Math.max(n, last);
    see(slug, total);
    return total;
  }

  // Adds one play. keepalive lets the request finish even if the page closes. Only a refusal (429)
  // is sent again: Abacus did not count it. Any other failure may have counted, so it is left alone
  async function hit(slug) {
    if (!okKey(slug) || skip()) return;
    forget(slug);
    try {
      for (let i = 0; i <= RETRIES; i++) {
        const r = await fetch(`${API}/hit/${NS}/${slug}`, { credentials: "omit", cache: "no-store", keepalive: true });
        if (r.status !== 429) return;
        await pause();
      }
    } catch (e) {}
  }

  window.BCPlays = { get, hit, fmt };

  // The Game Shelf: a count on each card's meta line, after the Updated stamp
  function shelf() {
    document.querySelectorAll(".card[data-repo]").forEach(async (card) => {
      const meta = card.querySelector(".meta");
      if (!meta) return;
      const slug = card.dataset.repo;
      const put = (n) => {
        if (n === null) return;
        let span = meta.querySelector(".plays");
        if (!span) {
          span = document.createElement("span");
          span.className = "plays";
          meta.append(" ", span);
        }
        span.textContent = "· " + fmt(n);
      };
      put(seen(slug));
      put(await get(slug));
    });
  }

  // A game page: the total under the version line. The play itself is counted on the play page
  function gamePage(slug, play) {
    const cta = play.closest(".cta") || play.parentElement;
    const anchor = cta && cta.nextElementSibling && cta.nextElementSibling.matches("p.note") ? cta.nextElementSibling : cta;
    const put = (n) => {
      if (n === null || !anchor) return;
      let p = document.querySelector("p.plays");
      if (!p) {
        p = document.createElement("p");
        p.className = "note plays";
        anchor.after(p);
      }
      p.textContent = "Played " + n.toLocaleString("en-US") + (n === 1 ? " time" : " times") + " in the browser so far.";
    };
    const show = async () => { put(seen(slug)); put(await get(slug)); };
    show();
    // Back from the game: read the count again so the new play shows
    window.addEventListener("pageshow", (e) => { if (e.persisted) { forget(slug); show(); } });
  }

  // A play page (play/, or 3d/ for Keeper of the Hollow): one play per opening
  function playPage(slug) {
    if (skip()) return;
    const k = "bc-played:" + slug;
    try {
      const t = Number(session.getItem(k));
      if (t && Date.now() - t < AGAIN_MS) return;
      session.setItem(k, String(Date.now()));
    } catch (e) {}
    hit(slug);
  }

  function start() {
    if (document.querySelector(".card[data-repo]")) return shelf();
    const parts = location.pathname.split("/").filter(Boolean);
    const slug = parts[0];
    if (!okKey(slug)) return;
    const play = [...document.querySelectorAll("a")].find((a) => a.textContent.trim() === "Play in your browser");
    if (play) return gamePage(slug, play);
    if (parts.length >= 2) playPage(slug);
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
