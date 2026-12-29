import { localAddress, type Previews } from "@apex-hub/protocol";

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
