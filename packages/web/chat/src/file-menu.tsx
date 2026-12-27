import { type I18n, MenuAt, toast } from "@apex-hub/web-kit";
import { Copy, Download, Eye } from "lucide-react";
import { copyWords, type FileMenuProps } from "./file-links";

export const fileName = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

export async function copyPath(i18n: I18n, path: string): Promise<void> {
  if (await copyWords(i18n, path)) {
    toast.success(i18n.t("chat.file.copied"));
  }
}

export function FileMenu({ i18n, actions, file, at, onClose }: FileMenuProps) {
  return (
    <MenuAt
      anchor={at}
      onClose={onClose}
      sections={[
        {
          key: "file",
          title: fileName(file.path),
          items: [
            {
              key: "view",
              label: i18n.t("chat.file.view"),
              icon: <Eye className="icon-sm" />,
              onSelect: () => actions.view(file),
            },
            {
              key: "download",
              label: i18n.t("chat.file.download"),
              icon: <Download className="icon-sm" />,
              onSelect: () => actions.download(file),
            },
            {
              key: "copy",
              label: i18n.t("chat.file.copy"),
              icon: <Copy className="icon-sm" />,
              onSelect: () => void copyPath(i18n, file.path),
            },
          ],
        },
      ]}
    />
  );
}
