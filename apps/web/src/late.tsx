import {
  type Catalog,
  type I18n,
  LOCALES,
  type Locale,
  ProblemNote,
  problemCatalog,
  useLater,
} from "@apex-hub/web-kit";
import { RefreshCw } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { PlainTop } from "./plain-top";

export interface LatePage<Page> {
  ready(): Page | null;
  load(i18n: I18n): Promise<Page>;
}

export function latePage<Page>(
  open: () => Promise<Page>,
  owner: string,
  words: (page: Page) => Readonly<Record<Locale, Catalog>>,
): LatePage<Page> {
  let page: Page | null = null;
  let loading: Promise<Page> | null = null;
  return {
    ready: () => page,
    load(i18n) {
      loading ??= open();
      return loading.then(
        (opened) => {
          for (const l of LOCALES) {
            const catalog = words(opened)[l];
            const [first] = Object.keys(catalog);
            if (first !== undefined && !i18n.has(first, l)) {
              i18n.add(owner, l, catalog);
            }
          }
          page = opened;
          return opened;
        },
        (error: unknown) => {
          loading = null;
          throw error;
        },
      );
    },
  };
}

export const ADMIN_PAGE = latePage(
  () => import("@apex-hub/web-admin/page"),
  "admin",
  (page) => page.ADMIN_STRINGS,
);

export const ACCOUNTS_PAGE = latePage(
  () => import("@apex-hub/web-accounts/page"),
  "accounts",
  (page) => page.ACCOUNTS_PAGE_STRINGS,
);

export const CHAT_PANELS = latePage(
  () => import("@apex-hub/web-chat/panels"),
  "chat",
  (page) => page.PANEL_STRINGS,
);

export const LATER_PAGES = latePage(
  () => import("./later-pages"),
  "app",
  (page) => page.LATER_STRINGS,
);

export const SIDE_TOOLS = latePage(
  () => import("@apex-hub/web-sidebar/tools"),
  "sidebar",
  (page) => page.SIDE_TOOL_STRINGS,
);

export const SPACES_PAGE = latePage(
  () => import("@apex-hub/web-spaces/page"),
  "spaces",
  (page) => page.SPACES_PAGE_STRINGS,
);

export const DESK_TOOLS = latePage(
  () => import("./desk-tools"),
  "desk",
  (page) => page.DESK_STRINGS,
);

export const TERMINAL_PAGE = latePage(
  () => import("./terminal-page"),
  "term",
  (page) => page.TERMINAL_STRINGS,
);

const REASON_WORDS = latePage(
  () => import("./reason-words"),
  "problem",
  (page) => ({ en: problemCatalog(page.REASON_WORDS.en), tr: problemCatalog(page.REASON_WORDS.tr) }),
);

const SIGN_IN = latePage(
  () => import("./sign-in"),
  "auth",
  (page) => page.AUTH_STRINGS,
);

export function loadWords(i18n: I18n): Promise<void> {
  return REASON_WORDS.load(i18n).then(
    () => undefined,
    () => undefined,
  );
}

export async function loadSignIn(i18n: I18n): Promise<typeof import("./sign-in")> {
  const [page] = await Promise.all([SIGN_IN.load(i18n), loadWords(i18n)]);
  return page;
}

export interface Late<Page> {
  readonly page: Page | null;
  readonly failed: boolean;
  readonly retry: () => void;
  readonly open: () => Promise<void>;
}

export function useLate<Page>(late: LatePage<Page>, i18n: I18n, wanted: boolean, live = true): Late<Page> {
  const [page, setPage] = useState(late.ready);
  const [failed, setFailed] = useState(false);
  const [asked, setAsked] = useState(0);
  useEffect(() => {
    if (page !== null || !wanted || asked < 0) {
      return undefined;
    }
    let live = true;
    late.load(i18n).then(
      (loaded) => {
        if (live) {
          setPage(() => loaded);
        }
      },
      () => {
        if (live) {
          setFailed(true);
        }
      },
    );
    return () => {
      live = false;
    };
  }, [late, page, i18n, wanted, asked]);
  const retry = useCallback(() => {
    setFailed(false);
    setAsked((count) => count + 1);
  }, []);
  const open = useCallback(
    () =>
      late.load(i18n).then((loaded) => {
        setPage(() => loaded);
        setFailed(false);
      }),
    [late, i18n],
  );
  const [wasLive, setWasLive] = useState(live);
  if (wasLive !== live) {
    setWasLive(live);
    if (live && failed) {
      retry();
    }
  }
  return { page, failed, retry, open };
}

export function LatePlace({
  i18n,
  failed,
  onRetry,
  onToggleSidebar,
}: {
  readonly i18n: I18n;
  readonly failed: boolean;
  readonly onRetry: () => void;
  readonly onToggleSidebar: () => void;
}) {
  const slow = useLater(!failed);
  const [drawn, setDrawn] = useState(false);
  if (!drawn && (failed || slow)) {
    setDrawn(true);
  }
  const problem = useMemo(
    () => ({ why: i18n.t("app.page.failed"), next: i18n.t("app.page.failed.next") }),
    [i18n],
  );
  return !drawn ? null : (
    <>
      <PlainTop i18n={i18n} title="" onToggleSidebar={onToggleSidebar} />
      <section className="notice-view">
        <ProblemNote problem={failed ? problem : null} trying={!failed}>
          <button type="button" className="btn btn-outline btn-xs" onClick={onRetry}>
            <RefreshCw className="icon-xs" />
            {i18n.t("app.boot.retry")}
          </button>
        </ProblemNote>
      </section>
    </>
  );
}
