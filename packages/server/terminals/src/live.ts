import {
  CharacterCutter,
  type Shell,
  type ShellEnd,
  type ShellEvents,
  type ShellHello,
  type ShellInfo,
} from "@apex-hub/machine-terminals";
import type { TerminalEnd, TerminalFit, TerminalSummary, TerminalTold } from "@apex-hub/protocol/terminals";
import { createScreen, type Screen } from "./screen";
import { Viewer, type ViewerHost } from "./viewer";

export interface LiveRow {
  readonly id: string;
  readonly userId: string;
  readonly grantId: string;
  readonly cwd: string;
  readonly createdAt: number;
}

export type Opener = (offset: number, size: TerminalFit, events: ShellEvents) => Promise<Shell>;

export interface LiveDeps {
  readonly now: () => number;
  readonly attach: Opener;
  readonly isGone: (error: unknown) => boolean;
  readonly machineName: () => string;
  readonly allowed: () => boolean;
  readonly used: () => void;
  readonly over: (terminal: LiveTerminal) => void;
  readonly away: (error: unknown) => void;
}

const RETRY_MS = [250, 1000, 2000, 4000, 8000, 15_000] as const;
const RETRY_ALONE_MS = 60_000;
const TICK_MS = 1000;
const QUICK_MS = 3000;
const ALONE = { perMs: 1024, burst: 512 * 1024 } as const;
const MOST_PACE_MS = 250;
const WATCHED = { perMs: 8 * 1024, burst: 4 * 1024 * 1024 } as const;

export class LiveTerminal implements ViewerHost {
  private shell: Shell | null = null;
  private readonly screen: Screen;
  private readonly cutter = new CharacterCutter();
  private readonly viewers = new Set<Viewer>();
  private readonly marks: { readonly pos: number; readonly mark: number }[] = [];
  private offset = 0;
  private quietUntil = 0;
  private replayTo: number | null = null;
  private pos = 0;
  private parsed = 0;
  private budget: number = WATCHED.burst;
  private budgetAt: number;
  private settled = 0;
  private info: ShellInfo = { busy: false, name: null, cwd: null };
  private size: TerminalFit;
  private wanted: TerminalFit | null = null;
  private asked: TerminalFit | null = null;
  private quiet = false;
  private redraws = false;
  private owner: Viewer | null = null;
  private turn = 0;
  private tries = 0;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private pacing: ReturnType<typeof setTimeout> | null = null;
  private ticking: ReturnType<typeof setInterval> | null = null;
  private closing = false;
  private parted = false;
  private ended: TerminalEnd | null = null;
  private finish: () => void = () => undefined;
  readonly done: Promise<void>;

  constructor(
    readonly row: LiveRow,
    size: TerminalFit,
    private readonly deps: LiveDeps,
  ) {
    this.size = size;
    this.budgetAt = deps.now();
    this.screen = createScreen(size, (data) => this.answer(data));
    this.done = new Promise((resolve) => {
      this.finish = resolve;
    });
  }

  get up(): boolean {
    return this.shell !== null;
  }

  get watched(): boolean {
    return this.viewers.size > 0;
  }

  get kept(): boolean {
    return this.shell?.kept ?? true;
  }

  get busy(): string | null {
    return this.up && this.info.busy ? (this.info.name ?? "") : null;
  }

  summary(): TerminalSummary {
    const { id, grantId, cwd, createdAt } = this.row;
    const { busy, name } = this.info;
    return {
      id,
      grantId,
      machineName: this.deps.machineName(),
      home: cwd,
      cwd: this.info.cwd ?? cwd,
      name,
      busy,
      kept: this.kept,
      createdAt,
    };
  }

  viewer(): Viewer {
    return new Viewer(this, this.deps.now);
  }

  async connect(open: Opener = this.deps.attach): Promise<void> {
    if (this.retry !== null) {
      clearTimeout(this.retry);
      this.retry = null;
    }
    this.turn += 1;
    const { turn } = this;
    const mine =
      <T extends readonly unknown[]>(work: (...args: T) => void) =>
      (...args: T): void => {
        if (turn === this.turn && this.ended === null) {
          work(...args);
        }
      };
    this.marks.length = 0;
    const shell = await open(this.offset, this.wanted ?? this.size, {
      hello: mine((hello) => this.greeted(hello)),
      modes: mine((sequence) => this.screen.write(sequence)),
      output: mine((data, mark) => this.heard(data, mark)),
      size: mine((size) => this.resized(size)),
      info: mine((info) => this.learned(info)),
    });
    if (turn !== this.turn || this.parted) {
      await shell.leave();
      return;
    }
    this.shell = shell;
    this.tries = 0;
    void shell.done.then((end) => (turn === this.turn ? this.dropped(end) : undefined));
    if (this.closing) {
      shell.close();
    }
    this.asked = null;
    this.applySize();
    this.redraw();
    this.tellInfo();
    this.settle();
  }

