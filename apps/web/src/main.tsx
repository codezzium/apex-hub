import "@apex-hub/web-kit/styles.css";
import "@apex-hub/web-sidebar/styles.css";
import "@apex-hub/web-chat/styles.css";
import "@apex-hub/web-chat/panels.css";
import "@apex-hub/web-accounts/styles.css";
import "@apex-hub/web-spaces/styles.css";
import "@apex-hub/web-admin/styles.css";
import "./app.css";
import { ACCOUNTS_STRINGS } from "@apex-hub/web-accounts";
import { createFiles } from "@apex-hub/web-chat";
import { createI18n, type I18n, isSmall, LOCALES, pickLocale, TooltipProvider } from "@apex-hub/web-kit";
import { SIDEBAR_STRINGS } from "@apex-hub/web-sidebar";
import { SPACES_STRINGS } from "@apex-hub/web-spaces";
import { createHubStore } from "@apex-hub/web-store";
import { browserSocket, createSyncClient, type Fetcher } from "@apex-hub/web-sync";
import { StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { type AuthApi, authApi, type Me } from "./auth-api";
import { BootTrouble } from "./auth-card";
import { bootWeb, loadActiveModules } from "./boot";
import { claudeAsks } from "./claude-asks";
import { commandsSource } from "./commands";
import { awayReason, watchConnection } from "./connection";
import { tabsOf } from "./desk";
import { browserDrafts } from "./drafts";
import { trackFocus } from "./focus";
import { browserFiles } from "./kept-files";
import { DESK_TOOLS, loadSignIn, loadWords } from "./late";
import { LiveApp } from "./live-app";
import { browserAppearance, readLook } from "./look";
import { webModules } from "./modules";
import { browserOutbox, sendOnLeave } from "./outbox";
import { browserPrefs, type LayoutPrefs } from "./prefs";
import { comeBack } from "./returned";
import { settingsSource } from "./settings";
import { spacesSource } from "./spaces";
import { APP_STRINGS } from "./strings";
import { browserUploads, guardDrops } from "./uploads";
import { keptDesks } from "./use-desk";
import { loadLanguage, warmLanguage } from "./words";

const container = document.getElementById("root");
const params = new URLSearchParams(location.search);

const themeParam = params.get("theme");
const systemLanguages = params.has("lang") ? [params.get("lang") ?? ""] : navigator.languages;
const appearance = browserAppearance({
  root: document.documentElement,
  dark: window.matchMedia("(prefers-color-scheme: dark)"),
  storage: localStorage,
  systemLanguages,
  systemTheme: themeParam === "dark" || themeParam === "light" ? themeParam : null,
});
const look = readLook(localStorage);
appearance.apply(look);
const languages = [appearance.locale(look.language)];

function addStrings(i18n: I18n): I18n {
  for (const l of LOCALES) {
    i18n.add("sidebar", l, SIDEBAR_STRINGS[l]);
    i18n.add("app", l, APP_STRINGS[l]);
    i18n.add("accounts", l, ACCOUNTS_STRINGS[l]);
    i18n.add("spaces", l, SPACES_STRINGS[l]);
  }
  return i18n;
}

function nextFrame(flush: () => void): void {
  requestAnimationFrame(() => flush());
}

const SIGNED_OUT_KEY = "apex.signedOut.v1";
const BOOT_RETRY_MS = 4000;

function startLive(i18n: I18n, root: Root, me: Me, api: AuthApi, prefs: LayoutPrefs): void {
  const reload = (): void => location.reload();
  let leaving = false;
  const signedOut = (): void => {
    if (!leaving) {
      sessionStorage.setItem(SIGNED_OUT_KEY, "1");
    }
    reload();
  };
  const own: AuthApi = {
    ...api,
    logout: () => {
      leaving = true;
      return api.logout().catch((error: unknown) => {
        leaving = false;
        throw error;
      });
    },
  };
  const drafts = browserDrafts(localStorage, me.id, window);
  drafts.prune();
  const sync = createSyncClient({
    url: `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`,
    build: "web",
    socket: browserSocket,
    onReload: () => location.reload(),
  });
  const files = createFiles(
    browserUploads(
      () => new XMLHttpRequest(),
      (url) => {
        new Image().src = url;
      },
      (id) => {
        sync.request("attachments.remove", { id }, { opId: crypto.randomUUID() }).catch(() => undefined);
      },
    ),
    () => crypto.randomUUID(),
    browserFiles(localStorage, sessionStorage, me.id, window),
  );
  const store = createHubStore({
    sync,
    newId: () => crypto.randomUUID(),
    schedule: nextFrame,
    onInvalid: (topic, kind, error) => console.warn(`the hub sent an unexpected ${kind} on ${topic}`, error),
    outbox: browserOutbox(localStorage, me.id),
    ...comeBack(
      drafts,
      files,
      () => i18n.as(appearance.locale(readLook(localStorage).language)),
      (sessionId) => store.getSnapshot().sessions.get(sessionId)?.readOnly === true,
    ),
  });
  addEventListener("pagehide", () => {
    files.leave();
    sendOnLeave(store.unsent(), (input, init) => fetch(input, init));
  });
  const askTerminals = (op: string, args: object): Promise<unknown> =>
    sync.request(`terminals.${op}`, args, { resend: true });
  const connection = watchConnection({
    sync,
    signedIn: () => api.state().then((current) => current !== null),
    onSignedOut: signedOut,
  });
  void loadWords(i18n);
  sync.onStatus((status) => {
    if (status === "live") {
      void loadWords(i18n);
    }
  });
  sync.start();
  trackFocus(sync, document, window);
  addEventListener("online", () => sync.retryNow());
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      sync.retryNow();
    }
  });
  root.render(
    <StrictMode>
      <TooltipProvider>
        <LiveApp
          i18n={i18n}
          store={store}
          signed={{ me, api: own, onSignedOut: reload }}
          connection={connection}
          prefs={prefs}
          drafts={drafts}
          files={files}
          spaces={spacesSource(sync, () => crypto.randomUUID())}
          settings={settingsSource(sync, () => crypto.randomUUID())}
          appearance={appearance}
          admin={({ adminApi }) => adminApi((input, init) => fetch(input, init))}
          commands={commandsSource(sync, () => crypto.randomUUID())}
          asks={claudeAsks(sync, () => crypto.randomUUID())}
          terminals={askTerminals}
        />
      </TooltipProvider>
    </StrictMode>,
  );
}

