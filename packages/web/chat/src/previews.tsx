import {
  localAddress,
  type PreviewPage,
  PreviewPageSchema,
  type PreviewShare,
  PreviewShareSchema,
  type Previews,
  PreviewsSchema,
  type PreviewTrial,
  PreviewTrialSchema,
} from "@apex-hub/protocol";
import { type I18n, MenuAt, Popover, problemText, toast, toastProblem, useNarrow } from "@apex-hub/web-kit";
import { Copy, ExternalLink, Globe, Share2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { copyWords } from "./file-links";
import { ShareDialog, type ShareWish } from "./share-dialog";
import "./share-dialog.css";

export type PreviewAsk = (op: string, args: object, change?: boolean) => Promise<unknown>;

export interface PreviewPort {
  page(link: string): Promise<PreviewPage>;
  trial(link: string, regex: boolean, patterns: readonly string[]): Promise<PreviewTrial>;
  share(link: string, wish: ShareWish, days: number | null): Promise<PreviewShare>;
}

const LINKS = ".log a[href], .log a[data-web]";
const OWN = ".ev-user";

export const doorOf = (link: string): string => `${location.origin}/open.html#${encodeURIComponent(link)}`;

export function previewLink(
  { address, hosts }: Pick<Previews, "address" | "hosts">,
  web: string,
): string | null {
  const local = address === null ? null : localAddress(web, hosts);
  return local === null || address === null
    ? null
    : `${address.replace("*", String(local.port))}${local.path}`;
}

interface Chosen {
  readonly link: string;
  readonly at: DOMRect;
  readonly count: number;
}

function useWebLinks(
  chat: Element | null,
  known: Previews,
  onPick: (link: string, element: HTMLElement) => void,
): void {
  useEffect(() => {
    if (chat === null || known.address === null) {
      return;
    }
    const linkAt = (event: Event): { readonly element: HTMLAnchorElement; readonly link: string } | null => {
      const element = event.target instanceof Element ? event.target.closest(LINKS) : null;
      if (!(element instanceof HTMLAnchorElement) || element.closest(OWN) !== null) {
        return null;
      }
      const link = previewLink(known, element.dataset.web ?? element.getAttribute("href") ?? "");
      return link === null ? null : { element, link };
    };
    const lead = (event: Event): void => {
      const found = linkAt(event);
      if (found !== null) {
        const { element, link } = found;
        element.dataset.web ??= element.getAttribute("href") ?? "";
        element.href = doorOf(link);
        element.rel = "noopener";
      }
    };
    const pick = (event: MouseEvent): void => {
      if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) {
        return;
      }
      const found = linkAt(event);
      if (found !== null) {
        event.preventDefault();
        onPick(found.link, found.element);
      }
    };
    const leads = ["pointerover", "pointerdown", "focusin", "contextmenu"] as const;
    for (const name of leads) {
      chat.addEventListener(name, lead);
    }
    const onClick = (event: Event): void => {
      lead(event);
      if (event instanceof MouseEvent) {
        pick(event);
      }
    };
    chat.addEventListener("click", onClick);
    return () => {
      for (const name of leads) {
        chat.removeEventListener(name, lead);
      }
      chat.removeEventListener("click", onClick);
    };
  }, [chat, known, onPick]);
}

const shortLink = (link: string): string => {
  const { host, pathname, search } = new URL(link);
  return `${host.split(".", 1)[0]}${pathname}${search}`;
};

