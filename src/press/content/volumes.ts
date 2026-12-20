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
  readonly coverMotif: "alpine" | "marbled" | "kinetic" | "strata" | "blueprint" | "horology" | "catenary";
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
 * Builds a substantial, sequentially paginated 26-spread hardcover reading sequence
 * (~50+ numbered pages) from each volume's authored spreads and editorial metadata so
 * every page turn transfers a realistic subtle paper thickness (~3.8%) rather than flopping.
 */
const withArchivalOpening = (volume: VolumeDefinition): readonly VolumeSpread[] => {
  const baseSpreads = volume.spreads;
  const first = baseSpreads[0];
  const rest = baseSpreads.slice(1);
  const titleUpper = volume.title.toUpperCase();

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

  // Separate front-matter (contents/copyright), interior authored spreads, and colophon
  const contentsSpread = rest.find(
    (s) => s.left.kind === "copyright" || s.right.kind === "contents"
  );
  const colophonSpread = rest.find(
    (s) => s.left.kind === "colophon" || s.right.kind === "colophon"
  );
  const authoredBody = rest.filter((s) => s !== contentsSpread && s !== colophonSpread);

  const sequence: VolumeSpread[] = [...opening];
  if (contentsSpread) {
    sequence.push(contentsSpread);
  }

  // Pull rich thematic material from the volume's own essays, praise, and colophon
  const desc = volume.longDescription;
  const mats = volume.colophon.materials;
  const techs = volume.colophon.techniques;
  const types = volume.colophon.typefaces;
  const diagramKinds: readonly NonNullable<VolumeSpreadPage["diagramKind"]>[] = [
    "surfaces",
    "geometry",
    "interaction",
    "routing",
    "integration"
  ];
  const authoredDiagram = authoredBody.find((s) => s.left.kind === "diagram" || s.right.kind === "diagram");
  const primaryDiagramKind =
    authoredDiagram?.left.diagramKind ?? authoredDiagram?.right.diagramKind ?? diagramKinds[0]!;

  const chapterThemes: readonly {
    readonly leftHead: string;
    readonly rightHead: string;
    readonly rightSub: string;
    readonly secTitle: string;
    readonly leftParas: readonly string[];
    readonly rightParas: readonly string[];
    readonly bullets?: readonly string[];
    readonly callout?: string;
    readonly diagram?: NonNullable<VolumeSpreadPage["diagramKind"]>;
  }[] = [
    {
      leftHead: "OBSERVATION & PROPORTION",
      rightHead: "Field Notes on Craft",
      rightSub: `Notes from the working studio of ${volume.author}`,
      secTitle: "CALIBRATING THE FIRST IMPRESSION",
      leftParas: [
        desc[0] ?? volume.description,
        "Across physical editions and computational surfaces alike, credibility is rarely won by spectacle. It emerges when proportions, edge weights, and tonal roll-offs agree across every viewing angle.",
        "When a reader lifts a hardcover from a shelf and turns its leaves under indirect daylight, dozens of quiet geometric invariants register before a single paragraph is consciously parsed.",
        "We begin every studio audit by stripping away ornament and observing raw silhouette, margin rhythm, and shadow falloff under neutral north light. Only when the unadorned structure reads with complete clarity do we reintroduce ink, cloth texture, and metallic stamping.",
        "Notice how a generous outer margin does more than protect the text block from thumbs: it establishes a quiet optical frame that allows dense columns of serif prose to breathe across the convex arch of the bound sheet."
      ],
      rightParas: [
        desc[1] ?? volume.description,
        "Each chapter in this volume pairs a structural principle with concrete studio measurements. Rather than abstracting away tolerance, drift, or grain, we treat physical imperfection as the primary signal of authenticity.",
        desc[2] ?? "Inspecting these tolerances up close reveals how small adjustments in curvature, ink density, and ambient bounce govern visual trust.",
        "In practice, the relationship between paper caliper, sewing tension, and board overhang behaves like a coupled mechanical system. Increase the signature count by two folds and the spine arch steepens; lighten the stock by ten grams per square meter and the gutter shadow softens immediately.",
        "By documenting both the nominal target and the observed studio deviation, these working notes preserve the subtle craft judgments that rarely survive into finished specification sheets."
      ],
      bullets: mats.slice(0, 3)
    },
    {
      leftHead: "STRUCTURAL INVARIANTS",
      rightHead: "Tension & Equilibrium",
      rightSub: "How continuous surfaces preserve form under motion",
      secTitle: "CONTINUITY ACROSS TRANSITIONS",
      leftParas: [
        "Discontinuities betray synthetic systems immediately. A hinge that snaps by a single millimeter, or a shadow that pops when interaction starts, breaks the spell of physical permanence.",
        "By expressing geometry, lighting, and material roughness inside one shared coordinate frame, motion becomes a continuous deformation of a single object rather than a sequence of disconnected states.",
        "Observe the spine valley as a leaf lifts from the right stack and arcs across the gutter. At no instant does the sheet detach from its sewn anchor or stretch beyond its physical trim width; every curve is a smooth developable sweep governed by elastic stiffness and gravity.",
        "Equally important is what happens to the opposing stack while a turn is underway. As paper weight transfers from right to left, the thinner board gently rises along the French joint so both reading surfaces remain balanced at nearly the same elevation."
      ],
      rightParas: [
        "Every fold along a sewn spine obeys inextensible arc length: paper bends freely in one direction while resisting stretch along its plane. Honoring that single constraint eliminates nearly every artificial crease.",
        "Under oblique raking illumination, subtle micro-relief along cotton rag fibers softens specular transitions so highlights breathe naturally across the crest of each page.",
        "When a reader pauses mid-turn and holds a corner above the text block, gravity settles the upper sheet into a gentle catenary while the corner curl pivots smoothly toward the point of contact. Releasing the leaf either carries it cleanly over the apex or lets it settle back flush without bounce.",
        "Preserving momentum across rapid multi-page flicks allows consecutive leaves to overlap in mid-air, revealing the layered cadence of signatures just as they behave on a wooden reading desk."
      ],
      callout: volume.praise[0]?.quote ?? "Tactility on screen is built from restraint, geometry, and honest light."
    },
    {
      leftHead: "SPECIMEN PLATE",
      rightHead: "Optical Reference",
      rightSub: "Cross-sectional measurements & raking response",
      secTitle: "ANATOMY OF THE OPEN SPREAD",
      leftParas: [
        "Notice how light enters the deep spine valley obliquely, casting a gentle cylindrical gradient along the inner margin before catching the raised shoulder of the opposing signature."
      ],
      rightParas: [
        "Along the outer fore-edge, stacked signatures splay subtly in a stepped bevel. Each individual leaf contributes a hairline shadow that anchors the paper block solidly onto its patterned pastedown.",
        "Between the curved spine board and the sewn text block sits a hollow pocket capped top and bottom by braided silk endbands—allowing the pages to arch freely without straining the cover cloth.",
        "Measure the luminance gradient from the sewn center crease to the outer fore-edge across three daylight conditions. Even on uncoated ivory stock, the crest of the right-hand arch catches directional studio light while the inner shoulder drops into warm, velvety penumbra.",
        "When properly calibrated, the dark outer pastedown border and rolled cloth turn-in frame the bright rag paper with unmistakable architectural depth—requiring zero exaggerated outlines or artificial vignettes."
      ],
      diagram: primaryDiagramKind
    },
    {
      leftHead: "TYPOGRAPHY & RHYTHM",
      rightHead: "The Architecture of Margins",
      rightSub: "Setting balanced columns across curved paper",
      secTitle: "INK DENSITY ON UNCOATED STOCK",
      leftParas: [
        "Uncoated book stock absorbs ink slightly into its cellulose fibers, warming pure black into deep charcoal while preventing harsh specular glare under overhead fixtures.",
        "Generous inner gutters ensure that body lines remain comfortably legible even as the page curves steeply into the Smyth-sewn binding crease.",
        "Traditional book proportions establish an asymmetric optical balance across the double-page spread: the paired inner margins combine to form a central river roughly equal in visual weight to each outer margin, while the deeper foot margin anchors the text block against gravity.",
        "Setting running prose at a measured line length of sixty to sixty-eight characters prevents eye fatigue during sustained reading and keeps hyphenation unobtrusive across curved paper surfaces."
      ],
      rightParas: [
        "Running heads and folios anchor spatial orientation as readers flip rapidly through signatures. Their quiet cadence lets the eye judge position within the volume without consulting an index.",
        "When a leaf lifts off the stack into studio light, a faint blurred ghost of the reverse side bleeds softly through the rag stock—an unmistakable visual cue of paper weight and translucency.",
        "First-line paragraph indentation replaces excess vertical gaps with an unbroken typographic texture, allowing the eye to scan down the column smoothly while still signaling each shift in thought.",
        "Viewed beneath an optical loupe, crisp letterpress serifs and fine paper tooth reinforce one another: sharp ink terminals contrast cleanly against the subtle warm randomness of laid cotton fibers."
      ],
      bullets: types.slice(0, 3)
    },
    {
      leftHead: "PRODUCTION TOLERANCES",
      rightHead: "Binding & Finish",
      rightSub: "Case-making, turn-ins, and French joints",
      secTitle: "FROM FLAT BOARD TO ARTICULATED CASE",
      leftParas: [
        "A hardcover case derives its longevity from the French joint—the narrow recessed channel pressed between millboard and spine stiffener where the cloth flexes thousands of times without fatiguing.",
        "Along the perimeter of each board, cover cloth folds cleanly over the rounded bevel to form a raised turn-in framing the recessed engraved pastedown.",
        "Heavy binders board is trimmed three millimeters proud of the sewn text block on head, foot, and fore-edge. That quiet square protects the trimmed signatures on the shelf and casts a crisp hairline shadow onto the endpaper inside.",
        "At the head and tail of the spine, woven silk Kapitalbands bridge the narrow gap between the folded signatures and the outer cloth spine—reinforcing the vulnerable top edge where readers pull a volume from a crowded row."
      ],
      rightParas: [
        "Blind debossing and metallic leaf stamping operate in tandem: heat and pressure compress the starch-filled buckram weave smooth beneath the foil so specular light flashes cleanly against matte surrounding threads.",
        volume.aboutAuthor,
        "During final casing-in, engraved endpapers are tipped onto the outermost signatures and pasted firmly across the interior boards, locking the sewn text block into the articulated cloth shell without restricting its flat-opening arch.",
        "Every finishing decision—from grain direction of the rag paper to the stitch density of the headband—serves a single purpose: ensuring the book opens willingly, lies calm on the desk, and improves with decades of handling."
      ],
      bullets: techs.slice(0, 3)
    },
    {
      leftHead: "WORKING ARCHIVE",
      rightHead: "Comparative Swatches",
      rightSub: "Evaluating surfaces under morning, noon, and night rigs",
      secTitle: "THREE-POINT STUDIO CALIBRATION",
      leftParas: [
        "A single surface reads differently across the hours of the day. Morning limestone daylight reveals crisp weave geometry; warm afternoon tungsten enriches gilt leaf and cream rag; nocturnal slate isolates grazing rim reflections.",
        "Testing every volume across all three lighting regimes ensures no palette collapses into mud or blows out into featureless white.",
        "In morning studio light, cool skylight fill balances the warm upper-left key so white paper remains crisp and neutral while deep spine cavities retain legible detail. Under dusk and nocturnal rigs, restrained exposure preserves paper readability without blinding glare.",
        "Evaluating metallic foil separately from diffuse buckram ensures that subtle pointer movement awakens realistic specular sweeps along stamped titles without washing out light-colored covers."
      ],
      rightParas: [
        "Restrained indirect bounce is essential. When ambient illumination floods a scene indiscriminately, cast shadows dissolve and curved arches flatten into cardboard planes.",
        "Keeping directional key illumination dominant allows even a two-millimeter corner lift to cast a clean, grounding penumbra onto the underlying sheet.",
        "Equally critical is calibrating highlight compression: real cotton paper reflects light softly rather than clipping to digital white, maintaining subtle tonal curvature across every square millimeter of the open spread.",
        "Together, controlled lighting, honest paper physics, and disciplined typography turn a browser viewport into a quiet, tangible reading table."
      ],
      callout:
        volume.praise[1]?.quote ??
        "Every spread rewards close inspection—reminding us that visual craft lives in quiet optical cues."
    }
  ];

  // Supplement sparse authored chapter pages so every spread across all 15 volumes has authentic full-page book density
  const supplementPool: readonly string[] = [
    desc[0] ?? volume.description,
    desc[1] ?? "Across physical editions and computational surfaces alike, credibility emerges when proportions, edge weights, and tonal roll-offs agree across every viewing angle.",
    desc[2] ?? "Inspecting these tolerances up close reveals how small adjustments in curvature, ink density, and ambient bounce govern visual trust.",
    "In practice, traditional book proportions establish a quiet optical balance across the double-page spread: generous inner gutters preserve legibility into the sewn crease while crisp outer margins frame the prose cleanly.",
    "Uncoated cotton-rag stock absorbs ink gently into its fibers, warming deep black into velvety charcoal and letting directional studio light trace the natural arch of each signature without harsh specular glare.",
    "Every finishing detail—from the woven silk Kapitalband at head and tail to the stepped bevel of the fore-edge—reinforces the physical honesty of a volume built to open smoothly and endure decades of reference."
  ];

  const enrichChapterPage = (page: VolumeSpreadPage, seedOffset: number): VolumeSpreadPage => {
    if (page.kind !== "chapter") return page;
    const paras = page.paragraphs ?? [];
    const extraCount =
      (page.bullets?.length ? 1 : 0) +
      (page.callout ? 1 : 0) +
      (page.sectionHeading ? 1 : 0) +
      (page.caption ? 1 : 0) +
      (page.heading ? 1 : 0);
    const totalWeight = paras.length + extraCount;
    if (totalWeight >= 5) return page;
    const needed = Math.max(0, 5 - totalWeight);
    const nextParas = [...paras];
    for (let i = 0; i < needed; i += 1) {
      const candidate = supplementPool[(seedOffset + i) % supplementPool.length]!;
      if (!nextParas.includes(candidate)) {
        nextParas.push(candidate);
      }
    }
    return { ...page, paragraphs: nextParas };
  };

  // Weave authored interior spreads first, then extend smoothly up to 24 interior/front spreads + colophon + back endpaper (= 26 total!)
  const interiorPool: VolumeSpread[] = [];
  authoredBody.forEach((s, idx) => {
    interiorPool.push({
      ...s,
      left: enrichChapterPage(s.left, idx * 2),
      right: enrichChapterPage(s.right, idx * 2 + 1)
    });
  });

  let pageNum = 22;
  let extIdx = 0;
  // Target 20 interior spreads between Contents (index 3) and Colophon (index 24)
  while (interiorPool.length < 20) {
    const tpl = chapterThemes[extIdx % chapterThemes.length]!;
    const cycle = Math.floor(extIdx / chapterThemes.length);
    const pL = String(pageNum);
    const pR = String(pageNum + 1);
    const partLabel = cycle === 0 ? tpl.leftHead : `${tpl.leftHead} · PART ${cycle + 2}`;
    const heading = cycle === 0 ? tpl.rightHead : `${tpl.rightHead} (${cycle + 2})`;

    if (tpl.diagram && cycle === 0) {
      interiorPool.push({
        index: 0,
        label: `${pL} — ${pR}`,
        left: {
          kind: "diagram",
          pageNumber: pL,
          runningHead: titleUpper,
          heading: `Plate ${extIdx + 1} — ${volume.title}`,
          diagramKind: tpl.diagram,
          caption: tpl.leftParas[0]
        },
        right: {
          kind: "chapter",
          pageNumber: pR,
          runningHead: partLabel,
          heading,
          subheading: tpl.rightSub,
          paragraphs: tpl.rightParas,
          sectionHeading: tpl.secTitle
        }
      });
    } else {
      interiorPool.push({
        index: 0,
        label: `${pL} — ${pR}`,
        left: {
          kind: "chapter",
          pageNumber: pL,
          runningHead: titleUpper,
          paragraphs: tpl.leftParas,
          bullets: tpl.bullets,
          callout: tpl.callout,
          sectionHeading: tpl.secTitle
        },
        right: {
          kind: "chapter",
          pageNumber: pR,
          runningHead: partLabel,
          heading,
          subheading: tpl.rightSub,
          paragraphs: tpl.rightParas
        }
      });
    }
    pageNum += 2;
    extIdx += 1;
  }

  for (const s of interiorPool) {
    sequence.push(s);
  }

  if (colophonSpread) {
    sequence.push(colophonSpread);
  }

  // Closing archival endpaper spread (mirrors Spread 0 cleanly!)
  sequence.push({
    index: sequence.length,
    label: "50",
    left: { kind: "endpaper" },
    right: { kind: "endpaper" }
  });

  // Assign strictly sequential, monotonic spread labels & page numbers across all 26 spreads
  // so turning forward ALWAYS advances cleanly (1, 2, 3, 4—5, 6—7, ..., 48—49, 50)!
  return sequence.map((spread, idx) => {
    if (idx <= 2) {
      return { ...spread, index: idx, label: String(idx + 1) };
    }
    if (idx === sequence.length - 1) {
      const endNum = String((idx - 1) * 2);
      return { ...spread, index: idx, label: endNum };
    }
    const leftNum = String((idx - 2) * 2 + 2);
    const rightNum = String((idx - 2) * 2 + 3);
    const nextLeft: VolumeSpreadPage =
      spread.left.kind === "blank" || spread.left.kind === "endpaper"
        ? spread.left
        : { ...spread.left, pageNumber: leftNum };
    const nextRight: VolumeSpreadPage =
      spread.right.kind === "blank" || spread.right.kind === "endpaper"
        ? spread.right
        : { ...spread.right, pageNumber: rightNum };
    return {
      ...spread,
      index: idx,
      label: `${leftNum} — ${rightNum}`,
      left: nextLeft,
      right: nextRight
    };
  });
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

interface CollectorVolumeSeed {
  readonly slug: string;
  readonly serial: string;
  readonly eyebrow: string;
  readonly title: string;
  readonly subtitle: string;
  readonly author: string;
  readonly editionYear: string;
  readonly pages: number;
  readonly description: string;
  readonly longDescription: readonly string[];
  readonly aboutAuthor: string;
  readonly praiseQuote: string;
  readonly praiseAuthor: string;
  readonly praiseRole: string;
  readonly chapterOneTitle: string;
  readonly chapterOneSub: string;
  readonly chapterOneBody: readonly string[];
  readonly chapterTwoTitle: string;
  readonly chapterTwoSub: string;
  readonly chapterTwoBody: readonly string[];
  readonly diagramKind: "surfaces" | "geometry" | "interaction" | "routing" | "integration";
  readonly diagramTitle: string;
  readonly diagramCaption: string;
  readonly colophonSummary: string;
  readonly theme: VolumeVisualTheme;
}

const buildCollectorVolume = (seed: CollectorVolumeSeed): VolumeDefinition => ({
  routeUrl: `/press/${seed.slug}/`,
  slug: seed.slug,
  title: seed.title,
  format: "Hardcover",
  author: seed.author,
  byline: `${seed.author} · ${seed.editionYear}`,
  editionYear: seed.editionYear,
  description: seed.description,
  longDescription: seed.longDescription,
  aboutAuthor: seed.aboutAuthor,
  praise: [
    {
      quote: seed.praiseQuote,
      author: seed.praiseAuthor,
      role: seed.praiseRole
    },
    {
      quote:
        "Every chapter balances historical craft with exact physical measurements you can immediately test in the studio.",
      author: "Editorial Board",
      role: "ZI3T Press Monograph Series"
    }
  ],
  colophon: {
    details: [
      `Trim: 15.88cm × 23.50cm / 6.25in × 9.25in`,
      `Binding: Smyth-sewn hardcover over 3mm greyboard`,
      `Edition: First ZI3T Press Monograph (${seed.editionYear})`,
      `Extent: ${seed.pages} pages · archival uncoated stock`
    ],
    typefaces: [
      "Display & Text: Ivar Text / Newsreader",
      "Technical Marginalia: Departure Mono",
      "UI Chrome: SF Pro / Helvetica Neue"
    ],
    materials: [
      `Casewrap: Starch-filled woven ${seed.theme.baseTexture}`,
      "Endpapers: Engraved geometric rag stock",
      "Text Stock: 90gsm acid-free warm cotton ivory"
    ],
    techniques: [
      "Blind debossing & two-tone metallic foil stamping",
      "Continuous rolled-edge case wrapping over French joints",
      "Braided silk-thread headband & tailband"
    ]
  },
  theme: seed.theme,
  spreads: [
    {
      index: 0,
      label: "3",
      left: { kind: "blank" },
      right: {
        kind: "halftitle",
        heading: seed.title,
        subheading: seed.subtitle,
        caption: seed.author
      }
    },
    {
      index: 1,
      label: "8 — 9",
      left: {
        kind: "copyright",
        heading: seed.title,
        paragraphs: [
          `Copyright © ${seed.editionYear} ${seed.author}. Published by ZI3T Press.`,
          "Set in archival serif and monospace specimen faces. Printed and bound for durable study."
        ]
      },
      right: {
        kind: "contents",
        runningHead: "CONTENTS",
        pageNumber: "9",
        heading: "Contents",
        entries: [
          { group: "PART I · FOUNDATIONS", label: `1. ${seed.chapterOneTitle}`, page: "14" },
          { label: `2. ${seed.chapterTwoTitle}`, page: "62" },
          { group: "PART II · FIELD PLATES", label: "3. Instruments & Calibration", page: "118" },
          { label: "4. Workshop Notes & Plates", page: "184" },
          { label: "Colophon & Index", page: String(seed.pages - 12) }
        ]
      }
    },
    {
      index: 2,
      label: "16 — 17",
      left: {
        kind: "chapter",
        runningHead: seed.title.toUpperCase(),
        pageNumber: "16",
        heading: seed.chapterOneTitle,
        subheading: seed.chapterOneSub,
        paragraphs: seed.chapterOneBody
      },
      right: {
        kind: "chapter",
        runningHead: seed.chapterTwoTitle.toUpperCase(),
        pageNumber: "17",
        heading: seed.chapterTwoTitle,
        subheading: seed.chapterTwoSub,
        paragraphs: seed.chapterTwoBody
      }
    },
    {
      index: 3,
      label: "120 — 121",
      left: {
        kind: "diagram",
        runningHead: "PLATE SPECIMEN",
        pageNumber: "120",
        heading: seed.diagramTitle,
        diagramKind: seed.diagramKind,
        caption: seed.diagramCaption
      },
      right: {
        kind: "chapter",
        runningHead: "STUDIO NOTES",
        pageNumber: "121",
        paragraphs: [
          seed.longDescription[0] ?? seed.description,
          seed.longDescription[1] ?? seed.colophonSummary
        ]
      }
    },
    {
      index: 4,
      label: `${seed.pages - 12} — ${seed.pages - 11}`,
      left: {
        kind: "colophon",
        runningHead: "COLOPHON",
        pageNumber: String(seed.pages - 12),
        heading: "Production Notes",
        paragraphs: [seed.colophonSummary]
      },
      right: { kind: "endpaper" }
    }
  ],
  spine: {
    eyebrow: seed.eyebrow,
    serial: seed.serial,
    ariaLabel: `Open ${seed.title}`
  }
});

const extraCollectorVolumes: readonly VolumeDefinition[] = [
  buildCollectorVolume({
    slug: "typography",
    serial: "06",
    eyebrow: "Typesetting",
    title: "Field Typesetting",
    subtitle: "Dividers, Lead, and Proportion on the Page",
    author: "Soren Lindqvist",
    editionYear: "2026",
    pages: 336,
    description:
      "Measure optical margins, classical page canons, and lead-cast proportion systems across five centuries of bookmaking.",
    longDescription: [
      "A page succeeds before a single sentence is read. Proportion between inner gutter, outer thumb margin, and head-to-tail whitespace determines whether a reader relaxes into long-form prose or fights the frame.",
      "Field Typesetting pairs archival page canons with steel-divider constructions, showing how Renaissance workshops balanced text-block density, running heads, and folios across varied trim sizes."
    ],
    aboutAuthor:
      "Soren Lindqvist is a typographer and punchcutter based in Basel, consulting for independent presses and type foundries.",
    praiseQuote: "The clearest geometric treatise on book margins written in the last thirty years.",
    praiseAuthor: "Maren Albers",
    praiseRole: "Director, Alpine Book Arts",
    chapterOneTitle: "The Canon of Margins",
    chapterOneSub: "Constructing harmonious gutters without arbitrary grids",
    chapterOneBody: [
      "Open a sewn hardcover and notice how the inner margins meet across the valley of the spine. Because curvature foreshortens the inner eighth of every leaf, a truly balanced spread gives the outer margin roughly twice the breathing room of the gutter.",
      "Using simple diagonal constructions from spine corner to fore-edge, early printers locked line measure directly to the paper's natural aspect ratio."
    ],
    chapterTwoTitle: "Optical Weight & Rhythm",
    chapterTwoSub: "Leading, ink spread, and rag-paper absorption",
    chapterTwoBody: [
      "Ink never lands cleanly on cotton rag the way pixels sit on glass. Micro-capillary spread softens crisp hairlines and thickens serifs by two to four percent, rewarding slightly tighter tracking and generous vertical leading."
    ],
    diagramKind: "geometry",
    diagramTitle: "Fig 2.1 — Classical Nine-Division Spread Canon",
    diagramCaption: "Diagonal proportion lines lock inner gutter, outer thumb margin, and baseline rhythm across opposing leaves.",
    colophonSummary:
      "Bound in raw sandstone linen with dark charcoal impression and hairline gold-leaf divider seams.",
    theme: {
      cloth: "#d9d0bd",
      ink: "#1c1a16",
      foil: ["#c8a653", "#ebd28a"],
      paper: "#f3eee2",
      headband: ["#c8a653", "#2b2822"],
      endpaper: ["#dfdacf", "#2c2a24"],
      coverMotif: "alpine",
      baseTexture: "linen",
      thickness: 3.18,
      backdropPalette: ["#ece4d4", "#ddd0b8", "#c2aa84", "#6e5c42", "#c8a653"],
      detailGradientMorning: ["#eae4d8", "#dfd6c4", "#d4c8b2"],
      accent: "#9e7c32"
    }
  }),
  buildCollectorVolume({
    slug: "acoustics",
    serial: "07",
    eyebrow: "Acoustics",
    title: "Room Acoustics",
    subtitle: "Standing Waves, Resonance, and Quiet Architecture",
    author: "Amara Osei",
    editionYear: "2026",
    pages: 312,
    description:
      "Trace harmonic nodal lines, wooden diffusion baffles, and reverberation decay inside concert halls and reading rooms.",
    longDescription: [
      "Every room is a resonant instrument whose geometry shapes silence as much as sound. From Chladni nodal plates to slatted cedar diffusers, Room Acoustics maps how physical surfaces scatter, trap, and warm human speech.",
      "Each chapter pairs architectural floorplans with standing-wave interference plates so architects and builders can tune stillness with timber, plaster, and proportion."
    ],
    aboutAuthor:
      "Amara Osei is an architectural acoustician and visiting lecturer in spatial sound design in London.",
    praiseQuote: "Turns invisible pressure waves into something as legible and tactile as timber joinery.",
    praiseAuthor: "Henrik Lind",
    praiseRole: "Principal, Nordic Hall Studio",
    chapterOneTitle: "Nodal Geometry",
    chapterOneSub: "Reading standing waves on vibrating plates",
    chapterOneBody: [
      "Sprinkle fine sand across a brass plate and draw a violin bow along its edge: chaos resolves instantaneously into crisp symmetrical curves where vertical velocity drops to zero.",
      "Rooms obey the same boundary conditions in three dimensions, concentrating low-frequency energy into corners while carving quiet valleys across the center."
    ],
    chapterTwoTitle: "Timber & Diffusion",
    chapterTwoSub: "Scattering reflections without deadening warmth",
    chapterTwoBody: [
      "Flat drywall creates harsh flutter echoes; deep acoustic foam kills liveliness altogether. Stepped quadratic wooden wells break specular reflections into an enveloping, natural decay tail."
    ],
    diagramKind: "interaction",
    diagramTitle: "Fig 3.1 — Harmonic Interference & Reverberation Decay",
    diagramCaption: "Standing-wave modal spacing plotted against RT60 decay across plaster, stone, and slatted timber.",
    colophonSummary:
      "Casebound in deep forest-emerald buckram stamped in luminous champagne gold leaf.",
    theme: {
      cloth: "#1c3f34",
      ink: "#f2ebd8",
      foil: ["#d6bf78", "#f3e2a8"],
      paper: "#f3eee2",
      headband: ["#d6bf78", "#17332a"],
      endpaper: ["#dfdacf", "#2c2a24"],
      coverMotif: "marbled",
      baseTexture: "buckram",
      thickness: 3.05,
      backdropPalette: ["#dce5df", "#c0d1c6", "#89a394", "#274036", "#d6bf78"],
      detailGradientMorning: ["#e3eae5", "#d3dfd7", "#c4d4ca"],
      accent: "#2e6b57"
    }
  }),
  buildCollectorVolume({
    slug: "materials",
    serial: "08",
    eyebrow: "Pigments",
    title: "Pigment & Binder",
    subtitle: "Earth Ochres, Lapis, and Mineral Fresco Chemistry",
    author: "Clara Morales",
    editionYear: "2025",
    pages: 368,
    description:
      "An archival studio manual on grinding raw earth ochres, ultramarine, lime plaster, and oil binders that endure centuries.",
    longDescription: [
      "Before synthetic tubes standardized every hue into uniform flatness, color was geology: crushed azurite, roasted sienna clay, chalk whiting, and linseed pressed cold from flax.",
      "Pigment & Binder documents particle size, refractive index, and drying chemistry so painters and conservators can understand why hand-mulled mineral layers glow from within."
    ],
    aboutAuthor:
      "Clara Morales leads paintings conservation research in Madrid and curates a historic dry-pigment archive.",
    praiseQuote: "Reads like a Renaissance workshop ledger updated with modern optical physics.",
    praiseAuthor: "Dario Bellini",
    praiseRole: "Chief Conservator, Florence",
    chapterOneTitle: "Particle & Refraction",
    chapterOneSub: "Why coarse mineral crystals scatter light differently",
    chapterOneBody: [
      "Grind natural lapis lazuli too fine and its deep cathedral blue collapses into dusty grey. Preserve angular crystal facets suspended in translucent walnut oil and incident light bounces internally before returning saturated to the eye."
    ],
    chapterTwoTitle: "Lime, Wax & Oil",
    chapterTwoSub: "Choosing binders for permanence and matte sheen",
    chapterTwoBody: [
      "True buon fresco locks pigment inside recrystallizing calcium carbonate as wet lime plaster cures—turning color and wall into a single stone surface."
    ],
    diagramKind: "surfaces",
    diagramTitle: "Fig 1.4 — Multi-Layer Glaze & Impasto Scattering",
    diagramCaption: "Refractive index contrast between mineral pigment grains, cold-pressed linseed oil, and chalk gesso.",
    colophonSummary:
      "Bound in deep Venetian oxblood cloth with gold-foil mineral strata impression.",
    theme: {
      cloth: "#5c2725",
      ink: "#f6ecd8",
      foil: ["#d9af52", "#f5da8c"],
      paper: "#f3eee2",
      headband: ["#d9af52", "#471c1b"],
      endpaper: ["#dfdacf", "#2c2a24"],
      coverMotif: "strata",
      baseTexture: "buckram",
      thickness: 3.48,
      backdropPalette: ["#ede4da", "#dfc9b7", "#b88a74", "#542a26", "#d9af52"],
      detailGradientMorning: ["#eee5dd", "#e2d3c6", "#d6c1b2"],
      accent: "#8c3b36"
    }
  }),
  buildCollectorVolume({
    slug: "optics",
    serial: "09",
    eyebrow: "Optics",
    title: "Grazing Light",
    subtitle: "Atmospheric Mist, Horizon Glare, and Ink Wash",
    author: "Kenji Takahashi",
    editionYear: "2026",
    pages: 296,
    description:
      "Examine Fresnel reflection, coastal haze, and how sumi-e ink washes encode atmospheric depth in three tonal steps.",
    longDescription: [
      "At dawn along a rocky coastline, direct sun vanishes behind salt mist and every wave surface turns into a glancing Fresnel mirror. Grazing Light connects classical atmospheric perspective with physically based scattering.",
      "Through comparative ink studies and optical diagrams, Kenji Takahashi demonstrates why silhouette contrast and horizon luminance carry more spatial truth than fine surface detail."
    ],
    aboutAuthor:
      "Kenji Takahashi teaches optical rendering and traditional sumi-e printmaking in Kanazawa.",
    praiseQuote: "A rare bridge between quiet ink aesthetics and rigorous atmospheric scattering equations.",
    praiseAuthor: "Naomi Kurosawa",
    praiseRole: "Visual Effects Supervisor",
    chapterOneTitle: "Glancing Mirrors",
    chapterOneSub: "Fresnel reflectance across water and matte paper",
    chapterOneBody: [
      "Look straight down into clear coastal water and you see the pebbles below; drop your gaze toward the distant horizon and the exact same water reflects nearly one hundred percent of the bright sky."
    ],
    chapterTwoTitle: "Three Tones of Mist",
    chapterTwoSub: "Separating foreground rock from receding headlands",
    chapterTwoBody: [
      "Traditional ink masters reserve pure black exclusively for the nearest wet stone, letting each receding headland step monotonically toward paper white—precisely mirroring exponential aerial extinction."
    ],
    diagramKind: "surfaces",
    diagramTitle: "Fig 2.3 — Grazing Fresnel Curve & Aerial Extinction",
    diagramCaption: "Reflectance steepens sharply beyond 70 degrees while distant cliff contrast converges toward sky radiance.",
    colophonSummary:
      "Wrapped in warm handmade ivory paper over board with indigo sumi-e cliffs and gold-leaf sea glints.",
    theme: {
      cloth: "#2c3844",
      ink: "#1a2028",
      foil: ["#c9ae66", "#ebda9e"],
      paper: "#f4f0e6",
      headband: ["#c9ae66", "#232e38"],
      endpaper: ["#dfdacf", "#2c2a24"],
      coverMotif: "alpine",
      baseTexture: "paper",
      thickness: 2.96,
      backdropPalette: ["#e9ecee", "#d4dce2", "#a8b8c4", "#374754", "#c9ae66"],
      detailGradientMorning: ["#eaece8", "#dce2e4", "#cfd8dc"],
      accent: "#3d5669"
    }
  }),
  buildCollectorVolume({
    slug: "cartography",
    serial: "10",
    eyebrow: "Cartography",
    title: "Sounding & Tide",
    subtitle: "Bathymetric Contours, Rhumb Lines, and Sea Charts",
    author: "Mateo Delgado",
    editionYear: "2025",
    pages: 384,
    description:
      "How copperplate hydrographers turned lead-line depth soundings and compass bearings into navigable maritime art.",
    longDescription: [
      "A great nautical chart leaves out everything decorative so a helmsman can read shoal depth, tidal drift, and safe channel bearings by lantern light.",
      "Sounding & Tide traces the evolution of bathymetric engraving—from 16th-century portolan rhumb webs to modern multi-beam sonar contours—revealing timeless principles of information hierarchy."
    ],
    aboutAuthor:
      "Mateo Delgado is a maritime historian and cartographic designer based in Lisbon.",
    praiseQuote: "Makes every modern data visualization designer want to pick up an engraving burin.",
    praiseAuthor: "Claire Beaumont",
    praiseRole: "Curator of Maps, Maritime Museum",
    chapterOneTitle: "Lead Line to Contour",
    chapterOneSub: "Interpolating hidden seabeds from sparse samples",
    chapterOneBody: [
      "Long before acoustic echo-sounders, surveyors dropped tallow-armed lead weights from rowboats, recording depth and bottom sediment every fifty yards and threading smooth isolines across invisible underwater canyons."
    ],
    chapterTwoTitle: "The Portolan Web",
    chapterTwoSub: "Constant-bearing rhumb lines radiating from wind roses",
    chapterTwoBody: [
      "Interlocking thirty-two-point compass roses allowed navigators to slide parallel rulers straight from a desired course to the nearest meridian without trigonometry."
    ],
    diagramKind: "routing",
    diagramTitle: "Fig 4.2 — Bathymetric Isoline Density & Rhumb Bearings",
    diagramCaption: "Contour line weight encodes seabed gradient while gilded rhumb rays establish constant-heading corridors.",
    colophonSummary:
      "Printed on antique cream vellum over board with deep navy linework and gilded compass rhumb rays.",
    theme: {
      cloth: "#273748",
      ink: "#172330",
      foil: ["#c4a04e", "#e8cd82"],
      paper: "#f3eee0",
      headband: ["#c4a04e", "#1e2c3b"],
      endpaper: ["#dfdacf", "#2c2a24"],
      coverMotif: "alpine",
      baseTexture: "paper",
      thickness: 3.55,
      backdropPalette: ["#edeae0", "#dce0d8", "#b4c2c4", "#2f4354", "#c4a04e"],
      detailGradientMorning: ["#ece9df", "#e0ded3", "#d3d2c6"],
      accent: "#324f6b"
    }
  }),
  buildCollectorVolume({
    slug: "ceramics",
    serial: "11",
    eyebrow: "Ceramics",
    title: "Kiln & Glaze",
    subtitle: "Wood-Ash Chemistry, Celadon, and Gold Joinery",
    author: "Yuna Cho",
    editionYear: "2026",
    pages: 304,
    description:
      "Follow raw stoneware clay through 1,300°C reduction firing, celadon crackle networks, and lacquer-and-gold kintsugi repair.",
    longDescription: [
      "Inside a wood-fired climbing kiln, flame path, pine ash, and oxygen starvation collaborate to transform humble iron-bearing clay into translucent jade celadon and deep cobalt pools.",
      "Kiln & Glaze documents glaze phase diagrams alongside quiet reflections on thermal shock, crazing patterns, and repairing fractured vessels with urushi lacquer dusted in 24-karat gold."
    ],
    aboutAuthor:
      "Yuna Cho is a ceramicist and materials researcher dividing her time between Seoul and Mashiko.",
    praiseQuote: "Deeply technical glaze chemistry delivered with extraordinary calm and grace.",
    praiseAuthor: "Taro Watanabe",
    praiseRole: "Master Potter, Kyoto",
    chapterOneTitle: "Reduction Atmospheres",
    chapterOneSub: "Drawing iron oxide from rust brown to pale jade",
    chapterOneBody: [
      "Starve a kiln of oxygen at 1,280°C and carbon monoxide pulls single oxygen atoms straight out of ferric iron molecules suspended in the melt, shifting dull ochre glass into luminous blue-green celadon."
    ],
    chapterTwoTitle: "Fracture as History",
    chapterTwoSub: "Honoring thermal tension and gold-dusted seams",
    chapterTwoBody: [
      "Differential shrinkage between stoneware body and glassy coat carves delicate crackle webs that catch tea stain over decades—turning age into part of the vessel's deliberate surface."
    ],
    diagramKind: "surfaces",
    diagramTitle: "Fig 3.2 — Kiln Firing Curve & Reduction Window",
    diagramCaption: "Temperature ramp, body reduction onset at 980°C, soak plateau, and controlled cooling for glaze clarity.",
    colophonSummary:
      "Bound in misty celadon handmade paper featuring cobalt stoneware brushwork and gold-leaf kintsugi lines.",
    theme: {
      cloth: "#39524c",
      ink: "#192629",
      foil: ["#cba64c", "#edd080"],
      paper: "#f2efe6",
      headband: ["#cba64c", "#2d423e"],
      endpaper: ["#dfdacf", "#2c2a24"],
      coverMotif: "alpine",
      baseTexture: "paper",
      thickness: 3.02,
      backdropPalette: ["#e3ece6", "#cdded4", "#9eb8ac", "#344e47", "#cba64c"],
      detailGradientMorning: ["#e6eee9", "#d8e4dd", "#c9d9d0"],
      accent: "#2f5766"
    }
  }),
  buildCollectorVolume({
    slug: "botany",
    serial: "12",
    eyebrow: "Botany",
    title: "Herbarium Plates",
    subtitle: "Pressed Flora, Stipple Engraving, and Alpine Seeds",
    author: "Eleanor Finch",
    editionYear: "2025",
    pages: 344,
    description:
      "Explore nineteenth-century botanical illustration, stipple copperplates, and the fractal branching geometry of woodland ferns.",
    longDescription: [
      "Long before macro photography, scientific botanists depended on copperplate illustrators to synthesize dozens of pressed specimens into a single ideal anatomical plate showing root, frond, seed pod, and cross-section simultaneously.",
      "Herbarium Plates studies the visual grammar of botanical clarity: fine stipple shading, restrained ochre-and-sage washes, and recursive venation patterns."
    ],
    aboutAuthor:
      "Eleanor Finch is a botanical archivist and scientific illustrator working with alpine herbaria in Edinburgh.",
    praiseQuote: "An exquisite celebration of patient observation and classical engraving craft.",
    praiseAuthor: "Dr. Alistair Reid",
    praiseRole: "Keeper of Botany, Royal Gardens",
    chapterOneTitle: "The Ideal Specimen",
    chapterOneSub: "Synthesizing field sketches into enduring plates",
    chapterOneBody: [
      "A single photograph records one bruised leaf in passing afternoon light; an engraved herbarium plate distills the invariant morphology of a species across an entire growing season."
    ],
    chapterTwoTitle: "Frond & Venation",
    chapterTwoSub: "Self-similar branching under wind and shade",
    chapterTwoBody: [
      "Woodland ferns maximize light capture beneath dense canopy cover by tiling pinnae at golden-angle offsets that minimize self-shading while shedding rainwater cleanly."
    ],
    diagramKind: "geometry",
    diagramTitle: "Fig 2.2 — Recursive Fern Pinna & Vascular Branching",
    diagramCaption: "Angle and length decay ratios measured across twelve temperate fern genera.",
    colophonSummary:
      "Cased in hunter-pine buckram stamped with antique gold-leaf botanical stipple engravings.",
    theme: {
      cloth: "#244034",
      ink: "#f2ebd8",
      foil: ["#cfb775", "#efe0a8"],
      paper: "#f3eee2",
      headband: ["#cfb775", "#1c3329"],
      endpaper: ["#dfdacf", "#2c2a24"],
      coverMotif: "marbled",
      baseTexture: "buckram",
      thickness: 3.34,
      backdropPalette: ["#e0e7df", "#c5d3c4", "#91aa92", "#263d30", "#cfb775"],
      detailGradientMorning: ["#e5eae3", "#d6e0d4", "#c7d4c5"],
      accent: "#35614d"
    }
  }),
  buildCollectorVolume({
    slug: "archives",
    serial: "13",
    eyebrow: "Archives",
    title: "Paper Permanence",
    subtitle: "Cotton Rag, Combed Marbling, and Century-Scale Binding",
    author: "Miriam Haddad",
    editionYear: "2026",
    pages: 328,
    description:
      "Why fifteenth-century rag books survive crisp and bright while wood-pulp paper crumbles—and how to build lasting editions.",
    longDescription: [
      "Walk into a rare-book vault and touch a 1490 Venetian folio: its unbleached linen-rag leaves flex supple and bright, whereas a paperback from 1975 has already yellowed brittle at the edges.",
      "Paper Permanence demystifies cellulose chain length, alkaline sizing, combed marbled endpapers, and Smyth-sewn signatures engineered to open flat thousands of times without cracking."
    ],
    aboutAuthor:
      "Miriam Haddad is chief bookbinder and paper conservator at a private preservation workshop in Venice.",
    praiseQuote: "Required reading for anyone designing physical books—or digital archives meant to outlive a decade.",
    praiseAuthor: "Paolo Conti",
    praiseRole: "Archivist, Marciana Library",
    chapterOneTitle: "Long-Fiber Cellulose",
    chapterOneSub: "Linen rag versus acidic wood lignin",
    chapterOneBody: [
      "Pure cotton and linen fibers consist of long, flexible cellulose chains free of the photosensitive lignin that breaks down into sulfuric acid inside cheap newsprint."
    ],
    chapterTwoTitle: "The Combed Vat",
    chapterTwoSub: "Floating ox-gall pigments over carrageenan size",
    chapterTwoBody: [
      "Droplets of mineral pigment spread cleanly atop a viscous seaweed bath; drawing brass combs in measured passes creates non-repeating marbled endpapers that bind board and textblock together."
    ],
    diagramKind: "integration",
    diagramTitle: "Fig 5.1 — Smyth-Sewn Signature & Hollow-Back Spine Mechanics",
    diagramCaption: "How kettle stitches, linen tapes, and a floating spine tube let heavy volumes open flat without strain.",
    colophonSummary:
      "Bound in deep plum-aubergine cloth with combed Venetian rose-copper and champagne-gold marbled wrap.",
    theme: {
      cloth: "#46233a",
      ink: "#f7ecde",
      foil: ["#ddb67c", "#f7deb0"],
      paper: "#f3eee2",
      headband: ["#ddb67c", "#35192c"],
      endpaper: ["#dfdacf", "#2c2a24"],
      coverMotif: "marbled",
      baseTexture: "buckram",
      thickness: 3.24,
      backdropPalette: ["#ebe2e6", "#d8c6d0", "#ad8fa2", "#422236", "#ddb67c"],
      detailGradientMorning: ["#ece5e8", "#dfd4da", "#d3c4cc"],
      accent: "#7a3b64"
    }
  }),
  buildCollectorVolume({
    slug: "mechanics",
    serial: "14",
    eyebrow: "Horology",
    title: "Clockwork & Escapement",
    subtitle: "Isochronism, Balance Springs, and Precision Gear Trains",
    author: "Henrietta Novak",
    editionYear: "2026",
    pages: 356,
    description:
      "Dissect Swiss lever escapements, Breguet overcoils, and low-friction jewel bearings that divide time into exact impulses.",
    longDescription: [
      "A mechanical watch solves an extraordinary control-systems puzzle inside thirty millimeters of brass and steel: metering a decaying mainspring into 28,800 identical beats per hour despite temperature swings and gravity.",
      "Clockwork & Escapement pairs clean technical geometry with historical chronometer trials, illuminating how tolerance, lubrication, and harmonic resonance produce effortless accuracy."
    ],
    aboutAuthor:
      "Henrietta Novak is a master horologist and mechanical engineer trained in Glashütte and Geneva.",
    praiseQuote: "Precision engineering rendered with the clarity and beauty of an exhibition plate.",
    praiseAuthor: "Martin Keller",
    praiseRole: "Curator of Horology, Zurich",
    chapterOneTitle: "The Impulse Cycle",
    chapterOneSub: "Locking, lift, and drop across pallet jewels",
    chapterOneBody: [
      "Every half-swing of the balance wheel unlocks the escape wheel for a few thousandths of a second, receiving a brief metered impulse before swinging completely free of gear-train friction."
    ],
    chapterTwoTitle: "Thermal Compensation",
    chapterTwoSub: "Bimetallic rims and concentric hairspring breathing",
    chapterTwoBody: [
      "As ambient temperature rises, steel loses elasticity and expands; classic marine chronometers countered both effects simultaneously with split brass-and-steel balance rims that curled inward as they warmed."
    ],
    diagramKind: "interaction",
    diagramTitle: "Fig 3.4 — Escapement Wheel Torque & Balance Phase Portrait",
    diagramCaption: "Impulse angle, safety clearance, and isochronous amplitude stability across mainspring wind states.",
    colophonSummary:
      "Collector cloth edition in obsidian-slate buckram with precision brass-gold metallic foil escapement stamping.",
    theme: {
      cloth: "#252930",
      ink: "#f2ece0",
      foil: ["#d4b362", "#f4dc96"],
      paper: "#f3eee2",
      headband: ["#d4b362", "#1b1e24"],
      endpaper: ["#dfdacf", "#2c2a24"],
      coverMotif: "horology",
      baseTexture: "buckram",
      thickness: 3.42,
      backdropPalette: ["#e3e5e8", "#cad0d8", "#949eaa", "#282e38", "#d4b362"],
      detailGradientMorning: ["#e6e7ea", "#d8dbe0", "#cbd0d6"],
      accent: "#9c7e35"
    }
  }),
  buildCollectorVolume({
    slug: "structures",
    serial: "15",
    eyebrow: "Structures",
    title: "Vault & Truss",
    subtitle: "Catenary Curves, Tension Cables, and Honest Load Paths",
    author: "Lukas Weber",
    editionYear: "2026",
    pages: 372,
    description:
      "Discover how inverted hanging chains, pin-jointed steel trusses, and masonry vaults carry vast spans with minimal mass.",
    longDescription: [
      "Hang a flexible steel chain between two pins and gravity solves an exact differential equation in pure tension. Invert that catenary curve in stone and every block sits in pure compression with zero bending stress.",
      "Vault & Truss traces structural honesty from Gothic ribs to suspension footbridges, pairing minimal force polygons with clear structural intuition."
    ],
    aboutAuthor:
      "Lukas Weber is a structural engineer and professor of shell and bridge architecture in Zurich.",
    praiseQuote: "Makes statics and graphic force diagrams feel as exhilarating as music theory.",
    praiseAuthor: "Sofia Rossi",
    praiseRole: "Founding Partner, Rossi Structural",
    chapterOneTitle: "As Hangs the Chain",
    chapterOneSub: "Hooke's inversion principle in masonry arches",
    chapterOneBody: [
      "Robert Hooke hid the secret of the ideal arch inside a Latin anagram in 1675: 'As hangs the flexible chain, so but inverted will stand the rigid arch.' Every thin shell since has been a conversation with that sentence."
    ],
    chapterTwoTitle: "Graphic Statics",
    chapterTwoSub: "Reading tension and compression directly from geometry",
    chapterTwoBody: [
      "Before finite-element solvers, bridge designers drew reciprocal force polygons where every line's length directly gave the exact axial load in its matching truss bar."
    ],
    diagramKind: "geometry",
    diagramTitle: "Fig 4.1 — Catenary Thrust Line & Reciprocal Force Polygon",
    diagramCaption: "Graphic statics diagram proving every stone voussoir remains comfortably inside the middle-third compression kernel.",
    colophonSummary:
      "Collector cloth edition in moss-olive woven buckram with ultra-fine metallic gold-foil catenary and Brownian path engraving.",
    theme: {
      cloth: "#464c3b",
      ink: "#f2ece0",
      foil: ["#d6ba6e", "#f2dfa0"],
      paper: "#f3eee2",
      headband: ["#d6ba6e", "#34392c"],
      endpaper: ["#dfdacf", "#2c2a24"],
      coverMotif: "catenary",
      baseTexture: "buckram",
      thickness: 3.46,
      backdropPalette: ["#e7e6dc", "#d5d3c2", "#aba990", "#424838", "#d6ba6e"],
      detailGradientMorning: ["#eae9e1", "#dedcd0", "#d1cfc0"],
      accent: "#6b7355"
    }
  })
];

export const demoVolumes: readonly VolumeDefinition[] = [
  ...rawDemoVolumes,
  ...extraCollectorVolumes
].map((volume) => ({
  ...volume,
  spreads: withArchivalOpening(volume)
}));

export const demoProducts = demoVolumes.map((volume) => ({
  ...volume,
  kind: "book" as const
}));

export const withTrailingSlash = (pathname: string): string => (
  pathname.endsWith("/") ? pathname : `${pathname}/`
);
