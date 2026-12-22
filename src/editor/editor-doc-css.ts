import type { ThemeName } from "../styles/themes";

// The document rendering CSS shared by the web editor (injected into <head>)
// and the native editor (embedded inside the WebView document). Keeping a
// single source means a highlighted passage looks identical on both platforms.
export const EDITOR_DOC_CSS = `
  .annotation-highlight {
    background-color: var(--clacko-highlight, #fef08a);
    border-bottom: 2px solid var(--clacko-highlight-border, #eab308);
    border-radius: 2px;
    padding: 1px 0;
    cursor: pointer;
  }
  .annotation-highlight:hover {
    background-color: var(--clacko-highlight-hover, #fde047);
  }
  /* Text selected for a comment follows the same signature yellow instead of
     the platform's default grey. */
  /* Hide the platform selection tint. The document shell draws its own yellow
     selection rectangles, so the two never stack. */
  .tiptap ::selection,
  .tiptap::selection {
    background-color: transparent;
    color: inherit;
  }
  .tiptap {
    outline: none;
    box-sizing: border-box;
    width: 100%;
    max-width: 820px;
    margin: 0 auto;
    color: #18181b;
    /* Inline image captions reference this so they can follow the theme. */
    --clacko-caption: #64748b;
    /* One highlight colour for annotations, marks and selections. */
    --clacko-highlight: #fef08a;
    --clacko-highlight-hover: #fde047;
    --clacko-highlight-border: #eab308;
    --clacko-highlight-selection: #fde047;
  }
  .tiptap[contenteditable="false"] { cursor: default; }
  .tiptap p,
  .tiptap li,
  .tiptap blockquote,
  .tiptap h1,
  .tiptap h2,
  .tiptap h3,
  .tiptap h4,
  .tiptap h5,
  .tiptap h6,
  .tiptap .clacko-callout,
  .tiptap .clacko-embed-card,
  .tiptap .clacko-figure-caption {
    overflow-wrap: anywhere;
    word-break: break-word;
  }
  .tiptap p { margin: 0.7em 0; line-height: 1.65; }
  .tiptap h1 { font-size: 1.85em; font-weight: 720; letter-spacing: -0.022em; line-height: 1.3; margin-top: 1.1em; margin-bottom: 0.6em; }
  .tiptap h1.clacko-document-title { font-size: 2.1em; margin-top: 0; margin-bottom: 0.9em; }
  .tiptap h2 { font-size: 1.4em; font-weight: 660; letter-spacing: -0.018em; line-height: 1.35; margin-top: 1.6em; margin-bottom: 0.5em; }
  .tiptap h3 { font-size: 1.18em; font-weight: 640; letter-spacing: -0.012em; margin-top: 1.3em; margin-bottom: 0.4em; }
  .tiptap h4, .tiptap h5, .tiptap h6 { font-size: 1.04em; font-weight: 640; margin-top: 1.1em; margin-bottom: 0.3em; }
  .tiptap ul, .tiptap ol { padding-left: 1.4em; margin-bottom: 0.6em; }
  .tiptap li { margin: 0.25em 0; }
  .tiptap blockquote { border-left: 2px solid #e9e9ec; padding-left: 1.1em; color: #52525b; margin: 1em 0; }
  /* Lark callout → highlight block. Tint + accent come from the document's own
     background-color / border-color (exposed as CSS variables in
     file-content.ts), falling back to a neutral grey. The emoji is drawn as a
     leading marker via data-emoji so the body text stays clean. */
  .tiptap .clacko-callout {
    position: relative;
    background-color: var(--clacko-callout-bg, #f8fafc);
    border: 1px solid var(--clacko-callout-border, #e2e8f0);
    border-left-width: 4px;
    border-radius: 8px;
    padding: 12px 14px 12px 16px;
    margin: 0.75em 0;
  }
  .tiptap .clacko-callout[data-emoji] { padding-left: 44px; }
  .tiptap .clacko-callout[data-emoji]::before {
    content: attr(data-emoji);
    position: absolute;
    left: 14px;
    top: 12px;
    font-size: 18px;
    line-height: 1.4;
  }
  .tiptap .clacko-callout > :first-child { margin-top: 0; }
  .tiptap .clacko-callout > :last-child { margin-bottom: 0; }
  .tiptap .clacko-grid {
    display: flex;
    align-items: flex-start;
    gap: 12px;
    margin: 0.9em 0;
    min-width: 0;
  }
  .tiptap .clacko-column { flex: var(--clacko-column-ratio, 1) 1 0; min-width: 0; }
  .tiptap .clacko-figure { margin: 1em 0; text-align: center; }
  .tiptap .clacko-figure > .clacko-media, .tiptap .clacko-figure > img { max-width: 100%; }
  .tiptap .clacko-figure .clacko-figure-caption { margin-top: 7px; color: #8f959e; font-size: 12px; line-height: 1.45; }
  .tiptap .clacko-embed-card {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 12px 14px;
    margin: 0.75em 0;
    border: 1px solid #dee0e3;
    border-radius: 8px;
    background: #fafbfc;
    color: #4e5969;
  }
  .tiptap .clacko-embed-card .clacko-embed-icon { font-size: 22px; color: #00a870; }
  .tiptap .clacko-reference .clacko-embed-icon { color: #3370ff; }
  .tiptap .clacko-embed-card strong, .tiptap .clacko-embed-card small { display: block; }
  .tiptap .clacko-embed-card small { margin-top: 2px; color: #8f959e; font-size: 12px; }
  .tiptap code {
    background-color: #ededf0;
    border-radius: 6px;
    padding: 2px 6px;
    font-family: ui-monospace, SFMono-Regular, "SF Mono", Menlo, monospace;
    font-size: 0.88em;
    white-space: break-spaces;
    overflow-wrap: anywhere;
    word-break: break-word;
  }
  .tiptap mark { background-color: var(--clacko-highlight, #fef08a); border-radius: 2px; padding: 1px 0; }
  .tiptap a {
    color: #5b5bd6;
    text-decoration: underline;
    text-decoration-color: rgba(91, 91, 214, 0.35);
    text-underline-offset: 2px;
    overflow-wrap: anywhere;
    word-break: break-word;
  }
  .tiptap hr {
    border: none;
    height: 1px;
    background: #efeff1;
    margin: 2em 0;
  }
  .tiptap img { max-width: 100%; height: auto; }
  /* A resolved Lark image / whiteboard, wrapped so a corner badge can label
     the format (png/jpg/svg) and distinguish a real picture from an exported
     whiteboard. The badge text comes from data-format; whiteboards also get a
     distinct tint via data-kind. */
  .tiptap .clacko-media {
    position: relative;
    display: inline-block;
    max-width: 100%;
    line-height: 0;
  }
  .tiptap .clacko-media img { display: block; }
  /* Lightweight placeholder shown while a real asset is still being read +
     inlined (see resolve-doc-images.ts). Reserves visible space and names the
     kind so a long document renders its text instantly and stays responsive
     instead of blocking on 14MB of base64; the real image replaces it on the
     next content reload. */
  .tiptap .clacko-media-loading {
    display: flex;
    align-items: center;
    justify-content: center;
    min-width: 120px;
    min-height: 88px;
    padding: 12px 16px;
    line-height: 1.4;
    color: #94a3b8;
    font-size: 12px;
    font-weight: 600;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    background: #f1f5f9;
    border: 1px dashed #cbd5e1;
    border-radius: 8px;
  }
  .tiptap .clacko-media-loading::after { content: none; }
  .tiptap .clacko-plantuml {
    display: block;
    margin: 1em 0;
    overflow: auto hidden;
  }
  .tiptap .clacko-plantuml.clacko-media-loading {
    min-width: 0;
    min-height: 120px;
    text-transform: none;
    letter-spacing: 0;
  }
  .tiptap .clacko-plantuml svg {
    display: block;
    max-width: 100%;
    height: auto;
    margin: 0 auto;
  }
  .tiptap .clacko-plantuml-error {
    padding: 14px 16px;
    color: #991b1b;
    background: #fef2f2;
    border: 1px solid #fecaca;
    border-radius: 8px;
    font-size: 13px;
    line-height: 1.5;
    white-space: pre-wrap;
  }
  /* In preview (read-only) mode an embedded asset can be tapped to become the
     AI-comment reference, so hint that it's interactive. */
  .tiptap[contenteditable="false"] .clacko-media { cursor: pointer; }
  /* The currently-referenced asset gets a slate ring so the user sees what the
     comment bar is pointing at. */
  .tiptap .clacko-media.clacko-ref-selected {
    outline: 3px solid #64748b;
    outline-offset: 2px;
    border-radius: 4px;
  }
  .tiptap .clacko-media::after {
    content: attr(data-format);
    position: absolute;
    top: 6px;
    right: 6px;
    font-size: 10px;
    line-height: 1;
    font-weight: 600;
    letter-spacing: 0.03em;
    text-transform: uppercase;
    color: #fff;
    background: rgba(15, 23, 42, 0.72);
    padding: 3px 6px;
    border-radius: 4px;
    pointer-events: none;
  }
  .tiptap .clacko-media[data-kind="whiteboard"]::after {
    background: rgba(37, 99, 235, 0.82);
  }
  /* Tables may be wider than the prose column, but they must scroll inside
     their own wrapper rather than widening the whole page. This keeps wide
     markdown tables readable without crushing every column to fit. On web
     TipTap wraps tables in div.tableWrapper via its node view; on native
     file-content.ts adds the same wrapper. */
  .tiptap .clacko-table-clip {
    display: block;
    box-sizing: border-box;
    width: 100%;
    min-width: 0;
    max-width: 100%;
    overflow-x: hidden;
  }
  .tiptap .tableWrapper {
    display: block;
    box-sizing: border-box;
    width: 100%;
    min-width: 0;
    overflow-x: auto;
    overflow-y: hidden;
    max-width: 100%;
    margin: 0.75em 0;
    -webkit-overflow-scrolling: touch;
    overscroll-behavior-x: contain;
  }
  .tiptap table {
    border-collapse: collapse;
    /* Fit the prose column. If column count makes auto layout impossible to
       fit, the wrapper's overflow-x kicks in. We no longer use max-content
       because it forces single-line cells and bypasses cell max-width. */
    width: 100%;
    max-width: 100%;
    table-layout: auto;
    margin: 0;
  }
  .tiptap th, .tiptap td {
    border: none;
    border-bottom: 1px solid #efeff1;
    padding: 10px 12px;
    vertical-align: top;
    text-align: left;
    overflow-wrap: anywhere;
    word-break: normal;
    white-space: normal;
    /* Lower the min so narrow screens don't force each column to 6em. */
    min-width: 3em;
    /* Hard cap per cell so a long paragraph can't inflate its column. */
    max-width: 28em;
  }
  .tiptap th {
    background-color: transparent;
    font-size: 0.78em;
    font-weight: 600;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: #71717a;
    border-bottom-color: #e4e4e7;
  }
  .tiptap tr:last-child td { border-bottom: none; }
  @media (max-width: 680px) {
    .tiptap .clacko-grid { gap: 8px; }
    .tiptap h1.clacko-document-title { font-size: 1.65em; }
  }
  .tiptap pre {
    background-color: #f1f1f3;
    color: #18181b;
    border: 1px solid #e6e6e9;
    border-radius: 12px;
    padding: 22px 16px;
    font-family: ui-monospace, SFMono-Regular, "SF Mono", Menlo, monospace;
    font-size: 0.88em;
    line-height: 1.55;
    overflow-x: hidden;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    word-break: break-word;
    margin-bottom: 0.5em;
  }
  .tiptap pre code {
    background: transparent;
    color: inherit;
    padding: 0;
    white-space: inherit;
  }
  .tiptap pre code .tok-comment { color: #6b7280; font-style: italic; }
  .tiptap pre code .tok-string { color: #047857; }
  .tiptap pre code .tok-number { color: #b45309; }
  .tiptap pre code .tok-keyword { color: #7c3aed; font-weight: 600; }
  .tiptap pre code .tok-literal { color: #1d4ed8; }
  .tiptap pre { padding-right: 40px; }
  .clacko-copy-button {
    position: absolute;
    top: 5px;
    right: 5px;
    width: 28px;
    height: 28px;
    padding: 0;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: #a1a1aa;
    opacity: .5;
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    z-index: 3;
    pointer-events: auto;
    -webkit-appearance: none;
    -webkit-tap-highlight-color: transparent;
  }
  .clacko-copy-button svg { width: 14px; height: 14px; }
  .clacko-copy-button:active,
  .clacko-copy-button:hover {
    opacity: .95;
  }
  .clacko-copy-button.is-copied {
    opacity: 1;
    color: #22c55e;
  }
  .clacko-ai-pending { background-color: #e2e8f0; border-bottom: 2px dashed #94a3b8; }
  @keyframes clacko-ai-pulse {
    0%   { box-shadow: 0 0 0 0 rgba(234,179,8,0.45); }
    50%  { box-shadow: 0 0 7px 2px rgba(234,179,8,0.4); }
    100% { box-shadow: 0 0 0 0 rgba(234,179,8,0.45); }
  }
  /* A commented span the AI is actively revising: gentle pulse + a small
     "revising" chip, so the user sees exactly where work is happening while
     the turn runs, instead of staring at a static document. */
  .tiptap mark.clacko-ai-working {
    background-color: var(--clacko-highlight);
    border-bottom: 2px dashed var(--clacko-highlight-border);
    border-radius: 3px;
    animation: clacko-ai-pulse 1.4s ease-in-out infinite;
    position: relative;
  }
  .tiptap mark.clacko-ai-working::after {
    content: none;
  }
  /* Only the first fragment of a multi-block highlight carries the chip, so a
     single highlight shows one "revising…" banner instead of one per line. */
  .tiptap mark.clacko-ai-working-lead::after {
    content: "✦ revising…";
    position: absolute;
    top: -1.35em;
    left: 0;
    font-size: 10px;
    line-height: 1;
    white-space: nowrap;
    background: #1f2937;
    color: #fff;
    padding: 3px 6px;
    border-radius: 4px;
    font-weight: 600;
    pointer-events: none;
  }
  @keyframes clacko-doc-flash {
    0% { background-color: rgba(100,116,139,0.16); }
    100% { background-color: transparent; }
  }
  .clacko-doc-flash .tiptap {
    animation: clacko-doc-flash 1.2s ease-out;
  }
  /* EXPERIMENTAL — paragraph-level "the AI changed this" tint. After the agent
     revises the open file, the blocks that are new-or-modified relative to the
     pre-revise document get this class so the user can see, at a glance, where
     the revision landed. A soft green resting tint with a left accent (drawn as
     an inset box-shadow so it never shifts the text) reads as "updated" without
     the loud yellow of a user highlight; a brief fade-in draws the eye when it
     first appears. Display-only: it just stays until the next revision. */
  .tiptap .clacko-changed {
    background-color: #ecfdf5;
    box-shadow: inset 3px 0 0 0 #34d399;
    border-radius: 3px;
    animation: clacko-changed-in 0.6s ease-out;
  }
  @keyframes clacko-changed-in {
    0% { background-color: #bbf7d0; }
    100% { background-color: #ecfdf5; }
  }
  /* Pulse applied by the "jump to next diff" cursor so the landed-on block
     flashes briefly on scroll-in. */
  .tiptap .clacko-changed-pulse,
  .clacko-changed-pulse {
    animation: clacko-changed-pulse 1.2s ease-out;
  }
  @keyframes clacko-changed-pulse {
    0% { background-color: #86efac; }
    60% { background-color: #bbf7d0; }
    100% { background-color: #ecfdf5; }
  }
`;

