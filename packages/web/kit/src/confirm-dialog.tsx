import { AlertDialog as BaseAlertDialog } from "@base-ui/react/alert-dialog";
import { useRef } from "react";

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
