import { type CodeText, paintCode } from "./code-colors";

addEventListener("message", ({ data }: MessageEvent<CodeText & { readonly id: number }>) => {
  const { id, ...code } = data;
  paintCode(code).then(
    (paint) => postMessage({ id, paint }),
    () => postMessage({ id, paint: null }),
  );
});
