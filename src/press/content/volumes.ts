export interface ProductDefinition {
  readonly routeUrl: string;
  readonly slug: string;
  readonly title: string;
  readonly byline: string;
  readonly description: string;
}

export interface VolumePraise {
  readonly quote: string;
  readonly author: string;
  readonly role: string;
}

export interface VolumeColophon {
  readonly details: readonly string[];
  readonly typefaces: readonly string[];
  readonly materials: readonly string[];
  readonly techniques: readonly string[];
}

export interface VolumeSpreadPage {
  readonly kind:
    | "endpaper"
    | "blank"
    | "imprint"
    | "halftitle"
    | "copyright"
    | "contents"
    | "chapter"
    | "diagram"
    | "colophon";
  readonly runningHead?: string;
  readonly pageNumber?: string;
  readonly heading?: string;
  readonly subheading?: string;
  readonly sectionHeading?: string;
  readonly callout?: string;
  readonly bullets?: readonly string[];
  readonly paragraphs?: readonly string[];
  readonly entries?: readonly { readonly label: string; readonly page: string; readonly group?: string }[];
  readonly caption?: string;
  readonly diagramKind?: "surfaces" | "geometry" | "interaction" | "routing" | "integration";
}

export interface VolumeSpread {
  readonly index: number;
  readonly label: string;
  readonly left: VolumeSpreadPage;
  readonly right: VolumeSpreadPage;
}

export interface VolumeVisualTheme {
  /** Base cloth color on the 3D cover */
  readonly cloth: string;
  /** Primary cover ink / typography color */
  readonly ink: string;
  /** Foil stamping gradient pair */
  readonly foil: readonly [string, string];
  /** Paper tone for page block & interior spreads */
  readonly paper: string;
  /** Woven headband stripes [primary, secondary] */
  readonly headband: readonly [string, string];
  /** Endpaper geometric motif colors [bg, line] */
  readonly endpaper: readonly [string, string];
  /** Procedural cover illustration style */
  readonly coverMotif: "alpine" | "marbled" | "kinetic" | "strata" | "blueprint";
  /** Cover material texture type */
  readonly baseTexture: "buckram" | "linen" | "paper" | "cardboard";
  /** Cover thickness in cm */
  readonly thickness: number;
  /** Painterly backdrop colors [skyTop, skyMid, horizon, ground, accent] */
  readonly backdropPalette: readonly [string, string, string, string, string];
  /** Morning-theme vertical gradient on detail scroll [top, mid, bottom] */
  readonly detailGradientMorning: readonly [string, string, string];
  /** Accent highlight color */
  readonly accent: string;
}

export interface VolumeDefinition extends ProductDefinition {
  readonly format: string;
  readonly author: string;
  readonly editionYear: string;
  readonly spineNote?: string;
  readonly longDescription: readonly string[];
  readonly aboutAuthor: string;
  readonly praise: readonly VolumePraise[];
  readonly colophon: VolumeColophon;
  readonly theme: VolumeVisualTheme;
  readonly spreads: readonly VolumeSpread[];
  readonly spine: {
    readonly eyebrow: string;
    readonly serial: string;
    readonly ariaLabel: string;
  };
}

/**
 * Prepends the authentic hardcover opening sequence (Spread 0: Endpaper pastedown &
 * patterned flyleaf; Spread 1: Ivory flyleaf verso & publisher imprint) to each
 * volume's authored spreads while keeping sequential spread indices.
 */
const withArchivalOpening = (
  baseSpreads: readonly VolumeSpread[]
): readonly VolumeSpread[] => {
  const first = baseSpreads[0];
  const rest = baseSpreads.slice(1);
  const opening: VolumeSpread[] = [
    {
      index: 0,
      label: "1",
      left: { kind: "endpaper" },
      right: { kind: "endpaper" }
    },
    {
      index: 1,
      label: "2",
      left: { kind: "blank" },
      right: { kind: "imprint" }
    }
  ];
  if (first) {
    opening.push({
      index: 2,
      label: "3",
      left: { kind: "blank" },
      right: first.right
    });
  }
  const tail = rest.map((spread, i) => ({
    ...spread,
    index: opening.length + i
  }));
  return [...opening, ...tail];
};

/**
 * Self-contained editorial fixtures for the ZI3T Press catalogue.
 * All copy, palettes, cover motifs, and spreads belong to this independent study.
 */
