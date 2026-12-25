const TOKEN_START = "sk-ant-";
const TOKEN = /sk-ant-[a-z]{3,5}\d{2}-[A-Za-z0-9_-]{40,}/g;

export function withoutTokens(text: string): string {
  return text.includes(TOKEN_START) ? text.replace(TOKEN, "sk-ant-***") : text;
}
