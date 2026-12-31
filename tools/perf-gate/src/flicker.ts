import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { memoryLogger } from "@apex-hub/server-kernel";
import { startDevHub } from "@apex-hub/tool-dev-hub";
import { type Cdp, freePort, launchChrome } from "./cdp";

interface Uploads {
  readonly uploads: "normal" | "slow" | "broken";
}

const restart = Symbol("load the page again");
type Step = string | Uploads | typeof restart;

interface Scenario {
  readonly name: string;
  readonly phone?: boolean;
  readonly setup: readonly Step[];
  readonly act?: string;
  readonly reload?: string;
  readonly settleMs?: number;
  readonly fresh?: boolean;
  readonly empty?: boolean;
  readonly sees?: string;
  readonly expect?: string;
  readonly after?: readonly string[];
}

interface Finding {
  readonly kind: string;
  readonly key: string;
  readonly runs: string;
  readonly ms?: number;
}

interface Recording {
  readonly frames: number;
  readonly ms: number;
  readonly remounts: number;
  readonly shifts: readonly {
    readonly at: number;
    readonly value: number;
    readonly sources: readonly string[];
  }[];
  readonly findings: readonly Finding[];
}

const args = new Map(
  process.argv.slice(2).map((arg) => {
    const [name, value] = arg.replace(/^--/, "").split("=");
    return [name ?? "", value ?? "true"] as const;
  }),
);
const root = resolve(import.meta.dir, "../../..");
const work = join(root, "tmp", "flicker", String(process.pid));
const given = args.get("url");
const verbose = args.has("verbose");
const latencies = (args.get("latency") ?? "0,150").split(",").map(Number);
const only = args.get("only")?.split("|");
const WORKERS = 6;
const chromeBinary = process.env.APEX_GATE_CHROME ?? "C:/Program Files/Google/Chrome/Application/chrome.exe";
const probe = ["flicker-probe.js", "files-probe.js"]
  .map((name) => readFileSync(join(import.meta.dir, name), "utf8"))
  .join("\n");

const rail = (name: string) => `__flicker.click('.sp-rail-item', ${JSON.stringify(name)})`;
const link = (name: string) => `__flicker.click('.side-link, .side-new', ${JSON.stringify(name)})`;
const row = (name: string) => `__flicker.click('.sidebar button', ${JSON.stringify(name)})`;
const visit = (name: string) => `__flicker.hoverClick('.sidebar button', ${JSON.stringify(name)})`;
const side = `(() => { if (document.querySelector('.sp-rail-item') === null) document.querySelector('.topbar button')?.click(); })()`;
const hash = (value: string) => `location.hash = ${JSON.stringify(value)}`;
const adminTab = (name: string) => `__flicker.click('.adm-tabs a', ${JSON.stringify(name)})`;
const adminRow = (name: string) =>
  `[...document.querySelectorAll('a.adm-row')].find((row) => row.querySelector('.adm-row-name > span')?.textContent === ${JSON.stringify(name)}).click()`;
const adminNotes = `__flicker.click('.adm-status .btn-ghost')`;
const toggle = `document.querySelector('.topbar button').click()`;
const fill = (selector: string, value: string) =>
  `(() => { const field = document.querySelector(${JSON.stringify(selector)}); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, ${JSON.stringify(value)}); field.dispatchEvent(new Event('input', { bubbles: true })); })()`;
const slash = (value: string) =>
  `(() => { const area = document.querySelector('.composer textarea'); area.focus(); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(area, ${JSON.stringify(value)}); area.dispatchEvent(new Event('input', { bubbles: true })); })()`;

const uploads = (state: Uploads["uploads"]): Uploads => ({ uploads: state });
const hand = (way: "pick" | "paste" | "drop", name: string, kb = 40) =>
  `__files.${way}({ name: ${JSON.stringify(name)}, kb: ${kb} })`;
const chips = (...states: string[]) => `__files.states() === ${JSON.stringify(states.join(" "))}`;
const say = (text: string) => `__files.type(${text})`;
const send = `__flicker.click('.composer button[type="submit"]')`;
const interrupt = `__flicker.click('.composer button', 'Kes')`;
const arrived = (pictures: number, files: string) =>
  `(() => { const row = __files.lastSent(); return row.text === __files.typed && !row.waiting && row.pictures === ${pictures} && row.files === ${JSON.stringify(files)} && __files.states() === ''; })()`;
const LINE = '.composer .file[data-state="uploading"] .file-line';
const held = (note: string) => `__files.note() === ${JSON.stringify(note)} && __files.stuckInSight()`;
const FAILED = "1 dosya yüklenemedi: tekrarla ya da çıkar.";
const GONE = "1 dosya hub'da yok: yeniden yükle ya da çıkar.";
const LOST = "1 dosya hub'da yok: çıkarıp yeniden ekle.";
const CUT = "Yarım kalan yükleme gitti: yeniden ekle.";
const LARGE = "1 dosya çok büyük: göndermek için çıkar.";
const twoMore = `__files.pick({ name: "tablo.docx" }, { name: "sözleşme.pdf" })`;
const swipeToEnd = `void (document.querySelector('.composer .files').scrollLeft = 9999)`;
const INTERRUPT = '.composer button[aria-label="Kes"]';
const FILES = "Files and images";

const files = [rail("Dev"), row(FILES)];
const hubForgets = (name: string) =>
  `(async () => {
    const chip = [...document.querySelectorAll('.composer .file')].find((item) => item.querySelector('.file-name').textContent === ${JSON.stringify(name)});
    const body = JSON.stringify({ args: { id: chip.dataset.key }, opId: crypto.randomUUID() });
    const answer = await fetch('/api/op/attachments.remove', { method: 'POST', headers: { 'content-type': 'application/json' }, body });
    if (!answer.ok) throw new Error('the hub kept the file: ' + answer.status);
  })()`;
const writes = (text: string) =>
  `document.querySelector('.composer textarea')?.value === ${JSON.stringify(text)}`;
const pictureShown = `document.querySelector('.composer .file-pic img')?.naturalWidth > 0`;
const holdAnswers = `__answers.hold()`;
const letAnswersIn = `__answers.release()`;
const waitTurn = "'wait ' + (200 + Math.floor(Math.random() * 800))";
const modes = `__flicker.click('.pill-end .pill')`;
const modeSwitch = `__flicker.click('.mode-switch', 'Dosyaları klasöre kaydet')`;
const modeShows = (on: boolean) =>
  `__flicker.byText('.mode-switch', 'Dosyaları klasöre kaydet')?.getAttribute('aria-checked') === '${on}'`;
const settings = `__flicker.click('.topbar-actions button', 'Ayarlar')`;
const setting = (name: string) => `__flicker.click('.settings [role="radio"]', '${name}')`;
const settingShows = (name: string) =>
  `__flicker.byText('.settings [role="radio"]', '${name}')?.getAttribute('aria-checked') === 'true'`;
const sentShown = `[...document.querySelectorAll('.log .ev-user')].some((row) => row.querySelector('.file-name') !== null && row.querySelector('.file-tile img')?.naturalWidth > 0)`;

const fileScenarios = (phone: boolean): readonly Scenario[] => [
  {
    name: "files: add a PDF",
    setup: files,
    act: hand("pick", "rapor.pdf"),
    expect: chips("ready"),
  },
  {
    name: "files: add a PDF, slow upload",
    setup: [...files, uploads("slow")],
    act: hand("pick", "rapor.pdf", 200),
    settleMs: 3000,
    sees: LINE,
    expect: chips("ready"),
  },
  {
    name: "files: paste an image",
    setup: files,
    act: hand("paste", "ekran.png"),
    sees: ".composer .file img",
    expect: chips("ready"),
  },
  {
    name: "files: drop",
    setup: files,
    act: hand("drop", "sözleşme.pdf"),
    sees: ".chat[data-drop] .prompt",
    expect: `${chips("ready")} && document.querySelector('.chat[data-drop]') === null`,
  },
  {
    name: "files: a second one",
    setup: [...files, hand("pick", "rapor.pdf")],
    act: hand("pick", "tablo.docx"),
    expect: chips("ready", "ready"),
  },
  {
    name: "files: failed upload",
    setup: [...files, uploads("broken")],
    act: hand("pick", "rapor.pdf"),
    expect: chips("failed"),
  },
  {
    name: "files: try again",
    setup: [...files, uploads("broken"), hand("pick", "rapor.pdf", 200), uploads("slow")],
    act: `__flicker.click('.composer button.file-pic')`,
    settleMs: 3000,
    sees: LINE,
    expect: chips("ready"),
  },
  {
    name: "files: too large",
    setup: files,
    act: hand("pick", "kayıt.mp4", 50 * 1024 + 1),
    expect: chips("tooLarge"),
  },
  {
    name: "files: held back, two good ones after it",
    setup: [...files, uploads("broken"), hand("pick", "rapor.pdf"), uploads("normal")],
    act: twoMore,
    expect: `${chips("failed", "ready", "ready")} && ${held(FAILED)}`,
  },
  {
    name: "files: held back, asked to send from the other end",
    setup: [...files, uploads("broken"), hand("pick", "rapor.pdf"), uploads("normal"), twoMore, swipeToEnd],
    act: `__files.askToSend()`,
    expect: `${chips("failed", "ready", "ready")} && ${held(FAILED)}`,
  },
  {
    name: "files: held back while Claude works",
    setup: [...files, say(waitTurn), send],
    act: hand("pick", "kayıt.mp4", 50 * 1024 + 1),
    expect: `${chips("tooLarge")} && ${held(LARGE)} && document.querySelector('${INTERRUPT}') !== null`,
    after: [`__files.clear()`, interrupt],
  },
  {
    name: "files: upload while Claude works",
    setup: [...files, say(waitTurn), send, uploads("slow")],
    act: hand("pick", "rapor.pdf", 200),
    settleMs: 3000,
    sees: `.prompt:has(.file[data-state="uploading"]) ${INTERRUPT.replace(".composer ", "")}`,
    expect: `${chips("ready")} && document.querySelector('.composer button[type="submit"]')?.disabled === false`,
    after: [`__files.clear()`, interrupt],
  },
  {
    name: "files: remove the only one",
    setup: [...files, hand("pick", "rapor.pdf")],
    act: `__flicker.click('.composer .file-x')`,
    expect: chips(),
  },
  {
    name: "files: remove the first of two",
    setup: [...files, hand("pick", "rapor.pdf"), hand("paste", "ekran.png")],
    act: `__flicker.click('.composer .file-x', 'rapor.pdf')`,
    expect: chips("ready"),
  },
  {
    name: "files: send with an image and a PDF",
    setup: [...files, hand("paste", "ekran.png"), hand("pick", "rapor.pdf"), say(waitTurn)],
    act: send,
    settleMs: 2500,
    expect: arrived(1, "rapor.pdf"),
    after: [interrupt],
  },
  {
    name: "files: send plain text",
    setup: [...files, say(waitTurn)],
    act: send,
    settleMs: 2500,
    expect: arrived(0, ""),
    after: [interrupt],
  },
  {
    name: "files: a refused send brings them back",
    setup: [
      ...files,
      hand("pick", "rapor.pdf"),
      hand("paste", "ekran.png"),
      say("'geri gelecek'"),
      hubForgets("rapor.pdf"),
      holdAnswers,
      send,
    ],
    act: letAnswersIn,
    expect: `${chips("failed", "ready")} && ${held(GONE)} && ${writes("geri gelecek")}`,
  },
  {
    name: "files: upload one that is gone again",
    setup: [
      ...files,
      hand("paste", "ekran.png"),
      say("'geri gelecek'"),
      hubForgets("ekran.png"),
      send,
      uploads("slow"),
    ],
    act: `__flicker.click('.composer button.file-pic')`,
    settleMs: 3000,
    expect: `${chips("ready")} && ${pictureShown} && __files.note() === ''`,
  },
  {
    name: "files: reload with files waiting",
    setup: [...files, hand("pick", "rapor.pdf"), hand("paste", "ekran.png"), say("'yarın'")],
    reload: "session",
    expect: `${chips("ready", "ready")} && ${pictureShown} && __files.note() === '' && ${writes("yarın")}`,
    after: [`__files.clear()`],
  },
  {
    name: "files: a refused send after a reload",
    setup: [
      ...files,
      hand("paste", "ekran.png"),
      say("'geri gelecek'"),
      hubForgets("ekran.png"),
      restart,
      holdAnswers,
      send,
    ],
    act: letAnswersIn,
    expect: `${chips("failed")} && ${held(LOST)} && ${writes("geri gelecek")}`,
    after: [`__files.clear()`],
  },
  {
    name: "files: reload during an upload",
    setup: [...files, uploads("slow"), hand("pick", "rapor.pdf", 3000)],
    reload: "session",
    expect: `${chips()} && __files.note() === ${JSON.stringify(CUT)}`,
    after: [hand("pick", "rapor.pdf"), `__files.clear()`],
  },
  {
    name: "files: switch in the mode panel",
    setup: [...files, modes],
    act: modeSwitch,
    expect: modeShows(false),
    after: [modeSwitch, modes],
  },
  {
    name: "files: settings row",
    setup: [...files, ...(phone ? [openSessionMenu, menuEntry("Ayarlar")] : [settings])],
    act: setting("Mesajın içinde"),
    expect: settingShows("Mesajın içinde"),
    after: [setting("Klasöre kaydet")],
  },
  {
    name: "files: open the session",
    setup: [rail("Dev"), row("Try the dev hub"), ...(phone ? [toggle] : [])],
    act: (phone ? row : visit)(FILES),
    expect: sentShown,
  },
  { name: "files: reload the session", setup: files, reload: "session", expect: sentShown },
  {
    name: "files: leave a waiting chip",
    setup: [...files, hand("paste", "ekran.png"), ...(phone ? [toggle] : [])],
    act: (phone ? row : visit)("Try the dev hub"),
    expect: `${chips()} && document.querySelector('.topbar-title').textContent === 'Try the dev hub'`,
    after: [...(phone ? [toggle] : []), row(FILES)],
  },
  {
    name: "files: back to a waiting chip",
    setup: [
      ...files,
      hand("paste", "ekran.png"),
      ...(phone ? [toggle] : []),
      row("Try the dev hub"),
      ...(phone ? [toggle] : []),
    ],
    act: (phone ? row : visit)(FILES),
    expect: chips("ready"),
  },
];

const ASKS = "Questions and plans";
const openAsks = [rail("Dev"), row(ASKS)];
const closeSide = `(() => { if (document.querySelector('.sidebar') !== null) document.querySelector('.topbar button').click(); })()`;
const until = (condition: string, what: string) =>
  `(async () => {
    for (let i = 0; i < 100; i++) {
      if (${condition}) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(${JSON.stringify(`it never came: ${what}`)});
  })()`;
const readyAgain = until(`document.querySelector('.state')?.dataset.status === 'ready'`, "ready");
const settleCard = `(async () => {
  const card = document.querySelector('.asked');
  if (card?.querySelector('.plan-fix') != null) {
    card.querySelector('.perm-actions .btn-outline').click();
    await new Promise((done) => setTimeout(done, 100));
  }
  const plan = card?.querySelector('.plan') ?? null;
  card?.querySelector(plan === null ? '.perm-actions .btn-outline' : '.perm-actions .btn-primary')?.click();
})()`;
const cardShown = until(
  `document.querySelector('.asked') !== null && document.querySelector('.asked').getAnimations({ subtree: true }).length === 0`,
  "the card",
);
const asks = (text: string) => [...openAsks, settleCard, readyAgain, say(JSON.stringify(text))];
const asksNow = (text: string) => [...asks(text), send, cardShown];
const option = (name: string) => `__flicker.click('.ask-opt', ${JSON.stringify(name)})`;
const cardButton = (name: string) =>
  `__flicker.click('.asked .perm-actions button', ${JSON.stringify(name)})`;
