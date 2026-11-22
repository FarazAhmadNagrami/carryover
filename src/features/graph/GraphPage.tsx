import "@xyflow/react/dist/style.css";
import {
  Background,
  Handle,
  MiniMap,
  Position,
  ReactFlow,
  useNodesState,
  type Edge,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import { ArrowRightLeft, CornerDownRight, RefreshCw, Trash2, X } from "lucide-react";
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { addLink, CONTINUE_PROVIDER, hubSource, liveLinks, removeLink, type ChatLink } from "@core/graph/links";
import { autoView, buildGraph, SOURCE_COLORS, SOURCE_LABELS, type GraphNode, type GraphView } from "@core/graph/build";
import type { ConversationSummary, Message, ProviderInfo, Source } from "@core/types";
import { Badge, Button, Card, Spinner } from "@/components/ui";
import { api } from "@/lib/api";
import { cn, errorMessage } from "@/lib/utils";
import { startedBy, timelineBounds } from "@core/graph/timeline";
import { HandoffDialog } from "../handoff/HandoffDialog";
import { SearchBox } from "./SearchBox";
import { TimelineSlider } from "./TimelineSlider";
import { TopicBuilder } from "./TopicBuilder";
import { ZoomBar } from "./ZoomBar";
import { TRANSFER_TARGETS, TransferDialog, type TransferTarget } from "../memory/TransferDialog";
import { OpenInApp } from "./OpenInApp";
import { useTopicSets } from "./useTopicSets";

type FlowNode = Node<{ g: GraphNode }>;

/** While a chat is dragged in transfer mode: the app it came from (other hubs light up as drop targets). */
const DropHint = createContext<Source | null>(null);

function SessionNode({ data, selected }: NodeProps<FlowNode>) {
  const g = data.g;
  return (
    <div
      className={cn(
        "h-[76px] w-52 overflow-hidden rounded-md border bg-card px-3 py-2 text-left shadow-sm transition-shadow",
        selected && "ring-2 ring-primary",
        g.copiedFrom && "border-dashed",
      )}
      style={{ borderColor: g.color, borderLeftWidth: 4 }}
      title={g.copiedFrom ? `${g.label} (carried over from ${SOURCE_LABELS[g.copiedFrom]})` : g.label}
    >
      <Handle type="target" position={Position.Left} className="!opacity-0" />
      <div className="line-clamp-2 text-xs font-medium">{g.label}</div>
      <div className="mt-1 truncate text-[10px] text-muted-foreground">
        {g.copiedFrom ? (
          <span className="inline-flex items-center gap-1">
            <CornerDownRight className="h-2.5 w-2.5" /> from {SOURCE_LABELS[g.copiedFrom]}
          </span>
        ) : (
          <>
            {g.meta?.updatedAt?.slice(0, 10)} · {g.meta?.messageCount} msgs
          </>
        )}
      </div>
      <Handle type="source" position={Position.Right} className="!opacity-0" />
    </div>
  );
}

function HubNode({ data }: NodeProps<FlowNode>) {
  const dragFrom = useContext(DropHint);
  const target = dragFrom !== null && hubSource(data.g.id) !== null && data.g.source !== dragFrom;
  return (
    <div
      className={cn(
        "max-w-[200px] truncate whitespace-nowrap rounded-full px-5 py-3 text-sm font-semibold text-white shadow-md transition-transform",
        target && "scale-110 ring-4 ring-white/70",
      )}
      title={target ? `Drop to carry the chat over to ${data.g.label}` : data.g.label}
      style={{ background: data.g.color }}
    >
      <Handle type="source" position={Position.Top} className="!opacity-0" />
      {data.g.label}
    </div>
  );
}

const nodeTypes = { session: SessionNode, hub: HubNode };

type ViewChoice = "auto" | GraphView;
const VIEW_LABELS: Record<GraphView, string> = {
  session: "Session",
  topic: "Topic",
  tool: "Tool",
  time: "Time",
  project: "Project",
};

interface GraphPageProps {
  refreshKey: number;
  onGoImport: () => void;
  providers: ProviderInfo[];
  /** Continue a chat in Compare with this opening prompt. */
  onHandoff?: (prompt: string, providerId?: string) => void;
}

export function GraphPage({ refreshKey, onGoImport, providers, onHandoff }: GraphPageProps) {
  const [convs, setConvs] = useState<ConversationSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [choice, setChoice] = useState<ViewChoice>("auto");
  const [hidden, setHidden] = useState<Source[]>([]);
  const [openId, setOpenId] = useState<number | null>(null);
  const [openTopic, setOpenTopic] = useState<string | null>(null);
  const [transfer, setTransfer] = useState<{ topic: string; target: TransferTarget } | null>(null);
  const [draggingTopic, setDraggingTopic] = useState(false);
  const topics = useTopicSets();
  const [matchIds, setMatchIds] = useState<number[] | null>(null);
  const [cutoff, setCutoff] = useState<number | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const onSearchResults = useCallback((ids: number[] | null) => setMatchIds(ids), []);
  const [building, setBuilding] = useState(false);
  const [transferMode, setTransferMode] = useState(false);
  const [savedLinks, setSavedLinks] = useState<ChatLink[]>([]);
  const [carry, setCarry] = useState<{ conversationId: number; target: Source } | null>(null);
  const [dragFrom, setDragFrom] = useState<Source | null>(null);
  const [openIn, setOpenIn] = useState<Source | null>(null);

  useEffect(() => {
    api.getSetting<ChatLink[]>("chatLinks").then(
      (l) => setSavedLinks(Array.isArray(l) ? l : []),
      () => setSavedLinks([]),
    );
  }, []);
  const links = useMemo(() => liveLinks(savedLinks, convs ?? []), [savedLinks, convs]);
  const saveLinks = (next: ChatLink[]) => {
    setSavedLinks(next);
    void api.setSetting("chatLinks", next);
  };

  useEffect(() => {
    api.listConversations().then(setConvs, (e) => setError(errorMessage(e)));
  }, [refreshKey, reloadKey]);

  const view: GraphView = choice === "auto" ? autoView(convs?.length ?? 0, !!topics.set) : choice;
  // Transfer mode works on the app (tool) view, where every app has a hub to drop on.
  const transferring = transferMode && view === "tool";
  const showBuilder = view === "topic" && (building || (!topics.loading && !topics.set));

  const bounds = useMemo(() => timelineBounds(convs ?? []), [convs]);
  const visible = useMemo(() => {
    let list = (convs ?? []).filter((c) => !hidden.includes(c.source));
    if (matchIds) {
      const set = new Set(matchIds);
      list = list.filter((c) => set.has(c.id));
    }
    return cutoff === null ? list : startedBy(list, cutoff);
  }, [convs, hidden, matchIds, cutoff]);
  const graph = useMemo(() => buildGraph(view, visible, topics.set, links), [view, visible, topics.set, links]);
  const nodes = useMemo(
    (): FlowNode[] =>
      graph.nodes.map((n) => ({ id: n.id, type: n.kind, position: n.position, data: { g: n }, draggable: true })),
    [graph],
  );
  // A carried-over link lights up only while one of its two chats is selected.
  const focusId = carry?.conversationId ?? openId;
  const edges = useMemo(
    (): Edge[] =>
      graph.edges.map((e) => {
        const lit = e.kind === "link" && e.source === `c${focusId}`;
        return {
          id: e.id,
          source: e.source,
          target: e.target,
          animated: e.kind === "same-project" || lit,
          zIndex: lit ? 1 : 0,
          style:
            e.kind === "link"
              ? lit
                ? { strokeDasharray: "6 4", stroke: "var(--color-primary)", strokeWidth: 2 }
                : { strokeDasharray: "6 4", stroke: "var(--color-border)", strokeWidth: 1, opacity: 0.35 }
              : e.kind === "same-project"
                ? { strokeDasharray: "4 4" }
                : undefined,
        };
      }),
    [graph, focusId],
  );
  // Nodes can be dragged around; a new layout (view, filter, links) resets them.
  const [flowNodes, setFlowNodes, onNodesChange] = useNodesState<FlowNode>(nodes);
  useEffect(() => setFlowNodes(nodes), [nodes, setFlowNodes]);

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
          Import chats from the Apps &amp; import tab to see your conversations here.
        </p>
        <Button onClick={onGoImport}>Import chats</Button>
      </div>
    );

  const counts = (s: Source) => convs.filter((c) => c.source === s).length;
  const topicMembers = openTopic
    ? (topics.set?.topics.find((t) => t.name === openTopic)?.conversationIds ?? [])
        .map((id) => convs.find((c) => c.id === id))
        .filter((c): c is ConversationSummary => !!c)
    : [];

  return (
    <div className="relative flex h-full">
      <div className="relative flex-1">
        <div className="absolute left-4 right-4 top-4 z-10 flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-1.5 rounded-md border border-border bg-card px-2 py-1 text-xs">
            View
            <select
              aria-label="Graph view"
              className="bg-transparent font-medium outline-none"
              value={choice}
              onChange={(e) => {
                setChoice(e.target.value as ViewChoice);
                setOpenTopic(null);
              }}
            >
              <option value="auto">Auto ({VIEW_LABELS[autoView(convs.length, !!topics.set)]})</option>
              <option value="session">Session</option>
              <option value="topic">Topic</option>
              <option value="tool">Tool</option>
              <option value="time">Time</option>
              <option value="project">Project</option>
            </select>
          </label>
          <Button
            variant={transferring ? "default" : "outline"}
            size="sm"
            className="h-7 text-xs"
            aria-pressed={transferring}
            title="Drag a chat onto another app to carry it over"
            onClick={() => {
              if (transferring) setTransferMode(false);
              else {
                setTransferMode(true);
                setChoice("tool");
                setOpenTopic(null);
              }
            }}
          >
            <ArrowRightLeft className="h-3.5 w-3.5" /> Transfer
          </Button>

          {view === "topic" && topics.list.length > 0 && !showBuilder && (
            <div className="flex items-center gap-1.5 rounded-md border border-border bg-card px-2 py-1 text-xs">
              <select
                aria-label="Topic graph version"
                className="max-w-64 bg-transparent outline-none"
                value={topics.selectedId ?? ""}
                onChange={(e) => topics.select(Number(e.target.value))}
              >
                {topics.list.map((t) => (
                  <option key={t.id} value={t.id}>
                    Built with {t.providerLabel} · {new Date(t.createdAt).toLocaleDateString()} · {t.topicCount} topics
                  </option>
                ))}
              </select>
              <Button variant="ghost" size="sm" className="h-6 px-2" onClick={() => setBuilding(true)}>
                <RefreshCw className="h-3 w-3" /> Rebuild
              </Button>
              <Button
                variant="ghost"
                size="icon"
                className="h-6 w-6"
                aria-label="Delete this version"
                onClick={() => topics.selectedId !== null && void topics.remove(topics.selectedId)}
              >
                <Trash2 className="h-3 w-3" />
              </Button>
            </div>
          )}

          <SearchBox onResults={onSearchResults} onOpen={setOpenId} />
          {matchIds && (
            <span className="text-xs text-muted-foreground">
              {visible.length} matching chat{visible.length === 1 ? "" : "s"}
            </span>
          )}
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

        {showBuilder ? (
          <div className="flex h-full items-center justify-center p-6 pt-16">
            <TopicBuilder
              providers={providers}
              conversationCount={convs.length}
              onBuilt={(id) => {
                setBuilding(false);
                void topics.reload(id);
              }}
              onCancel={topics.set ? () => setBuilding(false) : undefined}
            />
          </div>
        ) : (
          <DropHint.Provider value={dragFrom}>
            <ReactFlow
              key={view + (topics.selectedId ?? "")}
              nodes={flowNodes}
              edges={edges}
              onNodesChange={onNodesChange}
              nodeTypes={nodeTypes}
              onNodeDragStart={(_, n) => {
                setDraggingTopic(!!n.data.g.topic);
                const conv = convs.find((c) => c.id === n.data.g.conversationId);
                if (transferring && conv) setDragFrom(conv.source);
              }}
              onNodeDragStop={(e, n) => {
                setDraggingTopic(false);
                setDragFrom(null);
                const point = "changedTouches" in e ? e.changedTouches[0] : e;
                if (!point) return;
                const under = document.elementsFromPoint(point.clientX, point.clientY);
                const g = n.data.g;

                // Transfer mode: a chat dropped on another app's hub is carried over there.
                if (transferring && g.conversationId !== undefined) {
                  const hub = under.find(
                    (el) =>
                      el instanceof HTMLElement &&
                      el.classList.contains("react-flow__node") &&
                      hubSource(el.dataset.id),
                  ) as HTMLElement | undefined;
                  const target = hubSource(hub?.dataset.id);
                  const conv = convs.find((c) => c.id === g.conversationId);
                  setFlowNodes(nodes); // the chat goes back to its place; the copy appears under the target
                  if (target && conv && target !== conv.source) {
                    setOpenId(null);
                    setCarry({ conversationId: conv.id, target });
                  }
                  return;
                }

                const topic = g.topic;
                if (!topic) return;
                // Dropped on one of the "send to app" targets?
                const hit = under.find((el) => el instanceof HTMLElement && el.dataset.dropTarget);
                const target = (hit as HTMLElement | undefined)?.dataset.dropTarget as TransferTarget | undefined;
                if (target) setTransfer({ topic, target });
              }}
              onNodeClick={(_, n) => {
                const g = n.data.g;
                // a carried-over copy opens the chat with the "continue in <app>" steps
                setOpenIn(g.copiedFrom ? hubSource(`hub-${n.id.slice(n.id.indexOf("-") + 1)}`) : null);
                if (g.conversationId !== undefined) setOpenId(g.conversationId);
                else if (g.topic) setOpenTopic(g.topic);
              }}
              fitView
              minZoom={0.05}
              maxZoom={2.5}
              // Touchpad: two-finger swipe pans, pinch zooms (it arrives as ctrl+wheel;
              // the window enables pinch and zoomGuard stops it zooming the whole UI).
              // Mouse: Ctrl+wheel zooms, drag pans. ZoomBar adds buttons, a slider
              // and Ctrl +/-/0 for anyone whose gestures don't arrive.
              panOnScroll
              zoomOnScroll={false}
              zoomOnPinch
              panOnDrag
              zoomOnDoubleClick
            >
              <Background gap={24} />
              <ZoomBar />
              <MiniMap pannable zoomable nodeColor={(n) => (n.data as { g: GraphNode }).g.color} />
            </ReactFlow>
          </DropHint.Provider>
        )}
        {transferring && !carry && (
          <div className="absolute left-1/2 top-16 z-10 -translate-x-1/2 rounded-md border border-primary/40 bg-card/95 px-3 py-2 text-xs shadow-sm">
            Drag a chat onto another app to carry it over. It stays in its own app too.
          </div>
        )}
        {view === "topic" && !showBuilder && topics.set && (
          <div
            className="absolute right-4 top-16 z-10 w-48 space-y-1.5 rounded-md border border-border bg-card/95 p-2 text-xs shadow-sm"
            aria-label="Send a topic to an app"
          >
            <p className="text-muted-foreground">Drag a topic here to send its memories:</p>
            {TRANSFER_TARGETS.map((t) => (
              <div
                key={t.id}
                data-drop-target={t.id}
                className={cn(
                  "rounded-md border border-dashed border-border px-2 py-2 transition-colors",
                  draggingTopic && "border-primary bg-accent",
                )}
              >
                <span className="font-medium">{t.label}</span> <span className="text-muted-foreground">· {t.hint}</span>
              </div>
            ))}
          </div>
        )}
        {bounds && !showBuilder && (
          <div className="absolute bottom-4 left-1/2 z-10 -translate-x-1/2">
            <TimelineSlider
              bounds={bounds}
              value={cutoff}
              onChange={setCutoff}
              shown={visible.length}
              total={convs.length}
            />
          </div>
        )}
      </div>
      {openTopic && openId === null && (
        <TopicPanel
          name={openTopic}
          description={topics.set?.topics.find((t) => t.name === openTopic)?.description ?? ""}
          members={topicMembers}
          onOpen={setOpenId}
          onClose={() => setOpenTopic(null)}
        />
      )}
      {transfer && (
        <TransferDialog
          topic={transfer.topic}
          target={transfer.target}
          conversationIds={topics.set?.topics.find((t) => t.name === transfer.topic)?.conversationIds ?? []}
          onClose={() => setTransfer(null)}
        />
      )}
      {carry && (
        <CarryPanel
          conv={convs.find((c) => c.id === carry.conversationId)}
          target={carry.target}
          providers={providers}
          onClose={() => setCarry(null)}
          onDone={(prompt) => saveLinks(addLink(savedLinks, { ...carry, at: new Date().toISOString(), prompt }, convs))}
          onContinue={(prompt, providerId) => onHandoff?.(prompt, providerId)}
        />
      )}
      {openId !== null && !carry && (
        <ConversationPanel
          conv={convs.find((c) => c.id === openId)}
          carriedTo={links.filter((l) => l.conversationId === openId)}
          openIn={openIn}
          onOpenIn={setOpenIn}
          onUnlink={(target) => saveLinks(removeLink(savedLinks, openId, target))}
          onClose={() => setOpenId(null)}
          onForgotten={() => {
            setOpenId(null);
            setReloadKey((k) => k + 1);
          }}
          providers={providers}
          onHandoff={onHandoff}
        />
      )}
    </div>
  );
}

