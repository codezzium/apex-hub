import type {
  TerminalClosed,
  TerminalFit,
  TerminalSummary,
  TerminalTold,
} from "@apex-hub/protocol/terminals";
import { Face, loadFonts } from "./face";
import { type Line, type LineFactory, openLine } from "./line";
import { lookFor } from "./palette";

const SIZE_MS = 60;
const FIRST_SIZE: TerminalFit = { cols: 80, rows: 24 };

export type Beside =
  | { readonly sessionId: string }
  | { readonly terminalId: string }
  | { readonly grantId: string; readonly cwd: string };

export interface TerminalPort {
  open(id: string, beside: Beside, size: TerminalFit): Promise<TerminalSummary>;
  list(): Promise<readonly TerminalSummary[]>;
  close(id: string, sure: boolean): Promise<TerminalClosed>;
}

type Ended = Extract<TerminalTold, { readonly t: "end" }>;

export interface SeatState {
  readonly phase: "starting" | "open" | "failed" | "ended";
  readonly problem: unknown;
  readonly end: Ended | null;
  readonly linked: boolean;
  readonly up: boolean;
  readonly kept: boolean;
  readonly name: string | null;
  readonly busy: boolean;
  readonly cwd: string;
  readonly home: string;
  readonly grantId: string;
  readonly machineName: string;
}

export interface SeatsHost {
  leave(id: string): void;
  web(id: string, address: string): void;
  over(id: string): void;
  copied(ok: boolean): void;
  typed(id: string): void;
  opened(id: string, kept: boolean): void;
}

export interface SeatsOptions {
  readonly port: TerminalPort;
  readonly host: SeatsHost;
  readonly touch: boolean;
  readonly connect?: LineFactory;
}

export const explains = ({ how, code, quick }: Ended): boolean =>
  how === "gone" || (how === "exited" && quick && code !== 0);

const START: SeatState = {
  phase: "starting",
  problem: null,
  end: null,
  linked: false,
  up: true,
  kept: true,
  name: null,
  busy: false,
  cwd: "",
  home: "",
  grantId: "",
  machineName: "",
};

const factsOf = ({ name, busy, cwd, home, grantId, machineName }: TerminalName): Partial<SeatState> => ({
  name,
  busy,
  cwd,
  home,
  grantId,
  machineName,
});

export const newTerminalId = (): string => `t${crypto.randomUUID().replaceAll("-", "")}`;

class Listeners {
  private readonly all = new Set<() => void>();
  readonly subscribe = (listener: () => void): (() => void) => {
    this.all.add(listener);
    return () => this.all.delete(listener);
  };
  tell(): void {
    for (const listener of this.all) {
      listener();
    }
  }
}

export class Seat {
  readonly listeners = new Listeners();
  readonly face: Face;
  private line: Line | null = null;
  private current: SeatState;
  private place: HTMLElement | null = null;
  private watcher: ResizeObserver | null = null;
  private own = false;
  private sized: TerminalFit = FIRST_SIZE;
  private sizing: ReturnType<typeof setTimeout> | null = null;
  private begun = false;
  private mounts = 0;
  private gone = false;

  constructor(
    readonly id: string,
    private beside: Beside | null,
    known: TerminalName | undefined,
    private dark: boolean,
    private readonly options: SeatsOptions,
    private readonly changed: (opened?: TerminalSummary) => void,
  ) {
    const { host, touch } = options;
    this.current = known === undefined ? START : { ...START, ...factsOf(known) };
    this.face = new Face(
      {
        text: (data) => {
          host.typed(id);
          this.take();
          this.line?.type(data);
        },
        bytes: (data) => this.line?.typeBytes(data),
        leave: () => host.leave(id),
        web: (address) => host.web(id, address),
        copied: host.copied,
        used: () => this.take(),
      },
      { dark, touch },
    );
  }

  readonly getState = (): SeatState => this.current;

  mount(place: HTMLElement): () => void {
    this.place = place;
    this.mounts += 1;
    const { mounts } = this;
    void loadFonts().then(() => {
      if (this.mounts !== mounts || this.place !== place || this.gone) {
        return;
      }
      this.face.attach(place);
      this.watcher = new ResizeObserver(() => this.measure());
      this.watcher.observe(place);
      this.measure();
      this.begin();
    });
    return () => {
      if (this.place === place) {
        this.place = null;
        this.watcher?.disconnect();
        this.watcher = null;
        this.face.detach();
      }
    };
  }

  begin(): void {
    if (this.begun) {
      return;
    }
    this.begun = true;
    this.change({ phase: "starting", problem: null, end: null });
    const { beside } = this;
    if (beside === null) {
      this.connect();
      return;
    }
    this.options.port.open(this.id, beside, this.sized).then(
      (summary) => {
        this.beside = null;
        if (!this.gone) {
          this.change({ ...factsOf(summary), kept: summary.kept });
          this.changed(summary);
          this.connect();
          this.options.host.opened(this.id, summary.kept);
        }
      },
      (problem: unknown) => {
        this.begun = false;
        this.change({ phase: "failed", problem });
      },
    );
  }

  knows(summary: TerminalSummary): void {
    const { home, grantId, machineName } = summary;
    this.change(this.line?.linked === true ? { home, grantId, machineName } : factsOf(summary));
  }

  paint(dark: boolean): void {
    this.dark = dark;
    this.face.paint(dark);
    this.line?.look(lookFor(dark));
  }

  check(): void {
    this.line?.check();
  }

  dispose(): void {
    this.gone = true;
    if (this.sizing !== null) {
      clearTimeout(this.sizing);
    }
    this.watcher?.disconnect();
    this.line?.close();
    this.face.dispose();
  }