const write = (selector: string, text: string) =>
  `(() => { const field = document.querySelector(${JSON.stringify(selector)}); field.focus(); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(field, ${JSON.stringify(text)}); field.dispatchEvent(new Event('input', { bubbles: true })); })()`;
const ownField = ".ask-q:not([data-first]) .ask-field";
const marks = (count: number) =>
  `document.querySelectorAll('.asked [aria-checked="true"]').length === ${count}`;
const canSend = (yes: boolean) =>
  `document.querySelector('.asked .perm-actions .btn-primary')?.disabled === ${!yes}`;
const foldedTo = (...lines: string[]) =>
  `document.querySelector('.asked') === null && JSON.stringify([...([...document.querySelectorAll('.ev-asked')].at(-1)?.querySelectorAll('.ask-line, .fold-line > b, .plan-note') ?? [])].map((line) => line.textContent)) === ${JSON.stringify(JSON.stringify(lines))}`;
const replied = (text: string) =>
  `[...document.querySelectorAll('.log .ev-text')].at(-1)?.textContent.includes(${JSON.stringify(text)}) === true`;
const modeIs = (name: string) => `document.querySelector('.pill-end .pill-label')?.textContent === '${name}'`;
const bothMarked = [option("Green"), option("Settings"), option("Machines")];
const ownAnswers = `(() => {
  for (const field of document.querySelectorAll('.ask-field')) {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(field, 'own answer ' + crypto.randomUUID().slice(0, 8));
    field.dispatchEvent(new Event('input', { bubbles: true }));
  }
})()`;
const ANSWERED = ["ColourGreen", "PagesSettings, Machines"];
const PLAN_CHANGE = "Önce testleri yaz.";
const rememberOpus = `(async () => {
  const id = location.hash.split('/').at(-1);
  const body = JSON.stringify({ args: { sessionId: id, model: 'opus', effort: 'high', permissionMode: 'plan' }, opId: crypto.randomUUID() });
  const answer = await fetch('/api/op/sessions.setOptions', { method: 'POST', headers: { 'content-type': 'application/json' }, body });
  if (!answer.ok) throw new Error('the hub refused the options: ' + answer.status);
})()`;

const mutate = (op: string, args: string) => `(async () => {
    const body = JSON.stringify({ args: ${args}, opId: crypto.randomUUID() });
    const answer = await fetch('/api/op/${op}', { method: 'POST', headers: { 'content-type': 'application/json' }, body });
    const reply = await answer.json();
    if (!answer.ok) throw new Error('the hub refused ${op}: ' + JSON.stringify(reply));
    return reply.data;
  })()`;
const ask = (op: string, args = "{}") =>
  `fetch('/api/op/${op}', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ args: ${args} }) }).then((answer) => answer.json()).then((reply) => reply.data)`;
const seedMachine = `(async () => {
  const [space] = await ${ask("spaces.list")};
  const me = (await fetch('/api/auth/state').then((answer) => answer.json())).data.user.id;
  const machine = await ${mutate("spaces.addMachine", "{ spaceId: space.id, name: 'atölye', hostName: '127.0.0.1' }")};
  await ${mutate("spaces.addGrant", "{ machineId: machine.id, userId: me, osUser: 'dev' }")};
})()`;
const seedAccount = `(async () => {
  const [grant] = await ${ask("sessions.grants")};
  await ${mutate("accounts.addToken", "{ token: 'sk-ant-oat01-' + 'a1B2c3D4'.repeat(8), label: 'iş', grantIds: [grant.id] }")};
})()`;
const steps = (...states: ("done" | "next" | "later")[]) =>
  `JSON.stringify([...document.querySelectorAll('.step')].map((step) => step.dataset.done !== undefined ? 'done' : step.dataset.next !== undefined ? 'next' : 'later')) === ${JSON.stringify(JSON.stringify(states))}`;
const stepButton = (name: string) => `__flicker.click('.steps button', ${JSON.stringify(name)})`;

const NOTHING_COVERED = `__flicker.covered().length === 0`;
const WHOLE_TITLE = `(({ scrollWidth, clientWidth }) => scrollWidth <= clientWidth)(document.querySelector('.topbar-title'))`;

const addingScenarios = (phone: boolean): readonly Scenario[] => {
  const open = [
    hash("#/machines"),
    ...(phone ? [closeSide] : []),
    `__flicker.click('.sp-empty button', 'Makine ekle')`,
  ];
  const address = (host: string) => fill(".sp-add .input.mono", `dev@${host}`);
  const submit = `__flicker.click('[role="dialog"] button[type="submit"]')`;
  const trust = `__flicker.click('[role="dialog"] button', 'Evet, güven')`;
  const watchHeight = `(() => {
    const dialog = document.querySelector('[role="dialog"]');
    window.__heights = [dialog.offsetHeight];
    new ResizeObserver(() => {
      if (dialog.offsetHeight !== window.__heights.at(-1)) window.__heights.push(dialog.offsetHeight);
    }).observe(dialog);
  })()`;
  const noName = `__answers.answer('spaces.checkMachine', { ok: true, data: { state: 'unreachable', message: 'x', reason: { problem: 'probe_no_host', params: { host: 'atolye.ev', port: 22 } } } }, 1700)`;
  const found: readonly Omit<Scenario, "fresh" | "empty">[] = [
    {
      name: "machines: first connection asks about the key",
      setup: [...open, address("newkey.fail")],
      act: submit,
      expect: `document.querySelector('[role="dialog"] .sp-trust') !== null`,
    },
    {
      name: "machines: trusted, then added",
      setup: [...open, address("newkey.fail"), submit],
      act: trust,
      settleMs: 2500,
      expect: `document.querySelector('[role="dialog"]') === null && document.querySelector('.sp-card .sp-state')?.textContent === 'Hazır'`,
    },
    {
      name: "machines: a name is refused after a while",
      setup: [...open, address("atolye.ev"), watchHeight, noName],
      act: submit,
      settleMs: 3600,
      expect: `document.querySelector('[role="dialog"] .problem')?.textContent.startsWith('Hub atolye.ev adını bulamıyor') && window.__heights.length <= 2`,
    },
  ];
  return found.map((scenario) => ({ ...scenario, fresh: true, empty: true }));
};

const editingScenarios = (phone: boolean): readonly Scenario[] => {
  const pencil = `document.querySelector('.card-foot button[aria-label="atölye makinesini düzenle"]').click()`;
  const open = [seedMachine, hash("#/machines"), ...(phone ? [closeSide] : [])];
  const field = (at: number, value: string) =>
    `(() => { const input = document.querySelectorAll('.sp-add input')[${at}]; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(value)}); input.dispatchEvent(new Event('input', { bubbles: true })); })()`;
  const save = `__flicker.click('[role="dialog"] button[type="submit"]')`;
  const found: readonly Omit<Scenario, "fresh" | "empty">[] = [
    {
      name: "machines: the edit dialog",
      setup: open,
      act: pencil,
      expect: `document.querySelectorAll('.sp-add input').length === 4`,
    },
    {
      name: "machines: a new name",
      setup: [...open, pencil, field(0, "ev bilgisayarı")],
      act: save,
      expect: `document.querySelector('[role="dialog"]') === null && document.querySelector('.sp-card-name')?.textContent === 'ev bilgisayarı'`,
    },
    {
      name: "machines: a new address asks about the key",
      setup: [...open, pencil, field(1, "newkey.fail")],
      act: save,
      expect: `document.querySelector('[role="dialog"] .sp-trust') !== null`,
    },
    {
      name: "machines: a new address does not answer",
      setup: [...open, pencil, field(1, "refused.fail")],
      act: save,
      expect: `document.querySelector('[role="dialog"] .problem')?.textContent.includes('Hiçbir şey değişmedi.')`,
    },
  ];
  return found.map((scenario) => ({ ...scenario, fresh: true, empty: true }));
};

const refusedScenarios = (phone: boolean): readonly Scenario[] => {
  const open = [rail("Dev"), row("Try the dev hub")];
  const refuseRename = `(() => {
    __answers.answer('sessions.rename', { ok: false, err: { code: 'not_found', retry: false, message: 'no such session', detail: { problem: 'session_gone' } } }, 20);
    const title = document.querySelector('.topbar-title');
    title.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
  })()`;
  const rename = `(() => {
    const field = document.querySelector('.topbar-title-input');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, 'Başka ad');
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  })()`;
  const told = `(() => { const toasts = [...document.querySelectorAll('.toast-root')]; return toasts.length === 1 && toasts[0].textContent === 'Ad değişmedi.Bu oturum artık yok. Silinmiş. Başka bir oturum seç.' && ${NOTHING_COVERED}; })()`;
  const close = `document.querySelector('.toast-close')?.click()`;
  const failUpdate = `__answers.answer('commands.updateClaude', { ok: false, err: { code: 'internal', retry: false, message: 'x', detail: { problem: 'update_failed_text', params: { detail: 'Failed to check for updates' } } } }, 0)`;
  const refuseTest = `__answers.answer('spaces.checkMachine', { ok: false, err: { code: 'internal', retry: false, message: 'x' } }, 60)`;
  return [
    {
      name: "refused: a running toast grows with its last words",
      setup: [...open, ...(phone ? [closeSide] : []), failUpdate, slash("/update-claude"), holdAnswers, send],
      act: letAnswersIn,
      expect: `(() => { const toast = document.querySelector('.toast-root'); const words = toast?.querySelector('.toast-content'); return toast?.textContent.includes('Failed to check for updates') && toast.offsetHeight >= words.scrollHeight && words.scrollHeight > 80 && ${NOTHING_COVERED}; })()`,
      after: [close],
    },
    {
      name: "refused: a test on the machines page",
      setup: [rail("Dev"), hash("#/machines"), ...(phone ? [closeSide] : []), refuseTest],
      act: `__flicker.click('.card-foot button', 'Bağlantıyı dene')`,
      expect: `document.querySelector('.toast-root')?.textContent.includes('bağlantısı denenemedi') && ${NOTHING_COVERED} && ${WHOLE_TITLE}`,
      after: [close],
    },
    {
      name: "refused: a rename becomes a toast",
      setup: [...open, ...(phone ? [closeSide] : []), refuseRename],
      act: rename,
      expect: told,
      after: [close],
    },
    {
      name: "refused: the same again replaces it",
      setup: [...open, ...(phone ? [closeSide] : []), refuseRename, rename, refuseRename],
      act: rename,
      expect: told,
      after: [close],
    },
  ];
};

const emptyScenarios = (phone: boolean): readonly Scenario[] => {
  const menu = phone ? [side] : [];
  const says = (selector: string, text: string) =>
    `[...document.querySelectorAll('${selector}')].some((item) => item.textContent.includes(${JSON.stringify(text)}))`;
  const found: readonly Omit<Scenario, "fresh" | "empty">[] = [
    {
      name: "empty: new session",
      setup: menu,
      act: link("Yeni oturum"),
      expect: steps("next", "later", "later"),
    },
    {
      name: "empty: new session a second time",
      setup: [...menu, link("Yeni oturum"), ...menu, link("Makineler"), ...menu],
      act: link("Yeni oturum"),
      expect: steps("next", "later", "later"),
    },
    {
      name: "empty: steps → add machine",
      setup: [],
      act: stepButton("Makine ekle"),
      expect: says('[role="dialog"] h2', "Makine ekle"),
    },
    {
      name: "empty: steps, a machine is added",
      setup: [],
      act: seedMachine,
      settleMs: 2500,
      expect: steps("done", "next", "later"),
    },
    {
      name: "empty: steps → add account",
      setup: [seedMachine],
      act: stepButton("Hesap ekle"),
      expect: says('[role="dialog"] h2', "Hesap ekle"),
    },
    {
      name: "empty: steps, an account is added",
      setup: [seedMachine],
      act: seedAccount,
      settleMs: 2500,
      expect: steps("done", "done", "next"),
    },
    {
      name: "empty: steps → new session",
      setup: [seedMachine, seedAccount],
      act: stepButton("Yeni oturum"),
      expect: `document.querySelector('.ns-card') !== null`,
    },
    { name: "empty: reload with a machine", setup: [seedMachine], reload: "session" },
    { name: "empty: machines", setup: menu, act: link("Makineler"), expect: says("h1", "Makineler") },
    { name: "empty: accounts", setup: menu, act: link("Claude hesapları"), expect: says("h1, h2", "esap") },
    { name: "empty: admin", setup: menu, act: link("Yönetim"), expect: says("h1", "Yönetim") },
    { name: "empty: reload", setup: [], reload: "session" },
    { name: "empty: reload #/machines", setup: [hash("#/machines")], reload: "#/machines" },
    { name: "empty: reload #/accounts", setup: [hash("#/accounts")], reload: "#/accounts" },
    { name: "empty: reload #/admin", setup: [hash("#/admin")], reload: "#/admin" },
  ];
  return found.map((scenario) => ({ ...scenario, fresh: true, empty: true }));
};