function TopicPanel({
  name,
  description,
  members,
  onOpen,
  onClose,
}: {
  name: string;
  description: string;
  members: ConversationSummary[];
  onOpen: (id: number) => void;
  onClose: () => void;
}) {
  return (
    <Card className="m-3 flex w-[360px] shrink-0 flex-col overflow-hidden" aria-label="Topic">
      <header className="flex items-start gap-2 border-b border-border p-4">
        <div className="min-w-0 flex-1">
          <h2 className="font-semibold">{name}</h2>
          {description && <p className="mt-1 text-xs text-muted-foreground">{description}</p>}
          <p className="mt-1 text-xs text-muted-foreground">
            {members.length} chat{members.length === 1 ? "" : "s"}
          </p>
        </div>
        <Button variant="ghost" size="icon" onClick={onClose} aria-label="Close">
          <X className="h-4 w-4" />
        </Button>
      </header>
      <ul className="flex-1 space-y-1 overflow-y-auto p-2">
        {members.map((c) => (
          <li key={c.id}>
            <button
              className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent"
              onClick={() => onOpen(c.id)}
            >
              <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: SOURCE_COLORS[c.source] }} />
              <span className="flex-1 truncate">{c.title}</span>
              <span className="text-[10px] text-muted-foreground">{c.updatedAt.slice(0, 10)}</span>
            </button>
          </li>
        ))}
      </ul>
    </Card>
  );
}

