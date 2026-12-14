import { describe, expect, it } from "vitest";
import {
  SVG_NS,
  buildStandaloneSvgMarkup,
  computeSvgExportViewBox,
  sanitizeSvgFilename,
  sanitizeSvgFontFamily,
  type SvgDocumentLike,
  type SvgElementLike,
  type SvgSerializerLike,
} from "../src/lib/svgExport";

function escapeXmlAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function escapeXmlText(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

class FakeXmlElement implements SvgElementLike<FakeXmlElement> {
  readonly namespaceURI: string;
  readonly tagName: string;
  readonly attributes = new Map<string, string>();
  readonly childNodes: FakeXmlElement[] = [];
  readonly ownerDocument: FakeXmlDocument;
  textContent: string | null = null;

  constructor(namespaceURI: string, tagName: string, ownerDocument: FakeXmlDocument) {
    this.namespaceURI = namespaceURI;
    this.tagName = tagName;
    this.ownerDocument = ownerDocument;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  appendChild(child: FakeXmlElement): FakeXmlElement {
    this.childNodes.push(child);
    return child;
  }

  cloneNode(deep = false): FakeXmlElement {
    const copy = new FakeXmlElement(this.namespaceURI, this.tagName, this.ownerDocument);
    for (const [k, v] of this.attributes.entries()) {
      copy.attributes.set(k, v);
    }
    copy.textContent = this.textContent;
    if (deep) {
      for (const child of this.childNodes) {
        copy.childNodes.push(child.cloneNode(true));
      }
    }
    return copy;
  }
}

class FakeXmlDocument implements SvgDocumentLike<FakeXmlElement, FakeXmlElement> {
  createElementNS(namespaceURI: string, qualifiedName: string): FakeXmlElement {
    return new FakeXmlElement(namespaceURI, qualifiedName, this);
  }
}

class FakeXmlSerializer implements SvgSerializerLike<FakeXmlElement> {
  serializeToString(node: FakeXmlElement): string {
    const attrs = Array.from(node.attributes.entries())
      .map(([name, value]) => ` ${name}="${escapeXmlAttr(value)}"`)
      .join("");
    if (node.childNodes.length === 0 && !node.textContent) {
      return `<${node.tagName}${attrs}/>`;
    }
    const inner =
      node.childNodes.length > 0
        ? node.childNodes.map((child) => this.serializeToString(child)).join("")
        : escapeXmlText(node.textContent ?? "");
    return `<${node.tagName}${attrs}>${inner}</${node.tagName}>`;
  }
}

describe("computeSvgExportViewBox", () => {
  it("applies padding and enforces minimum dimensions", () => {
    expect(computeSvgExportViewBox({ minX: 10.4, minY: -5.2, maxX: 500.3, maxY: 320.1 }, 40)).toEqual({
      x: -30,
      y: -46,
      width: 570,
      height: 406,
    });

    // Tiny bounds clamp to minimum 240x160
    expect(computeSvgExportViewBox({ minX: 0, minY: 0, maxX: 10, maxY: 10 }, 20)).toEqual({
      x: -20,
      y: -20,
      width: 240,
      height: 160,
    });
  });

  it("handles inverted or non-finite bounds defensively", () => {
    expect(
      computeSvgExportViewBox({ minX: 100, minY: 80, maxX: 20, maxY: 10 }, 20),
    ).toEqual({
      x: 0,
      y: -10,
      width: 240,
      height: 160,
    });

    expect(
      computeSvgExportViewBox({ minX: Number.NaN, minY: Number.POSITIVE_INFINITY, maxX: 10, maxY: 10 }),
    ).toEqual({
      x: -40,
      y: -40,
      width: 240,
      height: 160,
    });
  });
});

describe("sanitizeSvgFilename", () => {
  it("strips path traversal, illegal filesystem chars, control chars, and duplicate .svg suffix", () => {
    expect(sanitizeSvgFilename("../../../etc/passwd")).toBe("etc-passwd");
    expect(sanitizeSvgFilename('  架构 / Flow: A < B & "C"?.svg  ')).toBe("架构-Flow-A-B-&-C");
    expect(sanitizeSvgFilename("my\t\n  diagram   v1")).toBe("my-diagram-v1");
    expect(sanitizeSvgFilename(".hidden-file")).toBe("hidden-file");
    expect(sanitizeSvgFilename("   ...///---   ")).toBe("orchestrator-diagram");
    expect(sanitizeSvgFilename("\u0000\u001fbad\u007fname")).toBe("badname");
  });

  it("caps long filenames cleanly without leaving trailing dashes", () => {
    const longName = `${"a".repeat(58)}   bbbbbb`;
    const sanitized = sanitizeSvgFilename(longName);
    expect(sanitized.length).toBeLessThanOrEqual(60);
    expect(sanitized.endsWith("-")).toBe(false);
  });
});

describe("buildStandaloneSvgMarkup", () => {
  it("clones defs and content via DOM/XMLSerializer (never innerHTML), strips viewport transform, and XML-escapes special chars", () => {
    const doc = new FakeXmlDocument();
    const serializer = new FakeXmlSerializer();

    const defsEl = doc.createElementNS(SVG_NS, "defs");
    const marker = doc.createElementNS(SVG_NS, "marker");
    marker.setAttribute("id", "arrow-1");
    marker.setAttribute("markerWidth", "8");
    const markerPath = doc.createElementNS(SVG_NS, "path");
    markerPath.setAttribute("d", "M 0 0 L 8 4 L 0 8 z");
    marker.appendChild(markerPath);
    defsEl.appendChild(marker);

    const worldGroup = doc.createElementNS(SVG_NS, "g");
    worldGroup.setAttribute("transform", "translate(180.00, 95.00) scale(1.7500)");
    const nodeGroup = doc.createElementNS(SVG_NS, "g");
    nodeGroup.setAttribute("data-label", 'Auth & <Admin> "v1"');
    const textEl = doc.createElementNS(SVG_NS, "text");
    textEl.setAttribute("x", "12");
    textEl.setAttribute("y", "24");
    textEl.textContent = `A & B < C > "D" 'E'`;
    nodeGroup.appendChild(textEl);
    worldGroup.appendChild(nodeGroup);

    // Guard: ensure raw innerHTML is NEVER touched
    Object.defineProperty(defsEl, "innerHTML", {
      get() {
        throw new Error("defsEl.innerHTML must not be accessed");
      },
    });
    Object.defineProperty(worldGroup, "innerHTML", {
      get() {
        throw new Error("worldGroup.innerHTML must not be accessed");
      },
    });

    const markup = buildStandaloneSvgMarkup(
      worldGroup,
      defsEl,
      { minX: 0, minY: 0, maxX: 300, maxY: 200 },
      {
        fontFamily: '"DM Sans", </style><script>alert(1)</script>, sans-serif',
        backgroundColor: "#faf9f7",
        padding: 40,
        doc,
        serializer,
      },
    );

    expect(markup.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<svg ')).toBe(true);
    expect(markup).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(markup).toContain('width="380" height="280" viewBox="-40 -40 380 280"');
    // Background rect matches viewBox
    expect(markup).toContain('<rect x="-40" y="-40" width="380" height="280" fill="#faf9f7"/>');
    // <defs> and its <marker> are preserved
    expect(markup).toContain('<defs><marker id="arrow-1" markerWidth="8"><path d="M 0 0 L 8 4 L 0 8 z"/></marker></defs>');
    // Special XML characters in attributes, text, and style are strictly escaped
    expect(markup).toContain('data-label="Auth &amp; &lt;Admin&gt; &quot;v1&quot;"');
    expect(markup).toContain(`A &amp; B &lt; C &gt; "D" 'E'`);
    expect(markup).toContain("&lt;/style&gt;&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(markup).not.toContain("<script>");
    // Interactive pan/zoom transform on worldGroup itself is NOT carried into exported SVG
    expect(markup).not.toContain("translate(180.00, 95.00)");
    // Live source elements remain intact (children were cloned, not moved)
    expect(defsEl.childNodes).toHaveLength(1);
    expect(worldGroup.childNodes).toHaveLength(1);
  });

  it("omits <defs> element when defsEl is null or empty", () => {
    const doc = new FakeXmlDocument();
    const serializer = new FakeXmlSerializer();
    const emptyDefs = doc.createElementNS(SVG_NS, "defs");
    const worldGroup = doc.createElementNS(SVG_NS, "g");

    const fromNull = buildStandaloneSvgMarkup(
      worldGroup,
      null,
      { minX: 0, minY: 0, maxX: 100, maxY: 100 },
      { fontFamily: "sans-serif", doc, serializer },
    );
    expect(fromNull).not.toContain("<defs");

    const fromEmpty = buildStandaloneSvgMarkup(
      worldGroup,
      emptyDefs,
      { minX: 0, minY: 0, maxX: 100, maxY: 100 },
      { fontFamily: "sans-serif", doc, serializer },
    );
    expect(fromEmpty).not.toContain("<defs");
  });

  it("sanitizes CSS rule-breaking characters in exported SVG fontFamily", () => {
    expect(sanitizeSvgFontFamily("Inter; } * { fill: red; }")).toBe("Inter * fill: red");
    expect(sanitizeSvgFontFamily("   ;{}\n\t  ")).toBe("system-ui, sans-serif");
    expect(sanitizeSvgFontFamily("a".repeat(260)).length).toBe(200);
  });
});
