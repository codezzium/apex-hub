import {
  type CloneInfo,
  CloneListSchema,
  CloneStartedSchema,
  type GithubCheck,
  GithubCheckSchema,
  type GrantAdded,
  GrantAddedSchema,
  KeyMadeSchema,
  KeySavedSchema,
  type MachineEdited,
  MachineEditedSchema,
  type MemberInfo,
  MemberInfoSchema,
  type ProbeResult,
  ProbeResultSchema,
  type RemovalPreview,
  RemovalPreviewSchema,
  type RemovalResult,
  RemovalResultSchema,
  type SpaceDetail,
  SpaceDetailSchema,
  type SpaceGrant,
  SpaceGrantSchema,
  SpaceListSchema,
  type SpaceMachine,
  SpaceMachineSchema,
  type SpaceRole,
  type SpaceSummary,
  SpaceSummarySchema,
  type SshKeyInfo,
  SshKeyListSchema,
} from "@apex-hub/protocol";

export interface AddMachineInput {
  readonly name: string;
  readonly hostName: string;
  readonly port?: number;
  readonly proxyJump?: readonly string[];
}

export interface EditMachineInput {
  readonly name?: string;
  readonly address?: Omit<AddMachineInput, "name"> & { readonly user: string };
  readonly trusted?: readonly string[];
}

export interface AddGrantInput {
  readonly machineId: string;
  readonly userId: string;
  readonly osUser: string;
  readonly confirmShared?: boolean;
  readonly confirmHubHost?: string;
}

export interface CreateContainerInput {
  readonly poolId: string;
  readonly name: string;
  readonly target: { readonly userId: string } | { readonly spaceId: string };
  readonly diskGb: number;
}

export type RemovalScope =
  | { readonly machineId: string }
  | { readonly grantId: string }
  | { readonly spaceId: string; readonly userId?: string };

export interface SpacesPort {
  list(): Promise<readonly SpaceSummary[]>;
  detail(spaceId: string): Promise<SpaceDetail>;
  createTeam(name: string): Promise<SpaceSummary>;
  rename(spaceId: string, name: string): Promise<SpaceSummary>;
  deleteTeam(spaceId: string, confirm?: string): Promise<RemovalResult>;
  invite(spaceId: string, username: string): Promise<MemberInfo>;
  respond(spaceId: string, accept: boolean): Promise<SpaceSummary | null>;
  leave(spaceId: string, confirm?: string): Promise<RemovalResult>;
  removeMember(spaceId: string, userId: string, confirm?: string): Promise<RemovalResult>;
  setRole(spaceId: string, userId: string, role: SpaceRole): Promise<MemberInfo>;
  addMachine(spaceId: string, input: AddMachineInput): Promise<SpaceMachine>;
  checkMachine(machineId: string, user: string): Promise<ProbeResult>;
  pinHostKey(machineId: string, user: string, fingerprint: string): Promise<ProbeResult>;
  editMachine(machineId: string, input: EditMachineInput): Promise<MachineEdited>;
  removeMachine(machineId: string, confirm?: string): Promise<RemovalResult>;
  addGrant(input: AddGrantInput): Promise<GrantAdded>;
  checkGrant(grantId: string): Promise<SpaceGrant>;
  removeGrant(grantId: string, confirm?: string): Promise<RemovalResult>;
  preview(scope: RemovalScope): Promise<RemovalPreview>;
  createContainer(input: CreateContainerInput): Promise<SpaceMachine>;
  resizeContainer(machineId: string, diskGb: number): Promise<SpaceMachine>;
  keys(grantId: string): Promise<SshKeyInfo[]>;
  uploadKey(grantId: string, privateKey: string): Promise<string>;
  generateKey(grantId: string): Promise<string>;
  removeKey(grantId: string, name: string): Promise<void>;
  github(grantId: string): Promise<GithubCheck>;
  clone(grantId: string, url: string, folder?: string): Promise<string>;
  clones(grantId: string): Promise<CloneInfo[]>;
  dismissClone(grantId: string, folder: string): Promise<void>;
}

export interface AskOptions {
  readonly opId?: string;
  readonly patient?: boolean;
  readonly resend?: boolean;
}

export type Request = (op: string, args: unknown, options?: AskOptions) => Promise<unknown>;

const typed = (confirm: string | undefined): { readonly confirm?: string } =>
  confirm === undefined ? {} : { confirm };