const askScenarios = (phone: boolean): readonly Scenario[] => [
  {
    name: "asked: a question arrives",
    setup: [...asks("ask"), closeSide, holdAnswers, send],
    act: letAnswersIn,
    settleMs: 2500,
    expect: `document.querySelectorAll('.ask-q').length === 2 && ${canSend(false)}`,
  },
  {
    name: "asked: mark a choice",
    setup: asksNow("ask"),
    act: option("Green"),
    expect: `${marks(1)} && ${canSend(false)}`,
  },
  {
    name: "asked: mark the last missing one",
    setup: [...asksNow("ask"), option("Green")],
    act: option("Profile"),
    expect: `${marks(2)} && ${canSend(true)}`,
  },
  {
    name: "asked: type my own",
    setup: [...asksNow("ask"), option("Green")],
    act: write(ownField, "Yalnız giriş sayfası,\nbir de kurulum sayfası"),
    expect: `${marks(2)} && ${canSend(true)}`,
  },
  {
    name: "asked: send the answers",
    setup: [...asksNow("ask"), ...bothMarked, holdAnswers],
    act: cardButton("Gönder"),
    expect: foldedTo(...ANSWERED),
  },
  {
    name: "asked: Claude goes on after the answers",
    setup: [...asksNow("ask"), ownAnswers, closeSide, holdAnswers, cardButton("Gönder")],
    act: letAnswersIn,
    settleMs: 2500,
    expect: `document.querySelector('.asked') === null && ${replied("Got your answers")}`,
  },
  {
    name: "asked: skip",
    setup: [...asksNow("ask"), holdAnswers],
    act: cardButton("Atla"),
    expect: foldedTo("ColourAtlandı", "PagesAtlandı"),
  },
  {
    name: "asked: back to a marked question",
    setup: [
      ...asksNow("ask"),
      ...bothMarked,
      ...(phone ? [toggle] : []),
      row("Try the dev hub"),
      ...(phone ? [toggle] : []),
    ],
    act: (phone ? row : visit)(ASKS),
    expect: `${marks(3)} && ${canSend(true)}`,
  },
  ...(phone
    ? []
    : [
        {
          name: "asked: another session moves above the waiting one",
          setup: [
            row("Try the dev hub"),
            `window.__other = location.hash.replace('#/s/', '')`,
            ...asksNow("ask"),
          ],
          act: `fetch('/api/op/sessions.send', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ args: { sessionId: window.__other, text: 'wait 40' }, opId: crypto.randomUUID() }) })`,
          settleMs: 2500,
          expect: `(() => { const titles = [...document.querySelectorAll('.srow-t')].map((title) => title.textContent); return titles.indexOf('Try the dev hub') < titles.indexOf(${JSON.stringify(ASKS)}); })()`,
        },
      ]),
  {
    name: "asked: reload with a question waiting",
    setup: asksNow("ask"),
    reload: "session",
    expect: `document.querySelectorAll('.ask-q').length === 2 && ${canSend(false)}`,
  },
  {
    name: "asked: reload after the answer",
    setup: [...asksNow("ask"), ...bothMarked, cardButton("Gönder"), readyAgain],
    reload: "session",
    expect: foldedTo(...ANSWERED),
  },
  {
    name: "asked: a plan arrives",
    setup: [...asks("plan"), closeSide, holdAnswers, send],
    act: letAnswersIn,
    settleMs: 2500,
    expect: `document.querySelector('.asked .plan[data-cut]') !== null && ${canSend(true)} && ${modeIs("Plan")}`,
  },
  {
    name: "asked: show the whole plan",
    setup: asksNow("plan"),
    act: `__flicker.click('.plan-more')`,
    expect: `document.querySelector('.plan').dataset.cut === undefined`,
  },
  {
    name: "asked: approve the plan",
    setup: [...asksNow("plan"), holdAnswers],
    act: cardButton("Onayla, kendisi yapsın"),
    expect: foldedTo("Plan onaylandı:", "Otomatik"),
  },
  {
    name: "asked: Claude leaves plan mode after the approval",
    setup: [...asksNow("plan"), holdAnswers, cardButton("Onayla, bana sorsun")],
    act: letAnswersIn,
    settleMs: 2500,
    expect: `${foldedTo("Plan onaylandı:", "Elle onay")} && ${modeIs("Elle onay")} && ${replied("The plan is approved")}`,
  },
  {
    name: "asked: Claude works on its own after the approval",
    setup: [...asksNow("plan"), holdAnswers, cardButton("Onayla, kendisi yapsın")],
    act: letAnswersIn,
    settleMs: 2500,
    expect: `${foldedTo("Plan onaylandı:", "Otomatik")} && ${modeIs("Otomatik")} && ${replied("The plan is approved")}`,
    after: [
      mutate(
        "sessions.setOptions",
        "{ sessionId: location.hash.replace('#/s/', ''), permissionMode: 'default' }",
      ),
    ],
  },
  {
    name: "asked: the form of a server arrives",
    setup: [...asks("form"), closeSide, holdAnswers, send],
    act: letAnswersIn,
    settleMs: 2500,
    expect: `document.querySelectorAll('.asked .form-item').length === 6 && ${canSend(true)}`,
  },
  {
    name: "asked: send a form that is not filled in",
    setup: asksNow("form"),
    act: cardButton("Gönder"),
    expect: `document.querySelectorAll('.form-fault').length === 1 && document.querySelector('.asked') !== null`,
  },
  {
    name: "asked: decline the form",
    setup: [...asksNow("form"), holdAnswers],
    act: cardButton("Reddet"),
    expect: foldedTo("bookings sunucusunun isteği reddedildi"),
  },
  {
    name: "asked: open the change field",
    setup: asksNow("plan"),
    act: cardButton("Düzelt"),
    expect: `document.activeElement === document.querySelector('.plan-fix textarea') && ${canSend(false)}`,
  },
  {
    name: "asked: request changes",
    setup: [...asksNow("plan"), cardButton("Düzelt"), write(".plan-fix textarea", PLAN_CHANGE), holdAnswers],
    act: cardButton("Gönder"),
    expect: foldedTo("Düzeltme istendi:", PLAN_CHANGE),
  },
  {
    name: "asked: Claude gets the change request",
    setup: [
      ...asksNow("plan"),
      cardButton("Düzelt"),
      write(".plan-fix textarea", PLAN_CHANGE),
      holdAnswers,
      cardButton("Gönder"),
    ],
    act: letAnswersIn,
    settleMs: 2500,
    expect: `${foldedTo("Düzeltme istendi:", PLAN_CHANGE)} && ${modeIs("Plan")} && ${replied(PLAN_CHANGE)}`,
  },
  {
    name: "asked: a new session with the last choices",
    setup: [...openAsks, rememberOpus, closeSide, slash("/clear")],
    act: send,
    fresh: true,
    expect: `${modeIs("Plan")} && document.querySelector('.pill-name')?.textContent === 'Opus 5.5' && document.querySelector('.pill-suffix')?.textContent === 'Yüksek' && document.querySelector('.topbar-title').textContent === 'Yeni oturum'`,
  },
];

const CHANGES = "Changed lines";
const CHANGED = `[...document.querySelectorAll('.log .ev-step')].filter((item) => item.querySelector('.change-count') !== null).at(-1)`;
const refusePerm = `[...document.querySelectorAll('.perm[data-open] .btn-outline')].at(-1)?.click()`;
const changes = (text: string) => [
  rail("Dev"),
  row(CHANGES),
  refusePerm,
  readyAgain,
  say(JSON.stringify(text)),
  closeSide,
];
const changedNow = (text: string) => [...changes(text), send, readyAgain];
const permButton = (name: string) => `__flicker.click('.perm[data-open] button', ${JSON.stringify(name)})`;
const sendAndHold = `(async () => {
  ${send};
  await ${until(`document.querySelector('.log .ev-step[data-pending]') !== null`, "the running tool")};
  __answers.hold();
})()`;
const permShown = until(`document.querySelector('.perm[data-open] .changes') !== null`, "the permission");
const ruleShown = until(`document.querySelector('.perm[data-open] .perm-keep') !== null`, "the rule");
const freshTool = say("'tool p' + crypto.randomUUID().slice(0, 6) + ' test'");
const foldChange = `${CHANGED}.querySelector('summary').click()`;
const logTo = (top: number) =>
  `(() => { const log = document.querySelector('.log'); log.scrollTop = ${top}; })()`;
const fits = `[document.documentElement, document.querySelector('.log')].every((box) => box.scrollWidth <= box.clientWidth)`;
const changeShows = (count: string, open: boolean) =>
  `${CHANGED}?.querySelector('.change-count').textContent === ${JSON.stringify(count)} && ${CHANGED}.querySelector('details').open === ${open} && ${fits}`;

const busyNow = until(`document.querySelector('.state')?.dataset.status === 'busy'`, "a running turn");
const lineOf = `([...document.querySelectorAll('.log .ev-user')].at(-1)?.querySelector('.ev-line')?.textContent ?? '')`;
const inLineNow = until(`${lineOf} === 'SıradaŞimdi gönderDüzenleSil'`, "the mark of a message in line");
const working = (text: string) => [
  ...openAsks,
  settleCard,
  readyAgain,
  say(JSON.stringify(text)),
  closeSide,
  send,
  busyNow,
  say("'sıradaki iş ' + crypto.randomUUID().slice(0, 6)"),
];
const stopAgain = [say("''"), interrupt, readyAgain];

const lineScenarios = (): readonly Scenario[] => [
  {
    name: "line: a message while Claude works",
    setup: working("slow 200"),
    act: send,
    expect: `${lineOf} === 'SıradaŞimdi gönderDüzenleSil'`,
    after: stopAgain,
  },
  {
    name: "line: take it back",
    setup: [...working("slow 200"), send, inLineNow],
    act: `__flicker.click('.ev-line-act', 'Düzenle')`,
    expect: `${lineOf} === 'Gönderilmedi' && document.querySelector('.composer textarea').value.startsWith('sıradaki iş')`,
    after: stopAgain,
  },
  {
    name: "line: Claude reads it",
    setup: [
      ...working("slow 60"),
      send,
      inLineNow,
      holdAnswers,
      `new Promise((done) => setTimeout(done, 9500))`,
    ],
    act: letAnswersIn,
    expect: `${lineOf} === '' && [...document.querySelectorAll('.log .ev-text')].length > 0`,
    after: [readyAgain],
  },
  {
    name: "line: Claude goes on while it waits",
    setup: [
      ...working("slow 200"),
      send,
      inLineNow,
      holdAnswers,
      `new Promise((done) => setTimeout(done, 3000))`,
    ],
    act: letAnswersIn,
    expect: `${lineOf} === 'SıradaŞimdi gönderDüzenleSil' && document.querySelector('.chat-list > li:last-child').matches('.ev-user')`,
    after: stopAgain,
  },
  {
    name: "line: an interrupt",
    setup: [...working("slow 200"), send, inLineNow],
    act: interrupt,
    expect: `${lineOf} === 'Gönderilmedi'`,
    after: [say("''"), readyAgain],
  },
];

const typed = (text: string) =>
  `(() => { const field = document.querySelector('.composer textarea'); field.focus(); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(field, ${JSON.stringify(text)}); field.setSelectionRange(${text.length}, ${text.length}); field.dispatchEvent(new Event('input', { bubbles: true })); })()`;
const openSessionMenu = `__flicker.click('.topbar button', 'Diğer')`;
const openMore = `[...document.querySelectorAll('.msg-more')].at(-1).click()`;
const menuEntry = (name: string) =>
  `__flicker.click('[role="menu"] [role^="menuitem"]', ${JSON.stringify(name)})`;
const listedFiles = (count: string) => `document.querySelectorAll('.slash-item').length ${count}`;
const askScene = (text: string) => [
  ...openAsks,
  settleCard,
  readyAgain,
  say(JSON.stringify(text)),
  closeSide,
  send,
  readyAgain,
];
const openChanged = `document.querySelectorAll('.changes-files summary')[4].click()`;
const linesOfChanged = `document.querySelectorAll('.changes-files details')[4].querySelectorAll('.changes [data-sign], .changes ins, .changes del').length > 0`;
const pressChanged = (at: number) => `document.querySelectorAll('.changes-file')[${at}].click()`;
const viewed = (name: string) =>
  `document.querySelector('.diff-view h2 > b')?.textContent === '${name}' && document.querySelectorAll('.diff-view .dv-line').length > 0`;
const firstTab = `localStorage.removeItem('apex.side.v1')`;
const besideChat = `${firstTab}; document.querySelector('.topbar-changes').click()`;
const asideGone = `document.querySelector('.changes-side') === null`;
const closeAside = `if (!(${asideGone})) ${besideChat}`;
const changedListed = `document.querySelectorAll('.changes-files :is(.changes-file, details)').length === 6`;
const filesListed = until(changedListed, "the changed files");
const markListed = `void (window.__listed = document.querySelector('.changes-files .changes-file'))`;
const sameListed = `window.__listed.isConnected`;
const pressTab = (name: string) => `__flicker.click('.dtab-a', ${JSON.stringify(name)})`;
const paneTitles = `[...document.querySelectorAll('[data-pane]')].map((pane) => pane.querySelector('.topbar-title')?.textContent).join('|')`;
const shownBeside = (...names: string[]) =>
  `${paneTitles} === ${JSON.stringify(names.join("|"))} && [...document.querySelectorAll('.log')].every((log) => log.scrollWidth <= log.clientWidth && log.querySelector('.chat-list > li') !== null)`;
const tabCount = (count: number) => `document.querySelectorAll('.dtab').length === ${count}`;
const splitNow = `document.querySelector('.dtabs-split').click()`;
const typedHere = (text: string) =>
  `(() => { const field = document.querySelector('[data-pane][data-active] .composer textarea'); field.focus(); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(field, ${JSON.stringify(text)}); field.dispatchEvent(new Event('input', { bubbles: true })); })()`;
const emptyDesk = `(async () => {
  for (let tab = document.querySelector('.dtab-x'); tab !== null; tab = document.querySelector('.dtab-x')) {
    tab.click();
    await new Promise((done) => setTimeout(done, 60));
  }
  document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
})()`;
const oneKept = [rail("Dev"), emptyDesk, row("Try the dev hub"), side, typedHere("half a thought")];
const twoTabs = [...oneKept, row("Long history"), typedHere("another one")];
const twoSides = [...twoTabs, splitNow, until(shownBeside("Try the dev hub", "Long history"), "two sides")];
const tabScenarios = (phone: boolean): readonly Scenario[] =>
  phone
    ? []
    : [
        {
          name: "tabs: the second one brings the bar",
          setup: oneKept,
          act: visit("Long history"),
          expect: `${tabCount(2)} && ${shownBeside("Long history")}`,
        },
        {
          name: "tabs: to the other one",
          setup: twoTabs,
          act: pressTab("Try the dev hub"),
          expect: `${tabCount(2)} && ${shownBeside("Try the dev hub")}`,
        },
        {
          name: "tabs: from a page to a chat",
          setup: [...oneKept, link("Claude hesapları")],
          act: pressTab("Try the dev hub"),
          expect: `${tabCount(2)} && ${shownBeside("Try the dev hub")}`,
        },
        {
          name: "tabs: close the active one",
          setup: twoTabs,
          act: `document.querySelector('.dtab[data-current] .dtab-x').click()`,
          expect: `${tabCount(0)} && ${shownBeside("Try the dev hub")}`,
        },
        {
          name: "tabs: reload with two",
          setup: twoTabs,
          reload: "session",
          expect: `${tabCount(2)} && ${shownBeside("Long history")}`,
        },
        {
          name: "sides: split to the right",
          setup: twoTabs,
          act: splitNow,
          expect: shownBeside("Try the dev hub", "Long history"),
        },
        {
          name: "sides: wake the other one",
          setup: twoSides,
          act: pressTab("Try the dev hub"),
          expect: `${shownBeside("Try the dev hub", "Long history")} && document.querySelector('[data-pane]').dataset.active !== undefined`,
        },
        {
          name: "sides: another chat in one of them",
          setup: twoSides,
          act: visit("Questions and plans"),
          expect: shownBeside("Try the dev hub", "Questions and plans"),
        },
        {
          name: "sides: close one",
          setup: twoSides,
          act: `document.querySelector('[data-pane][data-active] .dtab-x').click()`,
          expect: shownBeside("Try the dev hub"),
        },
        {
          name: "sides: close the side bar",
          setup: twoSides,
          act: toggle,
          expect: `document.querySelector('.sidebar') === null && ${shownBeside("Try the dev hub", "Long history")}`,
          after: [toggle],
        },
        {
          name: "sides: reload with two",
          setup: twoSides,
          reload: "session",
          expect: shownBeside("Try the dev hub", "Long history"),
        },
        {
          name: "sides: Claude answers in one of them",
          setup: [
            ...twoSides,
            typedHere("say hello from this side"),
            holdAnswers,
            `document.querySelector('[data-pane][data-active] .composer button[type="submit"]').click()`,
          ],
          act: letAnswersIn,
          settleMs: 2400,
          expect: `${shownBeside("Try the dev hub", "Long history")} && document.querySelector('[data-pane][data-active] .chat-list').textContent.includes('hello from this side')`,
        },
      ];
