import { type MachineFile, machineFilePath } from "@apex-hub/protocol";

export function saveFile({ id, name }: Pick<MachineFile, "id" | "name">): void {
  const link = document.createElement("a");
  link.href = machineFilePath(id);
  link.download = name;
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
}
