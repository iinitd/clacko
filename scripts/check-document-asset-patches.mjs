import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";

const sourcePath = new URL("../src/editor/resolve-doc-images.ts", import.meta.url);
const source = fs.readFileSync(sourcePath, "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

const connectionStoreStub = {
  useConnectionStore: {
    getState() {
      return { client: null };
    },
  },
};

const module = { exports: {} };
const sandbox = {
  module,
  exports: module.exports,
  require(specifier) {
    if (specifier === "../stores/connection-store") return connectionStoreStub;
    throw new Error(`Unexpected import: ${specifier}`);
  },
  setTimeout,
  clearTimeout,
  Promise,
  Uint8Array,
  Map,
  Set,
  Array,
  String,
  Number,
  JSON,
};
vm.runInNewContext(compiled, sandbox, { filename: String(sourcePath) });

const {
  placeholderDocumentImages,
  applyResolvedDocumentAssetPatch,
} = module.exports;

assert.equal(typeof applyResolvedDocumentAssetPatch, "function");

const base = `
  <div class="clacko-figure">
    <img src="clacko-file:assets/doc-media/foo.png" alt="figure" />
    <p class="clacko-figure-caption">Caption</p>
  </div>
  <div class="clacko-figure clacko-whiteboard">
    <img src="clacko-file:boards/board.jpg" alt="whiteboard" />
  </div>
`;

const placeholder = placeholderDocumentImages(base);
assert.match(placeholder, /clacko-media-loading/);

const patchedImage = applyResolvedDocumentAssetPatch(
  placeholder,
  "assets/doc-media/foo.png",
  `<span class="clacko-media" data-kind="image" data-format="image" data-clacko-src="assets/doc-media/foo.png"><img src="data:image/png;base64,abc" alt="figure" data-kind="image" data-format="image" data-clacko-src="assets/doc-media/foo.png" /></span>`,
);
assert.doesNotMatch(patchedImage, /clacko-media-loading[^>]+assets\/doc-media\/foo\.png/);
assert.match(patchedImage, /data:image\/png;base64,abc/);
assert.match(patchedImage, /Caption/);
assert.match(patchedImage, /clacko-media-loading[^>]+boards\/board\.jpg/);

const patchedBoard = applyResolvedDocumentAssetPatch(
  patchedImage,
  "boards/board.jpg",
  `<span class="clacko-media" data-kind="whiteboard" data-format="board" data-clacko-src="boards/board.jpg"><img src="data:image/jpeg;base64,xyz" alt="whiteboard" data-kind="whiteboard" data-format="board" data-clacko-src="boards/board.jpg" /></span>`,
);
assert.doesNotMatch(patchedBoard, /clacko-media-loading/);
assert.match(patchedBoard, /data:image\/jpeg;base64,xyz/);

const untouched = applyResolvedDocumentAssetPatch(
  patchedBoard,
  "missing/path.png",
  `<span class="clacko-media" data-kind="image" data-format="image" data-clacko-src="missing/path.png"></span>`,
);
assert.equal(untouched, patchedBoard);

console.log("Document asset patch helpers passed.");