const terminalButton = `[...document.querySelectorAll('.topbar button')].find((button) => button.getAttribute('aria-label') === 'Terminal')`;
const terminalsShown = (panes: number, tabs: number) =>
  `document.querySelectorAll('[data-pane]').length === ${panes} && document.querySelectorAll('.dtab').length === ${tabs} && document.querySelector('.term-face .xterm-screen') !== null && document.querySelector('.term-over, .term-note') === null`;
const closeTerminals = `(async () => {
  const ask = async (name, args) => (await (await fetch('/api/op/terminals.' + name, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ args, opId: crypto.randomUUID() }) })).json()).data;
  for (const { id } of (await ask('list', {})).items) await ask('close', { id, sure: true });
})()`;
const restABit = `new Promise((done) => setTimeout(done, 400))`;
const beforeTerminal = [
  until(`document.querySelector('.toast-root') === null`, "the last notice to go"),
  rail("Dev"),
  emptyDesk,
  row("Files and images"),
  side,
  typedHere("half a thought"),
];
const oneTerminal = [
  ...beforeTerminal,
  `${terminalButton}.click()`,
  until(terminalsShown(2, 2), "the terminal"),
  restABit,
];
const anotherTerminal = `[...document.querySelectorAll('[data-active] .dtabs-split')].find((button) => button.getAttribute('aria-label') === 'Burada yeni terminal').click()`;
const terminalScenarios = (phone: boolean): readonly Scenario[] =>
  phone
    ? [
        {
          name: "terminal: open it",
          setup: [rail("Dev"), row("Try the dev hub"), openSessionMenu],
          act: menuEntry("Terminal"),
          expect: `document.querySelector('.term-face .xterm-screen') !== null && document.querySelector('.term .topbar') !== null`,
          after: [closeTerminals],
        },
      ]
    : [
        {
          name: "terminal: open it below the chat",
          setup: beforeTerminal,
          act: `${terminalButton}.click()`,
          expect: terminalsShown(2, 2),
          after: [closeTerminals],
        },
        {
          name: "terminal: a second one",
          setup: oneTerminal,
          act: anotherTerminal,
          expect: terminalsShown(2, 3),
          after: [closeTerminals],
        },
        {
          name: "terminal: from one to the other",
          setup: [...oneTerminal, anotherTerminal, until(terminalsShown(2, 3), "two terminals"), restABit],
          act: `document.querySelector('[data-active] .dtab-a').click()`,
          expect: terminalsShown(2, 3),
          after: [closeTerminals],
        },
        {
          name: "terminal: another session above it",
          setup: oneTerminal,
          act: visit("Long history"),
          expect: terminalsShown(2, 3),
          after: [closeTerminals],
        },
        {
          name: "terminal: reload",
          setup: oneTerminal,
          reload: "session",
          expect: terminalsShown(2, 2),
          after: [closeTerminals],
        },
        {
          name: "terminal: close it",
          setup: oneTerminal,
          act: `document.querySelector('[data-active] .dtab-x').click()`,
          expect: `document.querySelectorAll('[data-pane]').length === 1 && document.querySelector('.term') === null`,
          after: [closeTerminals],
        },
      ];
const sideTab = (name: string) => `document.querySelector('[data-side="${name}"]').click()`;
const sideLine = (name: string) =>
  `[...document.querySelectorAll('.changes-files .changes-line')].find((line) => (line.querySelector('.changes-name, b')?.textContent ?? '') === '${name}')`;
const treeListed = `${sideLine("README.md")} !== undefined`;
const historyListed = `document.querySelectorAll('.git-commit').length >= 50`;
const sideScene = (phone: boolean, tab: string, listed: string): readonly Step[] => [
  ...(phone
    ? [...askScene("say hello"), firstTab, openSessionMenu, menuEntry("Dosyalar ve git")]
    : [rail("Dev"), row("Try the dev hub"), besideChat]),
  filesListed,
  sideTab(tab),
  until(listed, `the tab ${tab}`),
];
const pressLine = (name: string) => `${sideLine(name)}.click()`;
const folderOpen = (name: string, inside: string): readonly Step[] => [
  pressLine(name),
  until(`${sideLine(inside)} !== undefined`, `the folder ${name}`),
];
const markedFile = `document.querySelector('.diff-view h2 > b')?.textContent === 'total.ts' && document.querySelectorAll('.diff-view .cv-mark').length > 0`;
const explorerScenarios = (phone: boolean): readonly Scenario[] => {
  const files = sideScene(phone, "files", treeListed);
  const history = sideScene(phone, "history", historyListed);
  const cart = [...files, ...folderOpen("src", "cart"), ...folderOpen("cart", "total.ts")];
  const after = [
    sideTab("changes"),
    ...(phone ? [`document.querySelector('.dialog-x')?.click()`] : [closeAside]),
  ];
  return [
    {
      name: "explorer: from the changes to the files",
      setup: sideScene(phone, "changes", changedListed),
      act: sideTab("files"),
      expect: `${treeListed} && ${fits}`,
      after,
    },
    {
      name: "explorer: open a folder",
      setup: files,
      act: pressLine("src"),
      expect: `${sideLine("cart")} !== undefined && ${fits}`,
      after,
    },
    {
      name: "explorer: open a changed file",
      setup: cart,
      act: pressLine("total.ts"),
      expect: `${markedFile} && ${fits}`,
      after,
    },
    {
      name: "explorer: another file",
      setup: [...cart, pressLine("total.ts"), until(markedFile, "the file")],
      act: phone
        ? `document.querySelector('.diff-view .changes-head button:last-of-type').click()`
        : pressLine("index.ts"),
      expect: phone
        ? `document.querySelector('.diff-view') === null && ${fits}`
        : `document.querySelector('.diff-view h2 > b')?.textContent === 'index.ts' && ${fits}`,
      after,
    },
    {
      name: "explorer: from the files to the history",
      setup: files,
      act: sideTab("history"),
      expect: `${historyListed} && ${fits}`,
      after,
    },
    {
      name: "explorer: open a commit",
      setup: history,
      act: `document.querySelectorAll('.git-line')[1].click()`,
      expect: `document.querySelectorAll('.git-body .changes-file').length === 5 && ${fits}`,
      after,
    },
    {
      name: "explorer: older commits",
      setup: history,
      act: `(() => { const log = document.querySelector('.git-log'); log.scrollTop = log.scrollHeight - log.clientHeight - 200; })()`,
      expect: `document.querySelectorAll('.git-commit').length >= 100 && ${fits}`,
      after,
    },
  ];
};
const asideScenarios = (phone: boolean): readonly Scenario[] =>
  phone
    ? []
    : [
        {
          name: "aside: close the changed files",
          setup: [...askScene("say hello"), besideChat, filesListed],
          act: besideChat,
          expect: `${asideGone} && ${fits}`,
        },
        {
          name: "aside: another session",
          setup: [rail("Dev"), row("Try the dev hub"), besideChat, filesListed, markListed],
          act: visit("Long history"),
          expect: `${sameListed} && ${changedListed} && ${fits}`,
          after: [closeAside],
        },
        {
          name: "aside: back to a session",
          setup: [
            rail("Dev"),
            row("Try the dev hub"),
            side,
            besideChat,
            filesListed,
            row("Long history"),
            filesListed,
          ],
          act: visit("Try the dev hub"),
          expect: `${changedListed} && ${fits}`,
          after: [closeAside],
        },
        {
          name: "aside: reload the session",
          setup: [rail("Dev"), row("Try the dev hub"), besideChat, filesListed],
          reload: "session",
          expect: `${changedListed} && ${fits}`,
          after: [closeAside],
        },
        {
          name: "aside: Claude finishes a turn",
          setup: [
            ...askScene("say hello"),
            besideChat,
            filesListed,
            say("'edit 3'"),
            pressChanged(4),
            until(viewed("total.ts"), "the lines"),
            holdAnswers,
            send,
          ],
          act: letAnswersIn,
          settleMs: 4000,
          expect: `${viewed("total.ts")} && ${changedListed}`,
          after: [readyAgain, closeAside],
        },
        {
          name: "aside: open a file",
          setup: [rail("Dev"), row("Try the dev hub"), besideChat, filesListed],
          act: pressChanged(4),
          expect: `${viewed("total.ts")} && ${fits}`,
          after: [closeAside],
        },
        {
          name: "aside: another file",
          setup: [
            rail("Dev"),
            row("Try the dev hub"),
            besideChat,
            filesListed,
            pressChanged(4),
            until(viewed("total.ts"), "the lines"),
          ],
          act: pressChanged(5),
          expect: `${viewed("old-prices.ts")} && ${fits}`,
          after: [closeAside],
        },
        {
          name: "aside: close a file",
          setup: [
            rail("Dev"),
            row("Try the dev hub"),
            besideChat,
            filesListed,
            pressChanged(4),
            until(viewed("total.ts"), "the lines"),
          ],
          act: `document.querySelector('.diff-view .changes-head button:last-of-type').click()`,
          expect: `document.querySelector('.diff-view') === null && ${changedListed} && ${fits}`,
          after: [closeAside],
        },
      ];
const webLink = `[...document.querySelectorAll('.log .ev-text .typeset a')].at(-1)`;
const webScene = [
  ...askScene("say Try http://localhost:8090/en/games/crates/ now"),
  until(`${webLink} !== undefined`, "the link"),
  `${webLink}.click()`,
  until(`document.querySelector('[role="menu"]') !== null`, "the menu"),
];
const shareScene = [
  ...webScene,
  menuEntry("Paylaş"),
  until(`document.querySelector('.share') !== null`, "the dialog"),
];
const leaveShare = `document.querySelector('.dialog-x')?.click()`;
const closeShare = `(async () => {
  document.querySelector('.live-place button')?.click();
  await new Promise((done) => setTimeout(done, 400));
  document.querySelector('.live-links li button')?.click();
})()`;
const shareSite = [
  `document.querySelectorAll('.share-scope b')[2].click()`,
  `[...document.querySelectorAll('.share-foot button')].at(-1).click()`,
];
const counted = `document.querySelector('.live-place button') !== null`;
const webScenarios = (): readonly Scenario[] => [
  {
    name: "web: press a link",
    setup: askScene("say Try http://localhost:8090/en/games/crates/ now"),
    act: `${webLink}.click()`,
    expect: `document.querySelectorAll('[role="menuitem"]').length === 3`,
    after: [pressEscape],
  },
  {
    name: "web: share a link",
    setup: webScene,
    act: menuEntry("Paylaş"),
    expect: `document.querySelector('.share-more a') !== null && ${fits}`,
    after: [leaveShare],
  },
  {
    name: "web: share by a pattern",
    setup: shareScene,
    act: `document.querySelectorAll('.share-scope b')[1].click()`,
    expect: `document.querySelector('.share-word[data-tone="ok"]') !== null && ${fits}`,
    after: [leaveShare],
  },
  {
    name: "web: share the site",
    setup: [...shareScene, shareSite[0] ?? ""],
    act: shareSite[1] ?? "",
    expect: `${counted} && document.querySelector('.share') === null && ${fits}`,
    after: [closeShare],
  },
  {
    name: "web: reload with a public link",
    setup: [...shareScene, ...shareSite, until(counted, "the count")],
    reload: "session",
    expect: `${counted} && ${fits}`,
    after: [closeShare],
  },
];

const panelScenarios = (phone: boolean): readonly Scenario[] => [
  {
    name: "claude: the files for an @",
    setup: [...askScene("say hello")],
    act: typed("bak: @"),
    expect: `${listedFiles("> 5")} && ${fits}`,
    after: [say("''")],
  },
  {
    name: "claude: more letters after an @",
    setup: [...askScene("say hello"), typed("bak: @"), until(listedFiles("> 5"), "the files")],
    act: typed("bak: @cart"),
    expect: `${listedFiles("> 0")} && document.querySelector('.slash-item').getAttribute('aria-label').includes('cart') && ${fits}`,
    after: [say("''")],
  },
  {
    name: "claude: two servers want something",
    setup: [...openAsks, settleCard, readyAgain, say(JSON.stringify("mcp")), closeSide, holdAnswers, send],
    act: letAnswersIn,
    settleMs: 2500,
    expect: `document.querySelector('.cstatus-servers')?.textContent === '2 MCP sunucusu seni bekliyor' && ${fits}`,
  },
  {
    name: "claude: open the servers",
    setup: askScene("mcp"),
    act: `document.querySelector('.cstatus-servers').click()`,
    expect: `document.querySelectorAll('.mcp-row').length === 3`,
  },
  {
    name: "claude: open the changed files",
    setup: [...askScene("say hello"), ...(phone ? [openSessionMenu] : [])],
    act: phone ? menuEntry("Dosyalar ve git") : besideChat,
    expect: changedListed,
    after: phone ? [] : [closeAside],
  },
  ...(phone
    ? [
        {
          name: "claude: open the lines of a changed file",
          setup: [...askScene("say hello"), openSessionMenu, menuEntry("Dosyalar ve git"), filesListed],
          act: openChanged,
          expect: linesOfChanged,
        },
        {
          name: "claude: open the lines of a changed file again",
          setup: [
            ...askScene("say hello"),
            openSessionMenu,
            menuEntry("Dosyalar ve git"),
            filesListed,
            openChanged,
            until(linesOfChanged, "the lines"),
            openChanged,
          ],
          act: openChanged,
          expect: linesOfChanged,
        },
      ]
    : []),
  {
    name: "claude: open the way back for files",
    setup: [...askScene("edit 5"), openMore],
    act: menuEntry("Dosyaları buraya geri al…"),
    expect: `document.querySelectorAll('.rewind-files li').length > 0`,
  },
  {
    name: "claude: a copy from a message",
    setup: [...askScene("say one"), say("'say two'"), send, readyAgain, openMore],
    act: menuEntry("Buradan yeni oturum aç"),
    expect: `document.querySelector('.composer textarea').value === 'say two' && document.querySelector('.ev-notice:last-child') !== null`,
    after: [
      say("''"),
      `(async () => {
        const copy = location.hash.replace('#/s/', '');
        location.hash = '#/';
        await ${mutate("sessions.delete", "{ sessionId: copy }")};
      })()`,
    ],
  },
  {
    name: "claude: open a command that runs",
    setup: [
      ...askScene("say hello"),
      say("'bgrun 40'"),
      send,
      until(`document.querySelector('.ev-task[data-task="running"]') !== null`, "the command"),
    ],
    act: `[...document.querySelectorAll('.ev-task summary')].at(-1).click()`,
    expect: `(document.querySelector('.task-output .code-block')?.textContent ?? '').includes('step 1')`,
    after: [say("''"), readyAgain],
  },
];
const FILES_SAID = "say Hazır: `docs/ödeme planı.md` ve `src/cart/total.ts:60`";
const fileNamed = (path: string) =>
  `[...document.querySelectorAll('.log [data-path=${JSON.stringify(path)}]')].at(-1).click()`;
