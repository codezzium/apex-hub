import { OFFER_PLACES, type PermissionOffer } from "@apex-hub/core-transcript";
import type { I18n } from "@apex-hub/web-kit";

function placeOf(offer: PermissionOffer): string {
  return offer.type === "edits" && offer.place === "session" ? "chat" : offer.place;
}

function newOffers(
  offers: readonly PermissionOffer[],
  folder: string | undefined,
): readonly PermissionOffer[] {
  const others = offers.filter((offer) => offer.type !== "folder" || offer.text !== folder);
  return others.length === 0 ? offers : others;
}

function What({ i18n, offer }: { readonly i18n: I18n; readonly offer: PermissionOffer }) {
  if (offer.type === "rule") {
    return <code className="perm-what">{offer.text}</code>;
  }
  return (
    <span className="perm-what">
      {offer.type === "edits"
        ? i18n.t("chat.permission.keep.edits")
        : i18n.t(`chat.permission.keep.${offer.type}`, { name: offer.text })}
    </span>
  );
}

export function KeepLines({
  id,
  i18n,
  offers,
  folder,
}: {
  readonly id?: string;
  readonly i18n: I18n;
  readonly offers: readonly PermissionOffer[];
  readonly folder: string | undefined;
}) {
  const shown = newOffers(offers, folder);
  const lines = ["chat", ...OFFER_PLACES].flatMap((place) => {
    const here = shown.filter((offer) => placeOf(offer) === place);
    return here.length === 0 ? [] : [{ place, here }];
  });
  return lines.length === 0 ? null : (
    <div id={id}>
      {lines.map(({ place, here }) => (
        <p key={place} className="perm-keep">
          {i18n.t("chat.permission.keep", { place: i18n.t(`chat.permission.keep.${place}`) })}{" "}
          {here.map((offer) => (
            <What key={offer.type === "edits" ? "" : offer.text} i18n={i18n} offer={offer} />
          ))}
        </p>
      ))}
    </div>
  );
}
