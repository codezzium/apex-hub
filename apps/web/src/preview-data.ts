import type { ItemLike } from "@apex-hub/core-transcript";
import type { AnswerDetail, ChatSession } from "@apex-hub/web-chat";
import type { SidebarSession } from "@apex-hub/web-sidebar";

export const PERMISSION_ID = "req-commit";
export const AGENT_PERMISSION_ID = "req-coverage";
export const QUESTION_ID = "req-question";
export const PLAN_ID = "req-plan";

let seq = 0;

function item(kind: string, payload: object, extra: Partial<ItemLike> = {}): ItemLike {
  seq += 1;
  return {
    seq,
    ts: 0,
    kind,
    subtype: null,
    lane: "main",
    visible: kind !== "system",
    payload: JSON.stringify(payload),
    ...extra,
  };
}

export function userItem(text: string): ItemLike {
  return item("user_input", { type: "user", message: { role: "user", content: [{ type: "text", text }] } });
}

export function assistantText(text: string): ItemLike {
  return item("assistant", {
    type: "assistant",
    message: { content: [{ type: "text", text }] },
    parent_tool_use_id: null,
  });
}

function tool(id: string, name: string, input: object): ItemLike {
  return item("assistant", {
    type: "assistant",
    message: { content: [{ type: "tool_use", id, name, input }] },
    parent_tool_use_id: null,
  });
}

export function toolResult(id: string, text: string, isError = false): ItemLike {
  return item("user", {
    type: "user",
    message: { content: [{ type: "tool_result", tool_use_id: id, content: text, is_error: isError }] },
  });
}

export function resultItem(durationMs: number, costUsd: number, ok = true): ItemLike {
  return item("result", {
    type: "result",
    is_error: !ok,
    duration_ms: durationMs,
    total_cost_usd: costUsd,
    terminal_reason: ok ? "completed" : "aborted_streaming",
  });
}

export function toolUse(id: string, name: string, input: object): ItemLike {
  return tool(id, name, input);
}

export function previewItems(): ItemLike[] {
  seq = 0;
  return [
    userItem(
      "Ödeme sayfasında toplam tutar yanlış hesaplanıyor, indirimli ürünlerde fazla çıkıyor. Bakar mısın?",
    ),
    item("assistant", {
      type: "assistant",
      message: {
        content: [
          {
            type: "thinking",
            thinking: "Toplam hesabı muhtemelen sepet modülünde. Önce kullanıldığı yerleri bulayım.",
          },
        ],
      },
      parent_tool_use_id: null,
    }),
    assistantText("Önce sepet toplamının nerede hesaplandığına bakıyorum."),
    tool("t1", "Grep", { pattern: "calculateTotal", path: "src" }),
    toolResult("t1", "src/cart/total.ts:12\nsrc/checkout/summary.tsx:48"),
    tool("t2", "Read", { file_path: "src/cart/total.ts" }),
    toolResult(
      "t2",
      "export function calculateTotal(subtotal: number, discount: number, vat: number) {\n  return subtotal * (1 + vat) - discount;\n}",
    ),
    assistantText(
      "Sorunu buldum: indirim, KDV eklendikten **sonra** düşülüyor. Bu yüzden indirimli ürünlerde KDV fazladan hesaplanıyor.\n\nDoğrusu indirimi önce düşmek:\n\n```ts\nexport function calculateTotal(subtotal: number, discount: number, vat: number) {\n  return (subtotal - discount) * (1 + vat);\n}\n```\n\nDüzeltmeyi yapıp testleri çalıştırıyorum.",
    ),
    tool("t3", "Edit", {
      file_path: "src/cart/total.ts",
      old_string: "subtotal * (1 + vat) - discount",
      new_string: "(subtotal - discount) * (1 + vat)",
    }),
    toolResult("t3", "The file src/cart/total.ts has been updated."),
    tool("t4", "Bash", { command: "bun test src/cart" }),
    toolResult(
      "t4",
      "src/cart/total.test.ts:\n✓ indirim KDV'den önce düşülür\n✓ indirimsiz toplam değişmez\n\n 14 pass\n 0 fail",
    ),
    assistantText(
      "Düzelttim, testler geçti.\n\n- İndirim artık KDV'den önce düşülüyor.\n- `total.test.ts` dosyasına iki test ekledim: indirimli ve indirimsiz sepet.\n- Ödeme özetindeki gösterim aynı fonksiyonu kullandığı için orada ayrıca değişiklik gerekmedi.",
    ),
    resultItem(48_200, 0.214),
    userItem("Teşekkürler. Değişiklikleri commit eder misin?"),
    item("control_request", {
      type: "control_request",
      request_id: PERMISSION_ID,
      request: {
        subtype: "can_use_tool",
        tool_name: "Bash",
        input: {
          command: 'git add src/cart && git commit -m "Fix cart total: apply discount before VAT"',
          description: "Commit the fix",
        },
      },
    }),
  ];
}

