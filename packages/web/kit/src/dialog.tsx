import { AlertDialog as BaseAlertDialog } from "@base-ui/react/alert-dialog";
import { Dialog as BaseDialog } from "@base-ui/react/dialog";
import { X } from "lucide-react";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { Tip } from "./tooltip";

const FOCUSABLE =
  'button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex="0"]';

let shown = 0;

function useSwapped(): boolean {
  const [swapped] = useState(() => shown > 0);
  useLayoutEffect(() => {
    shown += 1;
    return () => {
      shown -= 1;
    };
  }, []);
  return swapped;
}

export interface DialogProps {
  readonly title: string;
  readonly closeLabel: string;
  readonly onClose: () => void;
  readonly children: ReactNode;
  readonly className?: string;
  readonly alert?: boolean;
}

export function Dialog({ title, closeLabel, onClose, children, className, alert = false }: DialogProps) {
  const body = useRef<HTMLDivElement>(null);
  const swapped = useSwapped();
  const first = (): HTMLElement | true =>
    body.current?.querySelector<HTMLElement>("[data-first-focus]") ??
    body.current?.querySelector<HTMLElement>(FOCUSABLE) ??
    true;
  return (
    <BaseDialog.Root
      open
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
    >
      <BaseDialog.Portal>
        <BaseDialog.Viewport className="dialog-backdrop" data-swapped={swapped ? "" : undefined}>
          <BaseDialog.Popup
            className={className === undefined ? "dialog dialog-wide" : `dialog dialog-wide ${className}`}
            initialFocus={first}
            {...(alert ? { role: "alertdialog" } : {})}
          >
            <header className="dialog-head">
              <BaseDialog.Title>{title}</BaseDialog.Title>
              <Tip label={closeLabel}>
                <BaseDialog.Close className="btn btn-ghost btn-icon dialog-x" aria-label={closeLabel}>
                  <X className="icon-sm" />
                </BaseDialog.Close>
              </Tip>
            </header>
            <div ref={body} className="dialog-body">
              {children}
            </div>
          </BaseDialog.Popup>
        </BaseDialog.Viewport>
      </BaseDialog.Portal>
    </BaseDialog.Root>
  );
}

export interface ConfirmDialogProps {
  readonly title: string;
  readonly body: string;
  readonly confirmLabel: string;
  readonly cancelLabel: string;
  readonly danger?: boolean;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}

export function ConfirmDialog(props: ConfirmDialogProps) {
  const cancel = useRef<HTMLButtonElement>(null);
  return (
    <BaseAlertDialog.Root
      open
      onOpenChange={(open) => {
        if (!open) {
          props.onCancel();
        }
      }}
    >
      <BaseAlertDialog.Portal>
        <BaseAlertDialog.Viewport className="dialog-backdrop">
          <BaseAlertDialog.Popup className="dialog" initialFocus={cancel}>
            <BaseAlertDialog.Title>{props.title}</BaseAlertDialog.Title>
            <BaseAlertDialog.Description>{props.body}</BaseAlertDialog.Description>
            <div className="dialog-acts">
              <button ref={cancel} type="button" className="btn btn-outline" onClick={props.onCancel}>
                {props.cancelLabel}
              </button>
              <button
                type="button"
                className={props.danger === true ? "btn btn-destructive" : "btn btn-primary"}
                onClick={props.onConfirm}
              >
                {props.confirmLabel}
              </button>
            </div>
          </BaseAlertDialog.Popup>
        </BaseAlertDialog.Viewport>
      </BaseAlertDialog.Portal>
    </BaseAlertDialog.Root>
  );
}