/** Dark overrides for the document shell and the TipTap editor. */
export const EDITOR_DOC_DARK_CSS = `
  html, body { background: #17171a; color: #e4e4e7; color-scheme: dark; }
  .tiptap {
    color: #e4e4e7;
    --clacko-caption: #85858e;
    --clacko-highlight: rgba(250,204,21,0.48);
    --clacko-highlight-hover: rgba(250,204,21,0.62);
    --clacko-highlight-border: #facc15;
    --clacko-highlight-selection: #facc15;
  }
  .tiptap h1, .tiptap h2, .tiptap h3,
  .tiptap h4, .tiptap h5, .tiptap h6 { color: #ececef; }
  .tiptap blockquote { border-left-color: #3a3a40; color: #b0b0b8; }
  /* Lark callouts carry their pastel tint as an inline CSS variable. In dark
     mode keep the accent on the left edge but replace the pale fill with a
     neutral panel so the block doesn't glow white. */
  .tiptap .clacko-callout {
    background-color: #202024 !important;
    border-color: #35353b;
    border-left-color: var(--clacko-callout-border, #414147);
  }
  .tiptap .clacko-embed-card { background: #1c1c20; color: #d4d4d8; }
  .tiptap .clacko-embed-card small,
  .tiptap .clacko-figure .clacko-figure-caption { color: #85858e; }
  .tiptap code { background-color: #29292e; color: #e4e4e7; }
  .tiptap mark { background-color: var(--clacko-highlight); color: inherit; }
  /* Lark blocks carry their tint as an inline background. Map those to the
     signature highlight in dark mode instead of leaving a pale grey block. */
  .tiptap p[style*="background-color" i],
  .tiptap li[style*="background-color" i],
  .tiptap blockquote[style*="background-color" i] {
    background-color: var(--clacko-highlight) !important;
  }
  .tiptap a { color: #a5b4fc; text-decoration-color: rgba(165,180,252,0.4); }
  .tiptap hr { background: #303036; }
  .tiptap .clacko-media-loading { color: #85858e; background: #29292e; border-color: #414147; }
  .tiptap .clacko-plantuml-error { color: #fca5a5; background: #2a1414; border-color: #7f1d1d; }
  .tiptap th, .tiptap td { border-bottom-color: #35353b; }
  .tiptap th { color: #a1a1aa; border-bottom-color: #414147; }
  .tiptap pre { background-color: #1c1c20; color: #e4e4e7; border-color: #35353b; }
  .tiptap pre code .tok-comment { color: #9ca3af; }
  .tiptap pre code .tok-string { color: #86efac; }
  .tiptap pre code .tok-number { color: #fbbf24; }
  .tiptap pre code .tok-keyword { color: #c4b5fd; }
  .tiptap pre code .tok-literal { color: #93c5fd; }
  .clacko-copy-button { color: #a1a1aa; }
  .clacko-ai-pending { background-color: #29292e; border-bottom-color: #52525b; }
  .tiptap mark.clacko-ai-working-lead::after { background: #e3e3e7; color: #17171a; }
  .clacko-doc-flash .tiptap { animation: clacko-doc-flash-dark 1.2s ease-out; }
  @keyframes clacko-doc-flash-dark {
    0% { background-color: rgba(148,163,184,0.16); }
    100% { background-color: transparent; }
  }
  .tiptap .clacko-changed { background-color: #123527; box-shadow: inset 3px 0 0 0 #34d399; }
  @keyframes clacko-changed-in {
    0% { background-color: #14532d; }
    100% { background-color: #123527; }
  }
  @keyframes clacko-changed-pulse {
    0% { background-color: #166534; }
    60% { background-color: #14532d; }
    100% { background-color: #123527; }
  }
  .tiptap .clacko-empty-document { color: #85858e; }
  .tiptap .clacko-media::after { background: rgba(0,0,0,0.72); color: #fff; }
`;

/**
 * Extra document CSS per theme. A new theme must add an entry here; that is
 * what makes the document, table and callout rules follow it instead of the
 * system appearance.
 */
export const DOCUMENT_THEME_CSS: Record<ThemeName, string> = {
  light: "",
  dark: EDITOR_DOC_DARK_CSS,
};