function system(subtype: string, fields: object, ts = 0): ItemLike {
  return item("system", { type: "system", subtype, ...fields }, { subtype, ts });
}

function subTool(parent: string, id: string, name: string, input: object): ItemLike {
  return item(
    "assistant",
    {
      type: "assistant",
      message: { content: [{ type: "tool_use", id, name, input }] },
      parent_tool_use_id: parent,
    },
    { lane: "sub" },
  );
}

function subResult(parent: string, id: string, text: string): ItemLike {
  return item(
    "user",
    {
      type: "user",
      message: { content: [{ type: "tool_result", tool_use_id: id, content: text, is_error: false }] },
      parent_tool_use_id: parent,
    },
    { lane: "sub" },
  );
}

export function permissionAnswer(requestId: string, allow: boolean, detail: AnswerDetail = {}): ItemLike {
  return item("notice", { requestId, allow, ...detail }, { subtype: "permission_answer", visible: false });
}

function request(id: string, name: string, input: object): ItemLike {
  return item("control_request", {
    type: "control_request",
    request_id: id,
    request: { subtype: "can_use_tool", tool_name: name, input },
  });
}

export function questionItems(): ItemLike[] {
  return [
    userItem("Kargo takibini siparişler sayfasına eklemek istiyorum. Önce soracakların varsa sor."),
    assistantText("Koda baktım. Başlamadan önce iki şeyi bilmem gerekiyor."),
    request(QUESTION_ID, "AskUserQuestion", {
      questions: [
        {
          question: "Kargo durumu ne sıklıkla güncellensin?",
          header: "Güncelleme",
          multiSelect: false,
          options: [
            {
              label: "Sayfa açılınca (Önerilen)",
              description: "Sipariş açıldığında sorulur, arka planda iş çalışmaz.",
            },
            {
              label: "15 dakikada bir",
              description: "Arka planda çalışan bir görev bütün açık siparişleri tarar.",
            },
            {
              label: "Kargo firması haber versin",
              description: "Webhook gerekir; her firma desteklemiyor.",
            },
          ],
        },
        {
          question: "Hangi kargo firmaları desteklensin?",
          header: "Firmalar",
          multiSelect: true,
          options: [
            { label: "Yurtiçi Kargo", description: "API anahtarı ayarlarda zaten var." },
            { label: "Aras Kargo", description: "Yeni bir API anahtarı gerekir." },
            { label: "PTT Kargo", description: "" },
          ],
        },
      ],
    }),
  ];
}

