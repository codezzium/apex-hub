import { projectOf } from "@apex-hub/machine-scripts";
import type { RemoteProcess, StreamHandlers } from "@apex-hub/machine-ssh";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const CHUNK = 16 * 1024;
const SLOW_MS = 2600;
const QUICK_MS = 150;

interface Talk {
  readonly folder: string;
  readonly startedIn?: string;
  readonly title?: string;
  readonly asked: string;
  readonly answered: string;
  readonly turns: number;
  readonly ago: number;
  readonly bytes: number;
}

const SHOP = "/home/dev/projects/shop";
const TALKS: readonly Talk[] = [
  {
    folder: SHOP,
    title: "Kargo ücreti hesabı",
    asked: "Kargo ücretini sepette göster, 500 TL üstü ücretsiz olsun.",
    answered: "Kargo satırı eklendi; **500 TL** ve üstünde `0,00 TL` yazıyor.",
    turns: 3,
    ago: 4 * MINUTE,
    bytes: 412_000,
  },
  {
    folder: SHOP,
    title: "Ödeme sayfasındaki yavaşlık",
    asked: "Ödeme sayfası neden 3 saniyede açılıyor, ölçüp düzeltir misin?",
    answered: "Sorgu sayısı 48'den 3'e indi; sayfa artık 280 ms'de açılıyor.",
    turns: 60,
    ago: 26 * 60 * MINUTE,
    bytes: 38_400_000,
  },
  {
    folder: SHOP,
    startedIn: "/home/dev/old/magaza-sitesi",
    title: "Türkçe arama sonuçları",
    asked: "ı ve i harfleri aramada karışıyor.",
    answered: "Arama artık Türkçe kurallarla küçültüyor.",
    turns: 5,
    ago: 3 * DAY,
    bytes: 1_240_000,
  },
  {
    folder: SHOP,
    asked:
      "Şu uzun hatayı okuyup nedenini bulur musun: TypeError: Cannot read properties of undefined (reading 'total') at CartSummary (src/cart/summary.tsx:48:17) at renderWithHooks",
    answered: "Sepet boşken `total` okunuyordu; koruma eklendi.",
    turns: 1,
    ago: 12 * DAY,
    bytes: 86_000,
  },
  ...Array.from(
    { length: 24 },
    (_, index): Talk => ({
      folder: SHOP,
      title: `Küçük düzeltme ${index + 1}`,
      asked: `${index + 1}. maddeyi de düzelt.`,
      answered: "Düzeltildi.",
      turns: 2,
      ago: (13 + index) * DAY,
      bytes: 54_000 + index * 3100,
    }),
  ),
  {
    folder: "/home/dev/projects/api",
    title: "Göç dosyalarını sadeleştir",
    asked: "Göçleri tek dosyada toplayabilir miyiz?",
    answered: "Toplanabilir, ama canlıdaki kayıtlar yüzünden önerilmez.",
    turns: 4,
    ago: 2 * DAY,
    bytes: 890_000,
  },
];

const idOf = (index: number): string => `9a57c0de-0000-4000-8000-${String(index + 1).padStart(12, "0")}`;
const fileOf = (talk: Talk, index: number): string => `./${projectOf(talk.folder)}/${idOf(index)}.jsonl`;

export const PAST_IDS: readonly string[] = TALKS.map((_, index) => idOf(index));

export const isPastList = (command: string): boolean => command.includes("/apex-past");
export const isWholeRecord = (command: string): boolean => command.includes("/apex-whole");

export function pastAnswer(folder: string, home: string): string {
  const here = folder === "~" ? home : folder.startsWith("~/") ? `${home}/${folder.slice(2)}` : folder;
  const now = Math.floor(Date.now() / 1000);
  const shown = TALKS.flatMap((talk, index) =>
    here === "" || talk.folder === here ? [{ talk, file: fileOf(talk, index) }] : [],
  ).toSorted((a, b) => a.talk.ago - b.talk.ago);
  return [
    "/apex-past",
    `here ${here}`,
    `now ${now}`,
    `count ${shown.length}`,
    ...shown.map(({ talk, file }) => `${now - Math.round(talk.ago / 1000)} ${talk.bytes} ${file}`),
    "/folders",
    ...shown.map(({ talk, file }) => `${file}:"cwd":${JSON.stringify(talk.startedIn ?? talk.folder)}`),
    "/marks",
    ...shown.flatMap(({ talk, file }) => [
      `==> ${file} <==`,
      ...(talk.title === undefined ? [] : [JSON.stringify({ type: "ai-title", aiTitle: talk.title })]),
      JSON.stringify({ type: "last-prompt", lastPrompt: talk.asked }),
    ]),
    "",
    "/end",
    "",
  ].join("\n");
}

function wholeAnswer(id: string): string {
  const index = PAST_IDS.indexOf(id);
  const talk = TALKS[index];
  if (talk === undefined) {
    return "/apex-whole\nnone\n\n/end\n";
  }
  let parent: string | null = null;
  const lines = Array.from({ length: talk.turns }, (_, turn) => {
    const last = turn === talk.turns - 1;
    return ["a", "b"].map((kind) => {
      const uuid = `${kind}${String(turn).padStart(7, "0")}-0000-4000-8000-${id.slice(-12)}`;
      const text =
        kind === "a"
          ? last
            ? talk.asked
            : `${turn + 1}. adıma geç.`
          : last
            ? talk.answered
            : `${turn + 1}. adım bitti.`;
      const line = {
        parentUuid: parent,
        isSidechain: false,
        type: kind === "a" ? "user" : "assistant",
        message:
          kind === "a"
            ? { role: "user", content: text }
            : { id: uuid, role: "assistant", content: [{ type: "text", text }], stop_reason: "end_turn" },
        uuid,
        timestamp: new Date(Date.now() - talk.ago - (talk.turns - turn) * 2 * MINUTE).toISOString(),
      };
      parent = uuid;
      return JSON.stringify(line);
    });
  }).flat();
  return [
    "/apex-whole",
    `found ${Math.round(talk.ago / 1000)} ${talk.bytes}`,
    ...lines,
    ...(talk.title === undefined ? [] : [JSON.stringify({ type: "ai-title", aiTitle: talk.title })]),
    "",
    "/end",
    "",
  ].join("\n");
}

export function streamWhole(id: string, { onStdout }: StreamHandlers): RemoteProcess {
  const exit = { code: 0, signal: null, lost: false };
  const slow = (TALKS[PAST_IDS.indexOf(id)]?.bytes ?? 0) > 10_000_000;
  const done = Bun.sleep(slow ? SLOW_MS : QUICK_MS).then(() => {
    const bytes = new TextEncoder().encode(wholeAnswer(id));
    for (let at = 0; at < bytes.length; at += CHUNK) {
      onStdout?.(bytes.subarray(at, at + CHUNK));
    }
    return exit;
  });
  return {
    done,
    write: async () => undefined,
    end: () => undefined,
    signal: () => undefined,
    kill: async () => exit,
    resize: () => undefined,
  };
}
