import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  parseFlowchart,
  parseMindMap,
  type MindMapData,
  type MindMapNode,
} from "../shared/visualBlocks";
import { buildMindMapLayout, VisualArtifactView } from "../src/components/VisualArtifactView";

function instrumentMindMapTree(node: MindMapNode, reads: Map<string, number>): MindMapNode {
  const rawLabel = node.label;
  const instrumentedChildren = node.children.map((child) => instrumentMindMapTree(child, reads));
  const clone: MindMapNode = {
    id: node.id,
    label: rawLabel,
    note: node.note,
    tone: node.tone,
    children: instrumentedChildren,
  };
  Object.defineProperty(clone, "label", {
    enumerable: true,
    get() {
      reads.set(node.id, (reads.get(node.id) ?? 0) + 1);
      return rawLabel;
    },
  });
  return clone;
}

function createRichMindMap(): MindMapData {
  const parsed = parseMindMap(
    [
      "# Orchestrator 架构演进",
      "## 渲染性能优化 [highlight]",
      "- 思维导图单遍测量布局 — 避免 3x 重复换行与尺寸计算 [done]",
      "  - 复用已测量子树高度",
      "  - 布局阶段纯几何分配左右侧",
      "- 隐藏终端挂起渲染 [wip]",
      "## 设置弹窗与安全边界 [warn]",
      "- 异步竞态与跨标签页 Toast 隔离",
      "- 环境变量原型安全解析",
      "## 插件生态",
      "- 100 个专项按需技能包 [done]",
      "## 可观测性",
      "- 实时 Token 估算与上下文水位 [highlight]",
    ].join("\n"),
  );
  if (!parsed) throw new Error("Failed to parse mind map fixture");
  return parsed;
}