/** Side panel after a chat is dropped on another app: summarize it, then continue or copy it there. */
export function CarryPanel({
  conv,
  target,
  providers,
  onClose,
  onDone,
  onContinue,
}: {
  conv?: ConversationSummary;
  target: Source;
  providers: ProviderInfo[];
  onClose: () => void;
  onDone: (prompt: string) => void;
  onContinue: (prompt: string, providerId?: string) => void;
}) {
  const [messages, setMessages] = useState<Message[] | null>(null);
  useEffect(() => {
    setMessages(null);
    if (conv) api.getMessages(conv.id).then(setMessages, () => setMessages([]));
  }, [conv]);
  if (!conv) return null;
  return (
    <Card className="m-3 flex w-[420px] shrink-0 flex-col overflow-hidden" aria-label="Carry over">
      <header className="border-b border-border p-4">
        <h2 className="font-semibold leading-snug">{conv.title}</h2>
        <p className="mt-1 text-xs text-muted-foreground">
          {SOURCE_LABELS[conv.source]} → {SOURCE_LABELS[target]}. The chat stays in {SOURCE_LABELS[conv.source]} and
          also shows under {SOURCE_LABELS[target]} in the graph.
        </p>
      </header>
      {messages === null ? (
        <div className="p-4">
          <Spinner />
        </div>
      ) : messages.length === 0 ? (
        <p className="p-4 text-sm text-muted-foreground">This chat has no messages to carry over.</p>
      ) : (
        <HandoffDialog
          conv={conv}
          messages={messages}
          providers={providers}
          target={{ label: SOURCE_LABELS[target], providerId: CONTINUE_PROVIDER[target] }}
          onClose={onClose}
          onDone={onDone}
          onContinue={onContinue}
        />
      )}
    </Card>
  );
}

