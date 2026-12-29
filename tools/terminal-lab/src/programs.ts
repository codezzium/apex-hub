import { type BrowserName, type Desktop, desktop, op, sh, startHub } from "./desktop";
import { Watcher } from "./watcher";

const DRAWN_MS = 150;
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

type Seen = string | RegExp | ((watcher: Watcher) => boolean);
type Step =
  | readonly ["type", string]
  | readonly ["press", string]
  | readonly ["see", Seen]
  | readonly ["gone", Seen]
  | readonly ["rest", number];

interface Program {
  readonly name: string;
  readonly steps: readonly Step[];
}

const type = (text: string): Step => ["type", text];
const press = (keys: string): Step => ["press", keys];
const see = (what: Seen): Step => ["see", what];
const gone = (what: Seen): Step => ["gone", what];
const PROMPT = /[$%>] ?$/;
const line = (command: string): Step[] => [type(command), press("Return")];
const back: Step[] = [see((watcher) => !watcher.full && PROMPT.test(watcher.text))];

const PROGRAMS: readonly Program[] = [
  {
    name: "htop",
    steps: [
      ...line("htop"),
      see("F10Quit"),
      press("F1"),
      see(/Arrows|scroll process list/),
      press("Escape"),
      see("F10Quit"),
      press("F6"),
      see(/Sort by|PERCENT_CPU/),
      press("Down"),
      press("Up"),
      press("Escape"),
      gone("Sort by"),
      press("F2"),
      see(/Setup|Categories/),
      press("Down"),
      press("F10"),
      gone("Categories"),
      press("F10"),
      ...back,
    ],
  },
  {
    name: "mc",
    steps: [
      ...line("mc -x"),
      see("10Quit"),
      press("F9"),
      see(/Left +File +Command/),
      press("Right"),
      press("Down"),
      see(/View|User menu/),
      press("Escape"),
      press("Escape"),
      press("Down"),
      press("Down"),
      press("F1"),
      see(/Help|This is the main help/),
      press("F10"),
      see("10Quit"),
      press("F7"),
      see("Create a new Directory"),
      type("yeni"),
      press("Escape"),
      press("Escape"),
      gone("Create a new Directory"),
      press("ctrl+o"),
      gone("10Quit"),
      press("ctrl+o"),
      see("10Quit"),
      press("F10"),
      ...back,
    ],
  },
  {
    name: "vim",
    steps: [
      ...line("rm -f /tmp/.v*; printf 'bir\\niki\\nüç\\ndört\\n' > /tmp/v.txt; vim -u NONE -N /tmp/v.txt"),
      see("dört"),
      press("Down"),
      press("Down"),
      press("End"),
      type("aX"),
      press("Escape"),
      see("üçX"),
      press("Home"),
      type("i"),
      press("Right"),
      press("Right"),
      press("BackSpace"),
      type("ğ"),
      press("Escape"),
      see("üğX"),
      type(":nmap <F12> ggOoniki<Esc>"),
      press("Return"),
      press("F12"),
      see("oniki"),
      type(":nmap <S-F5> Gobeş<Esc>"),
      press("Return"),
      press("shift+F5"),
      see("beş"),
      type(":q!"),
      press("Return"),
      ...back,
    ],
  },
  {
    name: "nano",
    steps: [
      ...line("seq -f 'satır %g' 1 200 > /tmp/n.txt; nano /tmp/n.txt"),
      see("satır 1"),
      press("Next"),
      press("Next"),
      gone(/satır 1$/m),
      press("ctrl+Home"),
      see(/satır 1$/m),
      press("End"),
      type(" ışık"),
      see("satır 1 ışık"),
      press("ctrl+k"),
      gone("satır 1 ışık"),
      press("ctrl+u"),
      see("satır 1 ışık"),
      press("alt+u"),
      gone("satır 1 ışık"),
      press("ctrl+x"),
      see(/Save modified buffer/),
      type("n"),
      ...back,
    ],
  },
  {
    name: "less",
    steps: [
      ...line("seq -f 'line %g' 1 500 | less"),
      see("line 1"),
      press("Down"),
      gone(/^line 1$/m),
      press("End"),
      see("line 500"),
      press("Home"),
      see(/^line 1$/m),
      press("Next"),
      gone(/^line 1$/m),
      press("Up"),
      type("/line 321"),
      press("Return"),
      see("line 321"),
      type("q"),
      ...back,
    ],
  },
  {
    name: "whiptail",
    steps: [
      ...line("whiptail --menu Seç 15 40 5 a Elma b Armut c Kiraz 3>&1 1>&2 2>&3; echo; echo sonuç=$?"),
      see("Kiraz"),
      press("Down"),
      press("Down"),
      press("Tab"),
      press("Return"),
      see(/c\nsonuç=0/),
      ...line("whiptail --inputbox Ad 10 40 3>&1 1>&2 2>&3; echo; echo bitti"),
      see("Ad"),
      type("şule"),
      press("Left"),
      press("BackSpace"),
      press("F12"),
      see((watcher) => watcher.full || /şue|bitti/.test(watcher.text)),
      press("Tab"),
      press("Return"),
      see("bitti\n"),
    ],
  },
  {
    name: "dialog",
    steps: [
      ...line(
        "dialog --checklist Kutular 15 40 5 1 bir off 2 iki off 3 üç off 2>/tmp/d.txt; clear; echo sonuç=$(cat /tmp/d.txt)",
      ),
      see("Kutular"),
      press("Down"),
      press("space"),
      press("Down"),
      press("space"),
      press("Return"),
      see("sonuç=2 3"),
    ],
  },
  {
    name: "tmux",
    steps: [
      ...line("tmux -f /dev/null new -s lab"),
      see("[lab]"),
      ...line("echo sol"),
      press("ctrl+b"),
      press("percent"),
      see("│"),
      ...line("echo sağ-taraf"),
      see("sağ-taraf"),
      press("ctrl+b"),
      press("Left"),
      ...line("echo geri-$((40+2))"),
      see(/^geri-42/m),
      press("ctrl+b"),
      type("d"),
      see("detached"),
      ...line("tmux kill-server; clear; echo temiz"),
      see(/^temiz/m),
    ],
  },
  {
    name: "fzf",
    steps: [
      ...line("printf 'elma\\narmut\\nçilek\\nkarpuz\\n' | fzf --reverse; echo tamam"),
      see("karpuz"),
      press("Down"),
      press("Down"),
      press("Return"),
      see(/çilek\ntamam/),
      ...line("clear; printf 'elma\\narmut\\nkarpuz\\n' | fzf --reverse; echo tamam"),
      see("karpuz"),
      type("mut"),
      gone("karpuz"),
      press("Return"),
      see(/armut\ntamam/),
    ],
  },
  {
    name: "readline",
    steps: [
      ...line("echo birinci ikinci üçüncü"),
      see("\nbirinci ikinci üçüncü"),
      press("Up"),
      press("ctrl+a"),
      press("alt+f"),
      type("X"),
      press("End"),
      press("alt+BackSpace"),
      type("son"),
      press("Return"),
      see(/echoX: command not found/),
      type("echo aa bb cc"),
      press("ctrl+Left"),
      press("ctrl+Left"),
      type("["),
      press("ctrl+Right"),
      type("]"),
      press("Home"),
      press("Delete"),
      press("Delete"),
      type("ec"),
      press("ctrl+e"),
      press("Return"),
      see("\naa [bb] cc"),
      press("ctrl+r"),
      type("birinci"),
      see("reverse-i-search"),
      press("ctrl+c"),
      type("echo sil bunu"),
      press("ctrl+BackSpace"),
      press("ctrl+BackSpace"),
      type("kaldı"),
      press("Return"),
      see("\nkaldı"),
      type("sleep 100"),
      press("Return"),
      press("ctrl+c"),
      type("cat"),
      press("Return"),
      type("ğüş"),
      press("BackSpace"),
      press("Return"),
      see(/ğü *\nğü$/),
      press("ctrl+d"),
      ...back,
    ],
  },
  {
    name: "emacs",
    steps: [
      ...line("emacs -nw -Q /tmp/e.txt"),
      see("e.txt"),
      ["rest", 600],
      type("merhaba dünya"),
      press("alt+b"),
      type("güzel "),
      see("merhaba güzel dünya"),
      press("ctrl+a"),
      press("ctrl+k"),
      gone("merhaba"),
      press("ctrl+x"),
      press("ctrl+c"),
      see(/Save file|modified/i),
      type("n"),
      see(/Modified buffers exist|exit anyway/i),
      type("yes"),
      press("Return"),
      ...back,
    ],
  },
  {
    name: "python",
    steps: [
      ...line("python3 -q"),
      see(">>>"),
      ...line("print('ışık', 6*7)"),
      see("\nışık 42"),
      press("Up"),
      press("Left"),
      press("BackSpace"),
      type("8"),
      press("Return"),
      see("\nışık 48"),
      press("ctrl+d"),
      see((watcher) => /[$] ?$/.test(watcher.text)),
    ],
  },
  {
    name: "node prompt",
    steps: [
      ...line(
        "node -e \"const r=require('readline');r.emitKeypressEvents(process.stdin);process.stdin.setRawMode(true);console.log('HAZIR');process.stdin.on('keypress',(s,k)=>{console.log('tuş',(k.ctrl?'ctrl+':'')+(k.meta?'alt+':'')+(k.shift?'shift+':'')+k.name);if(k.name==='q')process.exit()})\"",
      ),
      see("\nHAZIR"),
      press("Up"),
      see("tuş up"),
      press("F10"),
      see("tuş f10"),
      press("F12"),
      see("tuş f12"),
      press("shift+Tab"),
      see("tuş shift+tab"),
      press("ctrl+Right"),
      see("tuş ctrl+right"),
      press("alt+x"),
      see("tuş alt+x"),
      press("Escape"),
      see("tuş alt+escape"),
      type("q"),
      see("tuş q"),
    ],
  },
  {
    name: "zsh and fish",
    steps: [
      ...line("clear; zsh -f"),
      see(/%/),
      ...line("print zsh-$((20+3))"),
      see("\nzsh-23"),
      press("Up"),
      press("Return"),
      see(/zsh-23[\s\S]*zsh-23\n/),
      press("ctrl+d"),
      ...line("clear; fish --no-config"),
      see(/>/),
      ...line("echo fish-(math 20 + 4)"),
      see("\nfish-24"),
      press("Up"),
      press("Return"),
      see(/\nfish-24[\s\S]*\nfish-24/),
      press("ctrl+d"),
      ...back,
    ],
  },
  {
    name: "man",
    steps: [
      ...line("man ls || less /etc/services"),
      see(/LS\(1\)|tcpmux/),
      press("Next"),
      press("Up"),
      type("q"),
      ...back,
    ],
  },
];

