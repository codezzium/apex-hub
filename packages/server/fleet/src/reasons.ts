import { type HopRef, SshError } from "@apex-hub/machine-ssh";
import { type ErrorDetail, HubError, reasonDetail, refuse } from "@apex-hub/protocol";
import { VeiledError } from "./veil";

export interface MachineUser {
  readonly machine: string;
  readonly user: string;
}

export interface ProbeTarget {
  readonly name: string;
  readonly alias: string;
  readonly jump: string | null;
}

const BEHIND = { host: "container_host_away", container: "container_away" } as const;

const textOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export const ranOut = (error: unknown): boolean => error instanceof SshError && error.code === "timeout";

export function machineRefusal(error: unknown, { machine, user }: MachineUser): HubError {
  if (error instanceof HubError) {
    return error;
  }
  const message = textOf(error);
  if (error instanceof VeiledError) {
    return refuse(BEHIND[error.behind], { name: machine });
  }
  if (!(error instanceof SshError)) {
    return refuse("machine_away", { machine }, { message });
  }
  const host = error.hop?.name ?? machine;
  switch (error.code) {
    case "host_key_unknown":
      return refuse("machine_key_unknown", { machine, host }, { message });
    case "host_key_mismatch":
      return refuse("machine_key_changed", { machine, host }, { message });
    case "auth_failed":
      return refuse("machine_refused_key", { machine, host, user: error.user ?? user }, { message });
    case "unsupported":
      return refuse("machine_handshake", { machine, detail: message }, { message });
    case "config":
      return refuse("machine_config", { machine, detail: message }, { message });
    default:
      return refuse("machine_away", { machine }, { message });
  }
}

function jumpReason(error: SshError, hop: HopRef): ErrorDetail {
  const { name: host, port } = hop;
  switch (error.failure) {
    case "no_host":
      return reasonDetail("probe_jump_no_host", { host });
    case "refused":
      return reasonDetail("probe_jump_refused", { host, port });
    case "timeout":
      return reasonDetail("probe_jump_timeout", { host, port });
    default:
      return linkReason(error, hop);
  }
}

function beyondReason(error: SshError, jump: string, host: string, port: number): ErrorDetail {
  switch (error.failure) {
    case "no_host":
      return reasonDetail("probe_behind_jump_no_host", { host, jump });
    case "refused":
      return reasonDetail("probe_behind_jump_refused", { host, port, jump });
    case "timeout":
      return reasonDetail("probe_behind_jump_timeout", { host, port, jump });
    default:
      return reasonDetail("probe_jump_blocked", { host, port, jump });
  }
}

function linkReason(error: SshError, { name: host, port }: HopRef): ErrorDetail {
  switch (error.failure) {
    case "no_host":
      return reasonDetail("probe_no_host", { host });
    case "refused":
      return reasonDetail("probe_refused", { host, port });
    case "timeout":
      return reasonDetail("probe_timeout", { host, port });
    case "no_way":
      return reasonDetail("probe_no_way", { host });
    case "closed":
      return reasonDetail("probe_closed", { host, port });
    default:
      return reasonDetail("probe_handshake", { host, detail: textOf(error) });
  }
}

export function probeReason(error: unknown, user: string, target: ProbeTarget): ErrorDetail {
  if (error instanceof VeiledError) {
    return reasonDetail(BEHIND[error.behind], { name: target.name });
  }
  if (!(error instanceof SshError) || error.hop === undefined) {
    return reasonDetail("probe_config", { detail: textOf(error) });
  }
  const { hop, beyond } = error;
  const isJump = hop.alias !== target.alias;
  if (error.code === "auth_failed") {
    const who = { host: hop.name, user: error.user ?? user };
    return isJump
      ? reasonDetail("probe_jump_key_refused", who)
      : target.jump === null
        ? reasonDetail("probe_key_refused", who)
        : reasonDetail("probe_behind_jump_key_refused", { ...who, jump: target.jump });
  }
  if (error.code === "unsupported") {
    return reasonDetail("probe_handshake", { host: hop.name, detail: textOf(error) });
  }
  if (error.code === "config" || error.code === "invalid") {
    return reasonDetail("probe_config", { detail: textOf(error) });
  }
  if (beyond !== undefined) {
    return beyondReason(error, hop.name, beyond.host, beyond.port);
  }
  if (isJump) {
    return jumpReason(error, hop);
  }
  return target.jump !== null && error.failure === "timeout"
    ? reasonDetail("probe_behind_jump_timeout", { host: hop.name, port: hop.port, jump: target.jump })
    : linkReason(error, hop);
}