export function spacesPort(request: Request, newId: () => string): SpacesPort {
  const read = (op: string, args: unknown): Promise<unknown> => request(op, args);
  const load = (op: string, args: unknown): Promise<unknown> =>
    request(op, args, { patient: true, resend: true });
  const write = (op: string, args: unknown): Promise<unknown> => request(op, args, { opId: newId() });
  return {
    async list() {
      return SpaceListSchema.parse(await load("spaces.list", {}));
    },
    async detail(spaceId) {
      return SpaceDetailSchema.parse(await load("spaces.detail", { spaceId }));
    },
    async createTeam(name) {
      return SpaceSummarySchema.parse(await write("spaces.createTeam", { name }));
    },
    async rename(spaceId, name) {
      return SpaceSummarySchema.parse(await write("spaces.rename", { spaceId, name }));
    },
    async deleteTeam(spaceId, confirm) {
      return RemovalResultSchema.parse(await write("spaces.deleteTeam", { spaceId, ...typed(confirm) }));
    },
    async invite(spaceId, username) {
      return MemberInfoSchema.parse(await write("spaces.invite", { spaceId, username }));
    },
    async respond(spaceId, accept) {
      return SpaceSummarySchema.nullable().parse(await write("spaces.respond", { spaceId, accept }));
    },
    async leave(spaceId, confirm) {
      return RemovalResultSchema.parse(await write("spaces.leave", { spaceId, ...typed(confirm) }));
    },
    async removeMember(spaceId, userId, confirm) {
      return RemovalResultSchema.parse(
        await write("spaces.removeMember", { spaceId, userId, ...typed(confirm) }),
      );
    },
    async setRole(spaceId, userId, role) {
      return MemberInfoSchema.parse(await write("spaces.setRole", { spaceId, userId, role }));
    },
    async addMachine(spaceId, input) {
      return SpaceMachineSchema.parse(await write("spaces.addMachine", { spaceId, ...input }));
    },
    async checkMachine(machineId, user) {
      return ProbeResultSchema.parse(await read("spaces.checkMachine", { machineId, user }));
    },
    async pinHostKey(machineId, user, fingerprint) {
      return ProbeResultSchema.parse(await write("spaces.pinHostKey", { machineId, user, fingerprint }));
    },
    async editMachine(machineId, input) {
      return MachineEditedSchema.parse(await write("spaces.editMachine", { machineId, ...input }));
    },
    async removeMachine(machineId, confirm) {
      return RemovalResultSchema.parse(await write("spaces.removeMachine", { machineId, ...typed(confirm) }));
    },
    async addGrant(input) {
      return GrantAddedSchema.parse(await write("spaces.addGrant", input));
    },
    async checkGrant(grantId) {
      return SpaceGrantSchema.parse(await write("spaces.checkGrant", { grantId }));
    },
    async removeGrant(grantId, confirm) {
      return RemovalResultSchema.parse(await write("spaces.removeGrant", { grantId, ...typed(confirm) }));
    },
    async preview(scope) {
      return RemovalPreviewSchema.parse(await read("spaces.preview", scope));
    },
    async createContainer(input) {
      return SpaceMachineSchema.parse(await write("spaces.createContainer", input));
    },
    async resizeContainer(machineId, diskGb) {
      return SpaceMachineSchema.parse(await write("spaces.resizeContainer", { machineId, diskGb }));
    },
    async keys(grantId) {
      return SshKeyListSchema.parse(await read("spaces.keys", { grantId }));
    },
    async uploadKey(grantId, privateKey) {
      return KeySavedSchema.parse(await write("spaces.uploadKey", { grantId, privateKey })).name;
    },
    async generateKey(grantId) {
      return KeyMadeSchema.parse(await write("spaces.generateKey", { grantId })).publicKey;
    },
    async removeKey(grantId, name) {
      await write("spaces.removeKey", { grantId, name });
    },
    async github(grantId) {
      return GithubCheckSchema.parse(await read("spaces.github", { grantId }));
    },
    async clone(grantId, url, folder) {
      return CloneStartedSchema.parse(
        await write("spaces.clone", {
          grantId,
          url,
          ...(folder === undefined || folder === "" ? {} : { folder }),
        }),
      ).folder;
    },
    async clones(grantId) {
      return CloneListSchema.parse(await read("spaces.clones", { grantId }));
    },
    async dismissClone(grantId, folder) {
      await write("spaces.dismissClone", { grantId, folder });
    },
  };
}
