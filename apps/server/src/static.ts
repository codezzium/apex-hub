import { isAbsolute, relative, resolve, sep } from "node:path";

const IMMUTABLE = "public, max-age=31536000, immutable";
const NO_CACHE = "no-cache";

function inside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel) && !rel.split(sep).includes("..");
}

async function fileResponse(path: string, cache: string, method: string): Promise<Response | null> {
  const file = Bun.file(path);
  if (!(await file.exists())) {
    return null;
  }
  const headers = { "content-type": file.type, "cache-control": cache };
  return new Response(method === "HEAD" ? null : file, { headers });
}

export function createStaticHandler(webDist: string): (request: Request) => Promise<Response> {
  const root = resolve(webDist);
  const index = resolve(root, "index.html");
  return async (request) => {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("method not allowed", { status: 405, headers: { allow: "GET, HEAD" } });
    }
    const url = new URL(request.url);
    let path: string;
    try {
      path = decodeURIComponent(url.pathname);
    } catch {
      return new Response("bad path", { status: 400 });
    }
    if (path.includes("\0") || path.includes("\\")) {
      return new Response("bad path", { status: 400 });
    }
    if (path === "/admin" || path === "/admin/") {
      return new Response(null, {
        status: 302,
        headers: { location: "/#/admin", "cache-control": NO_CACHE },
      });
    }
    if (path !== "/" && path !== "/index.html") {
      const target = resolve(root, `.${path}`);
      if (!inside(root, target)) {
        return new Response("not found", { status: 404 });
      }
      const cache = path.startsWith("/assets/") ? IMMUTABLE : NO_CACHE;
      const found = await fileResponse(target, cache, request.method);
      if (found !== null) {
        return found;
      }
      const last = path.split("/").at(-1) ?? "";
      if (last.includes(".")) {
        return new Response("not found", { status: 404 });
      }
    }
    return (
      (await fileResponse(index, NO_CACHE, request.method)) ?? new Response("not found", { status: 404 })
    );
  };
}