export function PreviewLinks({
  i18n,
  sessionId,
  ask,
}: {
  readonly i18n: I18n;
  readonly sessionId: string;
  readonly ask: PreviewAsk;
}) {
  const place = useRef<HTMLSpanElement>(null);
  const narrow = useNarrow();
  const [chat, setChat] = useState<Element | null>(null);
  const [known, setKnown] = useState<Previews>({ address: null, hosts: [], shares: [] });
  const [chosen, setChosen] = useState<Chosen | null>(null);
  const [sharing, setSharing] = useState<string | null>(null);

  const refresh = useCallback(async (): Promise<void> => {
    try {
      setKnown(PreviewsSchema.parse(await ask("state", { sessionId, here: location.origin })));
    } catch {
      setKnown((last) => last);
    }
  }, [ask, sessionId]);
  useEffect(() => {
    setChat(place.current?.closest(".chat") ?? null);
    void refresh();
    const again = (): void => {
      if (document.visibilityState === "visible") {
        void refresh();
      }
    };
    document.addEventListener("visibilitychange", again);
    return () => document.removeEventListener("visibilitychange", again);
  }, [refresh]);

  const pick = useCallback(
    (link: string, element: HTMLElement) =>
      setChosen((last) => ({
        link,
        at: [...element.getClientRects()].at(-1) ?? element.getBoundingClientRect(),
        count: (last?.count ?? 0) + 1,
      })),
    [],
  );
  useWebLinks(chat, known, pick);

  const port = useMemo<PreviewPort>(
    () => ({
      page: async (link) =>
        PreviewPageSchema.parse(await ask("page", { sessionId, link, here: location.origin })),
      trial: async (link, regex, patterns) =>
        PreviewTrialSchema.parse(
          await ask("trial", { sessionId, link, here: location.origin, regex, patterns }),
        ),
      share: async (link, wish, days) => {
        const share = PreviewShareSchema.parse(
          await ask("share", { sessionId, link, here: location.origin, wish, days }, true),
        );
        setKnown((last) => ({ ...last, shares: [share, ...last.shares] }));
        return share;
      },
    }),
    [ask, sessionId],
  );

  const close = async (share: PreviewShare): Promise<void> => {
    setKnown((last) => ({ ...last, shares: last.shares.filter(({ id }) => id !== share.id) }));
    try {
      await ask("close", { id: share.id }, true);
      toast.success(i18n.t("chat.web.live.closed"));
    } catch (error) {
      toastProblem(i18n.t("chat.web.live.title"), problemText(i18n, error));
      await refresh();
    }
  };
  const copy = async (link: string): Promise<void> => {
    if (await copyWords(i18n, link)) {
      toast.success(i18n.t("chat.web.copied"));
    }
  };
  const count = known.shares.length;
  const label = i18n.t(count === 1 ? "chat.web.live.one" : "chat.web.live.other", { n: count });
  const day = new Intl.DateTimeFormat(i18n.locale, { day: "numeric", month: "long" });

  return (
    <span ref={place} className="live-place">
      {count === 0 ? null : (
        <Popover
          className={narrow ? "btn btn-ghost btn-xs" : "btn btn-outline btn-xs"}
          panelClassName="popover live-links"
          label={label}
          align="end"
          panel={() => (
            <>
              <h3>{i18n.t("chat.web.live.title")}</h3>
              <ul>
                {known.shares.map((share) => (
                  <li key={share.id}>
                    <div>
                      <a className="mono" href={share.link} target="_blank" rel="noopener">
                        {share.scope === "pattern" && share.patterns.length === 1
                          ? `${shortLink(share.link).split("/", 1)[0]}${share.patterns[0]}`
                          : shortLink(share.link)}
                      </a>
                      <small>
                        {i18n.t(`chat.web.scope.${share.scope}`)}
                        {" · "}
                        {share.until === null
                          ? i18n.t("chat.web.forever")
                          : i18n.t("chat.web.until", { day: day.format(share.until) })}
                      </small>
                    </div>
                    <button
                      type="button"
                      className="btn btn-ghost btn-icon"
                      aria-label={i18n.t("chat.web.live.copyOf", { link: shortLink(share.link) })}
                      onClick={() => void copy(share.link)}
                    >
                      <Copy className="icon-sm" />
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost-destructive btn-xs"
                      aria-label={i18n.t("chat.web.live.closeOf", { link: shortLink(share.link) })}
                      onClick={() => void close(share)}
                    >
                      {i18n.t("chat.web.live.close")}
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
        >
          <Globe className="icon-sm" />
          {narrow ? count : label}
        </Popover>
      )}
      {chosen === null ? null : (
        <MenuAt
          key={chosen.count}
          anchor={chosen.at}
          onClose={() => setChosen((last) => (last?.count === chosen.count ? null : last))}
          sections={[
            {
              key: "web",
              title: shortLink(chosen.link),
              items: [
                {
                  key: "open",
                  label: i18n.t("chat.web.open"),
                  hint: i18n.t("chat.web.open.keys"),
                  icon: <ExternalLink className="icon-sm" />,
                  onSelect: () => void window.open(doorOf(chosen.link), "_blank", "noopener"),
                },
                {
                  key: "share",
                  label: i18n.t("chat.web.share"),
                  icon: <Share2 className="icon-sm" />,
                  onSelect: () => setSharing(chosen.link),
                },
                {
                  key: "copy",
                  label: i18n.t("chat.web.copy"),
                  icon: <Copy className="icon-sm" />,
                  onSelect: () => void copy(chosen.link),
                },
              ],
            },
          ]}
        />
      )}
      {sharing === null ? null : (
        <ShareDialog i18n={i18n} link={sharing} port={port} onClose={() => setSharing(null)} />
      )}
    </span>
  );
}
