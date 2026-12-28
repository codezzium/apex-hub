import type { OutsideSeen, OutsideTaken } from "@apex-hub/protocol";
import { type I18n, toast, withSign } from "@apex-hub/web-kit";
import { CircleAlert, X } from "lucide-react";
import { type RefObject, useState } from "react";

export function OutsideCard({
  i18n,
  seen,
  onTake,
}: {
  readonly i18n: I18n;
  readonly seen: OutsideSeen;
  readonly onTake: () => Promise<void>;
}) {
  const [taking, setTaking] = useState(false);
  const [closed, setClosed] = useState("");
  const { messages, working } = seen;
  const about = `${messages} ${working}`;
  if (closed === about) {
    return null;
  }
  const take = (): void => {
    setTaking(true);
    void onTake().finally(() => setTaking(false));
  };
  return (
    <div className="out-place">
      <div className="out-card" role="alert">
        <CircleAlert className="icon" />
        <div className="out-words">
          <b>{i18n.t(working ? "chat.outside.busy" : "chat.outside.title")}</b>
          <span>
            {working
              ? i18n.t("chat.outside.wait")
              : i18n.t(messages === 1 ? "chat.outside.text.one" : "chat.outside.text.other", { n: messages })}
          </span>
        </div>
        {messages === 0 ? null : (
          <button type="button" className="btn btn-outline btn-sm out-get" disabled={taking} onClick={take}>
            {i18n.t("chat.outside.get")}
          </button>
        )}
        <button
          type="button"
          className="btn btn-ghost btn-icon out-close"
          aria-label={i18n.t("chat.outside.close")}
          onClick={() => setClosed(about)}
        >
          <X className="icon-sm" />
        </button>
      </div>
    </div>
  );
}

function tellTaken(i18n: I18n, { messages, working, older, apart }: OutsideTaken): void {
  const more = working
    ? i18n.t("chat.outside.working")
    : older
      ? i18n.t("chat.outside.older")
      : apart > 0
        ? i18n.t("chat.outside.apart", { n: apart })
        : undefined;
  const about = more === undefined ? {} : { description: more };
  if (messages === 0) {
    toast.info(i18n.t("chat.outside.none"), about);
    return;
  }
  toast.success(
    i18n.t(messages === 1 ? "chat.outside.got.one" : "chat.outside.got.other", { n: messages }),
    about,
  );
}

export async function takeOutside({
  i18n,
  take,
  refused,
}: {
  readonly i18n: RefObject<I18n>;
  readonly take: () => Promise<OutsideTaken>;
  readonly refused: (key: string) => (error: unknown) => void;
}): Promise<void> {
  try {
    const taken = await withSign(take(), () => {
      const sign = toast.loading(i18n.current.t("chat.outside.running"));
      return () => toast.dismiss(sign);
    });
    tellTaken(i18n.current, taken);
  } catch (error) {
    refused("outside")(error);
  }
}