  private connect(): void {
    this.own = this.face.focused || document.hasFocus();
    this.line = openLine(
      this.id,
      () => ({ size: this.sized, take: this.own && this.place !== null, look: lookFor(this.dark) }),
      {
        told: (told) => this.told(told),
        output: (data, seen) => this.face.write(data, seen),
        linked: (linked) => this.change({ linked }),
      },
      this.options.connect,
    );
  }

  private told(told: TerminalTold): void {
    switch (told.t) {
      case "snap":
        this.change({ phase: "open" });
        this.face.show(told, told.data, () => (this.own ? this.apply() : undefined));
        return;
      case "size":
        this.own = false;
        this.face.resize(told);
        return;
      case "info":
        this.change({ name: told.name, busy: told.busy, cwd: told.cwd, up: told.up, kept: told.kept });
        return;
      case "end":
        this.change({ phase: "ended", end: told, linked: false, busy: false });
        if (!explains(told)) {
          this.options.host.over(this.id);
        }
        return;
    }
  }

  private take(): void {
    if (!this.own) {
      this.own = true;
      this.apply();
    }
  }

  private apply(): void {
    this.face.resize(this.sized);
    this.line?.size(this.sized, true);
  }

  private measure(): void {
    const fit = this.face.fit();
    if (fit === null || (fit.cols === this.sized.cols && fit.rows === this.sized.rows && this.begun)) {
      return;
    }
    this.sized = fit;
    if (this.own || !this.begun) {
      this.face.resize(fit);
    }
    if (this.begun && this.sizing === null) {
      this.sizing = setTimeout(() => {
        this.sizing = null;
        this.line?.size(this.sized, this.own);
      }, SIZE_MS);
    }
  }

  private change(next: Partial<SeatState>): void {
    const merged = { ...this.current, ...next };
    const keys = Object.keys(next) as (keyof SeatState)[];
    if (keys.some((key) => merged[key] !== this.current[key])) {
      this.current = merged;
      this.listeners.tell();
      this.changed();
    }
  }
}

export interface TerminalName {
  readonly name: string | null;
  readonly busy: boolean;
  readonly cwd: string;
  readonly home: string;
  readonly grantId: string;
  readonly machineName: string;
}

export type TerminalGuess = Pick<TerminalName, "grantId" | "cwd" | "machineName">;

export class Seats {
  private readonly seats = new Map<string, Seat>();
  private readonly fresh = new Map<string, { readonly beside: Beside; readonly guess: TerminalName }>();
  private readonly listeners = new Listeners();
  private known = new Map<string, TerminalSummary>();
  private shown: ReadonlyMap<string, TerminalName> = new Map();
  private dark = false;
  readonly subscribe = this.listeners.subscribe;

  constructor(readonly options: SeatsOptions) {}

  readonly names = (): ReadonlyMap<string, TerminalName> => this.shown;

  get list(): readonly TerminalSummary[] {
    return [...this.known.values()];
  }

  begin(id: string, beside: Beside, { grantId, cwd, machineName }: TerminalGuess): void {
    const guess = { name: null, busy: false, cwd, home: cwd, grantId, machineName };
    this.fresh.set(id, { beside, guess });
    this.rename();
  }

  isOver(id: string): boolean {
    const phase = this.seats.get(id)?.getState().phase;
    return this.fresh.has(id) || phase === "failed" || phase === "ended";
  }

  seat(id: string): Seat {
    const there = this.seats.get(id);
    if (there !== undefined) {
      return there;
    }
    const fresh = this.fresh.get(id);
    this.fresh.delete(id);
    const seat = new Seat(
      id,
      fresh?.beside ?? null,
      fresh?.guess ?? this.known.get(id),
      this.dark,
      this.options,
      (opened) => {
        if (opened !== undefined) {
          this.known.set(id, opened);
        }
        this.rename();
      },
    );
    this.seats.set(id, seat);
    this.rename();
    return seat;
  }

  keep(ids: ReadonlySet<string>): void {
    for (const [id, seat] of this.seats) {
      if (!ids.has(id)) {
        this.seats.delete(id);
        seat.dispose();
      }
    }
    this.rename();
  }

  paint(dark: boolean): void {
    if (dark !== this.dark) {
      this.dark = dark;
      for (const seat of this.seats.values()) {
        seat.paint(dark);
      }
    }
  }

  check(): void {
    for (const seat of this.seats.values()) {
      seat.check();
    }
  }

  async refresh(): Promise<readonly TerminalSummary[]> {
    const items = await this.options.port.list();
    this.known = new Map(items.map((item) => [item.id, item]));
    for (const item of items) {
      this.seats.get(item.id)?.knows(item);
    }
    this.rename();
    return items;
  }

  forget(id: string): void {
    if (this.known.delete(id)) {
      this.rename();
    }
  }

  private rename(): void {
    const next = new Map<string, TerminalName>([...this.fresh].map(([id, { guess }]) => [id, guess]));
    for (const [id, { name, busy, cwd, home, grantId, machineName }] of this.known) {
      next.set(id, { name, busy, cwd, home, grantId, machineName });
    }
    for (const [id, seat] of this.seats) {
      const { name, busy, cwd, home, grantId, machineName } = seat.getState();
      if (grantId !== "") {
        next.set(id, { name, busy, cwd, home, grantId, machineName });
      }
    }
    const told = (names: ReadonlyMap<string, TerminalName>): string => JSON.stringify([...names]);
    if (told(next) !== told(this.shown)) {
      this.shown = next;
      this.listeners.tell();
    }
  }
}