const PLAN = `## Amaç

Siparişler sayfasında her siparişin kargo durumu görünsün.

## Adımlar

1. \`shipments\` tablosuna \`carrier\`, \`tracking_no\` ve \`status\` alanlarını ekle.
2. Kargo firmaları için ortak bir arayüz yaz: \`fetchStatus(trackingNo)\`.
3. Yurtiçi Kargo ve Aras Kargo uygulamalarını yaz, cevapları testlerde sahte veriyle dene.
4. Sipariş sayfasında durumu göster; cevap gelene kadar son bilinen durum kalsın.

| Firma | API | Durum |
| --- | --- | --- |
| Yurtiçi Kargo | SOAP | anahtar hazır |
| Aras Kargo | REST | anahtar gerekiyor |

\`\`\`ts
export interface Carrier {
  readonly name: string;
  fetchStatus(trackingNo: string): Promise<ShipmentStatus>;
}
\`\`\`

## Riskler

- Aras Kargo dakikada 60 isteğe izin veriyor; cevaplar 5 dakika saklanacak.
- Eski siparişlerde takip numarası yok, orada satır hiç görünmeyecek.

## Kontrol

- \`bun test src/shipping\`
- Sipariş sayfasını telefonda ve masaüstünde aç, durumun yer değiştirmeden geldiğine bak.
- Hatalı takip numarasında sayfanın çalışmaya devam ettiğini gör.
`;

export function planItems(): ItemLike[] {
  return [
    assistantText("Cevaplara göre planı hazırladım."),
    request(PLAN_ID, "ExitPlanMode", { plan: PLAN, planFilePath: "/home/dev/.claude/plans/kargo.md" }),
  ];
}

export function agentItems(now: number): ItemLike[] {
  return [
    userItem("Testleri arka planda çalıştır, Lighthouse ölçümünü başlat, bu arada API belgesini güncelle."),
    tool("ag-tests", "Agent", {
      description: "Tüm testleri çalıştır",
      subagent_type: "general-purpose",
      prompt: "Bütün test takımını çalıştır, kırılan testleri raporla.",
      run_in_background: true,
    }),
    system(
      "task_started",
      {
        task_id: "a-tests",
        tool_use_id: "ag-tests",
        description: "Tüm testleri çalıştır",
        subagent_type: "general-purpose",
        prompt: "Bütün test takımını çalıştır, kırılan testleri raporla.",
        is_backgrounded: true,
        task_type: "local_agent",
      },
      now - 95_000,
    ),
    toolResult("ag-tests", "Async agent launched successfully."),
    tool("ag-light", "Agent", {
      description: "Lighthouse ölçümü",
      subagent_type: "general-purpose",
      prompt: "Lighthouse ölçümünü başlat, sonucu bekleme.",
      run_in_background: true,
    }),
    system(
      "task_started",
      {
        task_id: "a-light",
        tool_use_id: "ag-light",
        description: "Lighthouse ölçümü",
        subagent_type: "general-purpose",
        is_backgrounded: true,
        task_type: "local_agent",
      },
      now - 150_000,
    ),
    toolResult("ag-light", "Async agent launched successfully."),
    tool("sh-dev", "Bash", {
      command: "bun run dev",
      description: "Geliştirme sunucusu",
      run_in_background: true,
    }),
    system(
      "task_started",
      {
        task_id: "b-dev",
        tool_use_id: "sh-dev",
        description: "Geliştirme sunucusu",
        is_backgrounded: true,
        task_type: "local_bash",
      },
      now - 200_000,
    ),
    toolResult("sh-dev", "Command running in background with ID: b-dev."),
    tool("ag-docs", "Agent", {
      description: "API belgesini güncelle",
      subagent_type: "general-purpose",
      prompt: "docs/api.md dosyasını yeni uç noktalara göre güncelle.",
    }),
    system(
      "task_started",
      {
        task_id: "a-docs",
        tool_use_id: "ag-docs",
        description: "API belgesini güncelle",
        subagent_type: "general-purpose",
        is_backgrounded: false,
        task_type: "local_agent",
      },
      now - 80_000,
    ),
    subTool("ag-docs", "d1", "Read", { file_path: "docs/api.md" }),
    subResult("ag-docs", "d1", "# API"),
    subTool("ag-docs", "d2", "Grep", { pattern: "router\\.(get|post)", path: "src/routes" }),
    subResult("ag-docs", "d2", "src/routes/orders.ts:14"),
    subTool("ag-docs", "d3", "Edit", { file_path: "docs/api.md" }),
    item("control_request", {
      type: "control_request",
      request_id: "req-docs",
      request: {
        subtype: "can_use_tool",
        tool_name: "Edit",
        input: { file_path: "docs/api.md" },
        agent_id: "a-docs",
      },
    }),
    permissionAnswer("req-docs", true),
    subResult("ag-docs", "d3", "The file docs/api.md has been updated."),
    system("task_notification", {
      task_id: "a-docs",
      tool_use_id: "ag-docs",
      status: "completed",
      summary:
        "`docs/api.md` güncellendi: `/orders` ve `/orders/:id` uç noktaları eklendi, eski `/cart/checkout` kaldırıldı.",
      usage: { total_tokens: 18_400, tool_uses: 3, duration_ms: 41_000 },
    }),
    toolResult("ag-docs", "Done."),
    subTool("ag-light", "l1", "Bash", {
      command: "npx lighthouse http://localhost:3000 --output json",
      description: "Lighthouse",
      run_in_background: true,
    }),
    subResult("ag-light", "l1", "Command running in background with ID: b-light."),
    system("task_notification", {
      task_id: "a-light",
      tool_use_id: "ag-light",
      status: "completed",
      summary: "Ölçümü başlattım; bitince sonucu bildireceğim.",
      usage: { total_tokens: 6200, tool_uses: 1, duration_ms: 9000 },
    }),
    system("background_tasks_changed", { tasks: [], waiting_task_ids: ["a-light"] }),
    assistantText(
      "API belgesi güncellendi. Testler ve Lighthouse ölçümü arka planda sürüyor; bitince haber vereceğim.",
    ),
    resultItem(52_400, 0.118),
    subTool("ag-tests", "t1", "Bash", { command: "bun test", description: "Run tests" }),
    subResult("ag-tests", "t1", "212 pass, 2 fail"),
    subTool("ag-tests", "t2", "Bash", { command: "rm -rf coverage && bun test --coverage" }),
    system("task_progress", {
      task_id: "a-tests",
      tool_use_id: "ag-tests",
      description: "Running rm -rf coverage && bun test --coverage",
      usage: { total_tokens: 9100, tool_uses: 2, duration_ms: 60_000 },
    }),
    item("control_request", {
      type: "control_request",
      request_id: AGENT_PERMISSION_ID,
      request: {
        subtype: "can_use_tool",
        tool_name: "Bash",
        input: { command: "rm -rf coverage && bun test --coverage", description: "Coverage raporu" },
        decision_reason: "rm -rf siler; çalıştırmadan önce sorulur",
        agent_id: "a-tests",
      },
    }),
  ];
}

