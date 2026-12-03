import type { HighlighterColor } from "../three/cover-painter";
import type { PressThemeMode } from "../three/stage";

export type PressShelfMode = "featured" | "catalogue";

export const FEATURED_VOLUME_COUNT = 3;

export interface CatalogueState {
  readonly activeIndex: number;
  readonly shelfMode: PressShelfMode;
  readonly detailOpen: boolean;
  readonly bookOpen: boolean;
  readonly spreadIndex: number;
  readonly highlighter: HighlighterColor;
  readonly magnifier: boolean;
  readonly menuOpen: boolean;
  readonly theme: PressThemeMode;
}

export interface CatalogueRouteSpec {
  readonly basePath: string;
  readonly slugs: readonly string[];
}

export const THEME_ORDER: readonly PressThemeMode[] = ["morning", "noon", "night"];

export const wrapIndex = (index: number, length: number): number => {
  if (length <= 0) return 0;
  return ((index % length) + length) % length;
};

export const nextTheme = (current: PressThemeMode): PressThemeMode => {
  const idx = THEME_ORDER.indexOf(current);
  return THEME_ORDER[(idx + 1) % THEME_ORDER.length] ?? "morning";
};

export const parseRouteToState = (
  pathname: string,
  search: string,
  spec: CatalogueRouteSpec
): Partial<CatalogueState> => {
  const normalizedBase = spec.basePath.endsWith("/") ? spec.basePath : `${spec.basePath}/`;
  const normalizedPath = pathname.endsWith("/") ? pathname : `${pathname}/`;
  const params = new URLSearchParams(search);

  let slug = "";
  if (normalizedPath.startsWith(normalizedBase)) {
    const rest = normalizedPath.slice(normalizedBase.length).replace(/\/+$/, "");
    slug = rest.split("/")[0] ?? "";
  }

  const slugIndex = slug ? spec.slugs.indexOf(slug) : -1;
  const activeIndex = slugIndex >= 0 ? slugIndex : 0;

  const pageParam = params.get("page");
  const parsedPage = pageParam ? Number.parseInt(pageParam, 10) : Number.NaN;
  const bookOpen = Number.isFinite(parsedPage) && parsedPage >= 1;
  const spreadIndex = bookOpen ? Math.max(0, parsedPage - 1) : 0;

  const viewParam = params.get("view");
  const shelfMode: PressShelfMode =
    viewParam === "catalogue" || (!viewParam && activeIndex >= FEATURED_VOLUME_COUNT)
      ? "catalogue"
      : "featured";
  const detailOpen =
    viewParam === "details" ||
    (slugIndex >= 0 && !bookOpen && viewParam !== "shelf" && viewParam !== "catalogue");

  return {
    activeIndex,
    shelfMode,
    detailOpen,
    bookOpen,
    spreadIndex
  };
};

export const buildRouteUrl = (
  state: Pick<CatalogueState, "activeIndex" | "shelfMode" | "detailOpen" | "bookOpen" | "spreadIndex">,
  spec: CatalogueRouteSpec
): string => {
  const normalizedBase = spec.basePath.endsWith("/") ? spec.basePath : `${spec.basePath}/`;
  const slug = spec.slugs[wrapIndex(state.activeIndex, spec.slugs.length)] ?? "";

  if (!state.detailOpen && !state.bookOpen && state.shelfMode === "featured" && state.activeIndex === 0) {
    return normalizedBase;
  }

  const path = slug ? `${normalizedBase}${slug}/` : normalizedBase;
  const params = new URLSearchParams();
  if (state.bookOpen) {
    params.set("page", String(state.spreadIndex + 1));
  }
  if (state.detailOpen) {
    params.set("view", "details");
  } else if (!state.bookOpen) {
    params.set("view", state.shelfMode === "catalogue" ? "catalogue" : "shelf");
  }
  const qs = params.toString();
  return qs ? `${path}?${qs}` : path;
};

/**
 * Handles ArrowDown (+1) and ArrowUp (-1) / vertical wheel progression between
 * [ NEW & FEATURED EDITIONS ] (indices 0..FEATURED_VOLUME_COUNT-1) and
 * [ FULL CATALOGUE ] (horizontal 3D bookshelf row).
 */
export const stepVerticalShelf = (
  state: CatalogueState,
  direction: 1 | -1,
  totalVolumes: number
): { readonly next: CatalogueState; readonly changed: boolean } => {
  if (totalVolumes <= 0 || state.bookOpen || state.detailOpen) {
    return { next: state, changed: false };
  }

  const featuredMax = Math.min(FEATURED_VOLUME_COUNT, totalVolumes) - 1;

  if (direction === 1) {
    // ArrowDown: step through Featured releases, then transition into Full Catalogue
    if (state.shelfMode === "featured") {
      if (state.activeIndex < featuredMax) {
        return {
          next: { ...state, activeIndex: state.activeIndex + 1, spreadIndex: 0 },
          changed: true
        };
      }
      // Enter [ FULL CATALOGUE ] keeping the last Featured book centered as it morphs cleanly into the bookshelf!
      return {
        next: { ...state, shelfMode: "catalogue", activeIndex: featuredMax, spreadIndex: 0 },
        changed: true
      };
    }
    return { next: state, changed: false };
  }

  // ArrowUp: from Full Catalogue return smoothly to last Featured edition,
  // or step upward through Featured releases.
  if (state.shelfMode === "catalogue") {
    return {
      next: { ...state, shelfMode: "featured", activeIndex: featuredMax, spreadIndex: 0 },
      changed: true
    };
  }
  if (state.activeIndex > 0) {
    return {
      next: { ...state, activeIndex: state.activeIndex - 1, spreadIndex: 0 },
      changed: true
    };
  }
  return { next: state, changed: false };
};

/**
 * Resolves what Escape should dismiss first, keeping a predictable layered stack:
 * menu -> magnifier -> open book -> detail drawer.
 */
export const applyEscapeStep = (
  state: CatalogueState
): { readonly next: CatalogueState; readonly changed: boolean } => {
  if (state.menuOpen) {
    return { next: { ...state, menuOpen: false }, changed: true };
  }
  if (state.magnifier) {
    return { next: { ...state, magnifier: false }, changed: true };
  }
  if (state.bookOpen) {
    return { next: { ...state, bookOpen: false }, changed: true };
  }
  if (state.detailOpen) {
    return { next: { ...state, detailOpen: false }, changed: true };
  }
  return { next: state, changed: false };
};
