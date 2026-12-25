import { defineWebModule } from "@apex-hub/web-shell";
import { fixtureManifest } from "../manifest";

export const fixtureWebModule = defineWebModule({
  manifest: fixtureManifest,
  strings: {
    en: { "fixture.nav": "Fixture", "fixture.action": "Fixture action" },
    tr: { "fixture.nav": "Deneme", "fixture.action": "Deneme işlemi" },
  },
  setup(ctx) {
    ctx.nav.add("main", { labelKey: "fixture.nav", view: () => <p data-view="fixture">fixture</p> });
    ctx.settings.add("settings", { labelKey: "fixture.nav", view: () => <p>fixture settings</p> });
    ctx.session.panel("panel", {
      labelKey: "fixture.nav",
      view: ({ sessionId }) => <p data-session={sessionId}>fixture panel</p>,
    });
    ctx.session.action("action", { labelKey: "fixture.action", run: () => {} });
    ctx.machine.action("action", { labelKey: "fixture.action", run: () => {} });
    ctx.admin.section("section", { labelKey: "fixture.nav", view: () => <p>fixture admin</p> });
    ctx.admin.action("action", { labelKey: "fixture.action", run: () => {} });
  },
});