const fileMenuShown = until(`document.querySelector('.menu .menu-item') !== null`, "the menu of the file");
const viewerShown = `document.querySelector('.file-view .fv-body') !== null`;
const pathScenarios = (): readonly Scenario[] => [
  {
    name: "file: the menu of a path",
    setup: askScene(FILES_SAID),
    act: fileNamed("docs/ödeme planı.md"),
    expect: `document.querySelectorAll('.menu .menu-item').length === 3 && ${fits}`,
  },
  {
    name: "file: open a document",
    setup: [...askScene(FILES_SAID), fileNamed("docs/ödeme planı.md"), fileMenuShown],
    act: menuEntry("Görüntüle"),
    expect: `document.querySelector('.file-view .typeset h1')?.textContent === 'Ödeme planı' && document.activeElement === document.querySelector('.fv-body') && document.querySelector('.tooltip') === null && ${fits}`,
  },
  {
    name: "file: open code at its line",
    setup: [...askScene(FILES_SAID), fileNamed("src/cart/total.ts"), fileMenuShown],
    act: menuEntry("Görüntüle"),
    expect: `document.querySelector('.file-view [data-hit]') !== null && document.querySelector('.fv-body').scrollTop > 0 && ${fits}`,
  },
  {
    name: "file: from a document to its source",
    setup: [
      ...askScene(FILES_SAID),
      fileNamed("docs/ödeme planı.md"),
      fileMenuShown,
      menuEntry("Görüntüle"),
      until(viewerShown, "the file"),
    ],
    act: `__flicker.click('.file-view [role="radio"]', 'Kaynak')`,
    expect: `document.querySelector('.file-view .fv-line').getBoundingClientRect().height >= 14 && document.querySelector('.fv-body').scrollTop === 0 && ${fits}`,
  },
  {
    name: "file: a link inside a document",
    setup: [
      ...askScene(FILES_SAID),
      fileNamed("docs/ödeme planı.md"),
      fileMenuShown,
      menuEntry("Görüntüle"),
      until(viewerShown, "the file"),
    ],
    act: `document.querySelector('.file-view a[data-path]').click()`,
    expect: `document.querySelector('.file-view h2')?.textContent === 'total.ts'`,
  },
];
const waitingTwo = [
  ...askScene("say hello"),
  say("'slow 60'"),
  send,
  say("'say first'"),
  send,
  say("'say second'"),
  send,
  until(`document.querySelectorAll('.ev-line-act').length === 6`, "two waiting messages"),
];
const messageScenarios = (): readonly Scenario[] => [
  {
    name: "message: send the waiting one now",
    setup: [
      rail("Dev"),
      row("Try the dev hub"),
      readyAgain,
      closeSide,
      say("'slow 60'"),
      send,
      say("'slow 50'"),
      send,
      until(`document.querySelectorAll('.ev-line-act').length === 3`, "a waiting message"),
    ],
    act: `__flicker.click('.ev-line-act', 'Şimdi gönder')`,
    settleMs: 2500,
    expect: `document.querySelector('.ev-line') === null && ${fits}`,
    after: [say("''"), interrupt, readyAgain],
  },
  {
    name: "message: delete a waiting one",
    setup: waitingTwo,
    act: `__flicker.click('.ev-line-act', 'Sil')`,
    expect: `document.querySelectorAll('.ev-line-act').length === 3 && document.querySelector('.composer textarea').value === ''`,
    after: [interrupt, readyAgain, say("''")],
  },
  {
    name: "message: write while Claude works",
    setup: [...askScene("say hello"), say("'slow 60'"), send],
    act: typed("a draft"),
    expect: `document.querySelector('.composer [aria-label="Kes"]') !== null && document.querySelector('.composer [type="submit"]') !== null && ${fits}`,
    after: [say("''"), interrupt, readyAgain],
  },
  {
    name: "message: copy an answer",
    setup: askScene("say hello"),
    act: `[...document.querySelectorAll('.ev-turn .msg-act')].at(-2).click()`,
    expect: fits,
  },
  {
    name: "message: a new session after an answer",
    setup: askScene("say hello"),
    act: `[...document.querySelectorAll('.ev-turn .msg-act')].at(-1).click()`,
    settleMs: 2500,
    expect: `document.querySelector('.ev-notice:last-child a') !== null && document.querySelector('.composer textarea').value === ''`,
  },
  {
    name: "message: open the context card",
    setup: askScene("say hello"),
    act: `document.querySelector('.cstatus-ctx').click()`,
    expect: `document.querySelectorAll('.ctx-card tbody tr').length === 7 && ${fits}`,
  },
  {
    name: "message: the prompt above comes with a scroll",
    setup: [rail("Dev"), hash("#/"), row("Long history"), closeSide],
    act: `(() => { const log = document.querySelector('.log'); const answer = [...log.querySelectorAll('.ev-text')].at(-4); log.scrollTop += answer.getBoundingClientRect().bottom - log.getBoundingClientRect().top - 60; })()`,
    expect: `document.querySelector('.pin') !== null && ${fits}`,
  },
];
const cardSaid = (title: string) =>
  `[...document.querySelectorAll('.chat-notice .alert-title')].at(-1)?.textContent === ${JSON.stringify(title)} && ${fits}`;
const mailSaid = (words: string): string =>
  `([...document.querySelectorAll('.ev-mail')].at(-1)?.textContent ?? '').includes('${words}')`;
const moveShown = until(`document.querySelector('.to-back') !== null`, "the button that moves the work");
const pressMove = `document.querySelector('.to-back').click()`;
const TALL_ANSWER = `say ${Array.from({ length: 30 }, (_, line) => `line ${line + 1}`).join("\n\n")}`;
const aboutTo = (text: string) => [...askScene(TALL_ANSWER), say(JSON.stringify(text))];
const toldScenarios = (): readonly Scenario[] => [
  {
    name: "told: a rule stops the message",
    setup: [...aboutTo("blocked Prompt names a customer: remove it first"), holdAnswers, send],
    act: letAnswersIn,
    settleMs: 1500,
    expect: cardSaid("Mesajını makinedeki bir kural durdurdu"),
    after: [readyAgain],
  },
  {
    name: "told: the conversation is not compacted",
    setup: [...aboutTo("nocompact"), holdAnswers, send],
    act: letAnswersIn,
    settleMs: 2500,
    expect: cardSaid("Sohbet sıkıştırılamadı"),
    after: [readyAgain],
  },
  {
    name: "told: another model takes over",
    setup: [...aboutTo("handover"), holdAnswers, send],
    act: letAnswersIn,
    settleMs: 2500,
    expect: cardSaid("Oturum Haiku 5.5 ile sürüyor"),
    after: [readyAgain],
  },
  {
    name: "mail: another session writes",
    setup: [...aboutTo("peer Is the **build** green?"), holdAnswers, send],
    act: letAnswersIn,
    settleMs: 2500,
    expect: `${mailSaid("Gelen mesaj · release notes")} && ${fits}`,
    after: [readyAgain],
  },
  {
    name: "mail: another session writes while Claude works",
    setup: [...aboutTo("peernow And the docs?"), holdAnswers, send],
    act: letAnswersIn,
    settleMs: 2500,
    expect: `${mailSaid("Gelen mesaj · release notes")} && ${fits}`,
    after: [readyAgain],
  },
  {
    name: "mail: Claude writes to another session",
    setup: [...aboutTo("send docs Is it green?"), holdAnswers, send],
    act: letAnswersIn,
    settleMs: 2500,
    expect: `${mailSaid("Giden mesaj · docs")} && ${mailSaid("gönderildi")} && ${fits}`,
    after: [readyAgain],
  },
  {
    name: "mail: a message is opened",
    setup: [
      ...aboutTo("send docs Is it green?"),
      send,
      until(mailSaid("gönderildi"), "the card"),
      readyAgain,
    ],
    act: `[...document.querySelectorAll('.ev-mail summary')].at(-1).click()`,
    settleMs: 900,
    expect: `[...document.querySelectorAll('.ev-mail details')].at(-1).open && ${fits}`,
  },
  {
    name: "mail: a held message is lost",
    setup: [...aboutTo("held drop"), holdAnswers, send],
    act: letAnswersIn,
    settleMs: 2500,
    expect: cardSaid("Teslim edilmeyen mesaj · release notes"),
    after: [readyAgain],
  },
  {
    name: "told: a command runs long enough to be moved",
    setup: [...aboutTo("long 40"), holdAnswers, send],
    act: letAnswersIn,
    settleMs: 2000,
    expect: `document.querySelector('.to-back') !== null && ${fits}`,
    after: [interrupt, readyAgain],
  },
  {
    name: "told: move a command to the background",
    setup: [...aboutTo("long 60"), send, moveShown, holdAnswers, pressMove],
    act: letAnswersIn,
    settleMs: 2000,
    expect: `document.querySelector('.to-back') === null && document.querySelector('.ev-task[data-task="running"]') !== null && document.querySelector('.tray') !== null && ${fits}`,
    after: [readyAgain],
  },
  {
    name: "told: move an agent to the background",
    setup: [...aboutTo("longagent 60"), send, moveShown, holdAnswers, pressMove],
    act: letAnswersIn,
    settleMs: 2000,
    expect: `document.querySelector('.to-back') === null && document.querySelector('.ev-agent[data-task="running"]') !== null && document.querySelector('.tray') !== null && ${fits}`,
    after: [readyAgain],
  },
  {
    name: "told: a typed name becomes the title",
    setup: [...aboutTo("/rename Elma işi"), holdAnswers, send],
    act: letAnswersIn,
    settleMs: 1500,
    expect: `document.querySelector('.topbar')?.textContent.includes('Elma işi') === true && ${fits}`,
    after: [
      readyAgain,
      `(async () => { const sessionId = location.hash.replace('#/s/', ''); await ${mutate("sessions.rename", "{ sessionId, title: ASKS_TITLE }")}; })()`.replace(
        "ASKS_TITLE",
        JSON.stringify(ASKS),
      ),
    ],
  },
];
const outsideHere = `[...document.querySelectorAll('.log .ev-notice')].some((row) => row.textContent.includes("Hub'ın dışında yazıldı: 4 mesaj"))`;
const outsideCard = `(document.querySelector('.out-words b')?.textContent ?? '') === "Bu konuşma hub'ın dışında da sürmüş"`;
const backToIt = `(() => { location.hash = globalThis.__left; })()`;
const wentOut = [
  ...askScene("say hello"),
  say("'outside'"),
  send,
  readyAgain,
  `(() => { globalThis.__left = location.hash; location.hash = '#/machines'; })()`,
  `new Promise((done) => setTimeout(done, 3200))`,
];
const outsideScenarios = (): readonly Scenario[] => [
  {
    name: "outside: a session that went on outside is opened",
    setup: wentOut,
    act: backToIt,
    settleMs: 2500,
    expect: `${outsideCard} && ${fits}`,
    after: [
      `document.querySelector('.out-get').click()`,
      until(outsideHere, "the messages"),
      say("'say back again'"),
      send,
      readyAgain,
    ],
  },
  {
    name: "outside: get what was written outside",
    setup: [...wentOut, backToIt, until(outsideCard, "the word about it")],
    act: `document.querySelector('.out-get').click()`,
    settleMs: 2500,
    expect: `${outsideHere} && !(${outsideCard}) && ${fits}`,
    after: [say("'say back again'"), send, readyAgain],
  },
  {
    name: "outside: nothing new",
    setup: [...askScene("say hello"), openSessionMenu],
    act: menuEntry("Dışarıda yazılanları al"),
    settleMs: 1500,
    expect: `(document.querySelector('.toast-root')?.textContent ?? '').includes('yeni bir şey yok') && ${fits}`,
  },
];
const PAST = "Ödeme sayfasındaki yavaşlık";
const pastRows = (count: string): string => `document.querySelectorAll('.past-row').length ${count}`;
const pastFits = `(() => { const box = document.querySelector('.past-box'); return box !== null && box.scrollWidth <= box.clientWidth && document.querySelector('.past').scrollHeight <= document.querySelector('.past').clientHeight; })()`;
const closePast = `document.querySelector('.past .dialog-x')?.click()`;
const forgetPast = `(async () => {
    const list = await ${ask("sessions.list", "{ archived: false }")};
    for (const { id, title } of list) {
      if (title === ${JSON.stringify(PAST)}) await ${mutate("sessions.delete", "{ sessionId: id }")};
    }
  })()`;
const pastScenarios = (): readonly Scenario[] => [
  {
    name: "past: /resume opens the list",
    setup: [...askScene("say hello"), say("'/resume'")],
    act: send,
    settleMs: 1500,
    expect: `${pastRows("> 20")} && ${pastFits} && ${fits}`,
    after: [closePast],
  },
  {
    name: "escape: the chat closes",
    setup: [...askScene("say hello")],
    act: pressEscape,
    settleMs: 1200,
    expect: `document.querySelector('.composer') === null && document.documentElement.scrollWidth <= innerWidth`,
  },
  {
    name: "escape: only the list closes",
    setup: [...askScene("say hello"), say("'/resume'"), send, until(pastRows("> 20"), "the list")],
    act: pressEscape,
    settleMs: 1200,
    expect: `document.querySelector('.past') === null && document.querySelector('.composer') !== null && ${fits}`,
  },
  {
    name: "past: look in all folders",
    setup: [...askScene("say hello"), say("'/resume'"), send, until(pastRows("> 20"), "the list")],
    act: `document.querySelectorAll('.past .seg-opt')[1].click()`,
    settleMs: 1500,
    expect: `document.querySelectorAll('.past-where').length > 20 && ${pastFits} && ${fits}`,
    after: [closePast],
  },
  {
    name: "past: a long conversation comes in",
    setup: [...askScene("say hello"), say("'/resume ödeme'"), send, until(pastRows("=== 1"), "the one")],
    act: `document.querySelector('.past-row').click()`,
    settleMs: 5000,
    expect: `document.querySelector('.past') === null && document.querySelector('.topbar')?.textContent.includes(${JSON.stringify(PAST)}) === true && document.querySelector('.log').textContent.includes('280 ms') && ${fits}`,
    after: [forgetPast],
  },
];
const ideaShown = until(`document.querySelector('.idea-take, .idea-use') !== null`, "the suggestion");
const ideaScenarios = (): readonly Scenario[] => [
  {
    name: "idea: a suggestion comes",
    setup: [
      ...openAsks,
      settleCard,
      readyAgain,
      say("'idea testleri çalıştır'"),
      closeSide,
      holdAnswers,
      send,
    ],
    act: letAnswersIn,
    settleMs: 2500,
    expect: `document.querySelector('.composer textarea').placeholder === 'testleri çalıştır'`,
  },
  {
    name: "idea: take it",
    setup: [...openAsks, settleCard, readyAgain, say("'idea testleri çalıştır'"), closeSide, send, ideaShown],
    act: `document.querySelector('.idea-take, .idea-use').click()`,
    expect: `document.querySelector('.composer textarea').value === 'testleri çalıştır' && document.querySelector('.idea-take, .idea-use') === null`,
    after: [say("''")],
  },
];

