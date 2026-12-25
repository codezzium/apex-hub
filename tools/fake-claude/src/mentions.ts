const ROOT = "/home/dev/projects/shop";
const MOST = 15;

const FILES = [
  ".env.example",
  ".gitignore",
  "README.md",
  "package.json",
  "tsconfig.json",
  "docs/iade-koşulları.md",
  "docs/opening hours.md",
  "docs/prices.md",
  "docs/setup.md",
  "packages/@shop/ui/package.json",
  "packages/@shop/ui/src/button.tsx",
  "packages/@shop/ui/src/dialog.tsx",
  "packages/@shop/ui/src/index.ts",
  "packages/warehouse/package.json",
  "packages/warehouse/src/index.ts",
  "packages/warehouse/src/shelves.ts",
  "packages/warehouse/src/reports/every-month/by-country-and-by-region/parcels-that-came-back/written-for-the-people-who-count-the-stock/how-many-parcels-left-the-warehouse-and-how-many-came-back.test.ts",
  "public/favicon.svg",
  "public/logo.png",
  "public/robots.txt",
  "scripts/fill-database.ts",
  "scripts/release.sh",
  "src/app.tsx",
  "src/config.ts",
  "src/index.ts",
  "src/money.ts",
  "src/routes.ts",
  "src/styles.css",
  "src/cart/cart-line.tsx",
  "src/cart/cart-page.tsx",
  "src/cart/names.ts",
  "src/cart/total.test.ts",
  "src/cart/total.ts",
  "src/orders/order-list.tsx",
  "src/orders/order-mail.ts",
  "src/orders/order-page.tsx",
  "src/products/product-card.tsx",
  "src/products/product-page.tsx",
  "src/products/search.ts",
  "tests/checkout.test.ts",
] as const;

const depthOf = (path: string): number => path.slice(0, -1).split("/").length;
const nameOf = (path: string): string => path.split("/").findLast((part) => part !== "") ?? "";
const inTurn = (a: string, b: string): number => depthOf(a) - depthOf(b) || (a < b ? -1 : 1);

function foldersOf(file: string): string[] {
  const parts = file.split("/").slice(0, -1);
  return parts.map((_, index) => `${parts.slice(0, index + 1).join("/")}/`);
}

const PATHS = [...new Set([...FILES.flatMap(foldersOf), ...FILES])]
  .map((path) => ({ path, plain: path.toLowerCase() }))
  .sort((a, b) => inTurn(a.plain, b.plain));

function holdsInTurn(text: string, letters: string): boolean {
  let at = -1;
  return [...letters].every((letter) => {
    at = text.indexOf(letter, at + 1);
    return at !== -1;
  });
}

function rankOf(path: string, query: string): number {
  if (query === "") {
    return depthOf(path) === 1 ? 0 : -1;
  }
  if (nameOf(path).includes(query)) {
    return 0;
  }
  return path.includes(query) ? 1 : holdsInTurn(path, query) ? 2 : -1;
}

export function fakeFileSuggestions(query: string): { suggestions: { path: string }[]; cwd: string } {
  const asked = query.toLowerCase();
  const suggestions = PATHS.map(({ path, plain }) => ({ path, rank: rankOf(plain, asked) }))
    .filter(({ rank }) => rank >= 0)
    .sort((a, b) => a.rank - b.rank)
    .slice(0, MOST)
    .map(({ path }) => ({ path }));
  return { suggestions, cwd: ROOT };
}