export function agentTasks(now: number): ChatSession["tasks"] {
  return [
    {
      taskId: "a-tests",
      type: "local_agent",
      description: "Tüm testleri çalıştır",
      owned: false,
      waiting: false,
      startedAt: now - 95_000,
      parentTaskId: null,
    },
    {
      taskId: "a-light",
      type: "local_agent",
      description: "Lighthouse ölçümü",
      owned: false,
      waiting: true,
      startedAt: now - 150_000,
      parentTaskId: null,
    },
    {
      taskId: "b-light",
      type: "local_bash",
      description: "npx lighthouse http://localhost:3000 --output json",
      owned: true,
      waiting: false,
      startedAt: now - 141_000,
      parentTaskId: "a-light",
    },
    {
      taskId: "b-dev",
      type: "local_bash",
      description: "Geliştirme sunucusu",
      owned: false,
      waiting: false,
      startedAt: now - 200_000,
      parentTaskId: null,
    },
  ];
}

export function withText(base: ItemLike, text: string): ItemLike {
  return {
    ...base,
    payload: JSON.stringify({
      type: "assistant",
      message: { content: [{ type: "text", text }] },
      parent_tool_use_id: null,
    }),
  };
}

const minute = 60_000;

interface PreviewFolder extends Pick<SidebarSession, "machine" | "cwd" | "grantId"> {
  readonly sessions: readonly Pick<
    SidebarSession,
    "id" | "title" | "gist" | "status" | "unread" | "looping" | "updatedAt"
  >[];
}