const changeScenarios = (phone: boolean): readonly Scenario[] => [
  {
    name: "changes: a running edit ends",
    setup: [...changes("edit"), sendAndHold],
    act: letAnswersIn,
    expect: `${changeShows("+3−1", true)} && ${replied("The change is through.")}`,
  },
  {
    name: "changes: an edit comes in",
    setup: [...changes("edit"), holdAnswers, send],
    act: letAnswersIn,
    settleMs: 2500,
    expect: changeShows("+3−1", true),
  },
  {
    name: "changes: a file is written over",
    setup: [...changes("rewrite"), sendAndHold],
    act: letAnswersIn,
    expect: changeShows("+4−2", true),
  },
  {
    name: "changes: a long new file",
    setup: [...changes("newfile 40"), sendAndHold],
    act: letAnswersIn,
    expect: changeShows("+40", false),
  },
  {
    name: "changes: an edit fails",
    setup: [...changes("badedit"), sendAndHold],
    act: letAnswersIn,
    expect: `[...document.querySelectorAll('.log .ev-step[data-failed]')].at(-1)?.querySelector('details').open === false && ${replied("did not work")} && ${fits}`,
  },
  {
    name: "changes: a permission for an edit arrives",
    setup: [...changes("askedit"), holdAnswers, send],
    act: letAnswersIn,
    settleMs: 2500,
    expect: `document.querySelector('.perm[data-open] .changes') !== null && document.querySelector('.perm[data-open] details') === null && ${fits}`,
  },
  {
    name: "changes: Claude goes on after the permission",
    setup: [...changes("askedit"), send, permShown, holdAnswers, permButton("İzin ver")],
    act: letAnswersIn,
    settleMs: 2500,
    expect: `document.querySelector('.perm[data-open]') === null && ${replied("The change is through.")} && ${fits}`,
  },
  {
    name: "changes: a rule is offered",
    setup: [...changes(""), freshTool, holdAnswers, send],
    act: letAnswersIn,
    settleMs: 2500,
    expect: `document.querySelector('.perm[data-open] .perm-keep')?.textContent.startsWith('Bir daha sorma, bu makinede bu projenin her oturumunda: p') === true && ${fits}`,
  },
  {
    name: "changes: a rule is kept",
    setup: [...changes(""), freshTool, send, ruleShown, holdAnswers, permButton("İzin ver, bir daha sorma")],
    act: letAnswersIn,
    settleMs: 2500,
    expect: `document.querySelector('.perm[data-open]') === null && [...document.querySelectorAll('.log .ev-perm-done')].at(-1)?.textContent.includes('kural kaydedildi') === true && ${replied("tool ran: p")} && ${fits}`,
  },
  {
    name: "changes: close an open one",
    setup: changedNow("edit"),
    act: foldChange,
    expect: changeShows("+3−1", false),
  },
  {
    name: "changes: open a long one",
    setup: changedNow("newfile 450"),
    act: foldChange,
    expect: changeShows("+450", true),
  },
  {
    name: "changes: back to one a person closed",
    setup: [...changedNow("edit"), foldChange, logTo(0)],
    act: logTo(1e7),
    expect: changeShows("+3−1", false),
  },
  {
    name: "changes: open the session",
    setup: [...changedNow("edit"), toggle, row("Try the dev hub"), ...(phone ? [toggle] : [])],
    act: (phone ? row : visit)(CHANGES),
    expect: changeShows("+3−1", true),
  },
  {
    name: "changes: reload the session",
    setup: changedNow("edit"),
    reload: "session",
    expect: changeShows("+3−1", true),
  },
  {
    name: "changes: reload with a permission waiting",
    setup: [...changes("askedit"), send, permShown],
    reload: "session",
    expect: `document.querySelector('.perm[data-open] .changes') !== null && ${fits}`,
  },
];

const deleteAsks = `(() => {
  const button = document.querySelector('.acc-del[data-armed]');
  if (button === null) return false;
  const { left, right, top, bottom } = button.getBoundingClientRect();
  return left >= 0 && right <= innerWidth && button.contains(document.elementFromPoint(right - 17, (top + bottom) / 2));
})()`;
const accountScenarios = (): readonly Scenario[] => [
  {
    name: "accounts: ask before a delete",
    setup: [rail("Dev"), hash("#/accounts"), closeSide],
    act: `document.querySelector('.acc-table tbody .acc-del').click()`,
    expect: deleteAsks,
  },
];

const DONE = "Changed lines";
const rowOf = (name: string) =>
  `[...document.querySelectorAll('.srow')].find((entry) => entry.querySelector('.srow-t')?.textContent === ${JSON.stringify(name)})`;
const rowSays = (name: string, sign: "work" | "dot" | "none") =>
  `(() => { const entry = ${rowOf(name)}; return entry !== undefined && (entry.querySelector('.srow-work') !== null) === ${sign === "work"} && (entry.querySelector('.srow-dot') !== null) === ${sign === "dot"}; })()`;
const farSend = (text: string) =>
  `fetch('/api/op/sessions.send', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ args: { sessionId: window.__done, text: ${JSON.stringify(text)} }, opId: crypto.randomUUID() }) })`;
const elsewhere = (op: string, more = "") => `(async () => {
    const list = await ${ask("sessions.list", "{ archived: false }")};
    const sessionId = list.find(({ title }) => title === ${JSON.stringify(FILES)}).id;
    await ${mutate(op, `{ sessionId, ${more} }`)};
  })()`;
const besideDone = [
  rail("Dev"),
  row(DONE),
  `window.__done = location.hash.replace('#/s/', '')`,
  settleCard,
  refusePerm,
  readyAgain,
  row("Try the dev hub"),
  until(rowSays(DONE, "none"), "a quiet row"),
];

const inMenu = (...names: string[]) =>
  `JSON.stringify([...document.querySelectorAll('[role="menu"] [role^="menuitem"]')].map((entry) => entry.textContent)) === ${JSON.stringify(JSON.stringify(names))}`;
const openForm = `__flicker.click('.stools button', 'Sırala ve süz')`;
const tickForm = (label: string) =>
  `[...document.querySelectorAll('.lview-opt')].find((entry) => entry.textContent === ${JSON.stringify(label)}).querySelector('input').click()`;
const inForm = (...labels: string[]) => [openForm, ...labels.map(tickForm), openForm];
const openSearch = `__flicker.click('.stools button', 'Ara')`;
const SPARE = "Long history";
const spareRow = `[...document.querySelectorAll('.srow')].find((entry) => entry.querySelector('.srow-t')?.textContent === ${JSON.stringify(SPARE)})`;
const rightClick = (element: string) =>
  `(() => { const at = ${element}; const box = at.getBoundingClientRect(); at.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: box.left + 60, clientY: box.top + 12 })); })()`;
const hitsCame = until("document.querySelector('.side-hit') !== null", "hits in messages");
const openHit = (text: string) =>
  `[...document.querySelectorAll('.side-hit')].find((hit) => hit.querySelector('.side-hit-text').textContent.endsWith(': ${text}') && !hit.textContent.includes('echo')).click()`;
const foundInSight = `(() => { const box = document.querySelector('.log').getBoundingClientRect(); const row = document.querySelector('.ev[data-found]')?.getBoundingClientRect(); return row !== undefined && row.top >= box.top && row.bottom <= box.bottom; })()`;
const rowMenu = (name: string) =>
  rightClick(
    `[...document.querySelectorAll('.srow-a')].find((entry) => entry.querySelector('.srow-t').textContent === ${JSON.stringify(name)})`,
  );
const folderMenu = rightClick(`document.querySelector('.sgroup-h')`);
const pressEscape = `document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`;
const undo = `__flicker.click('.toast-root button', 'Geri al')`;
const toastShown = until(`document.querySelector('.toast-root') !== null`, "the toast");
const dragToTop = `(async () => {
  const rows = [...document.querySelectorAll('.sgroup[data-folder] .srow')];
  const from = rows.at(-1).querySelector('.srow-a');
  window.__dragged = from.querySelector('.srow-t').textContent;
  const box = from.getBoundingClientRect();
  const top = rows[0].getBoundingClientRect().top + 4;
  const point = (target, name, clientY) => target.dispatchEvent(new PointerEvent(name, { bubbles: true, cancelable: true, pointerType: 'mouse', isPrimary: true, buttons: 1, clientX: box.left + 60, clientY }));
  point(from, 'pointerdown', box.top + 10);
  for (let step = 1; step <= 8; step++) {
    point(window, 'pointermove', box.top + 10 + ((top - box.top - 10) * step) / 8);
    await new Promise((done) => setTimeout(done, 40));
  }
})()`;
const spareIsBack = until(`${spareRow} !== undefined`, "the row");
const barHeight = `document.querySelector('.stools').offsetHeight`;
const sideScenarios = (phone: boolean): readonly Scenario[] => {
  const list = [
    rail("Dev"),
    ...(phone ? [] : [row("Try the dev hub"), side]),
    `window.__stools = ${barHeight}`,
  ];
  return [
    {
      name: "side bar: open the search",
      setup: list,
      act: openSearch,
      expect: `document.activeElement === document.querySelector('.side-query') && ${barHeight} === window.__stools`,
    },
    {
      name: "side bar: type a search",
      setup: [...list, openSearch],
      act: fill(".side-query", "dosya yok"),
      expect: `document.querySelector('.side-empty') !== null && document.querySelector('.side-hits-note') !== null`,
    },
    {
      name: "side bar: hits in messages while typing on",
      setup: [...list, openSearch, fill(".side-query", "message 1"), hitsCame],
      act: fill(".side-query", "message 12"),
      settleMs: 1500,
      expect: `document.querySelectorAll('.side-hit').length === 22`,
    },
    {
      name: "side bar: open a distant message",
      setup: [...list, openSearch, fill(".side-query", "message 7"), hitsCame],
      act: openHit("message 7"),
      settleMs: 1500,
      expect: `document.querySelector('.past-place') !== null && ${foundInSight}`,
    },
    {
      name: "side bar: open a message near the end",
      setup: [...list, openSearch, fill(".side-query", "message 200"), hitsCame],
      act: openHit("message 200"),
      settleMs: 1500,
      expect: `document.querySelector('.past-place') === null && ${foundInSight}`,
    },
    {
      name: "side bar: back to the latest messages",
      setup: [
        ...list,
        openSearch,
        fill(".side-query", "message 7"),
        hitsCame,
        openHit("message 7"),
        until("document.querySelector('.past-place') !== null", "the way back"),
      ],
      act: `document.querySelector('.past-place button').click()`,
      settleMs: 1500,
      expect: `document.querySelector('.past-place') === null && (() => { const log = document.querySelector(".log"); return log.scrollHeight - log.scrollTop - log.clientHeight < 2; })()`,
    },
    {
      name: "side bar: find one",
      setup: [...list, openSearch],
      act: fill(".side-query", "LONG"),
      expect: `document.querySelectorAll('.srow').length === 1`,
    },
    {
      name: "side bar: open the form",
      setup: list,
      act: openForm,
      expect: `document.querySelectorAll('.lview-opt').length >= 11`,
      after: [openForm],
    },
    {
      name: "side bar: only the unread, with the form open",
      setup: [...list, openForm],
      act: tickForm("Yalnız okunmamış"),
      expect: `document.querySelector('.stools-name').textContent === 'Okunmamış' && ${barHeight} === window.__stools && document.querySelector('.lview-form') !== null`,
      after: [openForm],
    },
    {
      name: "side bar: by status",
      setup: [...list, openForm],
      act: tickForm("Duruma göre"),
      expect: `document.querySelectorAll('.sgroup[data-folder]').length === 0 && document.querySelectorAll('.srow').length > 3`,
      after: [openForm],
    },
    {
      name: "side bar: all sessions with an archived one",
      setup: [...list, rowMenu(SPARE), menuEntry("Arşivle"), toastShown, openForm],
      act: tickForm("Bütün oturumlar"),
      expect: `${spareRow}?.dataset.archived === 'true'`,
      after: [openForm, rowMenu(SPARE), menuEntry("Arşivden çıkar"), spareIsBack],
    },
    {
      name: "side bar: reload with all sessions",
      setup: [...list, ...inForm("Bütün oturumlar")],
      reload: "session",
      expect: `document.querySelector('.stools-name')?.textContent === 'Bütün oturumlar' || document.querySelector('.sidebar') === null`,
    },
    {
      name: "side bar: drag a row to the top",
      setup: [...list, dragToTop],
      act: `window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerType: 'mouse', isPrimary: true }))`,
      expect: `document.querySelector('.sgroup[data-folder] .srow-t').textContent === window.__dragged && document.querySelector('.side-drop') === null`,
      after: [`document.querySelector('.sgroup[data-folder]').click()`],
    },
    {
      name: "side bar: the menu of a row",
      setup: list,
      act: rowMenu(SPARE),
      expect: `document.querySelectorAll('[role="menu"] [role^="menuitem"]').length === ${phone ? 7 : 8}`,
      after: [pressEscape],
    },
    {
      name: "side bar: the menu of a folder",
      setup: list,
      act: folderMenu,
      expect: `document.querySelectorAll('[role="menu"] [role^="menuitem"]').length === 5`,
      after: [pressEscape],
    },
    {
      name: "side bar: archive a row",
      setup: [...list, rowMenu(SPARE)],
      act: menuEntry("Arşivle"),
      expect: `${spareRow} === undefined && document.querySelector('.toast-root')?.textContent.includes('arşive kaldırıldı')`,
      after: [undo, spareIsBack],
    },
    {
      name: "side bar: undo",
      setup: [...list, rowMenu(SPARE), menuEntry("Arşivle"), toastShown],
      act: undo,
      expect: `${spareRow} !== undefined`,
    },
    {
      name: "side bar: pin a row",
      setup: [...list, rowMenu(SPARE)],
      act: menuEntry("En üste sabitle"),
      expect: `document.querySelector('.sgroup-n').textContent === 'Sabitlenenler' && document.querySelector('.srow-t').textContent === ${JSON.stringify(SPARE)}`,
      after: [rowMenu(SPARE), menuEntry("Sabitlemeyi kaldır")],
    },
    {
      name: "side bar: unpin a row",
      setup: [...list, rowMenu(SPARE), menuEntry("En üste sabitle"), rowMenu(SPARE)],
      act: menuEntry("Sabitlemeyi kaldır"),
      expect: `document.querySelector('.sgroup-n').textContent !== 'Sabitlenenler'`,
    },
    {
      name: "side bar: rename in the row",
      setup: [...list, `window.__row = ${spareRow}.offsetHeight`, rowMenu(SPARE)],
      act: menuEntry("Yeniden adlandır"),
      expect: `document.activeElement === document.querySelector('.srow-title') && ${spareRow}.offsetHeight === window.__row`,
      after: [pressEscape],
    },
    {
      name: "side bar: ask before a delete",
      setup: [...list, rowMenu(SPARE)],
      act: menuEntry("Sil"),
      expect: `document.querySelector('[role="alertdialog"] h2')?.textContent === 'Oturum silinsin mi?'`,
      after: [`__flicker.click('[role="alertdialog"] button', 'Vazgeç')`],
    },
    {
      name: "side bar: back to all",
      setup: [...list, ...inForm("Yalnız arşiv")],
      act: `document.querySelector('.side-clear').click()`,
      expect: `document.querySelector('.stools-name').textContent === 'Oturumlar' && document.querySelectorAll('.srow').length > 3`,
    },
  ];
};

