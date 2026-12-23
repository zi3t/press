import { demoVolumes, type VolumeDefinition } from "../content/volumes";
import {
  generateBackdropDataUrl,
  generateColophonPlates,
  type HighlighterColor
} from "../three/cover-painter";
import { PressThreeStage, type PressThemeMode } from "../three/stage";
import {
  applyEscapeStep,
  buildRouteUrl,
  FEATURED_VOLUME_COUNT,
  nextTheme,
  parseRouteToState,
  stepVerticalShelf,
  wrapIndex,
  type CatalogueRouteSpec,
  type CatalogueState,
  type PressShelfMode
} from "./catalogue-state";

const THEME_STORAGE_KEY = "zi3t-press-theme";

const THEME_ICONS: Record<PressThemeMode, string> = {
  morning:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v3M12 19v3M4.93 4.93l2.12 2.12M16.95 16.95l2.12 2.12M2 12h3M19 12h3M4.93 19.07l2.12-2.12M16.95 7.05l2.12-2.12"/></svg>',
  noon:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="12" cy="12" r="7.5"/></svg>',
  night:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5Z"/></svg>'
};

const MAGNIFIER_PLUS_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.8-3.8M11 8v6M8 11h6"/></svg>';

const MAGNIFIER_CLOSE_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M9 9l6 6M15 9l-6 6"/></svg>';

const readStoredTheme = (): PressThemeMode => {
  try {
    const raw = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (raw === "morning" || raw === "noon" || raw === "night") return raw;
  } catch {
    // Ignore storage errors in private contexts.
  }
  return "morning";
};

const writeStoredTheme = (theme: PressThemeMode): void => {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // Ignore storage errors.
  }
};

const deriveCatalogueDarkBg = (hex: string): string => {
  const r = parseInt(hex.slice(1, 3), 16) || 40;
  const g = parseInt(hex.slice(3, 5), 16) || 38;
  const b = parseInt(hex.slice(5, 7), 16) || 46;
  const mixR = Math.round(24 + r * 0.34);
  const mixG = Math.round(23 + g * 0.34);
  const mixB = Math.round(28 + b * 0.34);
  return `rgb(${mixR}, ${mixG}, ${mixB})`;
};

