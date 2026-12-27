import { type ErrorCode, HubError, type Principal, refuse } from "@apex-hub/protocol";
import { type Auth, COOKIE, originProblem, originRefusal, readCookie } from "@apex-hub/server-identity";
import type { Logger, PartOf, Registries, ServedFile } from "@apex-hub/server-kernel";

const MB = 1024 * 1024;
const WHOLE_PART_BYTES = 8 * MB;
const FILE_TYPE = "application/octet-stream";
const SHOWN_IMAGES: ReadonlySet<string> = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
const NAMED_TYPES: Readonly<Record<string, string>> = {
  "application/pdf": "application/pdf",
  "text/plain": "text/plain; charset=utf-8",
};
const MEDIA_TYPES: ReadonlySet<string> = new Set([
  "image/avif",
  "image/bmp",
  "image/heic",
  "image/x-icon",
  "video/mp4",
  "video/ogg",
  "video/webm",
  "video/x-matroska",
  "video/x-msvideo",
  "audio/aac",
  "audio/aiff",
  "audio/flac",
  "audio/mp4",
  "audio/mpeg",
  "audio/ogg",
  "audio/wav",
  "audio/webm",
  "audio/x-matroska",
]);

export class BodyTooLarge extends Error {
  constructor(readonly limit: number) {
    super(`the body is larger than ${limit} bytes`);
    this.name = "BodyTooLarge";
  }
}

export async function* countedBody(request: Request, limit: number): AsyncGenerator<Uint8Array> {
  const header = request.headers.get("content-length");
  const announced = header === null ? null : Number(header);
  if (announced !== null && announced > limit) {
    throw new BodyTooLarge(limit);
  }
  let size = 0;
  try {
    for await (const chunk of request.body ?? []) {
      size += chunk.byteLength;
      if (size > limit) {
        throw new BodyTooLarge(limit);
      }
      yield chunk;
    }
  } catch (error) {
    throw error instanceof BodyTooLarge ? error : refuse("upload_cut");
  }
  if (announced !== null && size < announced) {
    throw refuse("upload_cut");
  }
}

export async function readText(request: Request, limit: number): Promise<string> {
  const parts: Uint8Array[] = [];
  for await (const chunk of countedBody(request, limit)) {
    parts.push(chunk);
  }
  return Buffer.concat(parts).toString("utf8");
}

export function readFromOwnPage(request: Request): boolean {
  const site = request.headers.get("sec-fetch-site");
  if (originProblem(request) !== null) {
    return false;
  }
  if (site !== null) {
    return site === "same-origin" || site === "none";
  }
  return request.headers.get("origin") !== null || cameFromOwnPage(request);
}

function cameFromOwnPage(request: Request): boolean {
  const referer = request.headers.get("referer");
  const page = referer === null ? null : URL.parse(referer);
  return page !== null && page.host === (request.headers.get("host") ?? new URL(request.url).host);
}

export function partAsked(request: Request): PartOf | null {
  const asked = /^bytes=(\d{0,15})-(\d{0,15})$/.exec(request.headers.get("range")?.trim() ?? "");
  const [, from = "", to = ""] = asked ?? [];
  if (asked === null || `${from}${to}` === "" || request.headers.has("if-range")) {
    return null;
  }
  if (from !== "" && to !== "" && Number(to) < Number(from)) {
    return null;
  }
  return (size) => {
    const start = from === "" ? Math.max(0, size - Number(to)) : Math.min(size, Number(from));
    const end = from === "" || to === "" ? size : Math.min(size, Number(to) + 1);
    return { start, end };
  };
}