  begin(): Promise<void> {
    return this.connect().catch((error: unknown) => this.missed(error));
  }

  close(): void {
    this.closing = true;
    this.shell?.close();
  }

  async leave(): Promise<void> {
    this.parted = true;
    this.turn += 1;
    this.rest();
    const { shell } = this;
    this.shell = null;
    if (shell !== null) {
      if (!shell.kept) {
        shell.close();
      }
      await shell.leave();
    }
    this.screen.dispose();
    this.finish();
  }

  abandon(): Promise<void> {
    this.farewell("closed", null);
    this.ended ??= "closed";
    return this.leave();
  }

  private farewell(how: TerminalEnd, code: number | null): void {
    const quick = this.deps.now() - this.row.createdAt < QUICK_MS;
    this.tell({ t: "end", how, code, quick });
    this.dropViewers(1000, "the terminal ended");
  }

  private end(how: TerminalEnd, code: number | null): void {
    if (this.ended !== null) {
      return;
    }
    this.ended = how;
    this.turn += 1;
    this.shell = null;
    this.rest();
    this.screen.write("", () => {
      this.farewell(how, code);
      this.screen.dispose();
    });
    this.deps.over(this);
    this.finish();
  }

  dropViewers(code: number, reason: string): void {
    for (const viewer of [...this.viewers]) {
      viewer.drop(code, reason);
    }
  }

  joined(viewer: Viewer, look: Parameters<ViewerHost["looked"]>[0]): void {
    if (this.ended !== null) {
      viewer.tell({ t: "end", how: this.ended, code: null, quick: false });
      viewer.drop(1000, "the terminal ended");
      return;
    }
    this.viewers.add(viewer);
    this.deps.used();
    this.looked(look);
    viewer.tell(this.infoTold());
    if (this.replayTo === null) {
      this.picture(viewer);
    } else {
      viewer.wait();
    }
    this.ticking ??= setInterval(() => this.tick(), TICK_MS);
    if (this.shell === null && this.retry !== null) {
      this.tries = 0;
      void this.begin();
    }
  }

  sized(viewer: Viewer, take: boolean): void {
    if (take || this.owner === null || this.owner === viewer) {
      this.own(viewer);
    }
  }

  looked(look: Parameters<ViewerHost["looked"]>[0]): void {
    this.screen.colors(look);
  }

  typed(viewer: Viewer, data: Uint8Array): void {
    if (this.owner !== viewer) {
      this.own(viewer);
    }
    this.shell?.write(data);
  }

  moved(viewer: Viewer): void {
    if (viewer.state === "lagging" && viewer.caughtUp) {
      this.picture(viewer);
    }
    this.settle();
  }

  left(viewer: Viewer): void {
    if (this.viewers.delete(viewer) && !this.parted && this.ended === null) {
      this.deps.used();
    }
    if (this.owner === viewer) {
      this.owner = null;
      const next = [...this.viewers].sort((a, b) => b.usedAt - a.usedAt)[0];
      if (next !== undefined) {
        this.own(next);
      }
    }
    if (this.viewers.size === 0 && this.ticking !== null) {
      clearInterval(this.ticking);
      this.ticking = null;
    }
    this.settle();
  }

  private own(viewer: Viewer): void {
    this.owner = viewer;
    if (viewer.size !== null) {
      this.wanted = viewer.size;
      this.applySize();
    }
  }

  private applySize(): void {
    const { asked, wanted } = this;
    if (
      this.shell !== null &&
      wanted !== null &&
      (asked?.cols !== wanted.cols || asked.rows !== wanted.rows)
    ) {
      this.asked = wanted;
      this.shell.resize(wanted);
    }
  }

  private picture(viewer: Viewer): void {
    const turn = viewer.wait();
    const { pos, size } = this;
    void this.screen.snapshot().then((data) => viewer.show(turn, pos, size, data));
  }

  private greeted({ gap, from, end, cols, rows }: ShellHello): void {
    if (gap || from !== this.offset || this.offset === 0) {
      this.cutter.clear();
      this.screen.reset();
      this.replayTo = end;
      this.redraws = gap;
      for (const viewer of this.viewers) {
        viewer.wait();
      }
      this.resized({ cols, rows });
    }
    this.offset = from;
    this.quietUntil = end;
    this.replayed();
  }

  private replayed(): void {
    if (this.replayTo !== null && this.offset >= this.replayTo) {
      this.replayTo = null;
      for (const viewer of this.viewers) {
        this.picture(viewer);
      }
      this.redraw();
    }
  }

  private redraw(): void {
    if (this.redraws && this.replayTo === null && this.shell !== null) {
      this.redraws = false;
      const { shell } = this;
      this.screen.whenFull(() => shell.redraw());
    }
  }