const rawDemoVolumes: readonly VolumeDefinition[] = [
  {
    routeUrl: "/press/surfaces/",
    slug: "surfaces",
    title: "Surface Studies",
    format: "Hardcover",
    author: "Elena Vance & M. Sato",
    editionYear: "2026",
    byline: "Materials / light / print",
    description:
      "Compare cloth, paper, foil, gloss, and bump responses on a shared hardcover geometry.",
    spineNote: "Materials",
    longDescription: [
      "Between flat pixels and bound cloth lies a surprisingly small set of optical cues: micro-grain normal relief, anisotropic sheen along woven linen, recessed blind debossing, and metallic leaf that catches raking studio light at grazing angles.",
      "Surface Studies gathers five years of shader notebooks and material swatches into one physical reference. Beginning with unbleached cotton rag and buckram weaves, it walks step by step through physically motivated roughness maps, foil transfer masks, and subtle specular falloff without bloated multi-gigabyte scans.",
      "Every plate is paired with live interactive parameters so readers can examine how paper tooth, ink absorption, and metallic leaf behave under morning stone light, warm noon tungsten, and nocturnal studio lighting."
    ],
    aboutAuthor:
      "Elena Vance is a bookbinder and material researcher in Kyoto; M. Sato writes real-time rendering engines for digital archives and typographic tools.",
    praise: [
      {
        quote:
          "A rare bridge between physical bookbinding craft and modern GPU shading. After reading the buckram chapter, flat UI surfaces immediately look unfinished.",
        author: "H. Lindqvist",
        role: "Type Designer, North Foundry"
      },
      {
        quote:
          "Treats foil stamping and paper grain with the rigor of an optics textbook and the warmth of a letterpress studio.",
        author: "Clara Morales",
        role: "Principal Graphics Engineer, Studio K"
      },
      {
        quote:
          "Every spread rewards close inspection—especially under a loupe. It reminds us that tactility on screen is built from restraint, not noise.",
        author: "T. Nakamura",
        role: "Curator, Print & Computation"
      },
      {
        quote:
          "The clearest field manual I have read on why real books feel alive in your hands and how to honor that honesty in WebGL.",
        author: "Devon Alcott",
        role: "Creative Technologist"
      }
    ],
    colophon: {
      details: [
        "Trim: 15.88cm × 23.50cm / 6.25in × 9.25in",
        "Spine: 3.40cm / 1.34in",
        "Weight: 890g / 31.4oz",
        "352 pages",
        "98,400 words"
      ],
      typefaces: [
        "Editorial Serif — Display & Running Text",
        "Departure Mono — Index & Marginalia",
        "Neo-Grotesk Sans — Technical Captions"
      ],
      materials: [
        "Arena Bulk Ivory, 80gsm laid sheet",
        "Olive Forest Wibalín Buckram cloth",
        "Two-tone woven cotton headband",
        "Warm gold leaf foil & matte charcoal ink"
      ],
      techniques: [
        "Procedural buckram weave normal synthesis",
        "Smyth-sewn flat-opening signatures",
        "Dual-pass specular foil mask stamping",
        "Blind debossed cover ridge relief"
      ]
    },
    theme: {
      cloth: "#2c3527",
      ink: "#e7dec8",
      foil: ["#d9c07c", "#f3e3ad"],
      paper: "#ede7d8",
      headband: ["#242b20", "#d4be81"],
      endpaper: ["#252c22", "#8e8868"],
      coverMotif: "alpine",
      baseTexture: "buckram",
      thickness: 3.4,
      backdropPalette: ["#b8b5c2", "#d8c8be", "#9e9ea6", "#585648", "#8f9e86"],
      detailGradientMorning: ["#f4ece2", "#ebe6de", "#dfe8f0"],
      accent: "#9b8c4e"
    },
    spreads: [
      {
        index: 0,
        label: "1",
        left: { kind: "endpaper" },
        right: {
          kind: "halftitle",
          heading: "Surface Studies",
          subheading: "Notes on Cloth, Paper, Foil, and Light",
          caption: "ZI3T PRESS · FIRST EDITION"
        }
      },
      {
        index: 1,
        label: "2 — 3",
        left: {
          kind: "copyright",
          paragraphs: [
            "© 2026 Elena Vance & M. Sato.\nIndependent study edition.",
            "Published in the ZI3T Volume Catalogue.\nTypeset in Editorial Serif and Departure Mono.",
            "Printed on procedural 80gsm ivory stock\nwith buckram cloth wrap and metallic leaf.",
            "Catalog Reference: ZP-01-SURF\nFirst Edition · Digital & Hardcover Specimen"
          ]
        },
        right: {
          kind: "contents",
          heading: "Contents",
          pageNumber: "3",
          entries: [
            { group: "Part I · Substrates", label: "Foreword: The Weight of Ink", page: "9" },
            { label: "1. Buckram, Linen & Starch-Filled Cloth", page: "17" },
            { label: "2. Laid Paper Grain & Fiber Scatter", page: "49" },
            { group: "Part II · Specular & Relief", label: "3. Grazing Foil & Micro-Facet Grazing", page: "93" },
            { label: "4. Blind Deboss & Shadow Catching", page: "141" },
            { label: "5. Spot Varnish Over Matte Print", page: "189" },
            { group: "Part III · Studio Light", label: "6. Three-Point Raking & Ambient Tone", page: "247" },
            { label: "Colophon & Material Index", page: "331" }
          ]
        }
      },
      {
        index: 2,
        label: "16 — 17",
        left: {
          kind: "chapter",
          runningHead: "SURFACE STUDIES",
          pageNumber: "16",
          paragraphs: [
            "Hold a freshly bound volume beneath a north-facing window and turn it five degrees. Long before you read a single word on the cover, your eye has catalogued the stiffness of the boards, the weave pitch of the buckram, and the crisp hollow of the French hinge.",
            "Most digital books discard these cues in favor of glossy rectangles. Yet the information required to evoke genuine materiality is remarkably compact: a directional weave map, a subtle roughness contrast between cloth and stamped ink, and light that moves softly with the viewer's gaze."
          ],
          bullets: [
            "Orthogonal warp-and-weft normal modulation across woven buckram",
            "Smyth-sewn gull-wing paper curvature with raking gutter shadow",
            "Micro-recessed blind debossing catching directional studio highlights",
            "Two-tone hot-stamped metallic leaf separating diffuse and specular lobes"
          ],
          callout:
            "“When light, paper tooth, and shadow agree on the physical geometry of a bound page, the glass screen recedes and an object appears in its place.”",
          sectionHeading: "THE GRAMMAR OF BOUND PAPER",
          caption:
            "Uncoated 80gsm ivory stock scatters incident light across a broad Lambertian hemisphere while micro-fibers soften specular transitions across the spine arch. Unlike glossy coated magazines, book paper reveals form through gentle tonal roll-off rather than sharp reflections—especially where opposing leaves dip steeply into the sewn crease."
        },
        right: {
          kind: "chapter",
          runningHead: "BUCKRAM & WEAVE",
          pageNumber: "17",
          heading: "Buckram & Weave",
          subheading: "How woven thread scatters grazing studio light",
          paragraphs: [
            "Bookcloth is never truly matte. Its warp and weft threads form tiny cylindrical ridges that catch warm key light along one axis while dropping into soft shadow along the perpendicular axis. Rotate a buckram board slowly across a window sill and its apparent luminance shifts by nearly twenty percent.",
            "By synthesizing orthogonal sinusoids modulated by subtle fiber jitter, we reproduce the tactile grain of starch-filled buckram procedurally—scaling effortlessly even when inspected beneath an optical loupe without multi-gigabyte photogrammetry scans.",
            "Equally decisive is the transition where cloth wraps over millboard and turns inward onto the pastedown. That millimeter-wide rolled bevel catches a continuous specular rim that immediately signals thickness, stiffness, and weight.",
            "Inside the boards, uncoated cotton-rag pages obey an entirely different optical regime. Their broad matte albedo lifts ambient bounce out of the spine valley, while fine horizontal sheet striations along the splayed fore-edge communicate the exact count and density of the signatures.",
            "Taken together, cover cloth, pastedown, headband, and arched signatures form a coherent physical instrument—one whose beauty emerges from honest geometry and restrained studio lighting."
          ]
        }
      },
      {
        index: 3,
        label: "92 — 93",
        left: {
          kind: "diagram",
          runningHead: "OPTICAL RESPONSE",
          pageNumber: "92",
          heading: "Fig 3.1 — Foil vs. Matte Specular Lobe",
          diagramKind: "surfaces",
          caption: "Metallic foil concentrates specular energy into a narrow directional lobe while cloth diffuses light across a broad hemisphere."
        },
        right: {
          kind: "chapter",
          runningHead: "GRAZING FOIL",
          pageNumber: "93",
          paragraphs: [
            "Hot-stamped metallic foil sits a fraction of a millimeter below the surrounding cloth surface. That micro-recess creates a crisp bright rim along one edge and a hairline shadow along the opposite edge.",
            "Notice how rotating the book even ten degrees transforms stamped lettering from dark muted bronze into bright champagne gold—the unmistakable signature of real metallic leaf."
          ]
        }
      },
      {
        index: 4,
        label: "330 — 331",
        left: {
          kind: "colophon",
          runningHead: "COLOPHON",
          pageNumber: "330",
          heading: "Production Notes",
          paragraphs: [
            "Surface Studies was authored as the opening volume of the ZI3T Catalogue to demonstrate procedural cover synthesis, woven bump maps, and metallic foil reflection inside a persistent WebGL scene.",
            "All textures, geometric boards, and atmospheric plates are generated directly in code."
          ]
        },
        right: {
          kind: "endpaper"
        }
      }
    ],
    spine: {
      eyebrow: "Materials",
      serial: "01",
      ariaLabel: "Open Surface Studies"
    }
  },
  {
    routeUrl: "/press/geometry/",
    slug: "geometry",
    title: "Shared Geometry",
    format: "Hardcover",
    author: "Julian Park",
    editionYear: "2026",
    byline: "Mesh / joints / thickness",
    description:
      "Articulated hardcover anatomy: boards, rounded spines, curved signatures, and dynamic page turns.",
    spineNote: "Topology",
    longDescription: [
      "A closed hardcover behaves like a calm architectural prism; an open book behaves like a living spring mechanism. Its spine arches upward to relieve tension, its cover boards swing on French joints, and every turning sheet traces an elastic curve between gutter and fore-edge.",
      "Shared Geometry documents the parametric mathematics behind a single clean-room book rig capable of representing thin essays and 600-page monographs alike. Each board overhang, rounded shoulder, woven endband, and curved spread derives from first principles.",
      "Illustrated with unfolded hinge schematics and curvature studies, the volume shows how restraint in vertex topology yields smoother motion, sharper silhouettes, and natural page turns at 60 frames per second."
    ],
    aboutAuthor:
      "Julian Park teaches computational geometry and physical simulation, focusing on deployable paper structures and procedural book mechanics.",
    praise: [
      {
        quote:
          "Finally explains the French groove and spine hollow with mathematical clarity. Essential reading for anyone modeling physical objects on the web.",
        author: "R. Deshmukh",
        role: "Lead Creative Developer, Atelier M"
      },
      {
        quote:
          "Watching a rigid board articulate into curved double spreads without a single seam break feels like quiet magic.",
        author: "Soren Lind",
        role: "Design Engineer"
      },
      {
        quote:
          "Park's breakdown of parabolic gutter arches turns a notoriously tricky animation into forty lines of elegant geometry.",
        author: "Mei-Ling Zhou",
        role: "Graphics Architect"
      },
      {
        quote:
          "As beautiful on the shelf as it is instructive open on your desk.",
        author: "Arthur Bell",
        role: "Editorial Director, Monograph"
      }
    ],
    colophon: {
      details: [
        "Trim: 15.88cm × 23.50cm / 6.25in × 9.25in",
        "Spine: 3.18cm / 1.25in",
        "Weight: 825g / 29.1oz",
        "312 pages",
        "84,200 words"
      ],
      typefaces: [
        "Editorial Serif — Display & Body",
        "Departure Mono — Coordinate Tables",
        "Neo-Grotesk Sans — Figure Labels"
      ],
      materials: [
        "Natural White Uncoated, 90gsm",
        "Peacock Teal & Gold Marbled Cloth",
        "Brass Foil Stamping & Deep Navy Thread",
        "Archival 2.4mm Binder's Board"
      ],
      techniques: [
        "Parametric spine-shoulder filleting",
        "Articulated dual-hinge cover rig",
        "Cubic page-arch vertex deformation",
        "Hand-marbled peacock cover synthesis"
      ]
    },
    theme: {
      cloth: "#1e4b52",
      ink: "#f6e7c4",
      foil: ["#d9a441", "#f8df89"],
      paper: "#f0ebdf",
      headband: ["#193b42", "#d8a848"],
      endpaper: ["#183940", "#c89d4c"],
      coverMotif: "marbled",
      baseTexture: "linen",
      thickness: 3.18,
      backdropPalette: ["#8b9e97", "#c6c1b0", "#687a74", "#3d463f", "#c99b52"],
      detailGradientMorning: ["#eeeae0", "#e6ebe6", "#d9e6e2"],
      accent: "#b58534"
    },
    spreads: [
      {
        index: 0,
        label: "1",
        left: { kind: "endpaper" },
        right: {
          kind: "halftitle",
          heading: "Shared Geometry",
          subheading: "Parametric Book Anatomy & Elastic Pages",
          caption: "ZI3T PRESS · FIRST EDITION"
        }
      },
      {
        index: 1,
        label: "2 — 3",
        left: {
          kind: "copyright",
          paragraphs: [
            "© 2026 Julian Park.\nIndependent study edition.",
            "Published in the ZI3T Volume Catalogue.\nMarbled cover pattern synthesized in code.",
            "Catalog Reference: ZP-02-GEOM\nFirst Edition · Articulated Hardcover"
          ]
        },
        right: {
          kind: "contents",
          heading: "Contents",
          pageNumber: "3",
          entries: [
            { group: "Part I · The Case", label: "1. Boards, Squares & Overhangs", page: "11" },
            { label: "2. The French Joint & Spine Hollow", page: "43" },
            { group: "Part II · The Text Block", label: "3. Signatures, Trim & Endbands", page: "89" },
            { label: "4. Parabolic Gutter Curvature", page: "137" },
            { group: "Part III · Motion", label: "5. Elastic Page-Turn Trajectories", page: "191" },
            { label: "Appendix: Vertex Layout & UVs", page: "287" }
          ]
        }
      },
      {
        index: 2,
        label: "42 — 43",
        left: {
          kind: "chapter",
          runningHead: "SHARED GEOMETRY",
          pageNumber: "42",
          paragraphs: [
            "Every hardcover book is an exercise in controlled clearances. The binder's boards extend three millimeters past the head, tail, and fore-edge of the text block—an overhang bookbinders call the square.",
            "That narrow recess casts a crisp shadow along the page edges and protects the signatures whenever the book rests upright on a wooden shelf."
          ]
        },
        right: {
          kind: "chapter",
          runningHead: "CHAPTER 02",
          pageNumber: "43",
          heading: "The French Joint",
          subheading: "Hinge geometry that survives ten thousand openings",
          paragraphs: [
            "Between the rigid board and the curved spine sits an eight-millimeter channel where cloth bends freely without stressing the paper paste-down.",
            "Modeling the cover as three coordinated rigid leaves joined at exact hinge pivots lets our 3D volume open cleanly from a standing prism into a flat reading spread."
          ]
        }
      },
      {
        index: 3,
        label: "136 — 137",
        left: {
          kind: "diagram",
          runningHead: "GUTTER CURVE",
          pageNumber: "136",
          heading: "Fig 4.2 — Asymmetric Arch Profile",
          diagramKind: "geometry",
          caption: "Pages rise steeply out of the sewn spine gutter before relaxing smoothly toward the fore-edge."
        },
        right: {
          kind: "chapter",
          runningHead: "PARABOLIC ARCH",
          pageNumber: "137",
          paragraphs: [
            "Flat planes immediately betray a digital book as cardboard. Real paper holds subtle flexural stiffness: bound tightly along the inner gutter, each leaf rises in a soft sine-power arch before resting gently at the outer margin.",
            "During a page turn, adding a traveling phase delay from spine to fore-edge gives the sheet unmistakable weight and air resistance."
          ]
        }
      },
      {
        index: 4,
        label: "286 — 287",
        left: {
          kind: "colophon",
          runningHead: "COLOPHON",
          pageNumber: "286",
          heading: "Parametric Rig Notes",
          paragraphs: [
            "Built in Three.js with clean articulated hinge groups, subdivided page meshes for smooth curvature, and real-time soft ground shadowing.",
            "Zero external binary mesh files are required."
          ]
        },
        right: { kind: "endpaper" }
      }
    ],
    spine: {
      eyebrow: "Geometry",
      serial: "02",
      ariaLabel: "Open Shared Geometry"
    }
  },
  {
    routeUrl: "/press/interaction/",
    slug: "interaction",
    title: "Shelf Interaction",
    format: "Hardcover",
    author: "Nadia Okafor",
    editionYear: "2026",
    byline: "Pointer / loupe / gesture",
    description:
      "Tactile choreography for browsing, rotating, magnifying, and leafing through digital volumes.",
    spineNote: "Input model",
    longDescription: [
      "Direct manipulation succeeds when every micro-gesture answers with physical proportion. Hovering a book tilts it slightly toward the light; dragging turns its spine and edges freely with calm momentum; enabling a loupe invites slow, unhurried inspection of ink and paper.",
      "Shelf Interaction dissects the input grammar of a modern editorial catalogue: infinite horizontal title tickers, keyboard-first navigation, pointer-capture resilience, and seamless handoff between browsing mode, open-book reading, and split-pane editorial notes.",
      "Grounded in accessibility and predictable browser behavior, each pattern demonstrates how expressive 3D interfaces can remain fast, calm, and legible on trackpad, mouse, touch, and keyboard alike."
    ],
    aboutAuthor:
      "Nadia Okafor leads interaction design systems for publishing platforms and archival exhibition tools.",
    praise: [
      {
        quote:
          "The chapter on damped inertia vs. hard snapping should be taped beside every interaction designer's monitor.",
        author: "K. Lindholm",
        role: "Staff Interaction Designer"
      },
      {
        quote:
          "Okafor makes a compelling case that optical loupes and subtle cursor parallax beat flashy scroll-jacking every single time.",
        author: "S. Takahashi",
        role: "Product Design Lead, Folio"
      },
      {
        quote:
          "Deeply practical, humane, and attentive to keyboard users—proof that WebGL craft and semantic clarity belong together.",
        author: "M. Brennan",
        role: "Accessibility Architect"
      },
      {
        quote:
          "Changed how our studio thinks about browsing density and quiet confidence in digital catalogs.",
        author: "Isabel Cruz",
        role: "Creative Director"
      }
    ],
    colophon: {
      details: [
        "Trim: 15.88cm × 23.50cm / 6.25in × 9.25in",
        "Spine: 3.40cm / 1.34in",
        "Weight: 910g / 32.1oz",
        "368 pages",
        "104,600 words"
      ],
      typefaces: [
        "Editorial Serif — Titles & Essays",
        "Departure Mono — Keybindings & Hints",
        "Neo-Grotesk Sans — Interface Microcopy"
      ],
      materials: [
        "Warm Cream Bookwove, 80gsm",
        "Indigo Night Linen Cloth",
        "Rose Copper Foil & Chalk White Ink",
        "Smoked Slate Ribbon Marker"
      ],
      techniques: [
        "Spring-damped orbital drag physics",
        "Sub-camera optical magnifier loupe",
        "Keyboard & screen-reader parity",
        "Zero-jank horizontal title ticker"
      ]
    },
    theme: {
      cloth: "#252638",
      ink: "#f2e8dc",
      foil: ["#d99379", "#f4c8b4"],
      paper: "#f1ece2",
      headband: ["#1b1c2a", "#d8957a"],
      endpaper: ["#1d1e2e", "#947888"],
      coverMotif: "kinetic",
      baseTexture: "linen",
      thickness: 3.4,
      backdropPalette: ["#5d5c78", "#8f8096", "#c2a6a3", "#2b2938", "#d4987e"],
      detailGradientMorning: ["#f0eae6", "#eae6ee", "#e1e0ee"],
      accent: "#b8745e"
    },
    spreads: [
      {
        index: 0,
        label: "1",
        left: { kind: "endpaper" },
        right: {
          kind: "halftitle",
          heading: "Shelf Interaction",
          subheading: "Pointer, Loupe, Keyboard & Restrained Motion",
          caption: "ZI3T PRESS · FIRST EDITION"
        }
      },
      {
        index: 1,
        label: "2 — 3",
        left: {
          kind: "copyright",
          paragraphs: [
            "© 2026 Nadia Okafor.\nIndependent study edition.",
            "Published in the ZI3T Volume Catalogue.\nDesigned for pointer, touch, and keyboard.",
            "Catalog Reference: ZP-03-INTR\nFirst Edition · Indigo Linen Hardcover"
          ]
        },
        right: {
          kind: "contents",
          heading: "Contents",
          pageNumber: "3",
          entries: [
            { group: "Part I · Browsing", label: "1. Horizontal Tickers & Peripheral Sight", page: "13" },
            { label: "2. Cursor Parallax & Quiet Invitation", page: "55" },
            { group: "Part II · Inspection", label: "3. Orbital Drag & Momentum Coasting", page: "101" },
            { label: "4. The Optical Magnifier Loupe", page: "149" },
            { group: "Part III · Reading", label: "5. Leafing Through & Highlighting", page: "203" },
            { label: "6. Keyboard Shortcuts & Focus Hygiene", page: "269" }
          ]
        }
      },
      {
        index: 2,
        label: "100 — 101",
        left: {
          kind: "chapter",
          runningHead: "SHELF INTERACTION",
          pageNumber: "100",
          paragraphs: [
            "A good bookstore table lets you pick up a book, turn it in your palm, check the spine weight, and open to a random spread without asking permission from a modal dialog.",
            "By separating gentle hover parallax from intentional pointer drag—and decaying angular velocity smoothly after release—the object feels weighted rather than slippery."
          ]
        },
        right: {
          kind: "chapter",
          runningHead: "CHAPTER 03",
          pageNumber: "101",
          heading: "Orbital Coasting",
          subheading: "Why velocity decay defines perceived physical mass",
          paragraphs: [
            "When a reader spins a hardcover and lets go, exponential damping with a subtle rest threshold conveys the mass of binder's board and eighty-gram paper.",
            "Equally important: moving the cursor away while a book coasts must never hijack its trajectory."
          ]
        }
      },
      {
        index: 3,
        label: "148 — 149",
        left: {
          kind: "diagram",
          runningHead: "MAGNIFIER OPTICS",
          pageNumber: "148",
          heading: "Fig 4.1 — Cursor-Tracked Inspection Loupe",
          diagramKind: "interaction",
          caption: "A secondary high-zoom projection magnifies cloth grain, foil edges, and fine editorial type under the pointer."
        },
        right: {
          kind: "chapter",
          runningHead: "THE OPTICAL LOUPE",
          pageNumber: "149",
          paragraphs: [
            "Pressing the circular magnifier icon—or tapping M on the keyboard—places a linen tester directly over the canvas.",
            "Sweep it across a gold-stamped spine or an open table of contents to verify every stroke, serif bracket, and paper fiber."
          ]
        }
      },
      {
        index: 4,
        label: "354 — 355",
        left: {
          kind: "colophon",
          runningHead: "COLOPHON",
          pageNumber: "354",
          heading: "Interaction Ledger",
          paragraphs: [
            "Shortcuts: Left/Right arrows browse books or turn spreads; Enter opens the active book; D toggles the editorial detail pane; M activates the loupe; T cycles Morning, Noon, and Night lighting; Escape steps back.",
            "Every control remains reachable through standard focusable buttons."
          ]
        },
        right: { kind: "endpaper" }
      }
    ],
    spine: {
      eyebrow: "Interaction",
      serial: "03",
      ariaLabel: "Open Shelf Interaction"
    }
  },
  {
    routeUrl: "/press/routing/",
    slug: "routing",
    title: "Route Lifecycle",
    format: "Hardcover",
    author: "Tomasz Kowalski",
    editionYear: "2026",
    byline: "History / deep links / state",
    description:
      "Keep one persistent 3D stage alive across deep links, open spreads, detail views, and browser Back.",
    spineNote: "History",
    longDescription: [
      "Nothing breaks the illusion of a tangible shelf faster than a full-page flash that tears down the WebGL context and rebuilds every mesh from scratch. Yet abandoning real URLs breaks bookmarking, sharing, and the browser Back button.",
      "Route Lifecycle explores how static HTML shells and persistent client state coexist cleanly. Every volume, detail pane, and open spread maps to a durable address while a single Three.js renderer glides smoothly between states.",
      "From history-stack discipline to reduced-motion fallbacks, this handbook lays out a calm, predictable state machine for multi-view web publications."
    ],
    aboutAuthor:
      "Tomasz Kowalski is a web platform engineer specializing in static-site architectures, routing semantics, and long-lived browser graphics.",
    praise: [
      {
        quote:
          "Solves the hardest tension in editorial web design: cinematic continuity without ever breaking Ctrl-click or the Back button.",
        author: "A. Lindner",
        role: "Principal Frontend Architect"
      },
      {
        quote:
          "Clear, opinionated, and battle-tested. The spread-URL deep-linking pattern alone is worth the hardcover.",
        author: "Priya Nair",
        role: "Engineering Manager, Press Tools"
      },
      {
        quote:
          "Shows how static Astro shells and rich 3D viewports can share one source of truth with zero hydration bloat.",
        author: "Benj. Halvorsen",
        role: "Independent Web Developer"
      },
      {
        quote:
          "A model of architectural calm in an ecosystem obsessed with reinvention.",
        author: "L. Moreau",
        role: "Technical Writer"
      }
    ],
    colophon: {
      details: [
        "Trim: 15.88cm × 23.50cm / 6.25in × 9.25in",
        "Spine: 2.85cm / 1.12in",
        "Weight: 740g / 26.1oz",
        "276 pages",
        "76,900 words"
      ],
      typefaces: [
        "Editorial Serif — Headings & Prose",
        "Departure Mono — URLs & State Tables",
        "Neo-Grotesk Sans — Diagrams"
      ],
      materials: [
        "Munken Lynx Rough, 90gsm",
        "Terracotta Clay Paper-Over-Board",
        "Obsidian Ink & Brushed Silver Foil",
        "Sienna & Bone Woven Headband"
      ],
      techniques: [
        "Static shell per deep link (Astro)",
        "Non-destructive History API transitions",
        "Shareable spread-level URL state",
        "Zero-remount WebGL scene persistence"
      ]
    },
    theme: {
      cloth: "#8f432c",
      ink: "#f7ece0",
      foil: ["#d9d4cc", "#f6f3ee"],
      paper: "#f3ece1",
      headband: ["#5e2919", "#e6d8c5"],
      endpaper: ["#692f1e", "#d6a489"],
      coverMotif: "strata",
      baseTexture: "paper",
      thickness: 2.85,
      backdropPalette: ["#d6b49e", "#c48d72", "#9e6b59", "#4f342b", "#e3c8aa"],
      detailGradientMorning: ["#f4ebe2", "#f2e4d8", "#eddcd2"],
      accent: "#a84e32"
    },
    spreads: [
      {
        index: 0,
        label: "1",
        left: { kind: "endpaper" },
        right: {
          kind: "halftitle",
          heading: "Route Lifecycle",
          subheading: "Persistent Scenes, Clean URLs & Browser History",
          caption: "ZI3T PRESS · FIRST EDITION"
        }
      },
      {
        index: 1,
        label: "2 — 3",
        left: {
          kind: "copyright",
          paragraphs: [
            "© 2026 Tomasz Kowalski.\nIndependent study edition.",
            "Published in the ZI3T Volume Catalogue.\nEvery route resolves to a static shell.",
            "Catalog Reference: ZP-04-ROUT\nFirst Edition · Terracotta Board"
          ]
        },
        right: {
          kind: "contents",
          heading: "Contents",
          pageNumber: "3",
          entries: [
            { group: "Part I · Addresses", label: "1. Canonical Paths & Deep Links", page: "11" },
            { label: "2. Push vs. Replace in History", page: "49" },
            { group: "Part II · Continuity", label: "3. Keeping the WebGL Context Warm", page: "97" },
            { label: "4. Shareable Open-Book Spreads", page: "145" },
            { group: "Part III · Resilience", label: "5. Popstate, Refresh & Fallback", page: "199" }
          ]
        }
      },
      {
        index: 2,
        label: "48 — 49",
        left: {
          kind: "chapter",
          runningHead: "ROUTE LIFECYCLE",
          pageNumber: "48",
          paragraphs: [
            "A well-behaved web publication respects browser memory. Selecting a volume from the ticker updates the address cleanly; opening its details or copying a spread link encodes the exact reading view.",
            "When a visitor hits Escape or clicks Back, the scene glides smoothly back to the shelf without reloading textures or losing scroll composure."
          ]
        },
        right: {
          kind: "chapter",
          runningHead: "CHAPTER 02",
          pageNumber: "49",
          heading: "History Discipline",
          subheading: "One clear step back from any inspection state",
          paragraphs: [
            "Not every micro-navigation belongs on the browser stack. Switching spreads while reading replaces the active spread query parameter so Back still returns you gracefully to the catalogue rather than forcing twelve backward clicks."
          ]
        }
      },
      {
        index: 3,
        label: "96 — 97",
        left: {
          kind: "diagram",
          runningHead: "STATE TOPOLOGY",
          pageNumber: "96",
          heading: "Fig 3.1 — Single-Canvas State Graph",
          diagramKind: "routing",
          caption: "Shelf, Detail Drawer, and Open Spread operate as reversible projections over one live Three.js stage."
        },
        right: {
          kind: "chapter",
          runningHead: "PERSISTENT STAGE",
          pageNumber: "97",
          paragraphs: [
            "Keeping textures cached across transitions turns route changes into physical choreography. The outgoing hardcover tilts softly away as the incoming edition arrives on the same canvas.",
            "Even the backdrop painting crossfades in lockstep with the URL."
          ]
        }
      },
      {
        index: 4,
        label: "268 — 269",
        left: {
          kind: "colophon",
          runningHead: "COLOPHON",
          pageNumber: "268",
          heading: "Routing Spec",
          paragraphs: [
            "Static routes are emitted by Astro at /press/ and /press/<slug>/ with canonical metadata, Open Graph cards, and progressive enhancement.",
            "Open spreads can be copied directly from the bottom Look Inside toolbar."
          ]
        },
        right: { kind: "endpaper" }
      }
    ],
    spine: {
      eyebrow: "Routing",
      serial: "04",
      ariaLabel: "Open Route Lifecycle"
    }
  },
  {
    routeUrl: "/press/integration/",
    slug: "integration",
    title: "Host Integration",
    format: "Hardcover",
    author: "Hana Lindstrom",
    editionYear: "2026",
    byline: "Semantic HTML / WebGL layer",
    description:
      "Layering a Three.js reading room cleanly atop semantic HTML, CSS custom properties, and accessible controls.",
    spineNote: "Architecture",
    longDescription: [
      "Durable web interfaces treat graphics layers as enhancement rather than replacement. Beneath the WebGL canvas, the page remains a crisp document: real headings, landmarks, keyboard-navigable buttons, and themeable CSS custom properties.",
      "Host Integration outlines the boundary between semantic markup and real-time rendering—showing how Morning, Noon, and Night surface palettes synchronize DOM chrome, hairline borders, and 3D lighting from a single token set.",
      "Written for teams maintaining design systems alongside bespoke interactive showcases, it provides clean patterns for zero-flicker startup, responsive split views, and graceful fallback when WebGL is unavailable."
    ],
    aboutAuthor:
      "Hana Lindstrom builds design-system foundations and progressive WebGL architectures in Stockholm.",
    praise: [
      {
        quote:
          "A masterclass in separating semantic structure from visual theater. Every CSS token pulls double duty across DOM and WebGL.",
        author: "O. Bergstrom",
        role: "Design Systems Lead"
      },
      {
        quote:
          "Our team adopted the Morning/Noon/Night surface-token architecture almost immediately—everything stays crisp across themes.",
        author: "Rachel Cho",
        role: "Staff UI Engineer"
      },
      {
        quote:
          "Finally shows how to swap a C/WASM renderer for TypeScript Three.js without uprooting the semantic host shell.",
        author: "D. Ferreira",
        role: "Systems Architect"
      },
      {
        quote:
          "Quietly authoritative, cleanly structured, and deeply respectful of the open web.",
        author: "G. Whitmore",
        role: "Editorial Technologist"
      }
    ],
    colophon: {
      details: [
        "Trim: 15.88cm × 23.50cm / 6.25in × 9.25in",
        "Spine: 3.32cm / 1.31in",
        "Weight: 865g / 30.5oz",
        "336 pages",
        "92,100 words"
      ],
      typefaces: [
        "Editorial Serif — Titles & Chapters",
        "Departure Mono — Token Definitions",
        "Neo-Grotesk Sans — Specification Lists"
      ],
      materials: [
        "Fedrigoni Arena Natural, 85gsm",
        "Prussian Navy Library Cloth",
        "Champagne Gold Foil & Chalk Ink",
        "Slate & Cream Woven Endband"
      ],
      techniques: [
        "CSS custom-property theme synchronization",
        "Three-mode ambient lighting rig",
        "Semantic no-WebGL graceful fallback",
        "Zero-dependency procedural cover art"
      ]
    },
    theme: {
      cloth: "#1c2d42",
      ink: "#ece6d6",
      foil: ["#d9c282", "#f5e6b8"],
      paper: "#efeae0",
      headband: ["#142130", "#d9c282"],
      endpaper: ["#152334", "#7b91ab"],
      coverMotif: "blueprint",
      baseTexture: "cardboard",
      thickness: 3.32,
      backdropPalette: ["#9eaeb8", "#c2cbd0", "#728494", "#283542", "#d1b984"],
      detailGradientMorning: ["#ecebe4", "#e4e8ec", "#d9e2ea"],
      accent: "#365678"
    },
    spreads: [
      {
        index: 0,
        label: "1",
        left: { kind: "endpaper" },
        right: {
          kind: "halftitle",
          heading: "Host Integration",
          subheading: "Semantic Markup, Surface Tokens & Three.js",
          caption: "ZI3T PRESS · FIRST EDITION"
        }
      },
      {
        index: 1,
        label: "2 — 3",
        left: {
          kind: "copyright",
          paragraphs: [
            "© 2026 Hana Lindstrom.\nIndependent study edition.",
            "Published in the ZI3T Volume Catalogue.\nSynchronized DOM + WebGL theme tokens.",
            "Catalog Reference: ZP-05-INTG\nFirst Edition · Prussian Navy Cloth"
          ]
        },
        right: {
          kind: "contents",
          heading: "Contents",
          pageNumber: "3",
          entries: [
            { group: "Part I · Boundaries", label: "1. The Semantic Shell Contract", page: "11" },
            { label: "2. CSS Tokens Driving 3D Light", page: "53" },
            { group: "Part II · Themes", label: "3. Morning Stone, Noon Plum, Night Ink", page: "105" },
            { label: "4. Split Drawers & Responsive Grids", page: "161" },
            { group: "Part III · Delivery", label: "5. Zero-Flicker Boot & Fallbacks", page: "229" }
          ]
        }
      },
      {
        index: 2,
        label: "104 — 105",
        left: {
          kind: "chapter",
          runningHead: "HOST INTEGRATION",
          pageNumber: "104",
          paragraphs: [
            "When a reader toggles from Morning to Noon, the entire room should shift together—not merely the background color, but the hairline rules, the typography warmth, and the color temperature of the studio key light falling across the hardcover.",
            "By driving both CSS custom properties and Three.js light tints from one theme enum, DOM chrome and 3D cloth stay visually married."
          ]
        },
        right: {
          kind: "chapter",
          runningHead: "CHAPTER 03",
          pageNumber: "105",
          heading: "Three Light States",
          subheading: "Morning stone, Noon plum-gold, and Night charcoal",
          paragraphs: [
            "Morning pairs warm limestone (#e8e7e0) with deep charcoal ink (#191715). Noon shifts to scholarly plum-charcoal (#292432) and warm champagne gold (#dbc895). Night settles into quiet studio obsidian (#131317) with parchment text."
          ]
        }
      },
      {
        index: 3,
        label: "160 — 161",
        left: {
          kind: "diagram",
          runningHead: "SYSTEM LAYERS",
          pageNumber: "160",
          heading: "Fig 4.1 — Host Shell & Three.js Bridge",
          diagramKind: "integration",
          caption: "Astro static routes supply semantic HTML; the Three.js stage mounts cleanly inside the hero plate with zero layout shift."
        },
        right: {
          kind: "chapter",
          runningHead: "SPLIT LAYOUTS",
          pageNumber: "161",
          paragraphs: [
            "Opening View Details transitions the stage from a centered showcase into a balanced two-column reading desk—keeping the 3D hardcover pinned beside the description before scrolling cleanly into full-width Praise and Colophon bands."
          ]
        }
      },
      {
        index: 4,
        label: "328 — 329",
        left: {
          kind: "colophon",
          runningHead: "COLOPHON",
          pageNumber: "328",
          heading: "Architecture Summary",
          paragraphs: [
            "This volume concludes the five-book ZI3T catalogue, demonstrating how a pure TypeScript + Three.js engine replaces low-level native modules while preserving semantic routing and crisp typography."
          ]
        },
        right: { kind: "endpaper" }
      }
    ],
    spine: {
      eyebrow: "Integration",
      serial: "05",
      ariaLabel: "Open Host Integration"
    }
  }
];

export const demoVolumes: readonly VolumeDefinition[] = rawDemoVolumes.map((volume) => ({
  ...volume,
  spreads: withArchivalOpening(volume.spreads)
}));

export const demoProducts = demoVolumes.map((volume) => ({
  ...volume,
  kind: "book" as const
}));

export const withTrailingSlash = (pathname: string): string => (
  pathname.endsWith("/") ? pathname : `${pathname}/`
);