export function contentDisposition(name: string, inline: boolean): string {
  const clean = name.toWellFormed().replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "");
  const plain = clean.replace(/[^A-Za-z0-9._ -]/g, "_");
  const encoded = encodeURIComponent(clean).replace(
    /['()*!]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${inline ? "inline" : "attachment"}; filename="${plain}"; filename*=UTF-8''${encoded}`;
}

const namesItsEnd = (request: Request): boolean => /\d\s*$/.test(request.headers.get("range") ?? "");

export async function fileResponse(request: Request, id: string, file: ServedFile): Promise<Response> {
  const inline = SHOWN_IMAGES.has(file.mediaType);
  const etag = `"${id}"`;
  const kept: Record<string, string> =
    file.kept === false ? { "cache-control": "no-store" } : { etag, "cache-control": "private, no-cache" };
  if (file.kept !== false && request.headers.get("if-none-match") === etag) {
    return new Response(null, { status: 304, headers: kept });
  }
  const { start, end } = file.part ?? { start: 0, end: file.size };
  if (file.part !== undefined && start >= end) {
    void file.open().cancel();
    return new Response(null, {
      status: 416,
      headers: { "content-range": `bytes */${file.size}`, ...kept },
    });
  }
  const named =
    inline || MEDIA_TYPES.has(file.mediaType) ? file.mediaType : (NAMED_TYPES[file.mediaType] ?? FILE_TYPE);
  const atOnce = file.part !== undefined && namesItsEnd(request) && end - start <= WHOLE_PART_BYTES;
  return new Response(atOnce ? await new Response(file.open()).bytes() : file.open(), {
    status: file.part === undefined ? 200 : 206,
    headers: {
      "content-type": named,
      "content-length": String(end - start),
      ...(file.part === undefined
        ? {}
        : { "accept-ranges": "bytes", "content-range": `bytes ${start}-${end - 1}/${file.size}` }),
      "content-disposition": contentDisposition(file.name, inline),
      "content-security-policy": "default-src 'none'; sandbox",
      "x-content-type-options": "nosniff",
      "cross-origin-resource-policy": "same-origin",
      ...kept,
    },
  });
}

export interface FileRoutes {
  receive(request: Request, module: string): Promise<Response>;
  serve(request: Request, module: string, id: string): Promise<Response>;
}

export interface FileRoutesDeps {
  readonly registries: Registries;
  readonly auth: Auth;
  readonly log: Logger;
  readonly fail: (error: ErrorCode | HubError, message?: string) => Response;
}

export function tooLarge(limit: number): Response {
  const text = limit < MB ? `${limit} bytes` : `${Math.floor(limit / MB)} MB`;
  return Response.json(
    { ok: false, err: refuse("file_too_large", { limit: text }).toWire() },
    { status: 413 },
  );
}

const signedOut = (): HubError => refuse("signed_out", {}, { message: "unauthorized" });

export function createFileRoutes({ registries, auth, log, fail }: FileRoutesDeps): FileRoutes {
  const failed = (error: unknown, module: string): Response => {
    if (error instanceof BodyTooLarge) {
      return tooLarge(error.limit);
    }
    if (error instanceof HubError) {
      return fail(error);
    }
    log.error("file route failed", { module, error });
    return fail("internal");
  };

  const reader = async (request: Request): Promise<Principal | null> => {
    const token = readCookie(request, COOKIE);
    return (token === null ? null : auth.principal(token)) ?? (await registries.auth.authenticate(request));
  };

  return {
    async receive(request, module) {
      const problem = originProblem(request);
      if (problem !== null) {
        return fail(originRefusal(problem));
      }
      const type = (request.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase();
      if (type !== FILE_TYPE) {
        return fail("invalid", `the content type must be ${FILE_TYPE}`);
      }
      const principal = await registries.auth.authenticate(request);
      if (principal === null) {
        return fail(signedOut());
      }
      const route = registries.files.find(module);
      if (route?.uploads === undefined || route.realm !== principal.realm) {
        return fail("not_found");
      }
      try {
        const body = countedBody(request, route.uploads.maxBytes);
        const query = new URL(request.url).searchParams;
        return Response.json(await route.uploads.receive({ principal, query, body }));
      } catch (error) {
        return failed(error, module);
      }
    },
    async serve(request, module, id) {
      if (!readFromOwnPage(request)) {
        return fail("forbidden", "files open only from the hub's own page");
      }
      const principal = await reader(request);
      if (principal === null) {
        return fail(signedOut());
      }
      const route = registries.files.find(module);
      if (route === null || route.realm !== principal.realm) {
        return fail("not_found");
      }
      try {
        const part = partAsked(request);
        const file = await route.serve(principal, id, {
          signal: request.signal,
          ...(part === null ? {} : { part }),
        });
        return file === null ? fail("not_found") : await fileResponse(request, id, file);
      } catch (error) {
        return request.signal.aborted ? fail("internal") : failed(error, module);
      }
    },
  };
}