const met = (watcher: Watcher, what: Seen): boolean =>
  typeof what === "function"
    ? what(watcher)
    : typeof what === "string"
      ? (watcher.full ? watcher.screen : watcher.text).includes(what)
      : what.test(watcher.full ? watcher.screen : watcher.text);

export interface Stage {
  readonly desk: Desktop;
  readonly watcher: Watcher;
  readonly id: string;
}

export async function newStage(browser: BrowserName, slot: number): Promise<Stage> {
  const list = (await op("sessions.list", {})) as readonly { id: string; cwd: string }[];
  const session = list.find(({ cwd }) => cwd === "/home/dev/projects/shop");
  const id = `t${crypto.randomUUID().replaceAll("-", "")}`;
  await op("terminals.open", { id, beside: { sessionId: session?.id }, size: { cols: 120, rows: 40 } });
  const desk = await desktop(slot);
  await desk.open(browser, `/?lang=en#/t/${id}`);
  const watcher = new Watcher(id);
  await watcher.until(({ term, text }) => term.cols > 125 && text.includes("$"), 15_000);
  await sleep(300);
  await desk.x("mousemove 700 500 click 1");
  await sleep(200);
  await desk.layout("tr");
  return { desk, watcher, id };
}

export async function play({ desk, watcher }: Stage, steps: readonly Step[]): Promise<string | null> {
  for (const [at, step] of steps.entries()) {
    const [kind, what] = step;
    if (kind === "rest") {
      await sleep(what);
    } else if (kind === "type") {
      const quoted = what.replaceAll("'", "'\\''");
      await desk.x(`type --delay 6 -- '${quoted}'`);
    } else if (kind === "press") {
      await desk.press(what);
      await sleep(40);
    } else {
      const fine = await watcher.until((now) => met(now, what) === (kind === "see"), 4000);
      if (!fine) {
        return `step ${at} (${kind} ${String(what)})\n${watcher.screen.trimEnd()}`;
      }
      await sleep(DRAWN_MS);
    }
  }
  return null;
}

async function main(): Promise<number> {
  const [browser = "chromium", slot = "131", part = "0", parts = "1"] = process.argv.slice(2);
  await startHub();
  await sh("test -e /home/dev/.hushlogin || touch /home/dev/.hushlogin");
  const mine = PROGRAMS.filter((_, at) => at % Number(parts) === Number(part));
  const stage = await newStage(browser as BrowserName, Number(slot));
  let bad = 0;
  try {
    for (const { name, steps } of mine) {
      const since = performance.now();
      const problem = await play(stage, [...line("clear"), ...steps]);
      console.log(
        `${browser} ${name}: ${problem === null ? "fine" : `BAD ${problem}`} (${Math.round(performance.now() - since)} ms)`,
      );
      if (problem !== null) {
        bad += 1;
        await stage.desk.shot(`/tmp/bad-${browser}-${name.replaceAll(" ", "-")}.png`);
        await op("terminals.close", { id: stage.id, sure: true });
        break;
      }
    }
  } finally {
    stage.watcher.close();
    await stage.desk.close();
    await op("terminals.close", { id: stage.id, sure: true }).catch(() => undefined);
  }
  return bad;
}

if (import.meta.main) {
  process.exit(await main());
}
