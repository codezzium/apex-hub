import type { ItemLike } from "@apex-hub/core-transcript";
import type { AnswerDetail, ChatStatus } from "@apex-hub/web-chat";
import { ChatView } from "@apex-hub/web-chat";
import { type I18n, viewTransition } from "@apex-hub/web-kit";
import { DEFAULT_VIEW, Sidebar, type SidebarStatus } from "@apex-hub/web-sidebar";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import {
  AGENT_PERMISSION_ID,
  agentItems,
  agentTasks,
  assistantText,
  PERMISSION_ID,
  PLAN_ID,
  permissionAnswer,
  planItems,
  previewItems,
  previewRows,
  previewSession,
  QUESTION_ID,
  questionItems,
  resultItem,
  toolResult,
  toolUse,
  userItem,
  withText,
} from "./preview-data";
import { Workspace } from "./workspace";

const noop = (): void => undefined;

interface Reply {
  readonly tool?: { readonly name: string; readonly input: object; readonly output: string };
  readonly text: string;
  readonly costUsd: number;
}

const SEND_REPLY: Reply = {
  tool: {
    name: "Grep",
    input: { pattern: "calculateTotal", path: "src" },
    output: "src/cart/total.ts:12\nsrc/checkout/summary.tsx:48",
  },
  text: "Bu bir **örnek ekran**; arkasında gerçek Claude yok. Yine de akış gerçeğe yakın:\n\n- Araç satırı çalışırken mavi döner, bitince durur.\n- Cevap parça parça gelir, sonda imleç yanıp söner.\n- Tur bitince onay işareti çizilerek belirir.",
  costUsd: 0.012,
};

const ALLOW_REPLY: Reply = {
  tool: {
    name: "Bash",
    input: { command: 'git add src/cart && git commit -m "Fix cart total: apply discount before VAT"' },
    output:
      "[main 4f2a91c] Fix cart total: apply discount before VAT\n 2 files changed, 31 insertions(+), 2 deletions(-)",
  },
  text: "Commit ettim: `4f2a91c`. Push etmedim; istersen ederim.",
  costUsd: 0.031,
};

const DENY_REPLY: Reply = {
  text: "Tamam, commit etmiyorum. Değişiklikler çalışma alanında duruyor.",
  costUsd: 0.008,
};

const PLAN_REPLY: Reply = {
  tool: {
    name: "Bash",
    input: { command: "bun test src/shipping" },
    output: "src/shipping/carrier.test.ts:\n\n 9 pass\n 0 fail",
  },
  text: "Plana göre başladım: ortak arayüz ve Yurtiçi Kargo hazır, testler geçti.",
  costUsd: 0.044,
};

const CHANGES_REPLY: Reply = {
  text: "Tamam, planı buna göre değiştiriyorum.",
  costUsd: 0.006,
};

const PLAN_AFTER_MS = 900;

const CHAT_STATUS: Readonly<Record<SidebarStatus, ChatStatus>> = {
  ready: "ready",
  busy: "busy",
  background: "background",
  waiting: "waiting_answer",
  limited: "limited",
  stopped: "stopped",
  failed: "failed",
  offline: "offline",
  held: "message_waiting",
};

function chunks(text: string): string[] {
  const words = text.split(/(?<=\s)/);
  const parts: string[] = [];
  for (let index = 0; index < words.length; index += 2) {
    parts.push(words.slice(0, index + 2).join(""));
  }
  return parts;
}

