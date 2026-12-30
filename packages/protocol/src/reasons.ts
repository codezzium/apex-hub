import { type ErrorCode, type ErrorDetail, HubError, isRetryable } from "./errors";

export interface Reason {
  readonly code: ErrorCode;
  readonly text: string;
  readonly params: readonly string[];
}

function reason<const P extends readonly string[]>(
  code: ErrorCode,
  text: string,
  params: P,
): { readonly code: ErrorCode; readonly text: string; readonly params: P } {
  return { code, text, params };
}

export const REASONS = {
  access_gone: reason("not_found", "no such machine access", []),
  session_gone: reason("not_found", "no such session", []),
  session_read_only: reason("forbidden", "this session is read-only", []),
  session_archived: reason("conflict", "unarchive the session first", []),
  machine_access_removed: reason("forbidden", "your access to this machine was removed", []),
  runs_incus: reason(
    "conflict",
    "{user} runs Incus for containers on {machine}; work there as another machine user",
    ["machine", "user"],
  ),
  can_be_root: reason(
    "conflict",
    "{user} can become root on {machine}, which holds containers of other people; ask a hub admin for another machine user",
    ["machine", "user"],
  ),
  user_unchecked: reason(
    "conflict",
    "the hub has not seen yet what {user} may do on {machine}, which holds containers; test the connection on the Machines page first",
    ["machine", "user"],
  ),
  machine_away: reason("machine_offline", "the hub cannot reach {machine}", ["machine"]),
  machine_key_unknown: reason("machine_offline", "the hub has not confirmed the host key of {host} yet", [
    "machine",
    "host",
  ]),
  machine_key_changed: reason("machine_offline", "the host key of {host} changed", ["machine", "host"]),
  machine_refused_key: reason("machine_offline", "{host} refused the hub key for {user}", [
    "machine",
    "host",
    "user",
  ]),
  machine_stalled: reason("machine_offline", "the machine stopped taking the file", []),
  no_folder_list: reason("internal", "the machine sent no folder listing", []),
  folder_bad: reason("invalid", "the folder must be absolute or start with ~/", []),
  hub_closing: reason("machine_offline", "the hub is closing; try again when it is back", []),
  claude_not_running: reason("conflict", "the session has no running claude", []),
  task_not_moved: reason("conflict", "this work is not running in the foreground", []),
  task_over: reason("not_found", "this background task is not running", []),
  already_answered: reason("already_answered", "this request is not waiting for an answer", []),
  question_gone: reason("conflict", "the hub no longer holds what claude asked", []),
  message_lost: reason("delivery_failed", "the message did not reach claude", []),
  closed_while_starting: reason("conflict", "the session was closed while Claude was starting", []),
  cannot_start: reason("conflict", "this session can no longer be started", []),
  session_stopped: reason("conflict", "the session was stopped", []),
  claude_ended: reason("machine_offline", "claude ended before the message was written", []),
  claude_unwritable: reason(
    "machine_offline",
    "the hub reads what claude writes on {machine} but cannot write to it",
    ["machine"],
  ),
  message_taken: reason("conflict", "claude is already reading this message", []),
  answer_first: reason("conflict", "claude waits for an answer; answer it first", []),
  claude_no_answer: reason("delivery_failed", "claude did not answer in time", []),
  message_gone: reason("not_found", "the session has no such message", []),
  outside_busy: reason("conflict", "claude works in this session; try again when it is done", []),
  record_unread: reason("internal", "claude's record on {machine} could not be read", ["machine"]),
  record_gone: reason("not_found", "claude has no record of this session on {machine}", ["machine"]),
  record_older: reason(
    "conflict",
    "claude's record of this conversation in {folder} is older than the one the session goes on with",
    ["folder"],
  ),
  record_empty: reason("conflict", "claude's record holds no messages", []),
  record_taken: reason("conflict", "this conversation is open in the hub for another person", []),
  no_past_list: reason("internal", "{machine} sent no list of conversations", ["machine"]),
  rewind_busy: reason("conflict", "claude is working; wait for the end of the turn", []),
  rewind_off: reason("conflict", "this claude started without saving files", []),
  rewind_none: reason("not_found", "the files were not saved for this message", []),
  rewind_nothing: reason("conflict", "claude has edited no file since this message", []),
  rewind_changed: reason("conflict", "the files have changed since the list was made", []),
  mcp_no_page: reason("conflict", "{server} gave no sign-in page", ["server"]),
  mcp_bad_address: reason("invalid", "this is not the address the sign-in ended on", []),
  git_owner: reason(
    "conflict",
    "git refuses {folder} on {machine}, because it belongs to another user than {user}",
    ["folder", "machine", "user"],
  ),
  git_slow: reason("machine_offline", "git needs too long in this folder on {machine}", ["machine"]),
  path_bad: reason("invalid", "a file with this name cannot be opened in the hub", []),
  file_not_there: reason("not_found", "{path} is not on {machine}, or {user} may not open it", [
    "path",
    "machine",
    "user",
  ]),
  file_several: reason("conflict", "more than one file below the folder of this session is named {path}", [
    "path",
  ]),
  file_is_folder: reason("invalid", "{path} is a folder", ["path"]),
  file_not_plain: reason("invalid", "{path} is not a plain file", ["path"]),
  file_denied: reason("forbidden", "{user} may not read {path} on {machine}", ["path", "machine", "user"]),
  file_no_answer: reason("internal", "{machine} did not send the file", ["machine"]),
  file_link_old: reason("not_found", "this link to a file is too old", []),
  files_many: reason("throttled", "too many files are being downloaded from {machine}", ["machine"]),
  previews_off: reason("unsupported", "this hub has no address for previews", []),
  previews_many: reason("conflict", "there are already {count} shared links", ["count"]),
  preview_no_link: reason("invalid", "this is no link to a site on this machine", []),
  preview_not_yours: reason("not_found", "this link leads to no machine of yours", []),
  preview_unopened: reason("conflict", "open the page once before you share it", []),
  preview_changed: reason("conflict", "the page loads other things than a moment ago", []),
  preview_misses_page: reason("invalid", "the patterns do not cover the page itself", []),
  preview_bad_pattern: reason("invalid", "the pattern {pattern} cannot be read", ["pattern"]),
  no_worktree: reason("internal", "{machine} sent no list of changes", ["machine"]),
  no_listing: reason("internal", "{machine} sent no list of files", ["machine"]),
  commit_gone: reason("not_found", "this commit is not in the repository any more", []),
  nothing_to_fork: reason("conflict", "claude has not answered anything before this point", []),
  conversation_gone: reason("not_found", "claude no longer has this conversation on {machine}", ["machine"]),
  history_missing: reason("not_found", "the history of this copy is no longer on {machine}", ["machine"]),
  claude_at_rest: reason("conflict", "claude is not running in this session", []),
  claude_said_no: reason("conflict", "claude could not do this: {detail}", ["detail"]),
  claude_lacks_this: reason("unsupported", "the claude on {machine} is too old for this", ["machine"]),
  message_too_large: reason("invalid", "the message is too large with its files", []),
  too_many_files: reason("invalid", "a message takes at most {limit} different files", ["limit"]),
  message_too_long: reason("invalid", "a message can hold at most {limit} characters", ["limit"]),
  history_busy: reason("throttled", "too much history at once; try again in a moment", []),
  no_account_here: reason(
    "conflict",
    "none of your Claude accounts has a copy on this machine; copy one from the accounts page",
    ["machine"],
  ),
  account_gone: reason("not_found", "no such account", []),
  account_not_on_machine: reason("conflict", "this account has no copy on the session's machine", [
    "account",
    "machine",
  ]),
  chosen_account_not_here: reason("conflict", "the chosen account has no copy on this machine", [
    "account",
    "machine",
  ]),
  token_missing: reason(
    "conflict",
    "the Claude token of this account is missing on this machine; copy the account to it again",
    ["account", "machine"],
  ),
  sign_in_shared: reason(
    "forbidden",
    "another person shares this machine user, so its own sign-in cannot be picked",
    [],
  ),
  sign_in_shared_run: reason(
    "forbidden",
    "another person shares this machine user, so its own sign-in cannot be used; pick an account",
    [],
  ),
  token_not_stored: reason("machine_offline", "the token could not be stored on any of the machines", [
    "machines",
  ]),
  machines_gone: reason("not_found", "the access to the chosen machines was removed meanwhile", []),
  login_gone: reason("not_found", "no such sign-in", []),
  too_many_accounts: reason(
    "conflict",
    "you already have {limit} accounts; remove one before you add another",
    ["limit"],
  ),
  cut_off_again: reason(
    "conflict",
    "claude was cut off again right after each of the last {count} tries to go on",
    ["count"],
  ),
  no_machine_picked: reason("invalid", "pick at least one machine for the token", []),
  login_not_waiting: reason("conflict", "this sign-in is not waiting for a code", []),
  code_not_sent: reason("invalid", "the code could not be sent", []),
  not_a_token: reason("invalid", "this is not a Claude token (it starts with sk-ant-oat)", []),
  accounts_changed: reason("invalid", "the new order must list every account once", []),
  account_needs_machine: reason(
    "invalid",
    "an account needs at least one machine; remove the account instead",
    [],
  ),
  token_unknown: reason(
    "conflict",
    "this account was added by an older hub; add its token again to copy it",
    [],
  ),
  token_copy_away: reason(
    "machine_offline",
    "no machine that holds this account could be reached to copy it; add the token again",
    ["machines"],
  ),
  copies_kept: reason(
    "machine_offline",
    "the token could not be copied to the chosen machines, so the old copies are kept",
    ["machines"],
  ),
  bad_username: reason(
    "invalid",
    "the name needs 2-32 lower-case letters, digits, dots, dashes or underscores",
    [],
  ),
  username_taken: reason("conflict", "this name is taken", ["name"]),
  password_short: reason("invalid", "the password needs at least {min} characters", ["min"]),
  password_long: reason("invalid", "the password can have at most {max} characters", ["max"]),
  already_set_up: reason("conflict", "the hub is already set up", []),
  wrong_setup_code: reason("forbidden", "the code is not right; it is in the hub's log", []),
  plain_http: reason(
    "forbidden",
    "open the hub over HTTPS or at http://127.0.0.1; plain HTTP is not safe for signing in",
    [],
  ),
  cross_origin: reason("forbidden", "cross-origin request", []),
  wrong_sign_in: reason("unauthorized", "the name or the password is wrong", []),
  wrong_password: reason("unauthorized", "the current password is wrong", []),
  password_changed: reason("conflict", "the password was changed meanwhile; sign in again", []),
  link_unknown: reason("not_found", "this link is not valid; ask for a new one", []),
  link_used: reason("not_found", "this link was used or has expired; ask for a new one", []),
  signed_out: reason("unauthorized", "sign in first", []),
  too_many_tries: reason("throttled", "too many wrong tries; wait a little and try again", ["seconds"]),
  sign_ins_busy: reason("throttled", "too many sign-ins at once; wait a little and try again", ["seconds"]),
  admin_only: reason("forbidden", 'op "{name}" needs rights you do not have', ["name"]),
  old_page: reason("not_found", 'unknown op "{name}"', ["name"]),
  bad_input: reason("invalid", "one of the fields holds something the hub does not take", []),
  unexpected: reason("internal", "internal", []),
  database_away: reason("internal", "the hub cannot reach its database", []),
  upload_cut: reason("delivery_failed", "the upload was cut", []),
  last_admin: reason("conflict", "the hub needs at least one admin; make someone else admin first", []),
  person_gone: reason("not_found", "no such person", []),
  own_reset_link: reason("conflict", "change your own password from your menu instead", []),
  delete_yourself: reason("conflict", "you cannot delete yourself; ask another admin", []),
  type_person: reason("conflict", 'type "{name}" to delete this person', ["name"]),
  person_has_containers: reason(
    "conflict",
    "containers depend on this person's machines: {names}; remove them first",
    ["names"],
  ),
  person_half_deleted: reason(
    "conflict",
    "{name} can no longer sign in, but could not be deleted completely; try again",
    ["name"],
  ),
  space_gone: reason("not_found", "no such space", []),
  managers_only: reason("forbidden", "only the owner or an admin can do this", []),
  owners_only: reason("forbidden", "only an owner can do this", []),
  bad_team_name: reason("invalid", "a team name needs 1-64 characters", []),
  type_team: reason("conflict", 'type "{name}" to delete this team', ["name"]),
  nobody_called: reason("not_found", "no person with this name", ["name"]),
  already_in_team: reason("conflict", "this person is already in the team or invited", ["name"]),
  invitation_gone: reason("not_found", "no such invitation", []),
  last_owner_leaves: reason("conflict", "make another member an owner first, or delete the team", []),
  last_owner: reason("conflict", "a team needs at least one owner", []),
  member_gone: reason("not_found", "no such member", []),
  owner_removes_owner: reason("forbidden", "only an owner can remove an owner", []),
  would_stop_sessions: reason(
    "conflict",
    '{busy} working and {looping} looping sessions would stop; type "{name}" to go on',
    ["busy", "looping", "name"],
  ),
  machine_gone: reason("not_found", "no such machine", []),
  machine_name_taken: reason("conflict", "a machine with this name exists in this space", ["name"]),
  bad_machine_name: reason("invalid", 'invalid machine name "{name}"', ["name"]),
  jump_is_hub_machine: reason("invalid", 'jump host "{hop}" names a hub machine; use its address instead', [
    "hop",
  ]),
  address_is_hub_machine: reason("invalid", 'address "{address}" names a hub machine; use its real address', [
    "address",
  ]),
  bad_host: reason("invalid", 'invalid host name "{address}"', ["address"]),
  bad_jump: reason("invalid", 'invalid ProxyJump hop "{hop}"', ["hop"]),
  machine_not_added: reason("invalid", "the machine could not be added", []),
  incus_user_jump: reason(
    "invalid",
    "{user} only runs Incus for containers; reach this machine through another machine user",
    ["user"],
  ),
  key_changed_again: reason("conflict", "the machine now shows a different key; check it again", []),
  has_containers: reason("conflict", "containers depend on this: {names}; remove them first", ["names"]),
  still_being_made: reason(
    "conflict",
    "still being made: {names}; wait until it is ready or failed, then try again",
    ["names"],
  ),
  leftovers_remain: reason(
    "conflict",
    "{count} removed container(s) could not be deleted from {name} yet; ask a hub admin to look at it first",
    ["count", "name"],
  ),
  not_a_member: reason("not_found", "this person is not an active member of the space", []),
  person_or_machine_gone: reason("not_found", "this person or machine is no longer in the space", []),
  bad_machine_user: reason(
    "invalid",
    "the machine user needs lower-case letters, digits, dashes or underscores",
    [],
  ),
  access_exists: reason("conflict", "this person already has this machine user", ["user"]),
  user_shared: reason(
    "conflict",
    "another person already uses this machine user; both would read each other's files and Claude tokens",
    ["user"],
  ),
  hub_host_grant: reason("conflict", 'this is the hub\'s own machine; type "{name}" to give access anyway', [
    "name",
  ]),
  incus_user_only: reason(
    "conflict",
    "{user} only runs Incus for containers; nobody works as it, so give another machine user",
    ["user"],
  ),
  cannot_look: reason(
    "conflict",
    "the hub could not sign in to {name} as {user} to see what it may do; put this space's key there and test the connection first",
    ["name", "user"],
  ),
  user_runs_incus: reason(
    "conflict",
    "{user} can run Incus on {name}, so it could enter every container there; as root: gpasswd -d {user} incus-admin, then give the access again",
    ["name", "user"],
  ),
  root_runs_incus: reason(
    "conflict",
    "{user} can run Incus on {name}, so it could enter every container there; give another machine user",
    ["name", "user"],
  ),
  user_can_be_root: reason(
    "conflict",
    "{user} can become root on {name} (root, sudo without a password, or a group such as docker), so it could enter every container there; give another machine user",
    ["name", "user"],
  ),
  machine_not_ready: reason("machine_offline", "{name} is not ready", ["name"]),
  update_tried: reason("throttled", "this was tried a moment ago; wait a minute and try again", []),
  no_latest_version: reason("delivery_failed", "cannot read the latest Claude version: {detail}", ["detail"]),
  home_not_writable: reason("conflict", "the machine could not save it in ~/.ssh or the home folder", [
    "machine",
  ]),
  key_has_passphrase: reason("conflict", "this key has a passphrase; upload a key without one", []),
  not_a_private_key: reason(
    "invalid",
    "this is not an SSH private key; upload the private key file (for example id_rsa), not the .pub file",
    [],
  ),
  key_unreadable: reason(
    "conflict",
    "this is not an SSH private key; upload the private key file (for example id_rsa), not the .pub file",
    [],
  ),
  key_type: reason("conflict", "only ed25519, ecdsa and rsa keys are supported", []),
  key_exists: reason("conflict", "an id_ed25519 key already exists; delete it first to make a new one", []),
  clone_exists: reason("conflict", "that folder already exists in the home folder or is being cloned", []),
  no_git: reason("conflict", "git is not installed on this machine", ["machine"]),
  no_ssh_tools: reason("conflict", "the SSH tools are not installed on this machine", ["machine"]),
  tool_failed: reason("conflict", "{detail}", ["machine", "detail"]),
  bad_git_address: reason(
    "invalid",
    "give a git address such as git@github.com:owner/repo.git or https://github.com/owner/repo",
    [],
  ),
  bad_folder_name: reason(
    "invalid",
    "the folder name may use letters, digits, dots, dashes and underscores",
    [],
  ),
  pool_closed: reason("not_found", "no such container pool", []),
  incus_busy: reason("conflict", "Incus on {host} is being changed right now; try again in a few minutes", [
    "host",
  ]),
  disk_size: reason("invalid", "the disk needs {min}-{max} GB", ["max", "min"]),
  admin_makes_for_person: reason("forbidden", "only an admin can make a container for someone else", []),
  admin_makes_others: reason("forbidden", "only an admin can make containers for others", []),
  container_name_taken: reason("conflict", "a machine with this name exists in that space", ["name"]),
  pool_limit: reason(
    "conflict",
    "the limit of {limit} containers per person on {host} is reached; remove one or ask an admin to raise it",
    ["host", "limit"],
  ),
  container_not_added: reason("invalid", "the container could not be added", []),
  container_not_ready: reason("conflict", "the container is not ready yet", []),
  admin_sets_pool: reason("forbidden", "only an admin can set up a container pool", []),
  admin_stops_pool: reason("forbidden", "only an admin can stop a container pool", []),
  admin_prepares: reason("forbidden", "only an admin can set up a machine for containers", []),
  no_incus_user: reason(
    "conflict",
    "containers need {user}, a machine user that only runs Incus. Prepare {name} for containers first; if it already has an Incus of its own, as root: useradd -m {user}; usermod -aG incus-admin {user}; put this space's key in ~{user}/.ssh/authorized_keys; then give yourself {user} on this machine and make the pool again",
    ["name", "user"],
  ),
  same_machine_pooled: reason(
    "conflict",
    "{name} is the same machine as {other}, which already holds its container pool; change that one",
    ["name", "other"],
  ),
  same_machine_prepared: reason(
    "conflict",
    "{name} is the same machine as {other}, which holds its containers; do this there",
    ["name", "other"],
  ),
  stop_pool_first: reason("conflict", "stop the container pool on {name} first", ["name"]),
  already_pool: reason("conflict", "{name} already holds a container pool", ["name"]),
  pool_through_other: reason(
    "conflict",
    "containers on {name} still run through {user}: {names}; make the pool with that machine user, or remove those containers first",
    ["name", "names", "user"],
  ),
  pool_blockers: reason(
    "conflict",
    "Incus can enter every container, so only {user} may run it; {names} can run it too or can become root. As root on {name}: take them out of incus-admin, docker and lxd (gpasswd -d <user> <group>) and end their sudo without a password, then make the pool again",
    ["name", "names", "user"],
  ),
  per_person_range: reason("invalid", "the limit needs {min}-{max}", ["max", "min"]),
  cpu_range: reason("invalid", "the processor limit needs {min}-{max} cores", ["max", "min"]),
  memory_range: reason("invalid", "the memory limit needs {min}-{max} GB", ["max", "min"]),
  room_range: reason("invalid", "the room for containers needs {min}-{max} GB", ["max", "min"]),
  team_gone: reason("not_found", "no such team", []),
  not_isolated: reason("conflict", "the hub could not isolate containers on {name}: {detail}", [
    "detail",
    "name",
  ]),
  type_to_undo: reason("conflict", 'type "{name}" to remove Incus and everything the hub set up there', [
    "name",
  ]),
  hub_host_job: reason("conflict", 'this is the hub\'s own machine; type "{name}" to go on anyway', ["name"]),
  job_running: reason("conflict", "a job already runs on {host}", ["host"]),
  container_in_work: reason(
    "conflict",
    "a container is being made or changed on {host}; try again when it is done",
    ["host"],
  ),
  no_own_access: reason("not_found", "no such machine access of yours on this machine", []),
  check_unanswered: reason("conflict", "{name} did not answer the check: {detail}", ["detail", "name"]),
  check_failed: reason("conflict", "the check failed: {detail}", ["detail"]),
  check_first: reason("invalid", "check the machine first; the update needs the version you saw there", []),
  disk_refused: reason("conflict", "incus refused the new disk size", []),
  disk_in_use: reason(
    "conflict",
    "the container already uses more than the new size leaves room for (it needs 1 GB spare)",
    [],
  ),
  incus_refused: reason("conflict", "{detail}", ["detail"]),
  hub_away: reason("delivery_failed", "the hub is not reachable", []),
  link_dropped: reason("delivery_failed", "the connection to the hub dropped", []),
  not_kept: reason("delivery_failed", "the browser could not keep the message while the hub is away", []),
  hub_broken: reason("internal", "the hub answered {status}", ["status"]),
  terminal_gone: reason("not_found", "this terminal is not open any more", []),
  terminals_full: reason("conflict", "{count} terminals are open already; close one first", ["count"]),
  terminal_failed: reason("internal", "the terminal did not start on {machine}: {detail}", [
    "machine",
    "detail",
  ]),
  folder_missing: reason("conflict", "the project folder is missing on this machine or cannot be opened", []),
  unsafe: reason(
    "conflict",
    ".tmp/apex-hub in the project folder is a link or belongs to someone else, so no file is put there",
    [],
  ),
  read_only: reason("conflict", ".tmp/apex-hub in the project folder cannot be written on this machine", []),
  disk_full: reason("conflict", "there is no room left on this machine's disk", []),
  gone: reason("not_found", "a file is no longer on the hub; attach it again", []),
  file_not_saved: reason("delivery_failed", "{name}: the machine did not say whether the file was saved", [
    "name",
  ]),
  unsent_full: reason("conflict", "too many files wait to be sent; send or remove some of them first", []),
  hub_full: reason("conflict", "the hub's disk is almost full; no more files can be uploaded", []),
  file_too_large: reason("invalid", "the limit is {limit}", ["limit"]),
  machine_config: reason(
    "machine_offline",
    "the hub cannot use the address or the key of {machine}: {detail}",
    ["machine", "detail"],
  ),
  claude_missing: reason("conflict", "Claude is not installed on {machine} for {user}", ["machine", "user"]),
  claude_too_old: reason(
    "conflict",
    "Claude {version} on {machine} is too old; the hub needs {least} or newer",
    ["machine", "user", "version", "least"],
  ),
  claude_signed_out: reason("conflict", "Claude is not signed in on {machine} for {user}", [
    "machine",
    "user",
  ]),
  account_refused: reason("conflict", "Claude no longer accepts the account {account}", [
    "account",
    "machine",
  ]),
  folder_gone: reason("conflict", "the folder {folder} is missing on {machine} or {user} may not open it", [
    "folder",
    "machine",
    "user",
  ]),
  machine_restarted: reason(
    "machine_offline",
    "{machine} was restarted, so the last work of claude was cut off",
    ["machine"],
  ),
  claude_cut_off: reason(
    "machine_offline",
    "claude on {machine} was closed from outside, so its last work was cut off",
    ["machine"],
  ),
  hub_was_away: reason(
    "machine_offline",
    "claude on {machine} was closed because no hub was connected to it for 24 hours",
    ["machine"],
  ),
  machine_lost: reason("machine_offline", "the connection to {machine} was lost", ["machine"]),
  login_no_token: reason("conflict", "claude ended without a token", ["machine"]),
  login_no_claude: reason("conflict", "Claude is not installed for this machine user", ["machine"]),
  login_stopped: reason("conflict", "claude setup-token stopped", ["machine"]),
  login_code_refused: reason("invalid", "claude did not accept the code", ["machine"]),
  login_too_much: reason("conflict", "claude setup-token printed too much", ["machine"]),
  login_too_long: reason("conflict", "the sign-in took too long", ["machine"]),
  login_not_started: reason("conflict", "claude setup-token could not start on the machine", ["machine"]),
  login_key_unknown: reason(
    "conflict",
    "the hub has never connected to this machine; test its connection on the Machines page first",
    ["machine"],
  ),
  login_machine_away: reason("machine_offline", "the hub could not connect to this machine: {detail}", [
    "machine",
    "detail",
  ]),
  login_not_stored: reason("internal", "the token could not be stored", ["machine"]),
  container_80: reason("conflict", "incus has no default storage pool on the host", []),
  container_81: reason(
    "conflict",
    "containers need a storage pool that can limit disk size (btrfs, zfs, lvm)",
    [],
  ),
  container_82: reason("conflict", "incus could not set up the hub's network rules", []),
  container_83: reason("conflict", "incus could not set up the hub's container network", []),
  container_84: reason("conflict", "incus could not set up the hub's container profile", []),
  container_86: reason(
    "conflict",
    "the container cannot reach the internet; if Docker runs on the host, its firewall may block the hub's container network",
    [],
  ),
  container_87: reason("conflict", "the hub could not build its container image", []),
  container_88: reason("conflict", "the hub could not save its container image", []),
  container_89: reason("conflict", "another container image build on the host did not finish in time", []),
  container_92: reason("conflict", "this machine user cannot run Incus any more", []),
  container_93: reason("conflict", "incus is not installed on the host", []),
  container_94: reason("conflict", "a container with this name already exists on the host", []),
  container_95: reason("conflict", "incus could not start the container", []),
  container_96: reason("conflict", "the container did not get an address", []),
  container_97: reason("conflict", "the container could not be set up (user or ssh key)", []),
  container_98: reason("conflict", "the container did not create an ssh host key", []),
  container_99: reason("conflict", "incus could not delete the container", []),
  host_53: reason("conflict", "that Incus version is not offered any more", []),
  host_54: reason("conflict", "Incus cannot go back to an older version", []),
  host_55: reason("conflict", "removing Incus would remove other packages too", []),
  host_56: reason("conflict", "containers still live on the machine", []),
  host_57: reason("conflict", "this hub did not set up Incus on the machine", []),
  host_58: reason("conflict", "another job of this hub is still running on the machine", []),
  host_59: reason("conflict", "systemd could not start the job", []),
  host_60: reason("conflict", "the job could not start", []),
  host_61: reason("conflict", "only Debian 13 is supported", []),
  host_62: reason("conflict", "Proxmox hosts are not supported", []),
  host_63: reason("conflict", "this architecture is not supported", []),
  host_64: reason("conflict", "the machine needs systemd and cgroup v2", []),
  host_65: reason("conflict", "LXD is installed", []),
  host_66: reason("conflict", "Incus is already installed, and not by this hub", []),
  host_67: reason("conflict", "a firewall manager (ufw or firewalld) is active", []),
  host_68: reason("conflict", "this machine is itself a container", []),
  host_69: reason(
    "conflict",
    "the hub could not let its container network through the firewall of Docker",
    [],
  ),
  host_70: reason("conflict", "the hub could not install the tools it needs", []),
  host_71: reason("conflict", "the hub could not download the Incus package key", []),
  host_72: reason("conflict", "the Incus package key did not match", []),
  host_73: reason("conflict", "the Incus package source already exists with other settings", []),
  host_74: reason("conflict", "the hub could not install or remove packages", []),
  host_75: reason("conflict", "the Incus service does not answer", []),
  host_76: reason("conflict", "the hub could not set up the storage pool", []),
  host_77: reason("conflict", "the disk has too little room", []),
  host_78: reason("conflict", "the storage pool cannot limit disk size", []),
  host_79: reason("conflict", "the hub could not set up its Incus user", []),
  host_92: reason("conflict", "apex-incus cannot run Incus on the machine", []),
  host_93: reason("conflict", "incus is not installed on the host", []),
  host_95: reason("conflict", "incus could not start the test container", []),
  host_96: reason("conflict", "the test container did not get an address", []),
  host_lost: reason(
    "machine_offline",
    "the hub lost the machine during the job; check the machine and try again",
    [],
  ),
  host_too_long: reason("conflict", "the job did not finish in time; check the machine and try again", []),
  host_other_job: reason("conflict", "another job ({task}) runs on {name}; try again when it is done", [
    "task",
    "name",
  ]),
  host_no_manager: reason(
    "conflict",
    "the hub cannot sign in as apex-incus on {name}; run the commands as root first",
    ["name"],
  ),
  host_manager_away: reason("machine_offline", "the hub cannot reach {name} as apex-incus", ["name"]),
  host_manager_no_incus: reason(
    "conflict",
    "apex-incus cannot run Incus on {name}; it needs to be in the incus-admin group",
    ["name"],
  ),
  host_self_test: reason("conflict", "the self-test failed: {names}", ["names"]),
  host_members_changed: reason("conflict", "these containers did not come through unchanged: {names}", [
    "names",
  ]),
  host_manager_stays: reason("conflict", "apex-incus still works on {name}; run the commands as root first", [
    "name",
  ]),
  update_no_answer: reason("conflict", "claude did not answer after the update", []),
  update_failed_text: reason("conflict", "{detail}", ["detail"]),
  measure_no_token: reason("conflict", "the token copy is missing on the machine", []),
  measure_failed: reason("conflict", "{detail}", ["detail"]),
  login_connection_lost: reason(
    "machine_offline",
    "the connection to {machine} was lost during the sign-in",
    ["machine"],
  ),
  login_half_code: reason("invalid", "this is not the whole code; it has a # in the middle", ["machine"]),
  login_no_answer: reason("delivery_failed", "claude did not answer the code", ["machine"]),
  login_no_internet: reason("delivery_failed", "claude could not reach claude.ai from {machine}", [
    "machine",
  ]),
  login_key_changed: reason(
    "machine_offline",
    "the host key of {machine} changed; test its connection on the Machines page first",
    ["machine"],
  ),
  login_refused_key: reason("machine_offline", "{machine} does not let {user} in with the key of the hub", [
    "machine",
    "user",
  ]),
  login_old_claude: reason(
    "conflict",
    "Claude {version} on {machine} is too old; the hub needs {least} or newer",
    ["machine", "user", "version", "least"],
  ),
  probe_no_host: reason("machine_offline", "the hub cannot find {host}", ["host"]),
  probe_refused: reason("machine_offline", "nothing answers on port {port} of {host}", ["host", "port"]),
  probe_timeout: reason("machine_offline", "{host} did not answer on port {port} in time", ["host", "port"]),
  probe_no_way: reason("machine_offline", "there is no way from the hub to {host}", ["host"]),
  probe_closed: reason("machine_offline", "{host} closed the connection on port {port} before it was ready", [
    "host",
    "port",
  ]),
  probe_key_refused: reason("machine_offline", "{host} does not let {user} in with the key of the hub", [
    "host",
    "user",
  ]),
  probe_rest: reason(
    "throttled",
    "{host} refused the key of the hub several times; wait {minutes} minutes before the next test",
    ["host", "minutes"],
  ),
  probe_jump_key_refused: reason(
    "machine_offline",
    "the jump server {host} does not let {user} in with the key of the hub",
    ["host", "user"],
  ),
  probe_behind_jump_key_refused: reason(
    "machine_offline",
    "the jump server {jump} works, but {host} behind it does not let {user} in",
    ["host", "user", "jump"],
  ),
  probe_jump_no_host: reason("machine_offline", "the hub cannot find the jump server {host}", ["host"]),
  probe_jump_refused: reason("machine_offline", "nothing answers on port {port} of the jump server {host}", [
    "host",
    "port",
  ]),
  probe_jump_timeout: reason(
    "machine_offline",
    "the jump server {host} did not answer on port {port} in time",
    ["host", "port"],
  ),
  probe_jump_blocked: reason(
    "machine_offline",
    "the jump server {jump} does not pass the connection on to {host}",
    ["host", "port", "jump"],
  ),
  probe_behind_jump_no_host: reason(
    "machine_offline",
    "the jump server {jump} does not know the name {host}",
    ["host", "jump"],
  ),
  probe_behind_jump_refused: reason(
    "machine_offline",
    "nothing answers on port {port} of {host} behind the jump server {jump}",
    ["host", "port", "jump"],
  ),
  probe_behind_jump_timeout: reason(
    "machine_offline",
    "{host} behind the jump server {jump} did not answer on port {port} in time",
    ["host", "port", "jump"],
  ),
  probe_bad_user: reason("invalid", "invalid user name", ["user"]),
  probe_config: reason("conflict", "the hub cannot use this address or its key: {detail}", ["detail"]),
  container_failed: reason("conflict", "{detail}", ["detail"]),
  host_failed: reason("conflict", "{detail}", ["detail"]),
  probe_handshake: reason(
    "machine_offline",
    "the hub and the SSH server of {host} could not agree: {detail}",
    ["host", "detail"],
  ),
  machine_lacks_tools: reason("machine_offline", "{machine} lacks a tool that the hub needs: {detail}", [
    "machine",
    "detail",
  ]),
  machine_setup_failed: reason(
    "machine_offline",
    "the hub could not prepare the session on {machine}: {detail}",
    ["machine", "detail"],
  ),
  claude_start_failed: reason("conflict", "Claude ended with an error on {machine} right after its start", [
    "machine",
    "detail",
  ]),
  measure_token_refused: reason("conflict", "Claude does not accept this token", []),
  measure_unreached: reason("machine_offline", "no machine that holds this account could be reached", []),
  measure_no_internet: reason(
    "delivery_failed",
    "{machine} could not reach claude.ai, so the hub does not know yet whether this account works",
    ["machine"],
  ),
  measure_no_figures: reason("conflict", "claude on {machine} sent no usage figures", ["machine"]),
  measure_no_answer: reason("delivery_failed", "claude on {machine} did not answer the measurement in time", [
    "machine",
  ]),
  message_given_up: reason(
    "delivery_failed",
    "the message did not reach claude: the connection to {machine} was lost for too long",
    ["machine"],
  ),
  claude_kept_ending: reason(
    "machine_offline",
    "claude ended again and again on {machine} before it took the message",
    ["machine"],
  ),
  file_given_up: reason(
    "delivery_failed",
    "the file could not be saved on {machine}, also after many tries",
    ["machine"],
  ),
  machine_handshake: reason(
    "machine_offline",
    "the hub and the SSH server of {machine} could not agree: {detail}",
    ["machine", "detail"],
  ),
  container_host_away: reason(
    "machine_offline",
    "the machine under {name} cannot be reached; ask an admin of this hub",
    ["name"],
  ),
  container_away: reason(
    "machine_offline",
    "the container {name} does not answer; ask an admin of this hub",
    ["name"],
  ),
  claude_still_running: reason("machine_offline", "claude is still running on {machine} and did not end", [
    "machine",
  ]),
  tool_exit_code: reason("conflict", "it ended with exit code {code} and said nothing", ["code"]),
  clone_key_unknown: reason(
    "conflict",
    "the git server does not know the key of this machine; add its public key there, then clone again",
    ["machine"],
  ),
  clone_no_repo: reason("conflict", "the git server knows no such repository, or it is private", []),
  clone_no_host: reason("conflict", "the machine cannot reach the git server", ["machine"]),
  clone_failed: reason("conflict", "{detail}", ["detail"]),
} as const satisfies Readonly<Record<string, Reason>>;

