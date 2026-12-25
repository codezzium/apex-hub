import { Toast as BaseToast } from "@base-ui/react/toast";
import { CircleAlert, CircleCheck, CircleX, Info, X } from "lucide-react";
import { isValidElement, type MouseEvent, type ReactNode, useLayoutEffect } from "react";
import { cls } from "./cls";
import { type Problem, problemLine } from "./problems";
import { Spinner } from "./spinner";

export type ToastType = "default" | "success" | "error" | "warning" | "info" | "loading";

export type ToastPosition =
  | "top-left"
  | "top-center"
  | "top-right"
  | "bottom-left"
  | "bottom-center"
  | "bottom-right";

export interface ToastAction {
  readonly label: ReactNode;
  readonly onClick?: (event: MouseEvent<HTMLButtonElement>) => void;
}

export interface ToastOptions {
  readonly id?: string;
  readonly description?: ReactNode;
  readonly timeout?: number;
  readonly priority?: "low" | "high";
  readonly action?: ToastAction;
  readonly onClose?: () => void;
  readonly onRemove?: () => void;
}

interface ToastData {
  readonly action?: ToastAction;
}

const manager = BaseToast.createToastManager<ToastData>();
const READING_FLOOR = 5000;
const PROBLEM_MS = 12_000;
let counter = 0;

function nextId(): string {
  counter += 1;
  return `toast-${counter}`;
}

function textOf(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map(textOf).join(" ");
  }
  if (isValidElement<{ children?: ReactNode }>(node)) {
    return textOf(node.props.children);
  }
  return "";
}

export function readingTimeout(title: ReactNode, description: ReactNode): number | undefined {
  const words = `${textOf(title)} ${textOf(description)}`.split(/\s+/).filter(Boolean).length;
  const time = Math.min(15000, 2000 + words * 240);
  return time > READING_FLOOR ? time : undefined;
}

function settledTimeout(type: ToastType, title: ReactNode, description: ReactNode): number {
  const reading = readingTimeout(title, description) ?? READING_FLOOR;
  return type === "error" || type === "warning" ? Math.max(PROBLEM_MS, reading) : reading;
}

function toOptions(type: ToastType, title: ReactNode, { action, ...options }: ToastOptions = {}) {
  return {
    ...options,
    type,
    title,
    timeout: type === "loading" ? 0 : (options.timeout ?? readingTimeout(title, options.description)),
    data: { action },
  };
}

function show(type: ToastType, title: ReactNode, options?: ToastOptions): string {
  const id = options?.id ?? nextId();
  manager.add({ id, ...toOptions(type, title, options) });
  return id;
}

export type ToastState<Value> = ReactNode | ((value: Value) => ReactNode);

function resolve<Value>(state: ToastState<Value>, value: Value): ReactNode {
  return typeof state === "function" ? state(value) : state;
}

export interface ToastUpdate extends ToastOptions {
  readonly type?: ToastType;
  readonly title?: ReactNode;
}

export const toast = Object.assign(
  (title: ReactNode, options?: ToastOptions) => show("default", title, options),
  {
    success: (title: ReactNode, options?: ToastOptions) => show("success", title, options),
    error: (title: ReactNode, options?: ToastOptions) =>
      show("error", title, { priority: "high", ...options }),
    warning: (title: ReactNode, options?: ToastOptions) => show("warning", title, options),
    info: (title: ReactNode, options?: ToastOptions) => show("info", title, options),
    loading: (title: ReactNode, options?: ToastOptions) => show("loading", title, options),
    promise: <Value,>(
      promise: Promise<Value>,
      states: {
        readonly loading: ReactNode;
        readonly success: ToastState<Value>;
        readonly error: ToastState<unknown>;
      },
    ): Promise<Value> => {
      const tracked = manager.promise(promise, {
        loading: toOptions("loading", states.loading),
        success: (value: Value) => toOptions("success", resolve(states.success, value)),
        error: (error: unknown) => toOptions("error", resolve(states.error, error)),
      });
      tracked.catch(() => undefined);
      return tracked;
    },
    update: (id: string, { type, title, action, ...options }: ToastUpdate): void => {
      const settled = type !== undefined && type !== "loading" && options.timeout === undefined;
      manager.update(id, {
        ...options,
        ...(type === undefined ? {} : { type }),
        ...(title === undefined ? {} : { title }),
        ...(settled ? { timeout: settledTimeout(type, title, options.description) } : {}),
        ...(action === undefined ? {} : { data: { action } }),
      });
    },
    dismiss: (id?: string): void => manager.close(id),
  },
);