describe("VisualArtifactView buildMindMapLayout (F17 single-pass)", () => {
  it("measures every node exactly once in balanced mode and splits branches across both sides", () => {
    const fixture = createRichMindMap();
    const reads = new Map<string, number>();
    const instrumented: MindMapData = {
      ...fixture,
      root: instrumentMindMapTree(fixture.root, reads),
    };

    const layout = buildMindMapLayout(instrumented, "balanced", new Set());

    // Every node in the tree must be measured strictly once (3x -> 1x pass)
    expect(reads.size).toBe(fixture.nodeCount);
    for (const [nodeId, count] of reads.entries()) {
      expect(count, `node ${nodeId} should be measured exactly once`).toBe(1);
    }

    expect(layout.nodes).toHaveLength(fixture.nodeCount);
    expect(layout.edges).toHaveLength(fixture.nodeCount - 1);

    const root = layout.nodes.find((n) => n.depth === 0)!;
    expect(root.side).toBe("root");
    expect(root.x).toBeCloseTo(-root.width / 2, 5);
    expect(root.y).toBeCloseTo(-root.height / 2, 5);

    const topNodes = layout.nodes.filter((n) => n.depth === 1);
    const rightTop = topNodes.filter((n) => n.side === "right");
    const leftTop = topNodes.filter((n) => n.side === "left");
    expect(rightTop.length).toBeGreaterThan(0);
    expect(leftTop.length).toBeGreaterThan(0);

    // First branch is tall (has 4 descendants), so balanced split places branch 0 on right and branches 1..3 on left
    expect(rightTop.map((n) => n.id)).toEqual(["mm_0_0"]);
    expect(leftTop.map((n) => n.id)).toEqual(["mm_0_1", "mm_0_2", "mm_0_3"]);

    // Verify geometric side placement and descendant side + palette propagation
    const nodeById = new Map(layout.nodes.map((n) => [n.id, n]));
    for (const node of layout.nodes) {
      if (node.side === "right") {
        expect(node.x).toBeGreaterThan(root.x + root.width);
      } else if (node.side === "left") {
        expect(node.x + node.width).toBeLessThan(root.x);
      }
    }

    const rightGrandchild = nodeById.get("mm_0_0_0_0")!;
    expect(rightGrandchild.side).toBe("right");
    expect(rightGrandchild.palette).toEqual(nodeById.get("mm_0_0")!.palette);
    expect(rightGrandchild.x).toBeGreaterThan(nodeById.get("mm_0_0_0")!.x + nodeById.get("mm_0_0_0")!.width);

    const leftChild = nodeById.get("mm_0_1_0")!;
    expect(leftChild.side).toBe("left");
    expect(leftChild.palette).toEqual(nodeById.get("mm_0_1")!.palette);
    expect(leftChild.x + leftChild.width).toBeLessThan(nodeById.get("mm_0_1")!.x);

    // Bounds must enclose every placed node
    for (const node of layout.nodes) {
      expect(layout.bounds.minX).toBeLessThanOrEqual(node.x);
      expect(layout.bounds.minY).toBeLessThanOrEqual(node.y);
      expect(layout.bounds.maxX).toBeGreaterThanOrEqual(node.x + node.width);
      expect(layout.bounds.maxY).toBeGreaterThanOrEqual(node.y + node.height);
    }
  });

  it("measures every node exactly once in right mode and places all non-root nodes on the right", () => {
    const fixture = createRichMindMap();
    const reads = new Map<string, number>();
    const instrumented: MindMapData = {
      ...fixture,
      root: instrumentMindMapTree(fixture.root, reads),
    };

    const layout = buildMindMapLayout(instrumented, "right", new Set());

    expect(reads.size).toBe(fixture.nodeCount);
    for (const [nodeId, count] of reads.entries()) {
      expect(count, `node ${nodeId} should be measured exactly once`).toBe(1);
    }

    const root = layout.nodes.find((n) => n.depth === 0)!;
    const nonRoot = layout.nodes.filter((n) => n.depth > 0);
    expect(nonRoot).toHaveLength(fixture.nodeCount - 1);
    for (const node of nonRoot) {
      expect(node.side).toBe("right");
      expect(node.x).toBeGreaterThan(root.x + root.width);
    }
  });

  it("skips measuring collapsed descendants and records accurate hiddenDescendantCount", () => {
    const fixture = createRichMindMap();
    const reads = new Map<string, number>();
    const instrumented: MindMapData = {
      ...fixture,
      root: instrumentMindMapTree(fixture.root, reads),
    };

    // Collapse mm_0_0 which has 4 descendants (2 children + 2 grandchildren)
    const layout = buildMindMapLayout(instrumented, "balanced", new Set(["mm_0_0"]));

    expect(reads.get("mm_0_0")).toBe(1);
    expect(reads.get("mm_0_0_0")).toBeUndefined();
    expect(reads.get("mm_0_0_0_0")).toBeUndefined();
    expect(reads.get("mm_0_0_0_1")).toBeUndefined();
    expect(reads.get("mm_0_0_1")).toBeUndefined();

    const collapsedNode = layout.nodes.find((n) => n.id === "mm_0_0")!;
    expect(collapsedNode.collapsed).toBe(true);
    expect(collapsedNode.hiddenDescendantCount).toBe(4);
    expect(collapsedNode.hasChildren).toBe(true);
    expect(layout.nodes).toHaveLength(fixture.nodeCount - 4);
    expect(layout.edges).toHaveLength(fixture.nodeCount - 5);

    // Every visible node still measured strictly once
    for (const [nodeId, count] of reads.entries()) {
      expect(count, `visible node ${nodeId} should be measured once`).toBe(1);
    }
  });

  it("handles root with 0 or 1 direct children gracefully in balanced mode", () => {
    const singleChild: MindMapData = {
      title: "单分支",
      nodeCount: 2,
      maxDepth: 1,
      root: {
        id: "mm_0",
        label: "根节点",
        children: [{ id: "mm_0_0", label: "唯一子节点", children: [] }],
      },
    };
    const singleLayout = buildMindMapLayout(singleChild, "balanced", new Set());
    expect(singleLayout.nodes).toHaveLength(2);
    expect(singleLayout.nodes[1].side).toBe("right");

    const leafOnly: MindMapData = {
      title: "仅根",
      nodeCount: 1,
      maxDepth: 0,
      root: { id: "mm_0", label: "孤立根", children: [] },
    };
    const leafLayout = buildMindMapLayout(leafOnly, "balanced", new Set());
    expect(leafLayout.nodes).toHaveLength(1);
    expect(leafLayout.nodes[0].hasChildren).toBe(false);
    expect(leafLayout.edges).toHaveLength(0);
    expect(Number.isFinite(leafLayout.bounds.minX)).toBe(true);
  });

  it("renders keyboard-accessible SVG nodes and collapse pills in VisualArtifactView", () => {
    const mm = createRichMindMap();
    const mmHtml = renderToStaticMarkup(
      createElement(VisualArtifactView, {
        artifact: {
          id: "art-mm-1",
          kind: "mindmap",
          lang: "mindmap",
          title: mm.title,
          raw: "# 架构\n## 模块",
          closed: true,
          autoOpen: false,
          data: mm,
        },
        mode: "inline",
      }),
    );
    expect(mmHtml).toContain('data-visual-node="mm_0"');
    expect(mmHtml).toContain('role="button"');
    expect(mmHtml).toContain('tabindex="0"');
    expect(mmHtml).toContain('data-visual-collapse="mm_0_0"');
    expect(mmHtml).toContain('aria-expanded="true"');

    const flow = parseFlowchart("flowchart LR\nA[入口] --> B[处理]")!;
    const flowHtml = renderToStaticMarkup(
      createElement(VisualArtifactView, {
        artifact: {
          id: "art-flow-1",
          kind: "flowchart",
          lang: "flowchart",
          title: flow.title,
          raw: "flowchart LR\nA[入口] --> B[处理]",
          closed: true,
          autoOpen: false,
          data: flow,
        },
        mode: "inline",
      }),
    );
    expect(flowHtml).toContain('data-visual-node="A"');
    expect(flowHtml).toContain('aria-label="入口"');
    expect(flowHtml).toContain('tabindex="0"');
  });
});
