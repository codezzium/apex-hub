import type { Transport } from "@apex-hub/machine-ssh";
import { stubTransport } from "@apex-hub/machine-ssh/testing";
import { FILE_EXIT, FileMachine } from "@apex-hub/server-attachments/testing";
import { DiskOfFiles, readsFile } from "@apex-hub/server-files/testing";
import {
  commitAnswer,
  entriesAnswer,
  listingAnswer,
  logAnswer,
  patchAnswer,
  reposAnswer,
  worktreeAnswer,
} from "./changes";
import { isPastList, isWholeRecord, pastAnswer, streamWhole } from "./past";
import { samplePicture } from "./samples";

const TREE: Readonly<Record<string, readonly string[]>> = {
  "/": ["bin", "etc", "home", "opt", "root", "srv", "tmp", "usr", "var"],
  "/home": ["dev"],
  "/home/dev": [".cache", ".config", ".ssh", "Downloads", "notes", "projects"],
  "/home/dev/notes": ["gone-fail"],
  "/home/dev/projects": ["api", "infra", "landing-page", "mobile-app", "shop"],
  "/home/dev/projects/shop": [".git", "docs", "node_modules", "src", "tests"],
  "/home/dev/projects/shop/src": ["components", "pages", "styles"],
  "/home/dev/projects/api": [".git", "app", "migrations"],
  "/srv": ["infra", "backups"],
  "/srv/infra": ["ansible", "terraform"],
  "/home/dev/Downloads": Array.from(
    { length: 60 },
    (_, index) => `batch-${String(index + 1).padStart(2, "0")}`,
  ),
};
const DENIED: ReadonlySet<string> = new Set(["/root"]);
const HOME = "/home/dev";
const ANSWER_MS = 120;

function argument(command: string): string {
  const match = /apex '((?:[^']|'\\'')*)'$/.exec(command);
  return match?.[1]?.replaceAll(`'\\''`, "'") ?? "";
}

const argumentsOf = (command: string): string[] =>
  [...command.slice(command.lastIndexOf("' apex ") + 7).matchAll(/'((?:[^']|'\\'')*)'/g)].map(
    ([, text = ""]) => text.replaceAll(`'\\''`, "'"),
  );

function listing(requested: string): string {
  const wanted =
    requested === "~" ? HOME : requested.startsWith("~/") ? `${HOME}/${requested.slice(2)}` : requested;
  const exists = (path: string): boolean =>
    path === "/" ||
    DENIED.has(path) ||
    (() => {
      const cut = path.lastIndexOf("/");
      const parent = cut <= 0 ? "/" : path.slice(0, cut);
      return TREE[parent]?.includes(path.slice(cut + 1)) === true;
    })();
  let path = wanted.replace(/\/+$/, "") || "/";
  while (!exists(path)) {
    const cut = path.lastIndexOf("/");
    path = cut <= 0 ? "/" : path.slice(0, cut);
  }
  const status = DENIED.has(path) ? "denied" : path === (wanted.replace(/\/+$/, "") || "/") ? "ok" : "moved";
  const names = status === "denied" ? [] : (TREE[path] ?? []);
  return ["/apex-folders", HOME, status, path, ...names, "/end", String(names.length), ""].join("\0");
}

const answer = (stdout: string) => ({ code: 0, signal: null, lost: false, stdout, stderr: "" });

let task = "prepare";

export function fakeDisk(): FileMachine {
  const disk = new FileMachine();
  disk.home = HOME;
  disk.delayMs = ANSWER_MS;
  disk.exitCodeFor = (name) => (/fail/i.test(name) ? FILE_EXIT.diskFull : null);
  return disk;
}

const PLAN = `# Ödeme planı

Kart ödemesi **iki adımda** açılır. Hesap [toplamda](../src/cart/total.ts#L3) yapılır, ayar \`.env\` dosyasındadır.

| Adım | Dosya | Durum |
| --- | --- | --- |
| Toplam | \`src/cart/total.ts\` | hazır |
| İndirim | \`src/cart/discount.ts\` | sırada |

1. Eski fiyatlar silinir.
2. İndirim eklenir.
`;

function fakeFiles(): DiskOfFiles {
  const files = new DiskOfFiles();
  const shop = `${HOME}/projects/shop`;
  files.home = HOME;
  files.delayMs = ANSWER_MS;
  files.put(`${shop}/docs/ödeme planı.md`, PLAN);
  files.put(
    `${shop}/src/cart/total.ts`,
    [
      'import { round } from "./money";',
      "",
      "export function total(items) {",
      ...Array.from({ length: 120 }, (_, index) => `  // step ${index + 1}`),
      "  return round(items.length);",
      "}",
      "",
    ].join("\n"),
  );
  files.put(`${shop}/docs/çizim.png`, samplePicture(640, 360));
  files.put(`${shop}/docs/fiyatlar.xlsx`, new Uint8Array([0x50, 0x4b, 3, 4, 0, 0, 0, 0]));
  files.answers.set(`${shop}/src/cart`, "folder");
  return files;
}

