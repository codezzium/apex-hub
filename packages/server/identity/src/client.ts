import { isIP } from "node:net";

export const PROXY_CLIENT = "proxy:";

function groupsOf(address: string): readonly string[] {
  const [head = "", tail] = address.split("::");
  const left = head === "" ? [] : head.split(":");
  if (tail === undefined) {
    return left;
  }
  const right = tail === "" ? [] : tail.split(":");
  return [
    ...left,
    ...Array.from({ length: Math.max(0, 8 - left.length - right.length) }, () => "0"),
    ...right,
  ];
}

export function clientKey(address: string | null | undefined): string {
  const plain = (address ?? "")
    .trim()
    .replace(/^\[|\]$/g, "")
    .replace(/%.*$/, "");
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(plain)?.[1];
  const value = mapped ?? plain;
  switch (isIP(value)) {
    case 4:
      return value;
    case 6:
      return groupsOf(value)
        .slice(0, 4)
        .map((group) => Number.parseInt(group, 16).toString(16))
        .join(":");
    default:
      return "unknown";
  }
}

export function throughProxy(request: Request): boolean {
  return clientKey(request.headers.get("x-forwarded-for")?.split(",").at(-1)) !== "unknown";
}

export function clientOf(request: Request, peer: string | null, trustProxy: boolean): string {
  if (trustProxy) {
    const forwarded = request.headers.get("x-forwarded-for")?.split(",").at(-1);
    const key = clientKey(forwarded);
    if (key !== "unknown") {
      return key;
    }
  }
  return throughProxy(request) ? `${PROXY_CLIENT}${clientKey(peer)}` : clientKey(peer);
}
