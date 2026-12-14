export const SVG_NS = "http://www.w3.org/2000/svg";

export interface SvgBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface SvgViewBoxMetrics {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SvgCloneableNode<TNode = unknown> {
  cloneNode(deep?: boolean): TNode;
}

export interface SvgElementLike<TNode = unknown> extends SvgCloneableNode<TNode> {
  textContent: string | null;
  setAttribute(name: string, value: string): void;
  appendChild(child: TNode): unknown;
}

export interface SvgDocumentLike<
  TNode = unknown,
  TElement extends TNode & SvgElementLike<TNode> = TNode & SvgElementLike<TNode>,
> {
  createElementNS(namespaceURI: string, qualifiedName: string): TElement;
}

export interface SvgContainerNode<
  TNode = unknown,
  TElement extends TNode & SvgElementLike<TNode> = TNode & SvgElementLike<TNode>,
> {
  readonly childNodes: ArrayLike<SvgCloneableNode<TNode>>;
  readonly ownerDocument?: SvgDocumentLike<TNode, TElement> | null;
}

export interface SvgSerializerLike<TNode = unknown> {
  serializeToString(node: TNode): string;
}

export interface BuildStandaloneSvgOptions<
  TNode = unknown,
  TElement extends TNode & SvgElementLike<TNode> = TNode & SvgElementLike<TNode>,
> {
  fontFamily: string;
  backgroundColor?: string;
  padding?: number;
  doc?: SvgDocumentLike<TNode, TElement>;
  serializer?: SvgSerializerLike<TNode>;
}

const DEFAULT_SVG_FILENAME = "orchestrator-diagram";
const MAX_SVG_FILENAME_LENGTH = 60;

/**
 * Computes padded viewBox & intrinsic dimensions for an exported standalone SVG.
 * Guards against non-finite or inverted bounds.
 */
export function computeSvgExportViewBox(
  bounds: SvgBounds,
  padding = 40,
): SvgViewBoxMetrics {
  const pad = Number.isFinite(padding) && padding >= 0 ? padding : 40;
  const rawMinX = Number.isFinite(bounds.minX) ? bounds.minX : 0;
  const rawMinY = Number.isFinite(bounds.minY) ? bounds.minY : 0;
  const rawMaxX = Number.isFinite(bounds.maxX) ? bounds.maxX : rawMinX;
  const rawMaxY = Number.isFinite(bounds.maxY) ? bounds.maxY : rawMinY;

  const minX = Math.min(rawMinX, rawMaxX);
  const maxX = Math.max(rawMinX, rawMaxX);
  const minY = Math.min(rawMinY, rawMaxY);
  const maxY = Math.max(rawMinY, rawMaxY);

  return {
    x: Math.floor(minX - pad),
    y: Math.floor(minY - pad),
    width: Math.max(240, Math.ceil(maxX - minX + pad * 2)),
    height: Math.max(160, Math.ceil(maxY - minY + pad * 2)),
  };
}

/**
 * Sanitizes a user/diagram title into a safe cross-platform `.svg` filename base
 * (without extension): strips control chars, path separators, illegal filename symbols,
 * leading/trailing dots & dashes, and repeated separators.
 */
export function sanitizeSvgFilename(filenameBase: string): string {
  const stripped = filenameBase
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim()
    .replace(/\.svg$/i, "")
    .replace(/[\\/:*?"<>|]+/g, "-")
    .replace(/\s+/g, "-")
    .replace(/\.{2,}/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^[.-]+|[.-]+$/g, "")
    .slice(0, MAX_SVG_FILENAME_LENGTH)
    .replace(/[.-]+$/g, "");

  return stripped || DEFAULT_SVG_FILENAME;
}

/**
 * Builds an XML-safe standalone SVG document string by assembling a detached SVG DOM root,
 * cloning `<defs>` and content children (without copying viewport pan/zoom transforms or
 * using raw `.innerHTML` string interpolation), and serializing via `XMLSerializer`.
 */
export function sanitizeSvgFontFamily(fontFamily: string): string {
  const cleaned = (typeof fontFamily === "string" ? fontFamily : "")
    .replace(/[;{}\\\u0000-\u001f\u007f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);
  return cleaned || "system-ui, sans-serif";
}

export function buildStandaloneSvgMarkup<
  TNode = unknown,
  TElement extends TNode & SvgElementLike<TNode> = TNode & SvgElementLike<TNode>,
>(
  svgContentGroup: SvgContainerNode<TNode, TElement>,
  defsEl: SvgContainerNode<TNode, TElement> | null,
  bounds: SvgBounds,
  options: BuildStandaloneSvgOptions<TNode, TElement>,
): string {
  const globalEnv = globalThis as unknown as {
    document?: SvgDocumentLike<TNode, TElement>;
    XMLSerializer?: new () => SvgSerializerLike<TNode>;
  };

  const ownerDoc = options.doc ?? svgContentGroup.ownerDocument ?? globalEnv.document ?? null;
  if (!ownerDoc) {
    throw new Error("SVG export requires an XML/DOM document.");
  }

  const serializer =
    options.serializer ?? (globalEnv.XMLSerializer ? new globalEnv.XMLSerializer() : null);
  if (!serializer) {
    throw new Error("SVG export requires XMLSerializer.");
  }

  const { x, y, width, height } = computeSvgExportViewBox(bounds, options.padding);

  const svgRoot = ownerDoc.createElementNS(SVG_NS, "svg");
  svgRoot.setAttribute("xmlns", SVG_NS);
  svgRoot.setAttribute("width", String(width));
  svgRoot.setAttribute("height", String(height));
  svgRoot.setAttribute("viewBox", `${x} ${y} ${width} ${height}`);

  const styleEl = ownerDoc.createElementNS(SVG_NS, "style");
  styleEl.textContent = `text { font-family: ${sanitizeSvgFontFamily(options.fontFamily)}; }`;
  svgRoot.appendChild(styleEl);

  if (defsEl && defsEl.childNodes.length > 0) {
    const clonedDefs = ownerDoc.createElementNS(SVG_NS, "defs");
    for (let i = 0; i < defsEl.childNodes.length; i += 1) {
      clonedDefs.appendChild(defsEl.childNodes[i].cloneNode(true));
    }
    svgRoot.appendChild(clonedDefs);
  }

  const bgRect = ownerDoc.createElementNS(SVG_NS, "rect");
  bgRect.setAttribute("x", String(x));
  bgRect.setAttribute("y", String(y));
  bgRect.setAttribute("width", String(width));
  bgRect.setAttribute("height", String(height));
  bgRect.setAttribute("fill", options.backgroundColor ?? "#faf9f7");
  svgRoot.appendChild(bgRect);

  for (let i = 0; i < svgContentGroup.childNodes.length; i += 1) {
    svgRoot.appendChild(svgContentGroup.childNodes[i].cloneNode(true));
  }

  const serialized = serializer.serializeToString(svgRoot);
  return `<?xml version="1.0" encoding="UTF-8"?>\n${serialized}`;
}