const phoneScenarios = (phone: boolean): readonly Scenario[] =>
  phone
    ? [
        {
          name: "the session menu while Claude works",
          setup: working("slow 200"),
          act: openSessionMenu,
          expect: `${inMenu("Yeniden adlandır", "Arşivle", "Kopyasını aç", "Okunmadı say", "Terminal", "Dosyalar ve git", "Dışarıda yazılanları al", "MCP sunucuları", "Claude'u durdur", "Ayarlar", "Sil")} && document.querySelectorAll('.topbar-actions button').length === 1`,
          after: [openSessionMenu, ...stopAgain],
        },
        {
          name: "stop Claude from the session menu",
          setup: [...askScene("say hello"), openSessionMenu],
          act: menuEntry("Claude'u durdur"),
          expect: `document.querySelector('.state')?.dataset.status === 'stopped' && document.querySelector('[role="menu"]') === null`,
          after: [say("'say hello'"), send, readyAgain],
        },
        {
          name: "rename in the top bar",
          setup: [
            ...askScene("say hello"),
            `window.__bar = document.querySelector('.topbar').offsetHeight`,
            openSessionMenu,
          ],
          act: menuEntry("Yeniden adlandır"),
          expect: `document.activeElement === document.querySelector('.topbar-title-input') && document.querySelector('.topbar').offsetHeight === window.__bar`,
        },
        {
          name: "a tap beside the side bar",
          setup: [
            ...openAsks,
            `window.__title = document.querySelector('.topbar-title').textContent`,
            toggle,
          ],
          act: `document.elementFromPoint(innerWidth - 12, 28).click()`,
          expect: `document.querySelector('.sidebar') === null && document.querySelector('.topbar-title')?.textContent === window.__title`,
        },
      ]
    : [];

const doneScenarios = (phone: boolean): readonly Scenario[] =>
  phone
    ? []
    : [
        {
          name: "done: the open session starts to work",
          setup: [rail("Dev"), row(DONE), settleCard, refusePerm, readyAgain, say(JSON.stringify("wait 30"))],
          act: send,
          settleMs: 1500,
          expect: rowSays(DONE, "work"),
          after: [until(rowSays(DONE, "none"), "the end")],
        },
        {
          name: "done: the open session is over",
          setup: [
            rail("Dev"),
            row(DONE),
            settleCard,
            refusePerm,
            readyAgain,
            say(JSON.stringify("slow 20")),
            send,
            until(rowSays(DONE, "work"), "a turning row"),
          ],
          act: until(rowSays(DONE, "none"), "the end"),
          expect: rowSays(DONE, "none"),
        },
        {
          name: "done: another session starts to work",
          setup: besideDone,
          act: farSend("slow 30"),
          settleMs: 1500,
          expect: rowSays(DONE, "work"),
          after: [until(rowSays(DONE, "dot"), "the end")],
        },
        {
          name: "done: another session is over",
          setup: [...besideDone, farSend("slow 20"), until(rowSays(DONE, "work"), "a turning row")],
          act: until(rowSays(DONE, "dot"), "the end"),
          expect: rowSays(DONE, "dot"),
        },
        {
          name: "done: another session answers at once",
          setup: [...besideDone, farSend("say hello there"), until(rowSays(DONE, "work"), "a turning row")],
          act: until(rowSays(DONE, "dot"), "the end"),
          expect: rowSays(DONE, "dot"),
        },
        {
          name: "done: background work goes on after the answer",
          setup: [...besideDone, farSend("bg 40"), until(rowSays(DONE, "work"), "a turning row")],
          act: "undefined",
          settleMs: 2500,
          expect: rowSays(DONE, "work"),
          after: [until(rowSays(DONE, "dot"), "the end")],
        },
        {
          name: "done: background work is over",
          setup: [...besideDone, farSend("bg 20"), until(rowSays(DONE, "work"), "a turning row")],
          act: until(rowSays(DONE, "dot"), "the end"),
          expect: rowSays(DONE, "dot"),
        },
        {
          name: "done: open the one that is over",
          setup: [...besideDone, farSend("say hello there"), until(rowSays(DONE, "dot"), "the end")],
          act: visit(DONE),
          expect: rowSays(DONE, "none"),
        },
        {
          name: "done: its mark stays quiet when another row moves to the top",
          setup: [...besideDone, farSend("say hello there"), until(rowSays(DONE, "dot"), "the end")],
          act: elsewhere("sessions.send", "text: 'slow 200'"),
          settleMs: 1500,
          expect: `${rowSays(DONE, "dot")} && document.querySelector('.srow-t').textContent === ${JSON.stringify(FILES)}`,
          after: [elsewhere("sessions.interrupt")],
        },
        {
          name: "done: mark all as read",
          setup: [...besideDone, farSend("say hello there"), until(rowSays(DONE, "dot"), "the end")],
          act: `__flicker.click('.stools [aria-label^="Tümünü okundu say"]')`,
          expect: rowSays(DONE, "none"),
        },
        {
          name: "done: reload with one that is over",
          setup: [...besideDone, farSend("say hello there"), until(rowSays(DONE, "dot"), "the end")],
          reload: "session",
          expect: rowSays(DONE, "dot"),
          after: [row(DONE), until(rowSays(DONE, "none"), "a read row")],
        },
      ];

const everyWidth = (phone: boolean): readonly Scenario[] =>
  [
    fileScenarios,
    askScenarios,
    doneScenarios,
    pathScenarios,
    messageScenarios,
    toldScenarios,
    outsideScenarios,
    changeScenarios,
    lineScenarios,
    ideaScenarios,
    pastScenarios,
    panelScenarios,
    asideScenarios,
    explorerScenarios,
    tabScenarios,
    terminalScenarios,
    webScenarios,
    phoneScenarios,
    sideScenarios,
    accountScenarios,
    emptyScenarios,
    addingScenarios,
    editingScenarios,
    refusedScenarios,
  ].flatMap((list) => list(phone));

const SCENARIOS: readonly Scenario[] = [
  { name: "machines: Dev → Acme", setup: [rail("Dev"), hash("#/machines")], act: rail("Acme") },
  { name: "machines: Acme → Lab (invited)", setup: [rail("Acme"), hash("#/machines")], act: rail("Lab") },
  { name: "machines: Lab → Dev", setup: [rail("Lab"), hash("#/machines")], act: rail("Dev") },
  { name: "machines: Acme → Dev", setup: [rail("Acme"), hash("#/machines")], act: rail("Dev") },
  { name: "team: Acme → Dev", setup: [rail("Acme"), hash("#/team")], act: rail("Dev") },
  { name: "team: Acme → Lab", setup: [rail("Acme"), hash("#/team")], act: rail("Lab") },
  { name: "accounts: Dev → Acme", setup: [rail("Dev"), hash("#/accounts")], act: rail("Acme") },
  { name: "accounts: Acme → Dev", setup: [rail("Acme"), hash("#/accounts")], act: rail("Dev") },
  { name: "pick: Dev → Acme", setup: [rail("Dev"), hash("#/")], act: rail("Acme") },
  {
    name: "new session: Dev → Acme",
    setup: [rail("Dev"), hash("#/"), link("Yeni oturum")],
    act: rail("Acme"),
  },
  { name: "session: Dev → Acme", setup: [rail("Dev"), row("Long history")], act: rail("Acme") },
  { name: "session → session", setup: [rail("Dev"), row("Long history")], act: visit("Try the dev hub") },
  {
    name: "session → session back",
    setup: [rail("Dev"), row("Try the dev hub")],
    act: visit("Long history"),
  },
  { name: "session → machines link", setup: [rail("Dev"), row("Try the dev hub")], act: link("Makineler") },
  {
    name: "session → accounts link",
    setup: [rail("Dev"), row("Try the dev hub")],
    act: link("Claude hesapları"),
  },
  { name: "session → new session", setup: [rail("Dev"), row("Try the dev hub")], act: link("Yeni oturum") },
  { name: "machines → team link", setup: [rail("Acme"), hash("#/machines")], act: link("Takım") },
  { name: "machines → admin link", setup: [rail("Dev"), hash("#/machines")], act: link("Yönetim") },
  {
    name: "machines: new container dialog",
    setup: [rail("Dev"), hash("#/machines")],
    act: `__flicker.click('.topbar button', 'Container aç')`,
  },
  {
    name: "machines: tools dialog",
    setup: [rail("Dev"), hash("#/machines")],
    act: `__flicker.click('.card-foot button', 'Araçlar')`,
  },
  { name: "admin → Acme", setup: [rail("Dev"), hash("#/admin")], act: rail("Acme") },
  {
    name: "admin: machines → people",
    setup: [rail("Dev"), hash("#/admin")],
    act: adminTab("Kişiler"),
  },
  {
    name: "admin: people → log",
    setup: [rail("Dev"), hash("#/admin/people")],
    act: adminTab("Kayıt"),
  },
  {
    name: "admin: list → machine",
    setup: [rail("Dev"), hash("#/admin")],
    act: adminRow("dev-box"),
  },
  {
    name: "admin: machine → list",
    setup: [rail("Dev"), hash("#/admin"), adminRow("dev-box")],
    act: `history.back()`,
  },
  {
    name: "admin: people → person",
    setup: [rail("Dev"), hash("#/admin/people")],
    act: adminRow("Deniz"),
  },
  {
    name: "admin: notes dialog",
    setup: [rail("Dev"), hash("#/admin"), adminRow("dev-box")],
    act: adminNotes,
  },
  {
    name: "admin: pool settings dialog",
    setup: [rail("Dev"), hash("#/admin"), adminRow("dev-box")],
    act: `__flicker.click('.adm-page button', 'Havuz ayarları')`,
  },
  {
    name: "admin: prepare dialog",
    setup: [rail("Dev"), hash("#/admin"), adminRow("build-server")],
    act: `__flicker.click('.adm-page button', "Container'a hazırla")`,
  },
  {
    name: "admin: prepare check",
    setup: [
      rail("Dev"),
      hash("#/admin"),
      adminRow("build-server"),
      `__flicker.click('.adm-page button', "Container'a hazırla")`,
    ],
    act: `__flicker.click('[role="dialog"] button', 'Makineyi incele')`,
  },
  {
    name: "admin: prepare start",
    setup: [
      rail("Dev"),
      hash("#/admin"),
      adminRow("build-server"),
      `__flicker.click('.adm-page button', "Container'a hazırla")`,
      `__flicker.click('[role="dialog"] button', 'Makineyi incele')`,
    ],
    act: `__flicker.click('[role="dialog"] button', 'Hazırla')`,
    settleMs: 4500,
    fresh: true,
  },
  {
    name: "admin: update dialog",
    setup: [rail("Dev"), hash("#/admin"), adminRow("dev-box"), adminNotes],
    act: `__flicker.click('[role="dialog"] button', 'Güncelle')`,
  },
  {
    name: "admin: update check",
    setup: [
      rail("Dev"),
      hash("#/admin"),
      adminRow("dev-box"),
      adminNotes,
      `__flicker.click('[role="dialog"] button', 'Güncelle')`,
    ],
    act: `__flicker.click('[role="dialog"] button', 'Makineyi incele')`,
  },
  {
    name: "admin: update start",
    setup: [
      rail("Dev"),
      hash("#/admin"),
      adminRow("dev-box"),
      adminNotes,
      `__flicker.click('[role="dialog"] button', 'Güncelle')`,
      `__flicker.click('[role="dialog"] button', 'Makineyi incele')`,
    ],
    act: `__flicker.click('[role="dialog"] button', 'Güncelle')`,
    settleMs: 4500,
    fresh: true,
  },
  {
    name: "admin: container being made",
    setup: [
      rail("Dev"),
      hash("#/admin"),
      `__flicker.click('.topbar button', 'Container aç')`,
      `__flicker.click('[role="dialog"] [role="combobox"]')`,
      `__flicker.click('[role="option"]', 'Deniz')`,
      fill('[role="dialog"] label.field .input', "atölye"),
    ],
    act: `__flicker.click('[role="dialog"] button[type="submit"]')`,
    settleMs: 4500,
  },
  { name: "team → session", setup: [rail("Acme"), hash("#/team")], act: visit("Deploy check") },
  {
    name: "sidebar toggle in session",
    setup: [rail("Dev"), row("Try the dev hub")],
    act: toggle,
    settleMs: 900,
  },
  {
    name: "side bar: the archive",
    setup: [rail("Dev"), row("Try the dev hub"), openForm],
    act: tickForm("Yalnız arşiv"),
    expect: `document.querySelector('.stools-name')?.textContent === 'Arşiv'`,
    after: [openForm],
  },
  {
    name: "settings width change",
    setup: [rail("Dev"), row("Long history")],
    act: `fetch('/api/op/identity.changeSettings', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ args: { chatWidth: document.querySelector('.chat')?.dataset.width === 'wide' ? 'normal' : 'wide' }, opId: crypto.randomUUID() }) })`,
  },
  {
    name: "settings theme change",
    setup: [rail("Dev"), row("Long history")],
    act: `fetch('/api/op/identity.changeSettings', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ args: { theme: document.documentElement.classList.contains('dark') ? 'light' : 'dark' }, opId: crypto.randomUUID() }) })`,
  },
  {
    name: "composer slash menu",
    setup: [rail("Dev"), row("Try the dev hub")],
    act: slash("/"),
  },
  {
    name: "composer slash menu filter",
    setup: [rail("Dev"), row("Try the dev hub"), slash("/")],
    act: slash("/co"),
  },
  { name: "reload #/", setup: [rail("Dev")], reload: "#/" },
  { name: "reload #/machines", setup: [rail("Dev")], reload: "#/machines" },
  { name: "reload #/team (Acme)", setup: [rail("Acme")], reload: "#/team" },
  { name: "reload #/accounts", setup: [rail("Dev")], reload: "#/accounts" },
  { name: "reload #/admin", setup: [rail("Dev")], reload: "#/admin" },
  { name: "reload #/admin/people", setup: [rail("Dev")], reload: "#/admin/people" },
  {
    name: "reload admin machine",
    setup: [rail("Dev"), hash("#/admin"), adminRow("dev-box")],
    reload: "session",
  },
  { name: "reload session", setup: [rail("Dev"), row("Try the dev hub")], reload: "session" },
  {
    name: "phone: admin list → machine",
    phone: true,
    setup: [side, rail("Dev"), hash("#/admin")],
    act: adminRow("dev-box"),
  },
  {
    name: "phone: machines Dev → Acme",
    phone: true,
    setup: [rail("Dev"), hash("#/machines"), side],
    act: rail("Acme"),
  },
  {
    name: "phone: session → session",
    phone: true,
    setup: [rail("Dev"), row("Long history"), toggle],
    act: row("Try the dev hub"),
  },
  {
    name: "phone: open sidebar in session",
    phone: true,
    setup: [rail("Dev"), row("Long history")],
    act: toggle,
    settleMs: 900,
  },
  ...everyWidth(false),
  ...everyWidth(true).map((scenario) => ({ ...scenario, name: `phone: ${scenario.name}`, phone: true })),
];