export function PreviewApp({ i18n }: { readonly i18n: I18n }) {
  const now = useMemo(() => Date.now(), []);
  const [chats, setChats] = useState<Readonly<Record<string, readonly ItemLike[]>>>(() => ({
    "s-cart": previewItems(),
    "s-agents": agentItems(now),
    "s-ask": questionItems(),
  }));
  const [agentPending, setAgentPending] = useState<ReadonlySet<string>>(() => new Set([AGENT_PERMISSION_ID]));
  const [askPending, setAskPending] = useState<ReadonlySet<string>>(() => new Set([QUESTION_ID]));
  const [planning, setPlanning] = useState(true);
  const [stoppedTasks, setStoppedTasks] = useState<ReadonlySet<string>>(() => new Set());
  const [pending, setPending] = useState<ReadonlySet<string>>(() => new Set([PERMISSION_ID]));
  const [busy, setBusy] = useState<{ readonly id: string; readonly started: number } | null>(null);
  const [thinking, setThinking] = useState({ tokens: 0, seconds: 0 });
  const [context, setContext] = useState(34);
  const [current, setCurrent] = useState("s-cart");
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const timers = useRef<number[]>([]);

  const clearTimers = useCallback(() => {
    for (const timer of timers.current) {
      clearTimeout(timer);
    }
    timers.current = [];
  }, []);

  useEffect(() => clearTimers, [clearTimers]);

  useEffect(() => {
    if (busy === null) {
      return;
    }
    const timer = setInterval(() => {
      setThinking((value) => ({
        tokens: value.tokens + 30 + Math.round(Math.random() * 70),
        seconds: Math.floor((Date.now() - busy.started) / 1000),
      }));
    }, 120);
    return () => clearInterval(timer);
  }, [busy]);

  const append = useCallback((id: string, ...extra: ItemLike[]) => {
    setChats((all) => ({ ...all, [id]: [...(all[id] ?? []), ...extra] }));
  }, []);

  const replace = useCallback((id: string, next: ItemLike) => {
    setChats((all) => ({
      ...all,
      [id]: (all[id] ?? []).map((entry) => (entry.seq === next.seq ? next : entry)),
    }));
  }, []);

  const play = useCallback(
    (id: string, reply: Reply) => {
      clearTimers();
      const started = Date.now();
      setBusy({ id, started });
      setThinking({ tokens: 0, seconds: 0 });
      const steps: [number, () => void][] = [];
      let at = 700;
      if (reply.tool !== undefined) {
        const toolId = crypto.randomUUID();
        const call = toolUse(toolId, reply.tool.name, reply.tool.input);
        const done = toolResult(toolId, reply.tool.output);
        steps.push([at, () => append(id, call)]);
        at += 1300;
        steps.push([at, () => append(id, done)]);
        at += 450;
      }
      const base = assistantText("");
      const parts = chunks(reply.text);
      steps.push([at, () => append(id, withText(base, parts[0] ?? ""))]);
      parts.slice(1).forEach((part, index) => {
        steps.push([at + 45 * (index + 1), () => replace(id, withText(base, part))]);
      });
      at += 45 * parts.length + 500;
      const end = resultItem(at, reply.costUsd);
      steps.push([
        at,
        () => {
          append(id, end);
          setBusy(null);
          setContext((value) => Math.min(96, value + 4));
        },
      ]);
      timers.current = steps.map(([delay, run]) => window.setTimeout(run, delay));
    },
    [append, replace, clearTimers],
  );

  const onAnswer = useCallback(
    (requestId: string, allow: boolean, detail?: AnswerDetail) => {
      if (requestId === QUESTION_ID || requestId === PLAN_ID) {
        append("s-ask", permissionAnswer(requestId, allow, detail));
        setAskPending(new Set());
        if (requestId === PLAN_ID) {
          setPlanning(!allow);
          play("s-ask", allow ? PLAN_REPLY : CHANGES_REPLY);
          return;
        }
        window.setTimeout(() => {
          append("s-ask", ...planItems());
          setAskPending(new Set([PLAN_ID]));
        }, PLAN_AFTER_MS);
        return;
      }
      if (requestId === AGENT_PERMISSION_ID) {
        setAgentPending(new Set());
        append("s-agents", permissionAnswer(requestId, allow));
        return;
      }
      setPending((set) => new Set([...set].filter((entry) => entry !== requestId)));
      play(current, allow ? ALLOW_REPLY : DENY_REPLY);
    },
    [append, current, play],
  );

  const onSend = useCallback(
    (text: string) => {
      append(current, userItem(text));
      play(current, SEND_REPLY);
    },
    [append, current, play],
  );

  const onInterrupt = useCallback(() => {
    if (busy === null) {
      return;
    }
    clearTimers();
    append(busy.id, resultItem(Date.now() - busy.started, 0.004, false));
    setBusy(null);
  }, [append, busy, clearTimers]);

  const live = (id: string, fallback: SidebarStatus): SidebarStatus => {
    if (busy?.id === id) {
      return "busy";
    }
    if (id === "s-cart") {
      return pending.size > 0 ? "waiting" : "ready";
    }
    if (id === "s-ask") {
      return askPending.size > 0 ? "waiting" : "ready";
    }
    if (id === "s-agents") {
      return agentPending.size > 0 ? "waiting" : "background";
    }
    return fallback;
  };

  const rows = previewRows(now).map((entry) => ({
    ...entry,
    status: live(entry.id, entry.status),
    gist: entry.id === "s-cart" && pending.size === 0 ? "Düzeltme hazır" : entry.gist,
  }));
  const selected = rows.find((entry) => entry.id === current);
  const session = previewSession({
    id: current,
    title: selected?.title ?? "",
    machine: selected?.machine ?? "",
    cwd: selected?.cwd ?? "",
    status: CHAT_STATUS[selected?.status ?? "ready"],
    pending: new Set([...pending, ...agentPending, ...askPending]),
    ...(current === "s-ask" && planning ? { permissionMode: "plan" } : {}),
    thinking: busy?.id === current ? thinking : null,
    context: current === "s-cart" ? context : 12,
    tasks:
      current === "s-agents"
        ? agentTasks(now).filter(
            (task) => !stoppedTasks.has(task.taskId) && !stoppedTasks.has(task.parentTaskId ?? ""),
          )
        : [],
  });

  return (
    <Workspace
      sidebar={
        sidebarOpen ? (
          <Sidebar
            i18n={i18n}
            sessions={rows}
            currentId={current}
            live={true}
            now={now}
            view={DEFAULT_VIEW}
            onView={noop}
            onSelect={(id) => viewTransition(() => flushSync(() => setCurrent(id)))}
            onNew={() => undefined}
          />
        ) : null
      }
    >
      <ChatView
        i18n={i18n}
        session={session}
        items={chats[current] ?? []}
        loaded={true}
        older="none"
        onLoadOlder={noop}
        onSend={onSend}
        onInterrupt={onInterrupt}
        onStop={() => undefined}
        onAnswer={onAnswer}
        onStopTask={(taskId) => {
          window.setTimeout(() => setStoppedTasks((set) => new Set([...set, taskId])), 600);
        }}
        onToggleSidebar={() => viewTransition(() => flushSync(() => setSidebarOpen(!sidebarOpen)))}
        onOptions={noop}
        onRename={noop}
        onArchive={noop}
        onDelete={noop}
        onAccount={noop}
      />
    </Workspace>
  );
}
