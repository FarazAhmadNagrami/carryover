import "@xyflow/react/dist/style.css";
import {
  Background,
  Controls,
  Handle,
  MiniMap,
  Position,
  ReactFlow,
  type Edge,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import { X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { buildGraph, SOURCE_COLORS, SOURCE_LABELS, type GraphNode, type GraphView } from "@core/graph/build";
import type { ConversationSummary, Message, Source } from "@core/types";
import { Badge, Button, Card, Spinner } from "@/components/ui";
import { api } from "@/lib/api";
import { cn, errorMessage } from "@/lib/utils";

type FlowNode = Node<{ g: GraphNode }>;

function SessionNode({ data, selected }: NodeProps<FlowNode>) {
  const g = data.g;
  return (
    <div
      className={cn(
        "h-[76px] w-52 overflow-hidden rounded-md border bg-card px-3 py-2 text-left shadow-sm transition-shadow",
        selected && "ring-2 ring-primary",
      )}
      style={{ borderColor: g.color, borderLeftWidth: 4 }}
      title={g.label}
    >
      <Handle type="target" position={Position.Left} className="!opacity-0" />
      <div className="line-clamp-2 text-xs font-medium">{g.label}</div>
      <div className="mt-1 truncate text-[10px] text-muted-foreground">
        {g.meta?.updatedAt?.slice(0, 10)} · {g.meta?.messageCount} msgs
      </div>
      <Handle type="source" position={Position.Right} className="!opacity-0" />
    </div>
  );
}

function HubNode({ data }: NodeProps<FlowNode>) {
  return (
    <div
      className="rounded-full px-5 py-3 text-sm font-semibold text-white shadow-md"
      style={{ background: data.g.color }}
    >
      <Handle type="source" position={Position.Top} className="!opacity-0" />
      {data.g.label}
    </div>
  );
}

const nodeTypes = { session: SessionNode, hub: HubNode };

export function GraphPage({ refreshKey, onGoImport }: { refreshKey: number; onGoImport: () => void }) {
  const [convs, setConvs] = useState<ConversationSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<GraphView>("session");
  const [hidden, setHidden] = useState<Source[]>([]);
  const [openId, setOpenId] = useState<number | null>(null);

  useEffect(() => {
    api.listConversations().then(setConvs, (e) => setError(errorMessage(e)));
  }, [refreshKey]);

  const visible = useMemo(() => (convs ?? []).filter((c) => !hidden.includes(c.source)), [convs, hidden]);
  const { nodes, edges } = useMemo(() => {
    const g = buildGraph(view, visible);
    const nodes: FlowNode[] = g.nodes.map((n) => ({
      id: n.id,
      type: n.kind,
      position: n.position,
      data: { g: n },
      draggable: true,
    }));
    const edges: Edge[] = g.edges.map((e) => ({
      id: e.id,
      source: e.source,
      target: e.target,
      animated: e.kind === "same-project",
      style: e.kind === "same-project" ? { strokeDasharray: "4 4" } : undefined,
    }));
    return { nodes, edges };
  }, [view, visible]);

  if (error) return <p className="p-6 text-destructive">{error}</p>;
  if (!convs)
    return (
      <div className="flex h-full items-center justify-center">
        <Spinner />
      </div>
    );
  if (convs.length === 0)
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 text-center">
        <p className="text-lg font-medium">Your memory graph is empty</p>
        <p className="max-w-sm text-sm text-muted-foreground">
          Import your Claude Code or Codex sessions, or a Claude / ChatGPT export, to see your conversations here.
        </p>
        <Button onClick={onGoImport}>Import chats</Button>
      </div>
    );

  const counts = (s: Source) => convs.filter((c) => c.source === s).length;

  return (
    <div className="relative flex h-full">
      <div className="relative flex-1">
        <div className="absolute left-4 top-4 z-10 flex flex-wrap items-center gap-2">
          <div className="flex rounded-md border border-border bg-card p-0.5" role="tablist" aria-label="Graph view">
            {(["session", "tool"] as const).map((v) => (
              <button
                key={v}
                role="tab"
                aria-selected={view === v}
                onClick={() => setView(v)}
                className={cn(
                  "rounded px-3 py-1 text-xs font-medium capitalize",
                  view === v ? "bg-primary text-primary-foreground" : "hover:bg-accent",
                )}
              >
                {v} view
              </button>
            ))}
          </div>
          {(Object.keys(SOURCE_COLORS) as Source[])
            .filter((s) => counts(s) > 0)
            .map((s) => (
              <button
                key={s}
                onClick={() => setHidden((h) => (h.includes(s) ? h.filter((x) => x !== s) : [...h, s]))}
                aria-pressed={!hidden.includes(s)}
                className={cn(
                  "flex items-center gap-1.5 rounded-full border border-border bg-card px-2.5 py-1 text-xs",
                  hidden.includes(s) && "opacity-40",
                )}
              >
                <span className="h-2 w-2 rounded-full" style={{ background: SOURCE_COLORS[s] }} />
                {SOURCE_LABELS[s]} · {counts(s)}
              </button>
            ))}
        </div>
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          onNodeClick={(_, n) => n.data.g.conversationId !== undefined && setOpenId(n.data.g.conversationId)}
          fitView
          minZoom={0.05}
          maxZoom={2.5}
          // Touchpad conventions: two-finger scroll pans, pinch zooms (arrives as
          // ctrl+wheel), click-drag pans. Mouse users zoom with ctrl+wheel or the buttons.
          panOnScroll
          zoomOnScroll={false}
          zoomOnPinch
          panOnDrag
          zoomOnDoubleClick
        >
          <Background gap={24} />
          <Controls showInteractive={false} />
          <MiniMap pannable zoomable nodeColor={(n) => (n.data as { g: GraphNode }).g.color} />
        </ReactFlow>
      </div>
      {openId !== null && (
        <ConversationPanel conv={convs.find((c) => c.id === openId)} onClose={() => setOpenId(null)} />
      )}
    </div>
  );
}

function ConversationPanel({ conv, onClose }: { conv?: ConversationSummary; onClose: () => void }) {
  const [messages, setMessages] = useState<Message[] | null>(null);
  useEffect(() => {
    setMessages(null);
    if (conv) api.getMessages(conv.id).then(setMessages, () => setMessages([]));
  }, [conv]);
  if (!conv) return null;
  return (
    <Card className="m-3 flex w-[420px] shrink-0 flex-col overflow-hidden" aria-label="Conversation">
      <header className="flex items-start gap-2 border-b border-border p-4">
        <div className="min-w-0 flex-1">
          <h2 className="font-semibold leading-snug">{conv.title}</h2>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <Badge style={{ background: `${SOURCE_COLORS[conv.source]}22`, color: SOURCE_COLORS[conv.source] }}>
              {SOURCE_LABELS[conv.source]}
            </Badge>
            <span>{new Date(conv.updatedAt).toLocaleString()}</span>
            {conv.model && <span>{conv.model}</span>}
          </div>
          {conv.project && <div className="mt-1 truncate text-xs text-muted-foreground">{conv.project}</div>}
        </div>
        <Button variant="ghost" size="icon" onClick={onClose} aria-label="Close">
          <X className="h-4 w-4" />
        </Button>
      </header>
      <ol className="flex-1 space-y-3 overflow-y-auto p-4">
        {messages === null ? (
          <Spinner />
        ) : (
          messages.map((m, i) => (
            <li
              key={i}
              className={cn(
                "whitespace-pre-wrap break-words rounded-md p-3 text-sm",
                m.role === "user" ? "bg-muted" : "border border-border",
              )}
            >
              <div className="mb-1 text-[10px] font-semibold uppercase text-muted-foreground">{m.role}</div>
              {m.content.length > 4000 ? `${m.content.slice(0, 4000)}…` : m.content}
            </li>
          ))
        )}
      </ol>
    </Card>
  );
}