export interface ToldRecord {
  readonly known: readonly string[];
  readonly wentOut: number;
}

function outsideAnswer(claudeId: string, { known, wentOut }: ToldRecord): string {
  const name = (kind: string, time: number): string =>
    `${kind}${String(time).padStart(7, "0")}-0000-4000-8000-${claudeId.slice(-12)}`;
  const at = (minutesAgo: number): string => new Date(Date.now() - minutesAgo * 60_000).toISOString();
  const turns = [
    ["a", "Sepetteki indirimi terminalden düzelttim, testleri çalıştırır mısın?", 9],
    ["b", "Testler geçti. İndirim artık **toplamdan sonra** uygulanıyor.", 8],
    ["c", "Güzel, bunu bir de kargo için yap.", 5],
    ["d", "Kargo da aynı yolu izliyor; `src/cart/shipping.ts` değişti.", 4],
  ] as const;
  const lines: object[] = known.map((uuid, index) => ({
    parentUuid: known[index - 1] ?? null,
    isSidechain: false,
    type: "assistant",
    message: { role: "assistant", content: [] },
    uuid,
  }));
  let parent = known.at(-1) ?? null;
  const said = Array.from({ length: wentOut }, (_, time) =>
    turns.map(([kind, text, ago]) => ({ kind, text, minutesAgo: ago + time * 7, uuid: name(kind, time) })),
  ).flat();
  for (const { kind, text, minutesAgo, uuid } of said) {
    const mine = kind === "a" || kind === "c";
    lines.push({
      parentUuid: parent,
      isSidechain: false,
      type: mine ? "user" : "assistant",
      message: mine
        ? { role: "user", content: text }
        : { id: uuid, role: "assistant", content: [{ type: "text", text }], stop_reason: "end_turn" },
      uuid,
      timestamp: at(minutesAgo),
    });
    parent = uuid;
  }
  return `/apex-record\nfound 240 ${lines.length}-1\n${lines.map((line) => JSON.stringify(line)).join("\n")}\n/end\n`;
}