  private heard(data: Uint8Array, mark: number): void {
    const quiet = this.offset < this.quietUntil;
    this.offset += data.length;
    const whole = this.cutter.push(data);
    this.pos += whole.length;
    const { pos, turn } = this;
    this.marks.push({ pos, mark });
    this.screen.write("", () => {
      this.quiet = quiet;
    });
    this.screen.write(whole, () => {
      if (turn === this.turn) {
        this.parsed = pos;
        this.settle();
      }
    });
    if (this.replayTo === null) {
      for (const viewer of this.viewers) {
        viewer.give(whole, pos);
      }
    }
    this.replayed();
  }

  private answer(data: string): void {
    if (!this.quiet) {
      this.shell?.write(new TextEncoder().encode(data));
    }
  }

  private resized({ cols, rows }: TerminalFit): void {
    if (cols !== this.size.cols || rows !== this.size.rows) {
      this.screen.resize(cols, rows);
      this.size = { cols, rows };
      for (const viewer of this.viewers) {
        if (viewer !== this.owner) {
          viewer.tell({ t: "size", cols, rows });
        }
        if (viewer.state === "waiting" && this.replayTo === null) {
          this.picture(viewer);
        }
      }
    }
  }

  private learned(info: ShellInfo): void {
    this.info = info;
    this.tellInfo();
  }

  private infoTold(): TerminalTold {
    const { name, busy, cwd } = this.info;
    return { t: "info", name, busy, cwd: cwd ?? this.row.cwd, up: this.up, kept: this.kept };
  }

  private tellInfo(): void {
    this.tell(this.infoTold());
  }

  private tell(told: TerminalTold): void {
    for (const viewer of this.viewers) {
      viewer.tell(told);
    }
  }

  private settle(): void {
    if (this.shell === null) {
      return;
    }
    let lead = -1;
    for (const viewer of this.viewers) {
      if (viewer.state === "live") {
        lead = Math.max(lead, viewer.acked);
      } else if (viewer.state === "waiting") {
        lead = Math.max(lead, this.parsed);
      }
    }
    const upTo = this.paced(lead < 0 ? this.parsed : Math.min(this.parsed, lead), lead < 0 ? ALONE : WATCHED);
    let mark: number | null = null;
    while ((this.marks[0]?.pos ?? Number.POSITIVE_INFINITY) <= upTo) {
      const next = this.marks.shift();
      if (next !== undefined) {
        mark = next.mark;
      }
    }
    if (mark !== null) {
      this.shell.taken(mark);
    }
  }

  private paced(target: number, { perMs, burst }: typeof ALONE | typeof WATCHED): number {
    const now = this.deps.now();
    this.budget = Math.min(burst, this.budget + (now - this.budgetAt) * perMs);
    this.budgetAt = now;
    const waiting = Math.max(0, target - this.settled);
    const step = Math.min(waiting, Math.max(0, Math.floor(this.budget)));
    this.budget -= step;
    this.settled += step;
    if (step < waiting && this.pacing === null) {
      this.pacing = setTimeout(
        () => {
          this.pacing = null;
          this.settle();
        },
        Math.max(5, Math.min(MOST_PACE_MS, Math.ceil((waiting - step) / perMs))),
      );
    }
    return this.settled;
  }

  private tick(): void {
    if (!this.deps.allowed()) {
      this.farewell("gone", null);
      return;
    }
    for (const viewer of this.viewers) {
      if (viewer.stalled()) {
        this.settle();
      }
    }
  }

  private dropped(end: ShellEnd): void {
    if (end.kind === "exited") {
      this.end(this.closing ? "closed" : "exited", end.code);
      return;
    }
    if (end.kind === "gone" || this.shell?.kept === false) {
      this.end("gone", null);
      return;
    }
    this.missed(null);
  }

  private missed(error: unknown): void {
    if (this.ended !== null || this.parted) {
      return;
    }
    this.shell = null;
    if (this.deps.isGone(error)) {
      this.end(this.closing ? "closed" : "gone", null);
      return;
    }
    if (error !== null) {
      this.deps.away(error);
    }
    this.tellInfo();
    const wait =
      this.viewers.size === 0 && this.tries >= RETRY_MS.length
        ? RETRY_ALONE_MS
        : (RETRY_MS[Math.min(this.tries, RETRY_MS.length - 1)] ?? RETRY_ALONE_MS);
    this.tries += 1;
    this.retry = setTimeout(() => {
      this.retry = null;
      void this.begin();
    }, wait);
  }

  private rest(): void {
    for (const timer of [this.retry, this.pacing]) {
      if (timer !== null) {
        clearTimeout(timer);
      }
    }
    if (this.ticking !== null) {
      clearInterval(this.ticking);
    }
    this.retry = null;
    this.pacing = null;
    this.ticking = null;
  }
}