function takeSignedOut(): boolean {
  const found = sessionStorage.getItem(SIGNED_OUT_KEY) !== null;
  sessionStorage.removeItem(SIGNED_OUT_KEY);
  return found;
}

async function boot(root: Root): Promise<void> {
  const active = await loadActiveModules((input) => fetch(input, { credentials: "same-origin" }));
  const web = bootWeb(webModules, active, languages);
  const i18n = addStrings(web.i18n);
  const words = loadLanguage(i18n, i18n.locale);
  words.catch(() => undefined);
  const tools = isSmall() ? null : DESK_TOOLS.load(i18n).catch(() => undefined);
  const fetcher: Fetcher = (input, init) => fetch(input, init);
  const api = authApi(fetcher);
  if (location.pathname === "/setup") {
    const { SetupPage, doorApi, isPlainHttp } = await loadSignIn(i18n);
    root.render(
      <StrictMode>
        <SetupPage
          i18n={i18n}
          api={doorApi(fetcher)}
          token={location.hash.slice(1)}
          onDone={() => location.replace("/")}
          plainHttp={isPlainHttp(location)}
        />
      </StrictMode>,
    );
    return;
  }
  const me = await api.state();
  if (me !== null) {
    const prefs = browserPrefs(localStorage, { userId: me.id, window: sessionStorage });
    const tabbed = Object.values(keptDesks(prefs).all).some((desk) => tabsOf(desk).length > 1);
    await Promise.all([words, tabbed && !isSmall() ? tools : null]);
    startLive(i18n, root, me, api, prefs);
    return;
  }
  const [first, { FirstRunPage, SignInPage, doorApi, isPlainHttp }] = await Promise.all([
    api.needsFirstRun(),
    loadSignIn(i18n),
  ]);
  const plainHttp = isPlainHttp(location);
  const door = doorApi(fetcher);
  const onDone = (): void => location.reload();
  root.render(
    <StrictMode>
      {first ? (
        <FirstRunPage i18n={i18n} api={door} onDone={onDone} plainHttp={plainHttp} />
      ) : (
        <SignInPage
          i18n={i18n}
          api={door}
          onDone={onDone}
          plainHttp={plainHttp}
          signedOut={takeSignedOut()}
        />
      )}
    </StrictMode>,
  );
}

function start(root: Root): void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  const attempt = (): void => {
    if (running) {
      return;
    }
    warmLanguage(pickLocale(languages));
    running = true;
    clearTimeout(timer);
    boot(root).catch((error: unknown) => {
      running = false;
      console.warn("the page could not start", error);
      root.render(
        <StrictMode>
          <BootTrouble
            i18n={addStrings(createI18n(pickLocale(languages)))}
            reason={awayReason(error)}
            onRetry={attempt}
          />
        </StrictMode>,
      );
      timer = setTimeout(attempt, BOOT_RETRY_MS);
    });
  };
  attempt();
}

guardDrops(window);

const path = location.pathname.replace(/^\/{2,}/, "/");
if (path !== location.pathname) {
  history.replaceState(null, "", `${location.origin}${path}${location.search}${location.hash}`);
}

if (container !== null && params.has("preview")) {
  const i18n = addStrings(createI18n(pickLocale(languages)));
  Promise.all([import("./preview"), ...LOCALES.map((locale) => loadLanguage(i18n, locale))]).then(
    ([{ PreviewApp }]) =>
      createRoot(container).render(
        <StrictMode>
          <PreviewApp i18n={i18n} />
        </StrictMode>,
      ),
    (error: unknown) => console.warn("the preview could not start", error),
  );
} else if (container !== null) {
  start(createRoot(container));
}
