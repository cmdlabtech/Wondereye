import { useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import {
  ArrowLeft,
  CircleHelp,
  Glasses,
  Heart,
  List,
  Loader2,
  MessageSquare,
  Pause,
  Play,
  Search,
  Shuffle,
  X,
} from "lucide-react";
import { FLY_LANDMARK_DIST, FLY_PLACE_DIST, type MarkerPick } from "@/lib/globe-types";
import {
  findBySlug,
  formatType,
  landmarkId,
  landmarkSlug,
  loadLandmarks,
  TYPE_GROUPS,
  type Landmark,
  type TypeGroup,
} from "@/lib/landmarks";
import { Wordmark } from "@/components/wordmark";
import { PinCard } from "@/components/pin-card";
import { PlacesPanel } from "@/components/places-panel";
import { FeedbackForm, feedbackParams } from "@/components/feedback-button";
import { cn } from "@/lib/cn";
import { useCloseMap, useGlobeSession } from "@/lib/globe-session";

// Locked PayPal donate button (same link as the landing page and /support).
const DONATE_URL = "https://www.paypal.com/donate/?hosted_button_id=Z5SDZULELYGNS";
// Wondereye has no public web store listing (it is installed from Even Hub
// inside the Even Realities App), so link the hardware maker's site instead.
const EVEN_REALITIES_URL = "https://www.evenrealities.com/";
const OSM_COPYRIGHT_URL = "https://www.openstreetmap.org/copyright";
const DEFAULT_TITLE = "Wondereye · A globe of landmarks";
const SITE = "https://wondereye.app";

function setCanonical(href: string) {
  const link = document.querySelector<HTMLLinkElement>('link[rel="canonical"]');
  if (link) link.href = href;
  const og = document.querySelector<HTMLMetaElement>('meta[property="og:url"]');
  if (og) og.content = href;
}

/** Mirror the selected pin into ?p=<slug> and the tab title (no history spam). */
function syncPinUrl(slug: string | null, name: string | null) {
  const { pathname, search, hash } = window.location;
  const params = new URLSearchParams(search);
  params.delete("p");
  const rest = params.toString();
  // Built by hand so "~" and "," stay readable in shared links.
  const pin = slug ? `p=${encodeURIComponent(slug).replace(/%2C/g, ",")}` : "";
  const query = [pin, rest].filter(Boolean).join("&");
  const next = pathname + (query ? `?${query}` : "") + hash;
  if (next !== pathname + search + hash) {
    window.history.replaceState(window.history.state, "", next);
  }
  document.title = name ? `${name} · Wondereye` : DEFAULT_TITLE;
  setCanonical(SITE + pathname + (pin ? `?${pin}` : ""));
}

// Below Tailwind's sm breakpoint the header collapses search into a round button.
const NARROW_QUERY = "(max-width: 639px)";

function useNarrow(): boolean {
  const [narrow, setNarrow] = useState(() => typeof window !== "undefined" && window.matchMedia(NARROW_QUERY).matches);
  useEffect(() => {
    const mq = window.matchMedia(NARROW_QUERY);
    const sync = () => setNarrow(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);
  return narrow;
}

const HEADER_BUTTON =
  "chrome flex size-11 items-center justify-center text-fg transition-transform duration-150 ease-out active:scale-[0.96] sm:size-12";
const ABOUT_ROW =
  "flex min-h-11 w-full items-center gap-2.5 px-4 text-left text-sm text-fg transition-colors duration-150 ease-out hover:bg-surface-2";

type PlaceStatus = "idle" | "loading" | "none" | "error";

export function GlobeView() {
  const globe = useGlobeSession((s) => s.globe);
  const landmarks = useGlobeSession((s) => s.landmarks);
  const ready = useGlobeSession((s) => s.ready);
  const opening = useGlobeSession((s) => s.mode === "opening");
  const pending = useGlobeSession((s) => s.pendingLandmark);
  const setPending = useGlobeSession((s) => s.setPendingLandmark);
  const chromeZ = opening ? "z-20" : "z-30";
  const closeMap = useCloseMap();
  const narrow = useNarrow();
  const popupRef = useRef<HTMLDivElement>(null);
  const hoverTipRef = useRef<HTMLDivElement>(null);
  const resultsRef = useRef<HTMLDivElement>(null);
  const pickRef = useRef<MarkerPick | null>(null);
  const hoverRef = useRef<MarkerPick | null>(null);
  const visKeyRef = useRef("");
  const visAtRef = useRef(0);
  const deepLinkRef = useRef<string | null>(
    typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get("p"),
  );

  const [query, setQuery] = useState("");
  const [activeIdx, setActiveIdx] = useState(-1);
  const [openResults, setOpenResults] = useState(false);
  const [pick, setPick] = useState<MarkerPick | null>(null);
  const [hover, setHover] = useState<MarkerPick | null>(null);
  const [spinning, setSpinning] = useState(true);
  const [group, setGroup] = useState<TypeGroup>(TYPE_GROUPS[0]);
  const [visible, setVisible] = useState<Landmark[]>([]);
  const [panelOpen, setPanelOpen] = useState(() =>
    typeof window === "undefined" ? true : window.innerWidth >= 768,
  );
  const [searchOpen, setSearchOpen] = useState(false);
  const [placeStatus, setPlaceStatus] = useState<PlaceStatus>("idle");
  const [aboutOpen, setAboutOpen] = useState(false);
  // /map?feedback=1 (&from=app) opens the form on first render without touching the ? popover.
  const [feedbackInit] = useState(feedbackParams);
  const [feedbackOpen, setFeedbackOpen] = useState(feedbackInit.open);
  const inputRef = useRef<HTMLInputElement>(null);
  const searchWrapRef = useRef<HTMLDivElement>(null);
  const searchBtnRef = useRef<HTMLButtonElement>(null);
  const aboutRef = useRef<HTMLDivElement>(null);
  const aboutBtnRef = useRef<HTMLButtonElement>(null);
  const aboutFirstRef = useRef<HTMLAnchorElement>(null);
  const mobileSearching = narrow && searchOpen;
  const headerZ = aboutOpen || mobileSearching ? "z-40" : chromeZ;
  const live = useRef({ mobileSearching, query, aboutOpen });
  live.current = { mobileSearching, query, aboutOpen };

  pickRef.current = pick;
  hoverRef.current = hover;

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return landmarks.filter((m) => {
      if (group.types && !group.types.includes(m.type)) return false;
      if (q && !m.name.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [landmarks, query, group]);

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return filtered.slice(0, 6);
  }, [filtered, query]);

  useEffect(() => {
    const g = globe;
    if (!g) return;
    g.holdIdleSpin(!!pick);
    if (pick) {
      g.setSpin(false);
      setSpinning(false);
    }
  }, [pick, globe]);

  useEffect(() => {
    globe?.setTypeFilter(group.types);
  }, [globe, group]);

  const flyToLandmark = (lm: Landmark) => {
    setOpenResults(false);
    setPick({ kind: "pin", lat: lm.lat, lng: lm.lng, landmark: lm });
    const g = globe;
    if (!g) return;
    g.suppressPicks(700);
    g.setFocus(lm);
    setSpinning(false);
    void g.flyTo(lm.lat, lm.lng, FLY_LANDMARK_DIST);
  };

  // Open the pin named in ?p= once the globe is ready. The bundled snapshot
  // usually has it; otherwise wait for the live list before giving up.
  useEffect(() => {
    const slug = deepLinkRef.current;
    if (!slug || !globe || !ready) return;
    let alive = true;
    const tryOpen = (list: Landmark[]) => {
      if (!alive || deepLinkRef.current !== slug) return true;
      const hit = findBySlug(list, slug);
      if (!hit) return false;
      deepLinkRef.current = null;
      flyToLandmark(hit);
      return true;
    };
    if (!tryOpen(landmarks)) {
      void loadLandmarks()
        .then((list) => {
          if (!tryOpen(list) && alive) {
            deepLinkRef.current = null;
            syncPinUrl(null, null);
          }
        })
        .catch(() => {});
    }
    return () => {
      alive = false;
    };
  }, [globe, ready, landmarks]);

  useEffect(() => {
    if (deepLinkRef.current) return;
    const lm = pick?.kind === "pin" ? pick.landmark : undefined;
    syncPinUrl(lm ? landmarkSlug(lm, landmarks) : null, lm?.name ?? null);
  }, [pick, landmarks]);

  useEffect(
    () => () => {
      document.title = DEFAULT_TITLE;
      setCanonical(`${SITE}/`);
    },
    [],
  );

  useEffect(() => {
    if (!pending || !globe || !ready) return;
    const lm = pending;
    setPending(null);
    flyToLandmark(lm);
  }, [pending, globe, ready, setPending]);

  useEffect(() => {
    if (!globe) return;
    globe.setHandlers({
      onPick: (p) => {
        setPick(p);
        if (p?.kind === "pin" && p.landmark) {
          globe.setFocus(p.landmark);
          setSpinning(false);
          void globe.flyTo(p.lat, p.lng, FLY_LANDMARK_DIST, 1000);
        } else {
          globe.setFocus(null);
        }
      },
      onHover: setHover,
    });
    setSpinning(globe.spinning);
    return () => {
      globe.setHandlers({
        onPick: () => {},
        onHover: () => {},
      });
    };
  }, [globe]);

  useEffect(() => {
    if (!globe) return;
    let raf = 0;
    const boxSize = (node: HTMLDivElement) => {
      const cached = node.dataset.box;
      if (cached) {
        const [w, h] = cached.split(",");
        return { w: Number(w) || 320, h: Number(h) || 200 };
      }
      const w = node.offsetWidth || 320;
      const h = node.offsetHeight || 200;
      node.dataset.box = `${w},${h}`;
      return { w, h };
    };
    const place = (node: HTMLDivElement | null, lat: number, lng: number, lift: number) => {
      if (!node) return;
      const pos = globe.project(lat, lng, lift);
      if (!pos || !pos.visible) {
        node.style.visibility = "hidden";
        return;
      }
      node.style.visibility = "visible";
      const { w: boxW, h: boxH } = boxSize(node);
      const header = 88;
      const stageH = window.innerHeight;
      const stageW = window.innerWidth;
      const panel = document.getElementById("we-places");
      const panelBox = panel?.getBoundingClientRect();
      const rightInset =
        panelBox && stageW >= 768 && panelBox.width > 40 && panelBox.top < stageH * 0.7
          ? Math.max(0, stageW - panelBox.left) + 12
          : 12;
      const bottomInset =
        panelBox && stageW < 768 && panelBox.height > 40 ? Math.max(12, stageH - panelBox.top + 8) : 12;
      const gap = 16;
      const belowBottom = pos.y + gap + boxH;
      const aboveTop = pos.y - gap - boxH;
      const placeBelow = belowBottom <= stageH - bottomInset && (aboveTop < header || pos.y < stageH * 0.55);
      let top = placeBelow ? pos.y + gap : pos.y - gap - boxH;
      top = Math.min(Math.max(top, header), Math.max(header, stageH - boxH - bottomInset));
      const half = boxW / 2;
      const left = Math.min(Math.max(pos.x, half + 10), stageW - rightInset - half);
      node.style.left = `${left}px`;
      node.style.top = `${top}px`;
      node.style.transform = "translate(-50%, 0)";
    };
    const hide = (node: HTMLDivElement | null) => {
      if (!node) return;
      node.style.visibility = "hidden";
    };
    const sameSpot = (a: MarkerPick, b: MarkerPick) =>
      a.lat === b.lat && a.lng === b.lng && a.kind === b.kind;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const currentPick = pickRef.current;
      const currentHover = hoverRef.current;
      if (currentPick) place(popupRef.current, currentPick.lat, currentPick.lng, 0.08);
      else hide(popupRef.current);
      if (
        currentHover &&
        (currentHover.landmark?.name || currentHover.label) &&
        !(currentPick && sameSpot(currentHover, currentPick))
      ) {
        place(hoverTipRef.current, currentHover.lat, currentHover.lng, 0.07);
      } else {
        hide(hoverTipRef.current);
      }
      const now = performance.now();
      if (now - visAtRef.current > 180) {
        visAtRef.current = now;
        const vis = globe.visibleLandmarks(18);
        const key = vis.map(landmarkId).join("|");
        if (key !== visKeyRef.current) {
          visKeyRef.current = key;
          setVisible(vis);
        }
      }
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [globe]);

  useEffect(() => {
    delete popupRef.current?.dataset.box;
  }, [pick]);

  useEffect(() => {
    delete hoverTipRef.current?.dataset.box;
  }, [hover]);

  const closeSearch = (focusButton = true) => {
    setSearchOpen(false);
    setQuery("");
    setOpenResults(false);
    setActiveIdx(-1);
    setPlaceStatus("idle");
    if (focusButton) requestAnimationFrame(() => searchBtnRef.current?.focus());
  };

  const closeAbout = (focusButton = true) => {
    setAboutOpen(false);
    if (focusButton) aboutBtnRef.current?.focus();
  };

  const closeFeedback = () => {
    setFeedbackOpen(false);
    aboutBtnRef.current?.focus();
  };

  // flushSync so the input is visible (and focusable) inside the tap, which iOS needs to raise the keyboard.
  const openSearch = () => {
    setAboutOpen(false);
    setPanelOpen(false);
    flushSync(() => setSearchOpen(true));
    inputRef.current?.focus();
  };

  useEffect(() => {
    const onDoc = (e: MouseEvent) => {
      // composedPath, not contains(): the clicked button may already be unmounted (e.g. Clear).
      const path = e.composedPath();
      const inside = (el: Element | null) => !!el && path.includes(el);
      if (live.current.aboutOpen && !inside(aboutRef.current)) setAboutOpen(false);
      if (inside(resultsRef.current) || inside(document.getElementById("we-search"))) return;
      setOpenResults(false);
      if (
        live.current.mobileSearching &&
        !live.current.query.trim() &&
        !inside(searchWrapRef.current) &&
        !inside(searchBtnRef.current)
      ) {
        setSearchOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (live.current.aboutOpen) {
        setAboutOpen(false);
        aboutBtnRef.current?.focus();
      } else if (live.current.mobileSearching) {
        setSearchOpen(false);
        setQuery("");
        setOpenResults(false);
        setActiveIdx(-1);
        setPlaceStatus("idle");
        requestAnimationFrame(() => searchBtnRef.current?.focus());
      }
    };
    document.addEventListener("click", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("click", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, []);

  useEffect(() => {
    if (aboutOpen) aboutFirstRef.current?.focus();
  }, [aboutOpen]);

  const searchPlace = async (q: string) => {
    setOpenResults(true);
    setPlaceStatus("loading");
    try {
      const url = `https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(q)}`;
      const res = await fetch(url);
      if (!res.ok) {
        setPlaceStatus("error");
        return;
      }
      const results = (await res.json()) as { lat: string; lon: string; display_name?: string }[];
      const placeHit = results?.[0];
      if (!placeHit) {
        setPlaceStatus("none");
        return;
      }
      const lat = parseFloat(placeHit.lat);
      const lng = parseFloat(placeHit.lon);
      const label = String(placeHit.display_name ?? q);
      setPlaceStatus("idle");
      setOpenResults(false);
      globe?.dropGeocode(lat, lng, label);
      setPick({ kind: "geocode", lat, lng, label });
      globe?.setFocus(null);
      setSpinning(false);
      void globe?.flyTo(lat, lng, FLY_PLACE_DIST);
      if (live.current.mobileSearching) closeSearch(false);
    } catch {
      /* nominatim can block unnamed clients */
      setPlaceStatus("error");
    }
  };

  // A pick from the search box (not the list) also folds the mobile search row away.
  const pickFromSearch = (lm: Landmark) => {
    flyToLandmark(lm);
    if (mobileSearching) closeSearch(false);
  };

  const hoverLabel = hover?.landmark?.name ?? hover?.label ?? "";

  return (
    <div className="pointer-events-none">
      <header
        className={cn(
          "map-chrome-enter pointer-events-none fixed inset-x-0 top-0 p-3 max-[374px]:p-2 sm:p-4",
          headerZ,
        )}
      >
        <div className="mx-auto flex max-w-6xl items-center gap-2 max-[374px]:gap-1 sm:gap-3">
          <h1 className="sr-only">Wondereye: explore landmarks on an interactive globe</h1>
          <div className="chrome pointer-events-auto hidden h-12 min-w-0 shrink-0 items-center rounded-full px-4 sm:flex">
            <Wordmark
              to="/"
              size="md"
              kicker="Places"
              onClick={(e) => {
                e.preventDefault();
                closeMap();
              }}
            />
          </div>

          <div
            className={cn(
              "chrome pointer-events-auto h-12 min-w-0 items-center rounded-full px-3.5 max-[374px]:px-2 max-[359px]:[&_.pin-mark]:hidden sm:hidden",
              searchOpen ? "hidden" : "flex",
            )}
          >
            <Wordmark
              to="/"
              size="sm"
              onClick={(e) => {
                e.preventDefault();
                closeMap();
              }}
            />
          </div>

          <div
            ref={searchWrapRef}
            className={cn("pointer-events-auto relative min-w-0 flex-1", !searchOpen && "max-sm:hidden")}
          >
            <div className="chrome relative flex h-12 items-center rounded-full focus-within:shadow-[var(--shadow-ring-hover)]">
              <button
                type="button"
                aria-label="Close search"
                onClick={() => closeSearch()}
                className="flex size-11 shrink-0 items-center justify-center rounded-full text-fg sm:hidden"
              >
                <ArrowLeft className="size-4" />
              </button>
              <Search className="pointer-events-none absolute top-1/2 left-3.5 hidden size-4 -translate-y-1/2 text-muted sm:block" />
              <input
                ref={inputRef}
                id="we-search"
                type="text"
                aria-label="Search landmarks or places"
                inputMode="search"
                value={query}
                placeholder="Search a landmark or a place…"
                autoComplete="off"
                autoCorrect="off"
                spellCheck={false}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setOpenResults(true);
                  setActiveIdx(-1);
                  setPlaceStatus("idle");
                  // The mobile search row has its own results; the Places sheet would cover them.
                  if (!panelOpen && window.innerWidth < 768 && !mobileSearching) setPanelOpen(true);
                }}
                onFocus={() => query.trim() && setOpenResults(true)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    if (activeIdx >= 0 && activeIdx < matches.length) pickFromSearch(matches[activeIdx]);
                    else if (matches[0]) pickFromSearch(matches[0]);
                    else if (query.trim()) void searchPlace(query);
                  } else if (e.key === "Escape") {
                    setOpenResults(false);
                    if (!mobileSearching) (e.target as HTMLInputElement).blur();
                  } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                    e.preventDefault();
                    const max = matches.length;
                    setOpenResults(true);
                    setActiveIdx((i) =>
                      e.key === "ArrowDown" ? Math.min(i + 1, max) : Math.max(i - 1, 0),
                    );
                  }
                }}
                className="h-full min-w-0 flex-1 bg-transparent pr-2 pl-0 text-sm text-fg outline-none placeholder:text-muted sm:w-full sm:pr-4 sm:pl-10"
              />
              {query ? (
                <button
                  type="button"
                  aria-label="Clear search"
                  onClick={() => {
                    setQuery("");
                    setOpenResults(false);
                    setPlaceStatus("idle");
                    inputRef.current?.focus();
                  }}
                  className="flex size-11 shrink-0 items-center justify-center rounded-full text-muted hover:text-fg sm:hidden"
                >
                  <X className="size-4" />
                </button>
              ) : null}
            </div>
            {openResults && query.trim() && (!panelOpen || mobileSearching) && (
              <div
                ref={resultsRef}
                className="chrome absolute top-full right-0 left-0 mt-2 overflow-hidden rounded-xl"
                onPointerDown={(e) => e.stopPropagation()}
                onPointerUp={(e) => e.stopPropagation()}
              >
                {matches.map((m, i) => (
                  <button
                    key={`${m.name}-${m.lat}`}
                    type="button"
                    onClick={() => pickFromSearch(m)}
                    className={cn(
                      "flex w-full items-center justify-between gap-3 px-4 py-3 text-left text-sm text-fg transition-colors duration-150 ease-out",
                      i === activeIdx ? "bg-surface-2" : "hover:bg-surface-2",
                    )}
                  >
                    <span className="truncate">{m.name}</span>
                    <span className="shrink-0 text-xs tracking-[0.14em] text-muted uppercase">
                      {formatType(m.type)}
                    </span>
                  </button>
                ))}
                {!matches.length && placeStatus === "idle" ? (
                  <p className="px-4 pt-3 text-sm text-muted">
                    No places match that. Try another name, or search it as a city.
                  </p>
                ) : null}
                {placeStatus === "loading" ? (
                  <p role="status" className="flex items-center gap-2 px-4 py-3 text-sm text-muted">
                    <Loader2 className="size-4 animate-spin" />
                    Searching places…
                  </p>
                ) : (
                  <>
                    {placeStatus === "none" ? (
                      <p role="status" className="px-4 pt-3 text-sm text-muted">
                        No place found for &ldquo;{query.trim()}&rdquo;.
                      </p>
                    ) : null}
                    {placeStatus === "error" ? (
                      <p role="status" className="px-4 pt-3 text-sm text-muted">
                        Place search isn&rsquo;t available right now. Try again later.
                      </p>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => void searchPlace(query)}
                      className={cn(
                        "w-full px-4 py-3 text-left text-sm text-muted italic",
                        activeIdx === matches.length ? "bg-surface-2" : "hover:bg-surface-2",
                      )}
                    >
                      Search &ldquo;{query.trim()}&rdquo; as a place…
                    </button>
                  </>
                )}
              </div>
            )}
          </div>

          <div
            className={cn(
              "pointer-events-auto flex items-center gap-1.5 max-[374px]:gap-1 sm:gap-2",
              !searchOpen && "max-sm:ml-auto",
              searchOpen && "max-sm:hidden",
            )}
          >
            <button
              ref={searchBtnRef}
              type="button"
              aria-label="Search landmarks or places"
              aria-expanded={searchOpen}
              aria-controls="we-search"
              onClick={openSearch}
              className={cn(HEADER_BUTTON, "rounded-full sm:hidden")}
            >
              <Search className="size-4" />
            </button>
            <button
              type="button"
              aria-label={panelOpen ? "Hide places" : "Show places"}
              aria-pressed={panelOpen}
              onClick={() => setPanelOpen((v) => !v)}
              className="chrome hidden size-12 items-center justify-center text-fg transition-transform duration-150 ease-out active:scale-[0.96] md:flex"
            >
              <List className="size-4" />
            </button>
            <button
              type="button"
              aria-label="Surprise me"
              onClick={() => {
                if (!filtered.length) return;
                flyToLandmark(filtered[Math.floor(Math.random() * filtered.length)]);
              }}
              className={HEADER_BUTTON}
            >
              <Shuffle className="size-4" />
            </button>
            <button
              type="button"
              aria-label={spinning ? "Pause spin" : "Resume spin"}
              onClick={() => {
                const next = !spinning;
                setSpinning(next);
                globe?.setSpin(next);
              }}
              className={HEADER_BUTTON}
            >
              {spinning ? <Pause className="size-4" /> : <Play className="size-4 ml-px" />}
            </button>
            <div
              ref={aboutRef}
              className="relative"
              onBlur={(e) => {
                const next = e.relatedTarget;
                if (aboutOpen && next instanceof Node && !e.currentTarget.contains(next)) setAboutOpen(false);
              }}
            >
              <button
                ref={aboutBtnRef}
                type="button"
                aria-label="About and feedback"
                aria-haspopup="dialog"
                aria-expanded={aboutOpen}
                aria-controls="we-about"
                onClick={() => setAboutOpen((v) => !v)}
                className={cn(HEADER_BUTTON, aboutOpen && "bg-surface-2")}
              >
                <CircleHelp className="size-4" />
              </button>
              {aboutOpen && (
                <div
                  id="we-about"
                  role="dialog"
                  aria-label="About Wondereye"
                  className="chrome absolute top-full right-0 mt-2 w-72 max-w-[calc(100vw-1.5rem)] rounded-xl py-1"
                >
                  <div className="flex items-center justify-between gap-3 pr-1 pl-4">
                    <p className="text-xs tracking-[0.18em] text-ink/45 uppercase">About</p>
                    <button
                      type="button"
                      aria-label="Close"
                      onClick={() => closeAbout()}
                      className="flex size-11 items-center justify-center text-ink/40 transition-colors duration-150 ease-out hover:text-ink"
                    >
                      <X className="size-4" />
                    </button>
                  </div>
                  <a
                    ref={aboutFirstRef}
                    href="/"
                    onClick={(e) => {
                      e.preventDefault();
                      setAboutOpen(false);
                      closeMap();
                    }}
                    className={ABOUT_ROW}
                  >
                    What&rsquo;s Wondereye?
                  </a>
                  <button
                    type="button"
                    onClick={() => {
                      setAboutOpen(false);
                      setFeedbackOpen(true);
                    }}
                    className={ABOUT_ROW}
                  >
                    <MessageSquare className="size-4 text-muted" aria-hidden="true" />
                    Send feedback
                  </button>
                  <hr className="my-1 border-border" />
                  <a href={EVEN_REALITIES_URL} target="_blank" rel="noopener noreferrer" className={ABOUT_ROW}>
                    <Glasses className="size-3.5 text-primary" aria-hidden="true" />
                    Made for Even Realities G2
                  </a>
                  <a
                    href={DONATE_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={cn(ABOUT_ROW, "font-medium text-primary hover:text-primary-dim")}
                  >
                    <Heart className="size-3 shrink-0" aria-hidden="true" />
                    Support
                  </a>
                  <a href="/privacy" className={ABOUT_ROW}>
                    Privacy
                  </a>
                  <hr className="my-1 border-border" />
                  <div className="px-4 pt-2 pb-3 text-xs leading-relaxed text-muted">
                    <a
                      href={OSM_COPYRIGHT_URL}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="transition-colors hover:text-fg"
                    >
                      Place data &copy; OpenStreetMap
                    </a>
                    <p>Earth imagery: NASA Earth Observatory</p>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </header>

      {!ready && (
        <div className="chrome pointer-events-none fixed top-20 left-1/2 z-30 flex -translate-x-1/2 items-center gap-2 px-4 py-2 text-sm text-muted">
          <Loader2 className="size-4 animate-spin" />
          Bringing the globe in…
        </div>
      )}

      <PlacesPanel
        open={panelOpen}
        landmarks={landmarks}
        query={query}
        group={group}
        visible={visible}
        selected={pick?.landmark ?? null}
        onToggle={() => setPanelOpen((v) => !v)}
        onSelect={flyToLandmark}
        onGroup={setGroup}
      />

      <div
        ref={hoverTipRef}
        className="pin-tip pointer-events-none invisible fixed z-30 px-3 py-1.5 text-xs tracking-wide"
      >
        {hoverLabel}
      </div>

      <div
        ref={popupRef}
        className={cn(
          "fixed z-30 w-[min(22.5rem,calc(100vw-1.5rem))]",
          pick ? "pointer-events-auto" : "pointer-events-none invisible",
        )}
      >
        {pick ? (
          <PinCard
            key={`${pick.kind}-${pick.lat.toFixed(4)}-${pick.lng.toFixed(4)}`}
            pick={pick}
            onClose={() => setPick(null)}
          />
        ) : null}
      </div>

      {feedbackOpen ? (
        <div className={cn("pointer-events-auto fixed bottom-[4.9rem] left-3 md:bottom-3", chromeZ)}>
          <FeedbackForm fromApp={feedbackInit.fromApp} onClose={closeFeedback} />
        </div>
      ) : null}

      <p
        className={cn(
          "map-chrome-enter pointer-events-none fixed bottom-3 left-3 hidden px-2 py-1 text-xs text-muted xl:block",
          chromeZ,
        )}
      >
        Drag to orbit · scroll to zoom · browse the list
      </p>
    </div>
  );
}