function previewFolders(now: number): readonly PreviewFolder[] {
  return [
    {
      cwd: "~/shop",
      grantId: "g-shop",
      machine: "dev-box",
      sessions: [
        {
          id: "s-cart",
          title: "Ödeme sayfasındaki toplam hatası",
          gist: "Commit için izin bekliyor",
          status: "waiting",
          unread: false,
          looping: false,
          updatedAt: now - 2 * minute,
        },
        {
          id: "s-agents",
          title: "Testler ve API belgesi",
          gist: "Ajan izin istiyor",
          status: "waiting",
          unread: false,
          looping: false,
          updatedAt: now - minute,
        },
        {
          id: "s-ask",
          title: "Kargo takibi",
          gist: "Claude soruyor",
          status: "waiting",
          unread: false,
          looping: false,
          updatedAt: now - 3 * minute,
        },
        {
          id: "s-sync",
          title: "Stok senkron döngüsü",
          gist: "Her 15 dakikada stokları güncelliyor",
          status: "busy",
          unread: true,
          looping: true,
          updatedAt: now - 5 * minute,
        },
        {
          id: "s-list",
          title: "Ürün listesi sayfalama",
          gist: "Sonsuz kaydırma eklendi",
          status: "ready",
          unread: false,
          looping: false,
          updatedAt: now - 130 * minute,
        },
      ],
    },
    {
      cwd: "~/infra",
      grantId: "g-infra",
      machine: "build-server",
      sessions: [
        {
          id: "s-image",
          title: "Docker imaj boyutunu küçült",
          gist: "",
          status: "stopped",
          unread: false,
          looping: false,
          updatedAt: now - 26 * 60 * minute,
        },
      ],
    },
    {
      cwd: "~/notes",
      grantId: "g-notes",
      machine: "laptop",
      sessions: [
        {
          id: "s-report",
          title: "Haftalık rapor taslağı",
          gist: "Taslak hazır, gözden geçirilebilir",
          status: "ready",
          unread: true,
          looping: false,
          updatedAt: now - 15 * minute,
        },
      ],
    },
  ];
}

export interface PreviewSessionInput {
  readonly id: string;
  readonly title: string;
  readonly machine: string;
  readonly cwd: string;
  readonly status: ChatSession["status"];
  readonly pending: ReadonlySet<string>;
  readonly thinking: ChatSession["thinking"];
  readonly context: number;
  readonly tasks?: ChatSession["tasks"];
  readonly permissionMode?: string;
}

const PREVIEW_MODELS: ChatSession["models"] = [
  {
    value: "opus",
    resolved: "claude-opus-5-5",
    label: "Opus",
    efforts: ["low", "medium", "high", "xhigh", "max"],
  },
  {
    value: "sonnet",
    resolved: "claude-sonnet-5-5",
    label: "Sonnet",
    efforts: ["low", "medium", "high", "xhigh", "max"],
  },
  {
    value: "haiku",
    resolved: "claude-haiku-5-5",
    label: "Haiku",
    efforts: ["low", "medium", "high", "xhigh", "max"],
  },
];

export function previewSession(input: PreviewSessionInput): ChatSession {
  return {
    ...input,
    context: { percent: input.context, used: input.context * 2000, max: 200_000 },
    tasks: input.tasks ?? [],
    compacting: false,
    model: null,
    effort: null,
    appliedModel: "claude-opus-5-5",
    appliedEffort: "high",
    models: PREVIEW_MODELS,
    ultracode: false,
    ultracodeAvailable: true,
    permissionMode: input.permissionMode ?? "default",
    fileMode: null,
    archived: false,
    account: null,
    limits: { text: "5 saat %42", title: "5 saat %42, 2 sa sonra sıfırlanır", level: "ok", windows: [] },
  };
}

export const previewRows = (now: number): readonly SidebarSession[] =>
  previewFolders(now).flatMap(({ sessions, ...place }) =>
    sessions.map((session) => ({
      ...session,
      ...place,
      createdAt: session.updatedAt,
      archived: false,
      pin: null,
    })),
  );