export const mountNewPressApp = (): void => {
  const volumes = demoVolumes;
  if (volumes.length === 0) return;

  const basePath = document.body.dataset.pressCatalogue ?? "/press/";
  const assetsBase = document.body.dataset.pressAssets ?? basePath;
  const routeSpec: CatalogueRouteSpec = {
    basePath,
    slugs: volumes.map((v) => v.slug)
  };

  // DOM anchors
  const shelfModeBtn = document.querySelector<HTMLButtonElement>("[data-press-shelf-mode]");
  const tickerWrap = document.querySelector<HTMLElement>("[data-press-ticker-wrap]");
  const tickerTrack = document.querySelector<HTMLElement>("[data-press-ticker-track]");
  const stagePlate = document.querySelector<HTMLElement>("[data-press-stage-plate]");
  const stageHost = document.querySelector<HTMLElement>("[data-press-stage-host]");
  const stageHit = document.querySelector<HTMLElement>("[data-press-stage-hit]");
  const cardsTrack = document.querySelector<HTMLElement>("[data-press-cards-track]");
  const featuredCards = [0, 1, 2].map((i) =>
    document.querySelector<HTMLElement>(`[data-press-card="${i}"]`)
  );
  const coverPills = document.querySelector<HTMLElement>("[data-press-cover-pills]");
  const pillDetailsBtn = document.querySelector<HTMLButtonElement>("[data-press-pill-details]");
  const pillOpenBtn = document.querySelector<HTMLButtonElement>("[data-press-pill-open]");
  const pillCloseBtn = document.querySelector<HTMLButtonElement>("[data-press-pill-close]");
  const fallbackTitle = document.querySelector<HTMLElement>("[data-press-fallback-title]");
  const fallbackMeta = document.querySelector<HTMLElement>("[data-press-fallback-meta]");
  const fallbackCard = document.querySelector<HTMLElement>("[data-press-fallback-card]");

  const themeBtn = document.querySelector<HTMLButtonElement>("[data-press-theme-toggle]");
  const escHomeBtn = document.querySelector<HTMLButtonElement>("[data-press-esc-home]");
  const magnifierBtn = document.querySelector<HTMLButtonElement>("[data-press-magnifier]");
  const lookMagnifierBtn = document.querySelector<HTMLButtonElement>("[data-press-look-magnifier]");
  const openBookBtn = document.querySelector<HTMLButtonElement>("[data-press-open-book]");
  const viewDetailsBtn = document.querySelector<HTMLButtonElement>("[data-press-view-details]");
  const menuTrigger = document.querySelector<HTMLButtonElement>("[data-press-menu-trigger]");
  const menuTitleEl = document.querySelector<HTMLElement>("[data-press-menu-title]");
  const libraryPopover = document.querySelector<HTMLElement>("[data-press-library-popover]");
  const libraryList = document.querySelector<HTMLElement>("[data-press-library-list]");

  // Look Inside toolbar controls
  const spreadPrevBtn = document.querySelector<HTMLButtonElement>("[data-press-spread-prev]");
  const spreadNextBtn = document.querySelector<HTMLButtonElement>("[data-press-spread-next]");
  const spreadLeftEl = document.querySelector<HTMLElement>("[data-press-spread-left]");
  const spreadRightEl = document.querySelector<HTMLElement>("[data-press-spread-right]");
  const spreadCopyBtn = document.querySelector<HTMLButtonElement>("[data-press-spread-copy]");
  const lookCloseBtn = document.querySelector<HTMLButtonElement>("[data-press-look-close]");
  const swatchPinkBtn = document.querySelector<HTMLButtonElement>('[data-press-swatch="pink"]');
  const swatchYellowBtn = document.querySelector<HTMLButtonElement>('[data-press-swatch="yellow"]');

  // Editorial detail nodes
  const detailTitle = document.querySelector<HTMLElement>("[data-press-detail-title]");
  const detailAuthor = document.querySelector<HTMLElement>("[data-press-detail-author]");
  const detailProse = document.querySelector<HTMLElement>("[data-press-detail-prose]");
  const detailAbout = document.querySelector<HTMLElement>("[data-press-detail-about]");
  const detailSpecChip = document.querySelector<HTMLElement>("[data-press-detail-spec]");
  const detailOpenBtn = document.querySelector<HTMLButtonElement>("[data-press-detail-open-book]");
  const detailColophonJump = document.querySelector<HTMLButtonElement>("[data-press-jump-colophon]");
  const praiseGrid = document.querySelector<HTMLElement>("[data-press-praise-grid]");
  const colophonDetails = document.querySelector<HTMLElement>("[data-press-colophon-details]");
  const colophonTypefaces = document.querySelector<HTMLElement>("[data-press-colophon-typefaces]");
  const colophonMaterials = document.querySelector<HTMLElement>("[data-press-colophon-materials]");
  const colophonTechniques = document.querySelector<HTMLElement>("[data-press-colophon-techniques]");
  const specimenImg = document.querySelector<HTMLImageElement>("[data-press-specimen-img]");
  const specimenGhost = document.querySelector<HTMLImageElement>("[data-press-specimen-ghost]");
  const specimenTabs = document.querySelector<HTMLElement>("[data-press-specimen-tabs]");
  const creditsDialog = document.querySelector<HTMLDialogElement>("#press-credits");

  const backdropCache = new Map<string, string>();
  const colophonPlateCache = new Map<string, string[]>();

  const VOLUME_BACKDROP_MAP: Record<string, string> = {
    surfaces: "backdrop-surfaces.jpg",
    geometry: "backdrop-geometry.jpg",
    interaction: "backdrop-interaction.jpg",
    routing: "backdrop-terracotta.jpg",
    integration: "backdrop-interaction.jpg",
    typography: "backdrop-terracotta.jpg",
    acoustics: "backdrop-botanical.jpg",
    materials: "backdrop-geometry.jpg",
    optics: "backdrop-surfaces.jpg",
    cartography: "backdrop-surfaces.jpg",
    ceramics: "backdrop-botanical.jpg",
    botany: "backdrop-botanical.jpg",
    archives: "backdrop-interaction.jpg",
    mechanics: "backdrop-geometry.jpg",
    structures: "backdrop-terracotta.jpg"
  };

  const getBackdrop = (vol: VolumeDefinition): string => {
    let url = backdropCache.get(vol.slug);
    if (!url) {
      const file = VOLUME_BACKDROP_MAP[vol.slug];
      if (file) {
        const cleanBase = assetsBase.endsWith("/") ? assetsBase : `${assetsBase}/`;
        url = `${cleanBase}press-art/${file}`;
      } else {
        url = generateBackdropDataUrl(vol);
      }
      backdropCache.set(vol.slug, url);
    }
    return url;
  };

  const getColophonPlates = (vol: VolumeDefinition): readonly string[] => {
    let plates = colophonPlateCache.get(vol.slug);
    if (!plates) {
      plates = [
        ...generateColophonPlates(vol, (plateIdx, dataUrl) => {
          const cached = colophonPlateCache.get(vol.slug);
          if (!cached) return;
          cached[plateIdx] = dataUrl;
          if (vol.slug === lastRenderedSlug) {
            if (activeSpecimenIndex === plateIdx && specimenImg) {
              specimenImg.src = dataUrl;
            }
            const thumb = specimenTabs?.querySelector<HTMLImageElement>(
              `[data-specimen-thumb="${plateIdx}"]`
            );
            if (thumb) thumb.src = dataUrl;
          }
        })
      ];
      colophonPlateCache.set(vol.slug, plates);
    }
    return plates;
  };

  // Paint all 3 separate stacked rounded painting cards upfront (onto inner parallax media layer!)
  const setCardBackdrop = (cardEl: HTMLElement | null, bgUrl: string): void => {
    if (!cardEl) return;
    const media = cardEl.querySelector<HTMLElement>(".press-featured-card-media") ?? cardEl;
    if (media.style.backgroundImage !== bgUrl) {
      media.style.backgroundImage = bgUrl;
    }
  };
  featuredCards.forEach((cardEl, idx) => {
    const vol = volumes[idx];
    if (cardEl && vol) {
      setCardBackdrop(cardEl, `url("${getBackdrop(vol)}")`);
    }
  });

  const parsedInitial = parseRouteToState(window.location.pathname, window.location.search, routeSpec);

  let state: CatalogueState = {
    activeIndex: parsedInitial.activeIndex ?? 0,
    shelfMode: parsedInitial.shelfMode ?? "featured",
    detailOpen: parsedInitial.detailOpen ?? false,
    bookOpen: parsedInitial.bookOpen ?? false,
    spreadIndex: parsedInitial.spreadIndex ?? 0,
    highlighter: "none",
    magnifier: false,
    menuOpen: false,
    theme: readStoredTheme()
  };

  let activeSpecimenIndex = 0;
  let lastRenderedSlug = "";
  let pillHideTimer = 0;
  let savedCatalogueIndex = FEATURED_VOLUME_COUNT - 1;
  let ignoreScrollUntil = 0;
  let scrollAnimRaf = 0;
  let lastProgrammaticScrollY = 0;
  let autoTourTimer = 0;
  let autoTourCancelled = false;
  let autoTourActive = false;

  const prefersReducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const easeInOutCubic = (t: number): number =>
    t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;

  const cancelScrollAnim = (): void => {
    if (scrollAnimRaf) {
      cancelAnimationFrame(scrollAnimRaf);
      scrollAnimRaf = 0;
    }
  };

  const cancelFirstEntryAutoTour = (): void => {
    autoTourCancelled = true;
    if (autoTourTimer) {
      window.clearTimeout(autoTourTimer);
      autoTourTimer = 0;
    }
    if (autoTourActive) {
      autoTourActive = false;
      cancelScrollAnim();
    }
  };

  const getScrollStepPx = (): number => Math.max(320, Math.round(window.innerHeight * 0.92));

  const scrollProgressForState = (s: CatalogueState): number => {
    if (s.shelfMode === "catalogue") return FEATURED_VOLUME_COUNT;
    return Math.min(FEATURED_VOLUME_COUNT - 1, s.activeIndex);
  };

  let cachedCardH = stagePlate?.clientHeight || 600;
  let lastSyncedScrollP = Number.NaN;
  if (stagePlate) {
    new ResizeObserver(() => {
      cachedCardH = stagePlate.clientHeight || 600;
      lastSyncedScrollP = Number.NaN;
    }).observe(stagePlate);
  }

  const cardsViewport = cardsTrack?.parentElement ?? null;

  const updateCardsTrackPosition = (scrollP: number): void => {
    if (!cardsTrack || !stagePlate) return;
    if (state.detailOpen) {
      if (cardsViewport) cardsViewport.style.opacity = "1";
      // In split details, pin the active book's card (or Card 0 for non-featured) cleanly in place
      const cardIdx = Math.min(FEATURED_VOLUME_COUNT - 1, state.activeIndex);
      const y = -cardIdx * (cachedCardH + 18);
      cardsTrack.style.transform = `translate3d(0, ${y}px, 0)`;
      // Reset card parallax cleanly in Details mode & ensure non-featured volumes show their own backdrop plate
      const vol = volumes[state.activeIndex];
      featuredCards.forEach((cardEl, idx) => {
        if (!cardEl) return;
        cardEl.style.transform = "";
        const media = cardEl.querySelector<HTMLElement>(".press-featured-card-media");
        if (media) media.style.transform = "translate3d(0, 0, 0) scale(1.02)";
        if (idx === cardIdx && vol) {
          setCardBackdrop(cardEl, `url("${getBackdrop(vol)}")`);
        }
      });
      return;
    }

    // Restore each of the 3 Featured cards to its own painting + apply subtle inner-window parallax!
    featuredCards.forEach((cardEl, idx) => {
      const vol = volumes[idx];
      if (!cardEl || !vol) return;
      setCardBackdrop(cardEl, `url("${getBackdrop(vol)}")`);
      if (prefersReducedMotion) {
        cardEl.style.transform = "";
        const media = cardEl.querySelector<HTMLElement>(".press-featured-card-media");
        if (media) media.style.transform = "";
        return;
      }
      const d = Math.max(-1.25, Math.min(1.25, idx - scrollP));
      const absD = Math.abs(d);
      const frameScale = 1 - Math.min(0.024, absD * 0.024);
      cardEl.style.transform = `scale(${frameScale.toFixed(4)})`;
      const media = cardEl.querySelector<HTMLElement>(".press-featured-card-media");
      if (media) {
        const paraY = Math.max(-8.5, Math.min(8.5, -d * 7.2));
        const mediaScale = 1.08 - 0.025 * Math.max(0, 1 - absD);
        media.style.transform = `translate3d(0, ${paraY.toFixed(2)}%, 0) scale(${mediaScale.toFixed(4)})`;
      }
    });

    const cardH = cachedCardH;
    const stride = cardH + 18;
    const settledInCatalogue = scrollP >= FEATURED_VOLUME_COUNT - 0.025;
    const extraClearance = settledInCatalogue ? 28 : 0;
    cardsTrack.style.transform = `translate3d(0, ${-scrollP * stride - extraClearance}px, 0)`;
    if (cardsViewport) {
      if (state.shelfMode === "catalogue" && state.bookOpen) {
        cardsViewport.style.opacity = "0";
      } else if (scrollP > FEATURED_VOLUME_COUNT - 0.16) {
        const fade = Math.max(0, Math.min(1, (FEATURED_VOLUME_COUNT - 0.02 - scrollP) / 0.14));
        cardsViewport.style.opacity = String(fade);
      } else {
        cardsViewport.style.opacity = "1";
      }
    }
  };

  const scrollToProgress = (
    targetP: number,
    smooth = true,
    durationOverrideMs?: number,
    onComplete?: () => void
  ): void => {
    if (state.detailOpen || state.bookOpen) return;
    cancelScrollAnim();
    const stepPx = getScrollStepPx();
    const targetTop = Math.round(targetP * stepPx);
    if (!smooth || prefersReducedMotion) {
      ignoreScrollUntil = performance.now() + 80;
      lastProgrammaticScrollY = targetTop;
      window.scrollTo({ top: targetTop, behavior: "instant" });
      onComplete?.();
      return;
    }

    const startTop = window.scrollY;
    const delta = targetTop - startTop;
    if (Math.abs(delta) < 1) {
      onComplete?.();
      return;
    }

    const curP = startTop / stepPx;
    const hopSpan = Math.abs(targetP - curP);
    const entersCatalogue = targetP >= FEATURED_VOLUME_COUNT - 0.05 && curP < FEATURED_VOLUME_COUNT - 0.2;
    const durationMs =
      durationOverrideMs ??
      (entersCatalogue && hopSpan <= 1.25
        ? 1650
        : Math.round(Math.min(1850, 620 + hopSpan * 360)));

    const startTime = performance.now();
    const step = (now: number): void => {
      const elapsed = now - startTime;
      const rawT = Math.min(1, Math.max(0, elapsed / durationMs));
      const eased = easeInOutCubic(rawT);
      const nextY = startTop + delta * eased;
      lastProgrammaticScrollY = nextY;
      window.scrollTo({ top: nextY, behavior: "instant" });
      if (rawT < 1) {
        scrollAnimRaf = requestAnimationFrame(step);
      } else {
        scrollAnimRaf = 0;
        onComplete?.();
      }
    };
    scrollAnimRaf = requestAnimationFrame(step);
  };

  const setCoverPillsVisible = (visible: boolean): void => {
    if (!coverPills) return;
    window.clearTimeout(pillHideTimer);
    if (visible) {
      coverPills.classList.add("is-visible");
    } else {
      pillHideTimer = window.setTimeout(() => {
        if (!coverPills.matches(":hover")) {
          coverPills.classList.remove("is-visible");
        }
      }, 120);
    }
  };

  coverPills?.addEventListener("pointerenter", () => {
    window.clearTimeout(pillHideTimer);
    coverPills.classList.add("is-visible");
    stage?.setExternalHoverActive(true);
  });
  coverPills?.addEventListener("pointerleave", () => {
    stage?.setExternalHoverActive(false);
    setCoverPillsVisible(false);
  });

  // Mount full-viewport unclipped Three.js stage
  let stage: PressThreeStage | null = null;
  if (stageHost && stagePlate && stageHit) {
    try {
      stage = new PressThreeStage(
        { canvasHost: stageHost, plateEl: stagePlate, hitEl: stageHit },
        {
          onBookClick: () => {
            updateState({ bookOpen: true, menuOpen: false }, "push");
          },
          onOpenPageClick: (side, grabV) => {
            stepSpread(side === "right" ? 1 : -1, grabV);
          },
          onSpreadCommitted: (finalIndex) => {
            state = { ...state, spreadIndex: finalIndex };
            renderUI(false);
            syncHistory("replace");
          },
          onPageTurnDragChange: (active) => {
            document.body.classList.toggle("is-page-turning", active);
          },
          onOpenCenterHoverChange: (hoveringCenter) => {
            document.body.classList.toggle("is-open-center-hover", hoveringCenter);
          },
          onSelectVolume: (index) => {
            savedCatalogueIndex = index;
            updateState({ activeIndex: index, spreadIndex: 0 }, "replace");
          },
          onHoverActiveChange: (hovering) => {
            setCoverPillsVisible(hovering && !state.bookOpen && !state.magnifier);
          },
          onDragStateChange: (dragging) => {
            document.body.classList.toggle("is-book-dragging", dragging);
            if (dragging) setCoverPillsVisible(false);
          },
          onActiveBookCenterChange: (centerPct) => {
            if (coverPills) {
              coverPills.style.left = `${centerPct.toFixed(2)}%`;
            }
          }
        }
      );
      const initP = scrollProgressForState(state);
      stage.setVolumes(volumes, state.activeIndex, initP);
      if ("fonts" in document && document.fonts?.ready) {
        const monoLoadedInitially = document.fonts.check('16px "Departure Mono"');
        if (!monoLoadedInitially) {
          void document.fonts.ready.then(() => {
            stage?.refreshTypographyTextures();
          });
        }
      }
    } catch (error) {
      console.warn("WebGL stage unavailable; showing editorial fallback.", error);
      document.body.classList.add("is-webgl-fallback");
    }
  }

  // Keep stacked painting cards smoothly locked to stage's damped scrollP without idle DOM churn
  const syncCardsLoop = (): void => {
    requestAnimationFrame(syncCardsLoop);
    if (!stage || state.detailOpen) return;
    const p = stage.getSmoothScrollProgress();
    if (Math.abs(p - lastSyncedScrollP) < 1e-4) return;
    lastSyncedScrollP = p;
    updateCardsTrackPosition(p);
  };
  requestAnimationFrame(syncCardsLoop);

  // Build 3× horizontal ticker strip
  const tickerButtons: HTMLButtonElement[] = [];
  if (tickerTrack) {
    tickerTrack.innerHTML = "";
    for (let copy = 0; copy < 3; copy += 1) {
      volumes.forEach((vol, volIndex) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "press-ticker-item";
        btn.dataset.volIndex = String(volIndex);
        btn.dataset.copy = String(copy);
        btn.innerHTML = `<span>${vol.title}</span><sup class="press-ticker-format">(${vol.format})</sup>`;
        btn.addEventListener("click", () => {
          if (volIndex === state.activeIndex) {
            if (!state.bookOpen) updateState({ bookOpen: true, menuOpen: false }, "push");
            return;
          }
          if (state.shelfMode === "featured") {
            if (volIndex < FEATURED_VOLUME_COUNT) {
              updateState({ activeIndex: volIndex, spreadIndex: 0 }, "replace");
              scrollToProgress(volIndex, true);
            } else {
              savedCatalogueIndex = volIndex;
              updateState({ shelfMode: "catalogue", activeIndex: volIndex, spreadIndex: 0 }, "replace");
              scrollToProgress(FEATURED_VOLUME_COUNT, true);
            }
          } else {
            savedCatalogueIndex = volIndex;
            updateState({ activeIndex: volIndex, spreadIndex: 0 }, "replace");
          }
        });
        tickerTrack.appendChild(btn);
        tickerButtons.push(btn);
      });
    }
  }

  // Build Library Popover Volume Index with crisp micro-stagger indices
  const libraryButtons: HTMLButtonElement[] = [];
  if (libraryList) {
    libraryList.innerHTML = "";
    volumes.forEach((vol, volIndex) => {
      const li = document.createElement("li");
      li.style.setProperty("--stagger-i", String(Math.min(volIndex, 10)));
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "press-popover-item";
      btn.innerHTML = `<span>[ ▶ ] ${vol.title}</span><span class="press-popover-item-tag">${vol.spine.serial}</span>`;
      btn.addEventListener("click", () => {
        if (state.shelfMode === "featured" && volIndex < FEATURED_VOLUME_COUNT) {
          updateState({ activeIndex: volIndex, spreadIndex: 0, menuOpen: false }, "replace");
          scrollToProgress(volIndex, true);
        } else {
          savedCatalogueIndex = volIndex;
          updateState(
            { shelfMode: "catalogue", activeIndex: volIndex, spreadIndex: 0, menuOpen: false },
            "replace"
          );
          scrollToProgress(FEATURED_VOLUME_COUNT, true);
        }
      });
      li.appendChild(btn);
      libraryList.appendChild(li);
      libraryButtons.push(btn);
    });
  }

  const centerTicker = (instant = false): void => {
    if (!tickerWrap || !tickerTrack) return;
    const targetBtn = tickerButtons[volumes.length + state.activeIndex];
    if (!targetBtn) return;

    tickerButtons.forEach((btn) => {
      const isCenterActive =
        Number(btn.dataset.copy) === 1 && Number(btn.dataset.volIndex) === state.activeIndex;
      btn.classList.toggle("is-active", isCenterActive);
      btn.setAttribute("aria-current", isCenterActive ? "true" : "false");
    });

    const wrapWidth = tickerWrap.clientWidth;
    const btnCenter = targetBtn.offsetLeft + targetBtn.offsetWidth * 0.5;
    const offset = wrapWidth * 0.5 - btnCenter;

    if (instant) {
      tickerTrack.style.transition = "none";
      tickerTrack.style.transform = `translate3d(${offset}px, 0, 0)`;
      void tickerTrack.offsetWidth;
      tickerTrack.style.transition = "";
    } else {
      tickerTrack.style.transform = `translate3d(${offset}px, 0, 0)`;
    }
  };

  // Scroll-triggered reveal observer for lower editorial Praise cards & Colophon rows
  const editorialRevealObserver =
    typeof IntersectionObserver !== "undefined" && !prefersReducedMotion
      ? new IntersectionObserver(
          (entries) => {
            for (const entry of entries) {
              if (entry.isIntersecting) {
                entry.target.classList.add("is-revealed");
                editorialRevealObserver?.unobserve(entry.target);
              }
            }
          },
          { threshold: 0.12, rootMargin: "0px 0px -36px 0px" }
        )
      : null;

  const observeEditorialReveals = (): void => {
    const targets = document.querySelectorAll<HTMLElement>(".press-praise-card, .press-colophon-row");
    targets.forEach((el, idx) => {
      el.style.setProperty("--reveal-i", String(idx % 4));
      if (!editorialRevealObserver) {
        el.classList.add("is-revealed");
      } else {
        el.classList.remove("is-revealed");
        editorialRevealObserver.observe(el);
      }
    });
  };

  // Assign stagger indices to the right-hand Sections list inside the library popover
  libraryPopover
    ?.querySelectorAll<HTMLElement>(".press-popover-col:last-child .press-popover-list li")
    .forEach((li, idx) => {
      li.style.setProperty("--stagger-i", String(idx));
    });

  let specimenCrossfadeTimer = 0;

  const renderSpecimenPlate = (vol: VolumeDefinition, plateIndex: number, animate = true): void => {
    const plates = getColophonPlates(vol);
    activeSpecimenIndex = Math.max(0, Math.min(plates.length - 1, plateIndex));
    const nextUrl = plates[activeSpecimenIndex] ?? "";
    if (specimenImg) {
      const prevUrl = specimenImg.getAttribute("src") ?? "";
      const shouldCrossfade = animate && !prefersReducedMotion && prevUrl !== "" && prevUrl !== nextUrl;
      if (shouldCrossfade && specimenGhost) {
        window.clearTimeout(specimenCrossfadeTimer);
        specimenGhost.src = prevUrl;
        specimenGhost.classList.add("is-visible");
        specimenImg.classList.remove("is-crossfading");
        specimenImg.src = nextUrl;
        void specimenImg.offsetWidth;
        specimenImg.classList.add("is-crossfading");
        specimenCrossfadeTimer = window.setTimeout(() => {
          specimenGhost.classList.remove("is-visible");
          specimenImg.classList.remove("is-crossfading");
        }, 300);
      } else {
        specimenImg.src = nextUrl;
        specimenGhost?.classList.remove("is-visible");
      }
      specimenImg.alt = `${vol.title} — production specimen 0${activeSpecimenIndex + 1}`;
    }
    if (specimenTabs) {
      specimenTabs.querySelectorAll<HTMLButtonElement>("button").forEach((btn, idx) => {
        btn.setAttribute("aria-pressed", String(idx === activeSpecimenIndex));
      });
    }
  };

  const renderEditorialContent = (vol: VolumeDefinition): void => {
    const rootStyle = document.documentElement.style;
    rootStyle.setProperty("--detail-grad-top", vol.theme.detailGradientMorning[0]);
    rootStyle.setProperty("--detail-grad-mid", vol.theme.detailGradientMorning[1]);
    rootStyle.setProperty("--detail-grad-bottom", vol.theme.detailGradientMorning[2]);
    rootStyle.setProperty("--catalogue-noon-bg", deriveCatalogueDarkBg(vol.theme.cloth));
    stage?.setBackdropImageUrl(getBackdrop(vol));

    if (fallbackTitle) fallbackTitle.textContent = vol.title;
    if (fallbackMeta) fallbackMeta.textContent = `${vol.author} · ${vol.format}`;
    if (fallbackCard) {
      fallbackCard.style.background = vol.theme.cloth;
      fallbackCard.style.color = vol.theme.ink;
    }

    if (detailTitle) detailTitle.textContent = vol.title;
    if (detailAuthor) detailAuthor.textContent = `+ by ${vol.author} +`;
    if (detailSpecChip) detailSpecChip.textContent = `${vol.format} · ${vol.colophon.details[3] ?? ""}`;

    if (detailProse) {
      detailProse.innerHTML = "";
      vol.longDescription.forEach((paragraph) => {
        const p = document.createElement("p");
        p.textContent = paragraph;
        detailProse.appendChild(p);
      });
    }
    if (detailAbout) detailAbout.textContent = vol.aboutAuthor;

    if (praiseGrid) {
      praiseGrid.innerHTML = "";
      vol.praise.forEach((item) => {
        const article = document.createElement("article");
        article.className = "press-praise-card";
        article.innerHTML = `
          <span class="press-praise-mark" aria-hidden="true">&ldquo;</span>
          <p class="press-praise-author">${item.author}</p>
          <p class="press-praise-quote">${item.quote}</p>
          <p class="press-praise-role">${item.role}</p>
        `;
        praiseGrid.appendChild(article);
      });
    }

    const fillList = (el: HTMLElement | null, items: readonly string[]) => {
      if (!el) return;
      el.innerHTML = "";
      items.forEach((text) => {
        const li = document.createElement("li");
        li.textContent = text;
        el.appendChild(li);
      });
    };
    fillList(colophonDetails, vol.colophon.details);
    fillList(colophonTypefaces, vol.colophon.typefaces);
    fillList(colophonMaterials, vol.colophon.materials);
    fillList(colophonTechniques, vol.colophon.techniques);

    const plates = getColophonPlates(vol);
    if (specimenTabs) {
      specimenTabs.innerHTML = "";
      plates.forEach((url, idx) => {
        const code = `0${idx + 1}`;
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "press-specimen-tab";
        btn.setAttribute("aria-pressed", String(idx === 0));
        btn.setAttribute("aria-label", `Production specimen ${code}`);
        const thumbWrap = document.createElement("span");
        thumbWrap.className = "press-specimen-thumb";
        const img = document.createElement("img");
        img.src = url;
        img.alt = `${vol.title} specimen ${code}`;
        img.dataset.specimenThumb = String(idx);
        thumbWrap.appendChild(img);
        const label = document.createElement("span");
        label.className = "press-specimen-code";
        label.textContent = code;
        btn.append(thumbWrap, label);
        btn.addEventListener("click", () => renderSpecimenPlate(vol, idx));
        specimenTabs.appendChild(btn);
      });
    }
    renderSpecimenPlate(vol, 0, false);
    observeEditorialReveals();
  };

  const syncHistory = (mode: "push" | "replace" | "none"): void => {
    if (mode === "none") return;
    const url = buildRouteUrl(state, routeSpec);
    const current = `${window.location.pathname}${window.location.search}`;
    if (url === current) return;
    if (mode === "push") {
      window.history.pushState(null, "", url);
    } else {
      window.history.replaceState(null, "", url);
    }
  };

  const renderUI = (instant = false): void => {
    const vol = volumes[state.activeIndex]!;
    const spreadCount = vol.spreads.length;
    const safeSpread = Math.max(0, Math.min(spreadCount - 1, state.spreadIndex));
    if (safeSpread !== state.spreadIndex) {
      state = { ...state, spreadIndex: safeSpread };
    }

    document.documentElement.dataset.theme = state.theme;
    document.body.dataset.themeRef = state.theme;
    stage?.setTheme(state.theme);
    if (themeBtn) {
      themeBtn.innerHTML = THEME_ICONS[state.theme];
      themeBtn.title = `Theme: ${state.theme[0]!.toUpperCase()}${state.theme.slice(1)} (click to cycle)`;
      themeBtn.setAttribute("aria-label", themeBtn.title);
    }

    const isCatalogue = state.shelfMode === "catalogue";
    const isBoundarySpread = state.spreadIndex <= 0 || state.spreadIndex >= spreadCount - 1;
    document.body.classList.toggle("is-catalogue-mode", isCatalogue);
    document.body.classList.toggle("is-detail-open", state.detailOpen);
    document.body.classList.toggle("is-book-open", state.bookOpen);
    document.body.classList.toggle("is-open-boundary-spread", state.bookOpen && isBoundarySpread);
    document.body.classList.toggle("is-magnifier-on", state.magnifier);

    if (shelfModeBtn) {
      shelfModeBtn.textContent = isCatalogue
        ? "[ FULL CATALOGUE · ↑ FEATURED ]"
        : "[ NEW & FEATURED EDITIONS · ↓ FULL CATALOGUE ]";
      shelfModeBtn.title = isCatalogue
        ? "Scroll back up to Featured painting stage (Arrow Up)"
        : "Scroll down to Full Catalogue 3D bookshelf (Arrow Down)";
    }

    document.title =
      state.detailOpen || state.bookOpen
        ? `${vol.title} — ZI3T Press`
        : "ZI3T Press — Interactive Book Catalogue";

    const volumeChanged = vol.slug !== lastRenderedSlug;
    if (volumeChanged) {
      lastRenderedSlug = vol.slug;
      renderEditorialContent(vol);
    }

    stage?.setShelfMode(state.shelfMode);
    stage?.setActiveIndex(state.activeIndex, state.spreadIndex);
    stage?.setDetailOpen(state.detailOpen);
    stage?.setBookOpen(state.bookOpen, state.spreadIndex, instant);
    stage?.setMagnifierEnabled(state.magnifier);
    stage?.setHighlighter(state.highlighter);

    if (state.detailOpen) {
      updateCardsTrackPosition(Math.min(FEATURED_VOLUME_COUNT - 1, state.activeIndex));
    } else if (state.bookOpen) {
      const targetP = scrollProgressForState(state);
      stage?.setScrollProgress(targetP, true);
      updateCardsTrackPosition(targetP);
    }

    if (state.bookOpen || state.magnifier) {
      coverPills?.classList.remove("is-visible");
    }

    if (magnifierBtn) {
      magnifierBtn.setAttribute("aria-pressed", String(state.magnifier));
      magnifierBtn.innerHTML = state.magnifier ? MAGNIFIER_CLOSE_ICON : MAGNIFIER_PLUS_ICON;
      magnifierBtn.title = state.magnifier ? "Turn off magnifier (M)" : "Turn on magnifier (M)";
    }
    lookMagnifierBtn?.setAttribute("aria-pressed", String(state.magnifier));

    if (menuTitleEl) menuTitleEl.textContent = vol.title;
    if (openBookBtn) {
      openBookBtn.textContent = state.bookOpen ? "CLOSE BOOK [-]" : "OPEN BOOK [+]";
      openBookBtn.setAttribute("aria-expanded", String(state.bookOpen));
    }
    if (viewDetailsBtn) {
      viewDetailsBtn.textContent = state.detailOpen ? "HIDE DETAILS [-]" : "VIEW DETAILS [+]";
      viewDetailsBtn.setAttribute("aria-expanded", String(state.detailOpen));
    }

    if (libraryPopover) {
      libraryPopover.classList.toggle("is-open", state.menuOpen);
      libraryPopover.setAttribute("aria-hidden", String(!state.menuOpen));
    }
    menuTrigger?.setAttribute("aria-expanded", String(state.menuOpen));
    libraryButtons.forEach((btn, idx) => {
      btn.classList.toggle("is-active", idx === state.activeIndex);
    });

    const activeSpread = vol.spreads[state.spreadIndex];
    if (activeSpread && spreadLeftEl && spreadRightEl) {
      const parts = activeSpread.label.split(/\s*[—-]\s*/).filter(Boolean);
      if (parts.length >= 2) {
        spreadLeftEl.textContent = parts[0]!;
        spreadRightEl.textContent = parts[1]!;
        spreadRightEl.hidden = false;
      } else {
        spreadLeftEl.textContent = activeSpread.label;
        spreadRightEl.textContent = "";
        spreadRightEl.hidden = true;
      }
    }
    if (spreadPrevBtn) spreadPrevBtn.disabled = state.spreadIndex <= 0;
    if (spreadNextBtn) spreadNextBtn.disabled = state.spreadIndex >= spreadCount - 1;
    swatchPinkBtn?.setAttribute("aria-pressed", String(state.highlighter === "pink"));
    swatchYellowBtn?.setAttribute("aria-pressed", String(state.highlighter === "yellow"));

    centerTicker(instant);
  };

  const defaultOpenSpreadIndex = (vol: VolumeDefinition): number => {
    const richIdx = vol.spreads.findIndex(
      (s, i) => i >= 2 && (s.left.kind === "chapter" || s.right.kind === "chapter")
    );
    if (richIdx >= 0) return richIdx;
    return Math.min(4, Math.max(0, vol.spreads.length - 1));
  };

  const updateState = (
    patch: Partial<CatalogueState>,
    historyMode: "push" | "replace" | "none" = "replace"
  ): void => {
    cancelFirstEntryAutoTour();
    const prevDetail = state.detailOpen;
    const prevBookOpen = state.bookOpen;
    const nextPatch: Partial<CatalogueState> = { ...patch };
    if (
      !prevBookOpen &&
      nextPatch.bookOpen === true &&
      nextPatch.spreadIndex === undefined &&
      state.spreadIndex === 0
    ) {
      const targetVol = volumes[nextPatch.activeIndex ?? state.activeIndex];
      if (targetVol) {
        nextPatch.spreadIndex = defaultOpenSpreadIndex(targetVol);
      }
    }
    state = { ...state, ...nextPatch };
    renderUI(false);
    syncHistory(historyMode);

    if (state.detailOpen && !prevDetail) {
      window.scrollTo({ top: 0, behavior: "instant" });
      observeEditorialReveals();
    } else if ((!state.detailOpen && prevDetail) || (!state.bookOpen && prevBookOpen)) {
      // Restore exact scroll runway stop when closing Details or Open Book
      const p = scrollProgressForState(state);
      stage?.setScrollProgress(p, true);
      scrollToProgress(p, false);
      updateCardsTrackPosition(p);
    }
  };

  const setShelfMode = (mode: PressShelfMode): void => {
    if (mode === "catalogue") {
      updateState(
        {
          shelfMode: "catalogue",
          activeIndex: savedCatalogueIndex,
          detailOpen: false,
          bookOpen: false,
          menuOpen: false
        },
        "replace"
      );
      scrollToProgress(FEATURED_VOLUME_COUNT, true);
    } else {
      const idx = Math.min(FEATURED_VOLUME_COUNT - 1, state.activeIndex);
      updateState(
        {
          shelfMode: "featured",
          activeIndex: idx,
          detailOpen: false,
          bookOpen: false,
          menuOpen: false
        },
        "replace"
      );
      scrollToProgress(idx, true);
    }
  };

  const triggerVerticalStep = (direction: 1 | -1): void => {
    cancelFirstEntryAutoTour();
    const { next, changed } = stepVerticalShelf(state, direction, volumes.length);
    if (!changed) return;
    if (next.shelfMode === "catalogue") {
      savedCatalogueIndex = next.activeIndex;
    }
    state = next;
    renderUI(false);
    syncHistory("replace");
    scrollToProgress(scrollProgressForState(state), true);
  };

  const stepSpread = (delta: 1 | -1, grabV = 0.78): void => {
    const vol = volumes[state.activeIndex]!;
    const nextIdx = Math.max(0, Math.min(vol.spreads.length - 1, state.spreadIndex + delta));
    if (nextIdx === state.spreadIndex) return;
    if (stage) {
      const started = stage.turnToSpread(nextIdx, undefined, grabV);
      if (!started) return;
    }
    state = { ...state, spreadIndex: nextIdx };
    renderUI(false);
    syncHistory("replace");
  };

  // --- Native Continuous Vertical Scroll Handler (drives 0..3 Featured -> Full Catalogue!) ---
  window.addEventListener(
    "scroll",
    () => {
      if (state.detailOpen || state.bookOpen) return;
      if (performance.now() < ignoreScrollUntil) return;
      if (Math.abs(window.scrollY - lastProgrammaticScrollY) > 6) {
        cancelFirstEntryAutoTour();
        cancelScrollAnim();
      }

      const stepPx = getScrollStepPx();
      const rawP = Math.max(0, Math.min(FEATURED_VOLUME_COUNT, window.scrollY / stepPx));
      stage?.setScrollProgress(rawP, false);

      // Keep Book 3 (index 2) centered throughout the 2.0 -> 3.0 morph so there's zero abrupt book swap!
      if (rawP < FEATURED_VOLUME_COUNT - 0.72) {
        savedCatalogueIndex = FEATURED_VOLUME_COUNT - 1;
      }
      const nextMode: PressShelfMode =
        rawP >= FEATURED_VOLUME_COUNT - 0.72 ? "catalogue" : "featured";
      const nextIndex =
        nextMode === "catalogue"
          ? savedCatalogueIndex
          : Math.min(FEATURED_VOLUME_COUNT - 1, Math.round(rawP));

      if (nextMode !== state.shelfMode || nextIndex !== state.activeIndex) {
        state = { ...state, shelfMode: nextMode, activeIndex: nextIndex, spreadIndex: 0 };
        renderUI(false);
        syncHistory("replace");
      }
    },
    { passive: true }
  );

  // --- Wire UI Event Listeners ---

  shelfModeBtn?.addEventListener("click", () => {
    setShelfMode(state.shelfMode === "catalogue" ? "featured" : "catalogue");
  });

  themeBtn?.addEventListener("click", () => {
    const next = nextTheme(state.theme);
    writeStoredTheme(next);
    updateState({ theme: next }, "none");
  });

  escHomeBtn?.addEventListener("click", () => {
    updateState({ bookOpen: false, detailOpen: false, magnifier: false, menuOpen: false }, "push");
  });

  const toggleMagnifier = (): void => {
    updateState({ magnifier: !state.magnifier }, "none");
  };
  magnifierBtn?.addEventListener("click", toggleMagnifier);
  lookMagnifierBtn?.addEventListener("click", toggleMagnifier);

  pillDetailsBtn?.addEventListener("click", () => {
    updateState({ detailOpen: true, bookOpen: false, menuOpen: false }, "push");
  });
  pillOpenBtn?.addEventListener("click", () => {
    updateState({ bookOpen: true, menuOpen: false }, "push");
  });
  pillCloseBtn?.addEventListener("click", () => {
    updateState({ bookOpen: false, magnifier: false }, "push");
  });

  openBookBtn?.addEventListener("click", () => {
    updateState({ bookOpen: !state.bookOpen, menuOpen: false }, "push");
  });

  detailOpenBtn?.addEventListener("click", () => {
    updateState({ bookOpen: true, menuOpen: false }, "push");
    window.scrollTo({ top: 0, behavior: "smooth" });
  });

  detailColophonJump?.addEventListener("click", () => {
    document.querySelector("#press-colophon")?.scrollIntoView({ behavior: "smooth" });
  });

  viewDetailsBtn?.addEventListener("click", () => {
    updateState({ detailOpen: !state.detailOpen, menuOpen: false }, "push");
  });

  menuTrigger?.addEventListener("click", (e) => {
    e.stopPropagation();
    updateState({ menuOpen: !state.menuOpen }, "none");
  });

  document.querySelector("[data-press-menu-books]")?.addEventListener("click", () => {
    setShelfMode("featured");
  });
  document.querySelector("[data-press-menu-catalogue]")?.addEventListener("click", () => {
    setShelfMode("catalogue");
  });
  document.querySelector("[data-press-menu-details]")?.addEventListener("click", () => {
    updateState({ detailOpen: true, menuOpen: false }, "push");
  });
  document.querySelector("[data-press-menu-look]")?.addEventListener("click", () => {
    updateState({ bookOpen: true, menuOpen: false }, "push");
  });
  document.querySelector("[data-press-menu-theme]")?.addEventListener("click", () => {
    const next = nextTheme(state.theme);
    writeStoredTheme(next);
    updateState({ theme: next }, "none");
  });

  spreadPrevBtn?.addEventListener("click", () => stepSpread(-1));
  spreadNextBtn?.addEventListener("click", () => stepSpread(1));
  lookCloseBtn?.addEventListener("click", () => {
    updateState({ bookOpen: false, magnifier: false }, "push");
  });

  const toggleHighlighter = (color: HighlighterColor): void => {
    const next: HighlighterColor = state.highlighter === color ? "none" : color;
    updateState({ highlighter: next }, "none");
  };
  swatchPinkBtn?.addEventListener("click", () => toggleHighlighter("pink"));
  swatchYellowBtn?.addEventListener("click", () => toggleHighlighter("yellow"));

  spreadCopyBtn?.addEventListener("click", async () => {
    const url = window.location.href;
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      // Clipboard may be restricted in headless contexts
    }
    const original = spreadCopyBtn.title;
    spreadCopyBtn.dataset.copied = "true";
    spreadCopyBtn.title = "Spread link copied";
    window.setTimeout(() => {
      delete spreadCopyBtn.dataset.copied;
      spreadCopyBtn.title = original;
    }, 1400);
  });

  document.querySelectorAll("[data-press-credits-open]").forEach((el) => {
    el.addEventListener("click", (e) => {
      e.preventDefault();
      updateState({ menuOpen: false }, "none");
      if (creditsDialog && !creditsDialog.open) creditsDialog.showModal();
    });
  });
  document.querySelector("[data-press-credits-close]")?.addEventListener("click", () => {
    creditsDialog?.close();
  });
  creditsDialog?.addEventListener("click", (e) => {
    if (e.target !== creditsDialog) return;
    const rect = creditsDialog.getBoundingClientRect();
    if (
      e.clientX < rect.left ||
      e.clientX > rect.right ||
      e.clientY < rect.top ||
      e.clientY > rect.bottom
    ) {
      creditsDialog.close();
    }
  });

  document.addEventListener("click", (e) => {
    if (!state.menuOpen) return;
    const target = e.target as Node | null;
    if (target && !libraryPopover?.contains(target) && !menuTrigger?.contains(target)) {
      updateState({ menuOpen: false }, "none");
    }
  });

  // Keyboard navigation:
  // ArrowDown / ArrowUp smoothly scroll Featured 1 -> 2 -> 3 -> [ FULL CATALOGUE ] and back up!
  // ArrowLeft / ArrowRight browse the Full Catalogue 3D bookshelf horizontally (or flip open spreads).
  document.addEventListener("keydown", (e) => {
    if (creditsDialog?.open) return;
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA") return;

    if (e.key === "Escape") {
      const { next, changed } = applyEscapeStep(state);
      if (changed) {
        e.preventDefault();
        updateState(next, "push");
      }
      return;
    }

    if (e.key === "ArrowDown") {
      if (!state.detailOpen && !state.bookOpen) {
        e.preventDefault();
        triggerVerticalStep(1);
      }
    } else if (e.key === "ArrowUp") {
      if (!state.detailOpen && !state.bookOpen) {
        e.preventDefault();
        triggerVerticalStep(-1);
      }
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      if (state.bookOpen) {
        stepSpread(1);
      } else if (state.shelfMode === "featured") {
        triggerVerticalStep(1);
      } else {
        const nextIdx = Math.min(volumes.length - 1, state.activeIndex + 1);
        if (nextIdx !== state.activeIndex) {
          savedCatalogueIndex = nextIdx;
          updateState({ activeIndex: nextIdx, spreadIndex: 0 }, "replace");
        }
      }
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      if (state.bookOpen) {
        stepSpread(-1);
      } else if (state.shelfMode === "featured") {
        triggerVerticalStep(-1);
      } else {
        const nextIdx = Math.max(0, state.activeIndex - 1);
        if (nextIdx !== state.activeIndex) {
          savedCatalogueIndex = nextIdx;
          updateState({ activeIndex: nextIdx, spreadIndex: 0 }, "replace");
        }
      }
    } else if (e.key === "f" || e.key === "F") {
      setShelfMode(state.shelfMode === "catalogue" ? "featured" : "catalogue");
    } else if (e.key === "m" || e.key === "M") {
      toggleMagnifier();
    } else if (e.key === "t" || e.key === "T") {
      const next = nextTheme(state.theme);
      writeStoredTheme(next);
      updateState({ theme: next }, "none");
    } else if (e.key === "d" || e.key === "D") {
      updateState({ detailOpen: !state.detailOpen, menuOpen: false }, "push");
    } else if (e.key === "o" || e.key === "O") {
      updateState({ bookOpen: !state.bookOpen, menuOpen: false }, "push");
    }
  });

  window.addEventListener("popstate", () => {
    const parsed = parseRouteToState(window.location.pathname, window.location.search, routeSpec);
    state = {
      ...state,
      activeIndex: parsed.activeIndex ?? 0,
      shelfMode: parsed.shelfMode ?? "featured",
      detailOpen: parsed.detailOpen ?? false,
      bookOpen: parsed.bookOpen ?? false,
      spreadIndex: parsed.spreadIndex ?? 0,
      menuOpen: false
    };
    const p = scrollProgressForState(state);
    stage?.setScrollProgress(p, true);
    renderUI(false);
    if (!state.detailOpen && !state.bookOpen) {
      scrollToProgress(p, false);
      updateCardsTrackPosition(p);
    }
  });

  window.addEventListener("resize", () => {
    centerTicker(true);
    if (!state.detailOpen && !state.bookOpen && stage) {
      updateCardsTrackPosition(stage.getSmoothScrollProgress());
    }
  });
  tickerWrap?.addEventListener("transitionend", () => centerTicker(false));

  // Cancel first-entry auto-tour (and any active smooth scroll jump) immediately on real user input
  // Pointer move / mouseleave intentionally do NOT cancel or trigger the auto-tour.
  const onUserInterrupt = (): void => {
    cancelFirstEntryAutoTour();
    cancelScrollAnim();
  };
  // Horizontal wheel / trackpad swipe smoothly scrolls the Full Catalogue shelf without vertical scroll!
  window.addEventListener(
    "wheel",
    (e) => {
      onUserInterrupt();
      if (
        state.shelfMode === "catalogue" &&
        !state.detailOpen &&
        !state.bookOpen &&
        Math.abs(e.deltaX) > Math.abs(e.deltaY) &&
        Math.abs(e.deltaX) > 1
      ) {
        e.preventDefault();
        stage?.nudgeCatalogueShelf(e.deltaX);
      }
    },
    { passive: false }
  );
  window.addEventListener("touchstart", onUserInterrupt, { passive: true });
  window.addEventListener("pointerdown", onUserInterrupt, { passive: true });

  // First-entry hands-off auto-tour:
  // Waits ~4.8s after cold load at Featured Book 0, then steps down through each Featured book
  // in ~980ms cubic ease-in-out hops separated by 2.0s pauses, finishing with a 1.85s morph into
  // [ FULL CATALOGUE ] and stopping permanently there.
  const startFirstEntryAutoTour = (): void => {
    if (
      autoTourCancelled ||
      prefersReducedMotion ||
      state.shelfMode !== "featured" ||
      state.activeIndex !== 0 ||
      state.detailOpen ||
      state.bookOpen ||
      window.scrollY > 10
    ) {
      return;
    }

    const hops: readonly { readonly targetP: number; readonly durationMs: number; readonly pauseAfterMs: number }[] = [
      { targetP: 1, durationMs: 980, pauseAfterMs: 2000 },
      { targetP: 2, durationMs: 980, pauseAfterMs: 2000 },
      { targetP: FEATURED_VOLUME_COUNT, durationMs: 1850, pauseAfterMs: 0 }
    ];

    const runHop = (hopIndex: number): void => {
      if (autoTourCancelled || state.detailOpen || state.bookOpen) {
        autoTourActive = false;
        return;
      }
      const hop = hops[hopIndex];
      if (!hop) {
        autoTourActive = false;
        return;
      }
      autoTourActive = true;
      scrollToProgress(hop.targetP, true, hop.durationMs, () => {
        if (autoTourCancelled) {
          autoTourActive = false;
          return;
        }
        if (hopIndex + 1 < hops.length) {
          autoTourTimer = window.setTimeout(() => {
            autoTourTimer = 0;
            runHop(hopIndex + 1);
          }, hop.pauseAfterMs);
        } else {
          autoTourActive = false;
        }
      });
    };

    autoTourTimer = window.setTimeout(() => {
      autoTourTimer = 0;
      if (autoTourCancelled || state.detailOpen || state.bookOpen || window.scrollY > 10) return;
      runHop(0);
    }, 4800);
  };

  // Initial sync
  const initP = scrollProgressForState(state);
  renderUI(true);
  stage?.setScrollProgress(initP, true);
  updateCardsTrackPosition(initP);
  if (!state.detailOpen && !state.bookOpen) {
    scrollToProgress(initP, false);
    startFirstEntryAutoTour();
  }
  document.fonts?.ready.then(() => centerTicker(true));
};