export type ReasonKey = keyof typeof REASONS;

export type ReasonParams<K extends ReasonKey> = Readonly<
  Record<(typeof REASONS)[K]["params"][number], string | number>
>;

export interface RefusalOptions {
  readonly ids?: readonly string[];
  readonly message?: string;
  readonly retry?: boolean;
}

export type ReasonArgs<K extends ReasonKey> = (typeof REASONS)[K]["params"] extends readonly []
  ? [params?: Readonly<Record<string, never>>, options?: RefusalOptions]
  : [params: ReasonParams<K>, options?: RefusalOptions];

export const PARAM_CHARS = 200;
export const PARAM_COUNT = 8;
const ID_COUNT = 20;

type Params = Readonly<Record<string, string | number>>;

export function isReasonKey(key: string): key is ReasonKey {
  return Object.hasOwn(REASONS, key);
}

function fill(text: string, params: Params): string {
  return text.replace(/\{(\w+)\}/g, (whole, name: string) =>
    Object.hasOwn(params, name) ? String(params[name]) : whole,
  );
}

function short(value: string | number): string | number {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : String(value);
  }
  return value.length <= PARAM_CHARS ? value : `${value.slice(0, PARAM_CHARS - 1).trimEnd()}…`;
}

function detailOf(key: ReasonKey, params: Params, ids?: readonly string[]): ErrorDetail {
  const names = REASONS[key].params.filter((name) => params[name] !== undefined).slice(0, PARAM_COUNT);
  return {
    problem: key,
    ...(ids === undefined ? {} : { ids: ids.slice(0, ID_COUNT) }),
    ...(names.length === 0
      ? {}
      : { params: Object.fromEntries(names.map((name) => [name, short(params[name] ?? "")])) }),
  };
}

export function reasonText<K extends ReasonKey>(key: K, ...[params]: ReasonArgs<K>): string {
  return fill(REASONS[key].text, params ?? {});
}

export function reasonDetail<K extends ReasonKey>(key: K, ...[params, options]: ReasonArgs<K>): ErrorDetail {
  return detailOf(key, params ?? {}, options?.ids);
}

export function refuse<K extends ReasonKey>(key: K, ...[params, options]: ReasonArgs<K>): HubError {
  const { code, text } = REASONS[key];
  return new HubError(
    code,
    options?.message ?? fill(text, params ?? {}),
    options?.retry ?? isRetryable(code),
    detailOf(key, params ?? {}, options?.ids),
  );
}