export function fakeMachine(
  user: string,
  disk: FileMachine,
  recordOf: (claudeId: string) => ToldRecord = () => ({ known: [], wentOut: 0 }),
): Transport {
  const files = fakeFiles();
  return stubTransport({
    stream: async (command, handlers, options) =>
      command !== null && isWholeRecord(command)
        ? streamWhole(argumentsOf(command)[0] ?? "", handlers)
        : readsFile(command)
          ? files.stream(command, handlers)
          : disk.transport.stream(command, handlers, options),
    exec: async (command, options) => {
      await Bun.sleep(ANSWER_MS);
      if (disk.takes(command)) {
        return disk.transport.exec(command, options);
      }
      if (command.includes("system=%s")) {
        return {
          code: 0,
          signal: null,
          lost: false,
          stdout: [
            "apex",
            "system=Debian GNU/Linux 13 (trixie)",
            "os=debian 13",
            "arch=amd64",
            "kernel=6.12.0-amd64",
            "init=systemd",
            "cgroup=cgroup2fs",
            "container=none",
            "proxmox=no",
            "lxd=no",
            user === "deploy" ? "incus=" : "incus=1:7.7-debian13-202612061644",
            user === "deploy" ? "byhub=no" : "byhub=yes",
            "docker=yes",
            "firewall=",
            `free=${80 * 1024 ** 3}`,
            "user=no",
            "admins=",
            "root=no",
            `sudo=${user === "root" ? "no" : "yes"}`,
            "internet=yes",
            "running=",
            user === "deploy" ? "manifest=" : "manifest=begin incus,incus,hold,profile root,docker",
            "",
          ].join("\n"),
          stderr: "",
        };
      }
      if (command.includes("kernels=%s")) {
        return answer(
          [
            "apex",
            "running=6.12.121+deb13-amd64",
            "kernels=6.12.121+deb13-amd64 6.12.122+deb13-amd64",
            "reboot=no",
            "auto=,,,enabled",
            "installed=1:7.7-debian13-202612061644",
            "byhub=yes",
            "held=yes",
            "newest=1:7.8-debian13-202612181624",
            "newer=yes",
            "end=1",
            "",
          ].join("\n"),
        );
      }
      if (command.includes("systemd-run --unit=")) {
        task = ["prepare", "update", "undo"].find((name) => command.includes(` '${name}' `)) ?? task;
        return answer("apex\nstarted\n");
      }
      if (command.includes('tail -n 200 "$d/log"')) {
        await Bun.sleep(1500);
        return answer(
          user === "deploy"
            ? "apex\nexit 77\n== task prepare\n== check\n== source\n== incus\n== storage\n!! the disk has room for less than 40 GB and 2 GB spare\n"
            : `apex\nexit 0\n== task ${task}\n== check\n== source\n== package\n== service\n== done\napex\nok\n`,
        );
      }
      if (command.includes("/1.0/instances?recursion=1")) {
        return answer("apex\n[]\n");
      }
      if (command.includes("internet %s")) {
        await Bun.sleep(1500);
        return answer(
          "apex\ninternet yes\nhttps yes\nclosed 10.196.99.1 yes\nclosed 192.168.1.20 yes\nend\n",
        );
      }
      if (command.includes("/apex-listing")) {
        return answer(listingAnswer(argumentsOf(command)));
      }
      if (command.includes("/apex-log")) {
        return answer(logAnswer(argumentsOf(command)));
      }
      if (command.includes("/apex-commit")) {
        return answer(commitAnswer(argumentsOf(command)));
      }
      if (command.includes("/apex-worktree") && !command.includes("/apex-patch")) {
        return answer(worktreeAnswer(argumentsOf(command)[0] ?? ""));
      }
      if (command.includes("/apex-patch")) {
        return answer(patchAnswer(argumentsOf(command)));
      }
      if (command.includes("/apex-repos")) {
        return answer(reposAnswer(argumentsOf(command)[0] ?? ""));
      }
      if (isPastList(command)) {
        return answer(pastAnswer(argumentsOf(command)[0] ?? "", HOME));
      }
      if (command.includes("/apex-record")) {
        const [claudeId = ""] = argumentsOf(command);
        return answer(outsideAnswer(claudeId, recordOf(claudeId)));
      }
      if (command.includes("/apex-entries")) {
        return answer(entriesAnswer(argumentsOf(command).at(-1) ?? ""));
      }
      if (command.includes("/apex-folders")) {
        return { code: 0, signal: null, lost: false, stdout: listing(argument(command)), stderr: "" };
      }
      if (command.includes("MemAvailable")) {
        return {
          code: 0,
          signal: null,
          lost: false,
          stdout: `apex\n8\n16000000000 9000000000\n200000000000 120000000000\n${
            user === "apex-incus" ? "6.0.4\n60000000000 48000000000\nstrong" : "\n\nplain"
          }\n`,
          stderr: "",
        };
      }
      if (command.includes("ssh-keygen -l -f") || command.includes("tail -c 2000")) {
        return { code: 0, signal: null, lost: false, stdout: "apex\n", stderr: "" };
      }
      if (command.includes("ssh -T")) {
        return {
          code: 0,
          signal: null,
          lost: false,
          stdout: "apex\ngit@github.com: Permission denied (publickey).\n",
          stderr: "",
        };
      }
      if (command.includes("incus config device set")) {
        const size = [...command.matchAll(/'(\d+GiB)'/g)].at(-1)?.[1] ?? "20GiB";
        return { code: 0, signal: null, lost: false, stdout: `apex\n${size}\n1073741824\n`, stderr: "" };
      }
      if (command.includes("/state")) {
        const names = [...command.matchAll(/'(ah-[^']*)'/g)].map((match) => `${match[1]} 1073741824`);
        return { code: 0, signal: null, lost: false, stdout: `apex\n${names.join("\n")}\n`, stderr: "" };
      }
      if (command.includes("incus publish")) {
        return { code: 0, signal: null, lost: false, stdout: "apex\nah-devhub-base-0\nready\n", stderr: "" };
      }
      if (command.includes("incus network acl edit")) {
        return {
          code: 0,
          signal: null,
          lost: false,
          stdout: "apex\nahdevhub0\ndefault\nbtrfs\n",
          stderr: "",
        };
      }
      if (command.includes("incus launch")) {
        await Bun.sleep(1500);
        return {
          code: 0,
          signal: null,
          lost: false,
          stdout:
            "apex\n10.196.99.20\nssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIDevHubContainerHostKey000000000000000000 root@c\nyes\n",
          stderr: "",
        };
      }
      if (command.includes("incus delete -f")) {
        return { code: 0, signal: null, lost: false, stdout: "apex\ndeleted\n", stderr: "" };
      }
      return { code: 0, signal: null, lost: false, stdout: "2.1.346 (Claude Code)\n", stderr: "" };
    },
  });
}
