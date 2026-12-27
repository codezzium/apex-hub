interface Icons {
  readonly files: ReadonlyMap<string, string>;
  readonly endings: ReadonlyMap<string, string>;
  readonly folders: ReadonlyMap<string, string>;
}

const SPRITE_ID = "file-icons";

let icons: Icons | null = null;
let loading: Promise<void> | null = null;

export function loadIcons(): Promise<void> {
  loading ??= import("./file-icons.json").then(
    ({ default: { sprite, files, endings, folders } }) => {
      const holder = document.createElement("div");
      holder.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" id="${SPRITE_ID}" width="0" height="0" style="position:absolute" aria-hidden="true">${sprite}</svg>`;
      document.getElementById(SPRITE_ID)?.remove();
      document.body.append(...holder.childNodes);
      icons = {
        files: new Map(Object.entries(files)),
        endings: new Map(Object.entries(endings)),
        folders: new Map(Object.entries(folders)),
      };
    },
    () => {
      loading = null;
    },
  );
  return loading;
}

const nameOf = (path: string): string => path.slice(path.lastIndexOf("/") + 1).toLowerCase();

export function fileIcon(path: string, known: Icons | null = icons): string {
  const name = nameOf(path);
  const whole = known?.files.get(name);
  if (known === null || whole !== undefined) {
    return whole ?? "file";
  }
  if (/^(?:docker-)?compose\..+\.ya?ml$|^docker-compose\.|^dockerfile\./.test(name)) {
    return "docker";
  }
  if (name.startsWith(".env.")) {
    return "tune";
  }
  const parts = name.split(".");
  return known.endings.get(parts.slice(-2).join(".")) ?? known.endings.get(parts.at(-1) ?? "") ?? "file";
}

export function folderIcon(path: string, open: boolean, known: Icons | null = icons): string {
  const name = known?.folders.get(nameOf(path)) ?? "folder";
  return open ? `${name}-open` : name;
}

export function FileIcon({ name }: { readonly name: string }) {
  return (
    <svg className="file-icon" aria-hidden="true">
      <use href={`#fi-${name}`} />
    </svg>
  );
}
