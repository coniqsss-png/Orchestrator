import { memo, useEffect, useMemo, useRef } from "react";
import { ArrowRight, GitFork, Network, Scale, Sparkles } from "lucide-react";
import type { VisualArtifact, VisualArtifactKind } from "../../shared/visualBlocks";
import { cn } from "../lib/utils";
import { VisualArtifactView } from "./VisualArtifactView";

export interface CanvasPanelProps {
  active: boolean;
  artifacts: VisualArtifact[];
  selectedArtifactId: string | null;
  onSelectArtifact: (id: string) => void;
  onPromptAction: (prompt: string) => void;
}

interface StarterTemplate {
  id: string;
  kind: VisualArtifactKind;
  title: string;
  description: string;
  prompt: string;
}

const STARTER_CARDS: StarterTemplate[] = [
  {
    id: "starter-mindmap",
    kind: "mindmap",
    title: "生成项目架构思维导图",
    description: "梳理当前项目目录、核心模块职责与模块间依赖，生成可交互展开的思维导图",
    prompt:
      "请分析当前项目的整体架构与核心模块，用 ```mindmap 输出一份结构清晰的项目架构思维导图（标注关键模块职责、状态标签与备注）。",
  },
  {
    id: "starter-flowchart",
    kind: "flowchart",
    title: "梳理核心业务流程图",
    description: "将核心调用链、关键决策分支与数据流向绘制为可交互流程图",
    prompt:
      "请梳理当前项目最核心的业务执行链路，用 ```flowchart 输出一份包含关键阶段、分支判断与数据流向的流程图。",
  },
  {
    id: "starter-compare",
    kind: "compare",
    title: "多方案可视化对比",
    description: "列出 2–3 套备选技术方案的复杂度、风险与优缺点，一键采纳并推进落地",
    prompt:
      "请结合当前项目现状提出 2-3 套关键改进或技术选型方案，用 ```compare 输出包含指标、优缺点与推荐结论的可视化方案对比卡片。",
  },
];

function KindIcon({ kind, className }: { kind: VisualArtifactKind; className?: string }) {
  if (kind === "mindmap") return <Network className={className} />;
  if (kind === "flowchart") return <GitFork className={className} />;
  return <Scale className={className} />;
}

function kindLabel(kind: VisualArtifactKind): string {
  if (kind === "mindmap") return "导图";
  if (kind === "flowchart") return "流程";
  return "对比";
}

export const CanvasPanel = memo(function CanvasPanel({
  active,
  artifacts,
  selectedArtifactId,
  onSelectArtifact,
  onPromptAction,
}: CanvasPanelProps) {
  const activePillRef = useRef<HTMLButtonElement | null>(null);

  const activeArtifact = useMemo(() => {
    if (artifacts.length === 0) return null;
    if (selectedArtifactId) {
      const matched = artifacts.find((item) => item.id === selectedArtifactId);
      if (matched) return matched;
    }
    return artifacts[artifacts.length - 1] ?? null;
  }, [artifacts, selectedArtifactId]);

  // Keep the active artifact pill scrolled into view when switching or when panel becomes visible
  useEffect(() => {
    if (!active || !activeArtifact) return;
    const raf = requestAnimationFrame(() => {
      activePillRef.current?.scrollIntoView({
        behavior: "auto",
        block: "nearest",
        inline: "nearest",
      });
    });
    return () => cancelAnimationFrame(raf);
  }, [active, activeArtifact?.id]);

  if (!activeArtifact) {
    return (
      <div className="animate-fade-in flex min-h-0 flex-1 flex-col overflow-y-auto bg-zinc-50/55 p-6">
        <div className="mx-auto my-auto w-full max-w-md space-y-5">
          <div className="space-y-2 text-center">
            <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-2xl bg-brand-50 text-brand-600 shadow-card ring-1 ring-brand-100 ring-inset">
              <Network className="h-5 w-5" />
            </div>
            <h3 className="text-[15px] font-semibold tracking-tight text-zinc-900">
              可视化思考画布
            </h3>
            <p className="text-xs leading-relaxed text-zinc-500">
              在对话中规划方案、拆解架构或对比选型时，思维导图与流程图会自动在此展开。点击任意节点即可深入细化或按分支实施。
            </p>
          </div>

          <div className="space-y-2">
            {STARTER_CARDS.map((card) => (
              <button
                key={card.id}
                type="button"
                onClick={() => onPromptAction(card.prompt)}
                className="group flex w-full items-start gap-3 rounded-xl border border-zinc-200/85 bg-white p-3.5 text-left shadow-card transition hover:border-brand-300/80 hover:bg-brand-50/25"
              >
                <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-zinc-100 text-zinc-600 transition group-hover:bg-brand-50 group-hover:text-brand-600">
                  <KindIcon kind={card.kind} className="h-4 w-4" />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[12.5px] font-semibold text-zinc-900 group-hover:text-brand-800">
                      {card.title}
                    </span>
                    <ArrowRight className="h-3.5 w-3.5 shrink-0 text-zinc-300 transition group-hover:translate-x-0.5 group-hover:text-brand-500" />
                  </div>
                  <p className="mt-0.5 text-[11.5px] leading-relaxed text-zinc-500">
                    {card.description}
                  </p>
                </div>
              </button>
            ))}
          </div>

          <div className="flex items-center justify-center gap-1.5 text-[11px] text-zinc-400">
            <Sparkles className="h-3 w-3 text-brand-500" />
            <span>
              也可以在输入框使用 <code className="kbd">/mindmap</code> <code className="kbd">/flow</code>{" "}
              <code className="kbd">/plan-map</code> 随时唤起
            </span>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-white">
      {/* Top Horizontal Artifact Switcher */}
      <div className="flex shrink-0 items-center gap-1.5 overflow-x-auto border-b border-zinc-200/70 bg-zinc-50/60 px-2.5 py-1.5">
        {artifacts.map((item) => {
          const isSelected = item.id === activeArtifact.id;
          return (
            <button
              key={item.id}
              ref={isSelected ? activePillRef : undefined}
              type="button"
              onClick={() => onSelectArtifact(item.id)}
              title={
                item.memberHandle
                  ? `${item.title} · @${item.memberHandle}`
                  : item.title
              }
              className={cn(
                "inline-flex max-w-[230px] shrink-0 items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11.5px] transition",
                isSelected
                  ? "border-zinc-200/95 bg-white font-semibold text-zinc-900 shadow-card"
                  : "border-transparent text-zinc-500 hover:bg-zinc-200/50 hover:text-zinc-800",
              )}
            >
              {!item.closed && (
                <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-brand-500" />
              )}
              <KindIcon
                kind={item.kind}
                className={cn(
                  "h-3 w-3 shrink-0",
                  isSelected ? "text-brand-600" : "text-zinc-400",
                )}
              />
              <span className="truncate">{item.title}</span>
              {item.memberHandle ? (
                <span className="shrink-0 rounded bg-zinc-100 px-1 py-0.5 font-mono text-[9.5px] font-medium text-zinc-500">
                  @{item.memberHandle}
                </span>
              ) : (
                <span className="shrink-0 text-[9.5px] text-zinc-400">
                  {kindLabel(item.kind)}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Active Visual Artifact (Full-Height Canvas Mode) */}
      <div
        key={activeArtifact.id}
        className="animate-tab-in flex min-h-0 flex-1 flex-col overflow-hidden"
      >
        <VisualArtifactView
          artifact={activeArtifact}
          mode="canvas"
          onPromptAction={onPromptAction}
        />
      </div>
    </div>
  );
});