export type TellFailure = (what: string, error: unknown) => void;

export interface ProblemToastOptions {
  readonly action?: ToastAction;
  readonly quiet?: boolean;
}

export function toastProblem(
  what: string,
  problem: Problem,
  { action, quiet = false }: ProblemToastOptions = {},
): string {
  return (quiet ? toast.info : toast.error)(what, {
    id: `problem:${what}`,
    description: problemLine(problem),
    timeout: PROBLEM_MS,
    ...(action === undefined ? {} : { action }),
  });
}

function iconFor(type: string | undefined): ReactNode {
  switch (type) {
    case "success":
      return <CircleCheck aria-hidden />;
    case "error":
      return <CircleX aria-hidden />;
    case "warning":
      return <CircleAlert aria-hidden />;
    case "info":
      return <Info aria-hidden />;
    case "loading":
      return <Spinner />;
    default:
      return null;
  }
}

function swipeFor(position: ToastPosition): ("up" | "down" | "left" | "right")[] {
  const vertical = position.startsWith("top") ? "up" : "down";
  if (position.endsWith("left")) {
    return [vertical, "left"];
  }
  if (position.endsWith("right")) {
    return [vertical, "right"];
  }
  return [vertical];
}

function ToastItem({
  item,
  position,
  closeLabel,
}: {
  readonly item: BaseToast.Root.ToastObject<ToastData>;
  readonly position: ToastPosition;
  readonly closeLabel: string;
}) {
  const icon = iconFor(item.type);
  const action = item.data?.action;
  return (
    <BaseToast.Root toast={item} swipeDirection={swipeFor(position)} className="toast-root">
      <BaseToast.Content className="toast-content">
        {icon === null ? null : (
          <span key={item.type} className="toast-icon" data-type={item.type}>
            {icon}
          </span>
        )}
        <div className="toast-text">
          <BaseToast.Title className="toast-title" />
          <BaseToast.Description className="toast-desc" />
        </div>
        {action === undefined ? null : (
          <BaseToast.Action
            className="btn btn-outline btn-xs toast-action"
            onClick={(event) => {
              action.onClick?.(event);
              if (!event.defaultPrevented) {
                manager.close(item.id);
              }
            }}
          >
            {action.label}
          </BaseToast.Action>
        )}
        <BaseToast.Close className="toast-close" aria-label={closeLabel}>
          <X aria-hidden />
        </BaseToast.Close>
      </BaseToast.Content>
    </BaseToast.Root>
  );
}

function ToastList({
  position,
  closeLabel,
}: {
  readonly position: ToastPosition;
  readonly closeLabel: string;
}) {
  const { toasts } = BaseToast.useToastManager<ToastData>();
  return toasts.map((item) => (
    <ToastItem key={item.id} item={item} position={position} closeLabel={closeLabel} />
  ));
}

const ROOM = "--toast-room";
const PEEK_PX = 10;
const EDGE_PX = 40;

function ToastRoom({ position }: { readonly position: ToastPosition }) {
  const { toasts } = BaseToast.useToastManager<ToastData>();
  const open = toasts.filter((item) => item.transitionStatus !== "ending");
  const front = position.startsWith("bottom") ? open[0]?.height : undefined;
  const room = front === undefined ? 0 : front + (open.length - 1) * PEEK_PX + EDGE_PX;
  useLayoutEffect(() => {
    if (room === 0) {
      return undefined;
    }
    const { style } = document.documentElement;
    style.setProperty(ROOM, `${room}px`);
    return () => {
      style.removeProperty(ROOM);
    };
  }, [room]);
  return null;
}

export interface ToasterProps {
  readonly closeLabel: string;
  readonly position?: ToastPosition;
  readonly limit?: number;
  readonly timeout?: number;
  readonly className?: string;
}

export function Toaster({
  closeLabel,
  position = "bottom-right",
  limit = 3,
  timeout = 5000,
  className,
}: ToasterProps) {
  return (
    <BaseToast.Provider toastManager={manager} limit={limit} timeout={timeout}>
      <BaseToast.Portal>
        <BaseToast.Viewport className={cls("toaster", className)} data-position={position}>
          <ToastList position={position} closeLabel={closeLabel} />
          <ToastRoom position={position} />
        </BaseToast.Viewport>
      </BaseToast.Portal>
    </BaseToast.Provider>
  );
}