export function ConversationPanel({
  conv,
  onClose,
  onForgotten,
  providers = [],
  onHandoff,
  carriedTo = [],
  openIn = null,
  onOpenIn,
  onUnlink,
}: {
  conv?: ConversationSummary;
  onClose: () => void;
  onForgotten: () => void;
  providers?: ProviderInfo[];
  onHandoff?: (prompt: string, providerId?: string) => void;
  /** Apps this chat was carried over to from the graph. */
  carriedTo?: ChatLink[];
  /** App whose "continue there" steps are shown. */
  openIn?: Source | null;
  onOpenIn?: (target: Source | null) => void;
  onUnlink?: (target: Source) => void;
}) {
  const [handoff, setHandoff] = useState(false);
  const [messages, setMessages] = useState<Message[] | null>(null);
  const [confirmForget, setConfirmForget] = useState(false);
  const [forgetError, setForgetError] = useState<string | null>(null);
  const forget = async () => {
    try {
      await api.forgetConversation(conv!.id);
      onForgotten();
    } catch (err) {
      setForgetError(errorMessage(err));
    }
  };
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
          {carriedTo.length > 0 && (
            <div className="mt-1.5 flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
              Also under:
              {carriedTo.map(({ target: t }) => (
                <span key={t} className="inline-flex items-center gap-1 rounded-full border border-border px-2 py-0.5">
                  <button
                    className="hover:text-foreground hover:underline"
                    title={`How to continue it in ${SOURCE_LABELS[t]}`}
                    onClick={() => onOpenIn?.(openIn === t ? null : t)}
                  >
                    {SOURCE_LABELS[t]} ↗
                  </button>
                  {onUnlink && (
                    <button
                      aria-label={`Remove from ${SOURCE_LABELS[t]}`}
                      title={`Remove from ${SOURCE_LABELS[t]} in the graph`}
                      onClick={() => onUnlink(t)}
                    >
                      <X className="h-3 w-3" />
                    </button>
                  )}
                </span>
              ))}
            </div>
          )}
        </div>
        {onHandoff && (
          <Button
            variant="ghost"
            size="icon"
            onClick={() => setHandoff((h) => !h)}
            aria-label="Continue with another model"
            title="Continue with another model"
            disabled={!messages?.length}
          >
            <ArrowRightLeft className="h-4 w-4" />
          </Button>
        )}
        <Button
          variant="ghost"
          size="icon"
          onClick={() => setConfirmForget(true)}
          aria-label="Forget this chat"
          title="Forget this chat"
        >
          <Trash2 className="h-4 w-4" />
        </Button>
        <Button variant="ghost" size="icon" onClick={onClose} aria-label="Close">
          <X className="h-4 w-4" />
        </Button>
      </header>
      {openIn && carriedTo.some((l) => l.target === openIn) && (
        <OpenInApp conv={conv} link={carriedTo.find((l) => l.target === openIn)!} onClose={() => onOpenIn?.(null)} />
      )}
      {handoff && onHandoff && messages && (
        <HandoffDialog
          conv={conv}
          messages={messages}
          providers={providers}
          onClose={() => setHandoff(false)}
          onContinue={onHandoff}
        />
      )}
      {confirmForget && (
        <div
          role="alertdialog"
          aria-label="Forget this chat?"
          className="space-y-2 border-b border-border bg-red-500/10 p-4 text-sm"
        >
          <p className="font-medium">Forget this chat?</p>
          <p className="text-xs text-muted-foreground">
            Removes it from Carryover: the graph, search, topics and future imports. The original file in{" "}
            {SOURCE_LABELS[conv.source]} is not touched. This can't be undone here.
          </p>
          {forgetError && <p className="text-xs text-destructive">{forgetError}</p>}
          <div className="flex gap-2">
            <Button variant="destructive" size="sm" onClick={() => void forget()}>
              Forget
            </Button>
            <Button variant="outline" size="sm" onClick={() => setConfirmForget(false)}>
              Cancel
            </Button>
          </div>
        </div>
      )}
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