const answersScript = (ms: number) => `(() => {
  if (window.__answers) return;
  const Native = WebSocket;
  let last = 0;
  let held = null;
  const answers = new Map();
  const deliver = (run) => (held === null ? run() : held.push(run));
  window.__answers = {
    answer: (op, reply, ms) => answers.set(op, { reply, ms }),
    hold: () => {
      held ??= [];
    },
    release: () => {
      const list = held ?? [];
      held = null;
      for (const run of list) run();
    },
  };
  const inTurn = (run) => {
    if (${ms} <= 0) {
      deliver(run);
      return;
    }
    const due = Math.max(performance.now() + ${ms}, last);
    last = due;
    setTimeout(() => deliver(run), due - performance.now());
  };
  window.WebSocket = class extends Native {
    send(text) {
      const frame = typeof text === 'string' ? JSON.parse(text) : {};
      const made = frame.t === 'req' ? answers.get(frame.op) : undefined;
      if (made === undefined) {
        super.send(text);
        return;
      }
      answers.delete(frame.op);
      const data = JSON.stringify({ t: 'res', id: frame.id, ...made.reply });
      setTimeout(() => this.dispatchEvent(new MessageEvent('message', { data })), made.ms);
    }
    set onmessage(fn) {
      super.onmessage = (event) => inTurn(() => fn.call(this, event));
    }
    set onclose(fn) {
      super.onclose = (event) => inTurn(() => fn.call(this, event));
    }
  };
})();`;

const emptyDeskScript = `if (location.hash === '#/') {
  for (const kept of [localStorage, sessionStorage]) {
    for (const key of Object.keys(kept)) if (key.startsWith('apex.desk.')) kept.removeItem(key);
  }
}`;
const forgetFilesScript = `(() => {
  if (sessionStorage.getItem('flicker-page') === '1') return;
  sessionStorage.setItem('flicker-page', '1');
  for (const name of Object.keys(localStorage)) {
    if (name.startsWith('apex.file.') || name.startsWith('apex.sidebar.')) localStorage.removeItem(name);
  }
})();`;

async function evaluate(page: Cdp, expression: string): Promise<unknown> {
  const result = await page.send<{
    result: { value?: unknown };
    exceptionDetails?: { exception?: { description?: string } };
  }>("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (result.exceptionDetails !== undefined) {
    throw new Error(result.exceptionDetails.exception?.description ?? "page error");
  }
  return result.result.value;
}

const fieldOf = (value: unknown, name: string): unknown =>
  typeof value === "object" && value !== null ? Reflect.get(value, name) : undefined;

async function crashesOf(page: Cdp): Promise<string[]> {
  const crashes: string[] = [];
  page.on("Runtime.exceptionThrown", (params) => {
    const thrown = params.exceptionDetails;
    const told = fieldOf(fieldOf(thrown, "exception"), "description") ?? fieldOf(thrown, "text");
    crashes.push(typeof told === "string" ? told : "an error without words");
  });
  await page.send("Runtime.enable");
  return crashes;
}

const WHERE = `[location.hash, innerWidth + ' wide', document.querySelector('.sidebar') === null ? 'no side bar' : 'side bar', ...[...document.querySelectorAll('.sp-rail-item, .topbar-title, [role="dialog"] h2')].map((el) => el.getAttribute('aria-label') ?? el.textContent)].join(' | ')`;

async function ready(page: Cdp): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (
      (await evaluate(
        page,
        `document.querySelector('.sidebar, .sp-rail, .topbar') !== null && !!window.__flicker`,
      )) === true
    ) {
      await Bun.sleep(300);
      return;
    }
    await Bun.sleep(100);
  }
  throw new Error("the app did not show its page");
}

const RESET = `(async () => {
  __answers.release();
  const above = '.dialog, .diff-view, [aria-haspopup][aria-expanded="true"], [role="menu"]:not([data-closed]), [role="listbox"]:not([data-closed], .select-list)';
  if (document.querySelector(above) !== null || document.activeElement?.matches('input') === true) {
    document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  }
  if (document.querySelector('.sp-rail-item') === null) document.querySelector('.topbar button')?.click();
  document.querySelector('.stools [aria-label="Aramayı kapat"]')?.click();
  if (document.querySelector('.side-on') !== null || document.querySelector('.lview-form') !== null) {
    if (document.querySelector('.lview-form') === null) __flicker.click('.stools button', 'Sırala ve süz');
    await new Promise((done) => setTimeout(done, 150));
    document.querySelector('.lview-form button:not(:disabled)')?.click();
    __flicker.click('.stools button', 'Sırala ve süz');
  }
  __files.clear();
})()`;

const UPLOADS = "*/api/file/attachments?*";
const SLOW_BYTES = 150 * 1024;

async function setUploads(page: Cdp, state: Uploads["uploads"]): Promise<void> {
  await page.send("Network.setBlockedURLs", { urls: state === "broken" ? [UPLOADS] : [] });
  await page.send("Network.emulateNetworkConditions", {
    offline: false,
    latency: 0,
    downloadThroughput: -1,
    uploadThroughput: state === "slow" ? SLOW_BYTES : -1,
  });
}

async function take(page: Cdp, step: Step): Promise<void> {
  if (step === restart) {
    await page.send("Page.reload", {});
    await Bun.sleep(1000);
    await ready(page);
  } else {
    await (typeof step === "string" ? evaluate(page, step) : setUploads(page, step.uploads));
  }
}

async function missedOf(page: Cdp, expected: string): Promise<string> {
  const missed: string[] = [];
  for (const part of expected.split(" && ")) {
    const holds = await evaluate(page, `Boolean(${part})`).catch(() => null);
    if (holds === null) {
      missed.push(expected);
      break;
    }
    if (holds !== true) {
      missed.push(part);
    }
  }
  if (missed.length === 0) {
    return `${expected} (it holds now)`;
  }
  const covered = String(await evaluate(page, "__flicker.covered().join(', ')"));
  return `${missed.join(" && ")}${covered === "" ? "" : ` (under a toast: ${covered})`}`;
}

const ONE_TAB = `(async () => {
  for (let i = 0; i < 40; i++) {
    const other = document.querySelector('[data-pane]:not([data-active]) .dtab-x, .dtab:not([data-current]) .dtab-x');
    if (other === null) return;
    other.click();
    await new Promise((done) => setTimeout(done, 60));
  }
})()`;

async function run(page: Cdp, scenario: Scenario, latency: number): Promise<Recording> {
  await setUploads(page, "normal");
  await evaluate(page, RESET);
  await evaluate(page, ONE_TAB);
  await Bun.sleep(400 + latency * 2);
  for (const step of scenario.setup) {
    await take(page, step);
    await Bun.sleep(500 + latency * 3);
  }
  await Bun.sleep(600);
  const settle = (scenario.settleMs ?? 1200) + latency * 3;
  if (scenario.reload !== undefined) {
    if (scenario.reload !== "session") {
      await evaluate(page, `history.replaceState(null, '', ${JSON.stringify(scenario.reload)})`);
    }
    await evaluate(page, `sessionStorage.setItem('flicker-auto', '1')`);
    await page.send("Page.reload", {});
    await Bun.sleep(settle + 800);
    await ready(page);
  } else {
    if (scenario.sees !== undefined) {
      await evaluate(page, `__files.watch(${JSON.stringify(scenario.sees)})`);
    }
    await evaluate(page, "__flicker.start()");
    await Bun.sleep(150);
    await evaluate(page, scenario.act ?? "");
    await Bun.sleep(settle);
  }
  const recording = (await evaluate(page, "JSON.stringify(__flicker.stop())").then((text) =>
    JSON.parse(String(text)),
  )) as Recording;
  if (scenario.sees !== undefined && (await evaluate(page, "__files.seen")) !== true) {
    throw new Error(`it never showed ${scenario.sees}`);
  }
  const holes = String(await evaluate(page, "__flicker.holes().join(' | ')"));
  if (holes !== "") {
    throw new Error(`a text on the page still holds a name in braces: ${holes}`);
  }
  if (scenario.phone === true) {
    const unfit = String(await evaluate(page, "[...new Set(__flicker.unfit())].join(' | ')"));
    if (unfit !== "") {
      throw new Error(`it does not fit a phone: ${unfit}`);
    }
  }
  if (scenario.expect !== undefined && (await evaluate(page, scenario.expect)) !== true) {
    throw new Error(`it did not end as expected: ${await missedOf(page, scenario.expect)}`);
  }
  for (const step of scenario.after ?? []) {
    await evaluate(page, step);
    await Bun.sleep(500 + latency * 3);
  }
  return recording;
}

async function build(): Promise<void> {
  const child = Bun.spawn(["bun", "run", "build"], {
    cwd: join(root, "apps", "web"),
    stdout: "pipe",
    stderr: "pipe",
  });
  if ((await child.exited) !== 0) {
    throw new Error(`the web build failed: ${await new Response(child.stderr).text()}`);
  }
}

const chosen = [false, true].flatMap((last) =>
  latencies.flatMap((latency) =>
    SCENARIOS.filter(
      ({ name }) =>
        name.includes("terminal: ") === last && (only?.some((part) => name.includes(part)) ?? true),
    ).map((scenario) => ({ scenario, latency })),
  ),
);

if (chosen.length === 0) {
  console.error(`no scene has ${only?.map((part) => `"${part}"`).join(" or ") ?? "a name"}`);
  process.exit(2);
}

async function told(lines: ReadableStream<Uint8Array>): Promise<void> {
  const words = new TextDecoder();
  let rest = "";
  for await (const chunk of lines) {
    const blocks = `${rest}${words.decode(chunk, { stream: true })}`.split(/\n(?=\n)/);
    rest = blocks.pop() ?? "";
    if (blocks.length > 0) {
      console.log(blocks.join("\n"));
    }
  }
  console.log(rest.trimEnd());
}

async function shareOut(workers: number): Promise<number> {
  if (!args.has("no-build")) {
    await build();
  }
  const codes = await Promise.all(
    Array.from({ length: workers }, async (_, index) => {
      const child = Bun.spawn(
        [
          process.execPath,
          import.meta.path,
          ...process.argv.slice(2),
          "--no-build",
          `--part=${index + 1}/${workers}`,
        ],
        { stdout: "pipe", stderr: "pipe" },
      );
      const [, err, code] = await Promise.all([
        told(child.stdout),
        new Response(child.stderr).text(),
        child.exited,
      ]);
      if (err.trim() !== "") {
        console.log(err.trimEnd());
      }
      return code;
    }),
  );
  const bad = codes.filter((code) => code !== 0).length;
  console.log(
    `\n${bad === 0 ? `no flicker found in ${chosen.length} runs` : `${bad} of ${workers} parts found flicker`}`,
  );
  return bad === 0 ? 0 : 1;
}

if (given === undefined && !args.has("part") && process.env.APEX_FLICKER_PORT === undefined) {
  const workers = Math.min(Number(args.get("workers") ?? WORKERS), chosen.length);
  if (workers > 1) {
    process.exit(await shareOut(workers));
  }
}
const [part = 1, parts = 1] = (args.get("part") ?? "1/1").split("/").map(Number);
const mine = chosen.filter((_, index) => index % parts === part - 1);
const groups = [false, true].flatMap((fresh) =>
  latencies.flatMap((latency) =>
    [false, true].map((phone) => ({
      latency,
      phone,
      list: mine
        .filter(
          ({ scenario, latency: own }) =>
            own === latency && (scenario.phone === true) === phone && (scenario.fresh === true) === fresh,
        )
        .map(({ scenario }) => scenario),
    })),
  ),
);

rmSync(work, { recursive: true, force: true });
const profile = join(work, "profile");
mkdirSync(profile, { recursive: true });
if (given === undefined && !args.has("no-build")) {
  await build();
}
const port = Number(process.env.APEX_FLICKER_PORT ?? freePort());
const startHub = (history: number, empty = false) =>
  startDevHub({
    dataDir: join(work, "hub"),
    port,
    webDist: join(root, "apps", "web", "dist"),
    tickMs: 150,
    history,
    accounts: true,
    empty,
    log: memoryLogger(),
  });
let dev = given === undefined ? await startHub(Number(args.get("history") ?? 220)) : null;
const base = (given ?? dev?.url ?? "").replace(/\/$/, "");
const chrome = await launchChrome(
  chromeBinary,
  profile,
  Number(process.env.APEX_FLICKER_CDP_PORT ?? freePort()),
  {
    headed: args.has("headed"),
    hosts: given === undefined ? [] : [new URL(given).hostname],
  },
);
let problems = 0;
try {
  for (const { latency, phone, list } of groups) {
    if (list.length === 0) {
      continue;
    }
    const page = await chrome.page("about:blank");
    await page.send("Page.enable");
    await page.send("Network.enable");
    const crashes = await crashesOf(page);
    await page.send("Emulation.setDeviceMetricsOverride", {
      width: phone ? 390 : 1440,
      height: phone ? 760 : 900,
      deviceScaleFactor: 1,
      mobile: phone,
    });
    if (phone) {
      await page.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    }
    await page.send("Page.addScriptToEvaluateOnNewDocument", { source: answersScript(latency) });
    await page.send("Page.addScriptToEvaluateOnNewDocument", { source: forgetFilesScript });
    await page.send("Page.addScriptToEvaluateOnNewDocument", { source: emptyDeskScript });
    await page.send("Page.addScriptToEvaluateOnNewDocument", {
      source: `${probe}\nif (sessionStorage.getItem('flicker-auto') === '1') { sessionStorage.removeItem('flicker-auto'); document.addEventListener('DOMContentLoaded', () => window.__flicker.start()); }`,
    });
    const open = async () => {
      await page.send("Page.navigate", { url: `${base}/?lang=tr#/` });
      await ready(page);
    };
    await open();
    for (const scenario of list) {
      let recording: Recording;
      try {
        if (scenario.fresh === true && dev !== null) {
          await page.send("Page.navigate", { url: "about:blank" });
          await dev.stop();
          dev = await startHub(1, scenario.empty);
          await open();
          crashes.splice(0);
        }
        recording = await run(page, scenario, latency);
      } catch (error) {
        problems += 1;
        console.log(
          `\n✗ ${scenario.name} [${latency} ms]: ${error instanceof Error ? error.message : String(error)}`,
        );
        const where = await evaluate(page, WHERE).catch(() => "no answer");
        for (const line of [String(where), ...crashes.splice(0)]) {
          console.log(`   the page: ${line.slice(0, 1500)}`);
        }
        await open().catch(() => undefined);
        continue;
      }
      const real = recording.findings.filter(
        (finding) => finding.kind !== "remount" && finding.kind !== "loader" && finding.kind !== "loading",
      );
      const shifted = recording.shifts.reduce((sum, shift) => sum + shift.value, 0);
      const broken = crashes.splice(0);
      problems += real.length + broken.length;
      console.log(
        `\n${real.length + broken.length === 0 ? "✓" : "✗"} ${scenario.name} [${latency} ms] ${recording.frames} frames, ${recording.remounts} remounts, layout shift ${shifted.toFixed(3)}`,
      );
      for (const crash of broken) {
        console.log(`   the page: ${crash.slice(0, 1500)}`);
      }
      for (const finding of recording.findings
        .filter((finding) => verbose || finding.kind !== "remount")
        .slice(0, 25)) {
        console.log(
          `   ${finding.kind}${finding.ms === undefined ? "" : ` ${finding.ms} ms`}: ${finding.key}\n      ${finding.runs}`,
        );
      }
      for (const shift of verbose ? recording.shifts.slice(0, 5) : []) {
        console.log(`   shift ${shift.value} at ${shift.at} ms: ${shift.sources.join(" | ")}`);
      }
    }
    page.close();
  }
} finally {
  await chrome.stop();
  await dev?.stop();
  try {
    rmSync(work, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  } catch {
    console.log(`left behind, still in use: ${work}`);
  }
}
console.log(`\n${problems === 0 ? "no flicker found" : `${problems} flicker findings`}`);
process.exit(problems === 0 ? 0 : 1);
