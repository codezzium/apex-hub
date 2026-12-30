import type { ReasonKey } from "@apex-hub/protocol";
import type { EagerProblem, Locale, ProblemWords } from "@apex-hub/web-kit";

type Words = Readonly<Record<Exclude<ReasonKey, EagerProblem>, ProblemWords>>;

const en: Words = {
  access_gone: [
    "You no longer have access to this machine.",
    "Open Machines and pick another one, or ask the owner for access.",
  ],
  session_gone: ["This session no longer exists.", "It was deleted. Pick another session."],
  session_read_only: [
    "This session is read-only: your access to its machine was removed.",
    "Ask for the access again, or start a new session on another machine.",
  ],
  session_archived: ["This session is in the archive.", "Take it out of the archive, then send again."],
  machine_access_removed: [
    "Your access to this machine was removed.",
    "Ask for the access again, or go on on another machine.",
  ],
  runs_incus: [
    "On {machine}, {user} only runs the containers, so no session can work as it.",
    "Pick another machine user of this machine.",
  ],
  can_be_root: [
    "{user} can become root on {machine}, and other people's containers live there.",
    "Ask an admin of this hub for another machine user.",
  ],
  user_unchecked: [
    "The hub has not checked {user} on {machine} yet.",
    "Open Machines and press Test connection, then try again.",
  ],
  machine_away: [
    "{machine} cannot be reached.",
    "Check that it is on, then press Test connection on the Machines page.",
  ],
  machine_key_unknown: [
    "The hub has not confirmed the key of {machine} yet.",
    "Open Machines, press Test connection and confirm the key.",
  ],
  machine_key_changed: [
    "{machine} shows a new key, so the hub does not sign in.",
    "If you set the machine up again, confirm the new key on the Machines page. If not, do not go on.",
  ],
  machine_refused_key: [
    "{machine} no longer lets the hub in as {user}.",
    "Add the hub's key there again, then press Test connection. Both are on the Machines page.",
  ],
  machine_stalled: ["The machine stopped taking the file.", "The hub tries again by itself."],
  no_folder_list: ["The machine did not send its folders.", "Try again, or type the path yourself."],
  folder_bad: ["A folder starts with / or ~/.", "Write the whole path, for example ~/projects/shop."],
  hub_closing: ["The hub is restarting.", "Wait a moment and try again."],
  claude_not_running: [
    "Claude is not running in this session.",
    "There is nothing to stop. Send a message to start it again.",
  ],
  task_over: ["This background task has already ended."],
  task_not_moved: ["It has already ended or runs in the background."],
  already_answered: [
    "This question was already answered or Claude took it back.",
    "Your answer was not used.",
  ],
  question_gone: ["The hub no longer has what Claude asked.", "Write your answer as a message."],
  message_lost: [
    "The connection to the machine broke while this was being sent.",
    "Look at the chat first; if it did not arrive, do it again.",
  ],
  closed_while_starting: ["The session was stopped while Claude was starting.", "Send the message again."],
  cannot_start: [
    "This session can no longer start Claude.",
    "It was archived, or the access to its machine was removed.",
  ],
  session_stopped: ["The session was stopped before the message arrived.", "Send it again."],
  claude_ended: ["Claude closed before it got the message.", "The hub tries again by itself."],
  claude_unwritable: [
    "The hub sees Claude on {machine} but cannot write to it.",
    "The hub keeps trying to connect. If this stays, press Stop, then send your message; Claude starts anew.",
  ],
  message_taken: ["Claude is already reading this message.", "To stop its work, press Interrupt."],
  answer_first: ["Claude waits for your answer.", "Answer it first, then send the message."],
  claude_no_answer: ["Claude did not answer in time.", "Try again in a moment."],
  message_gone: ["This message is no longer in the session."],
  outside_busy: ["Claude is working in this session now.", "Try again when it is done."],
  record_unread: ["Claude's record on {machine} could not be read, so the hub cannot tell what is new."],
  record_gone: ["Claude has no record of this conversation on {machine}."],
  record_older: [
    "The copy of this conversation in {folder} is older than the one in the hub, so the last messages would be lost.",
    "Copy Claude's record there again, or open the session where it is.",
  ],
  record_empty: ["Nobody wrote anything in this conversation."],
  record_taken: ["Another person has already brought this conversation into the hub."],
  no_past_list: ["{machine} did not send the list of conversations.", "Try again."],
  rewind_busy: ["Claude is working now.", "Wait for the end of the turn, or interrupt it first."],
  rewind_off: [
    "This Claude started before the hub asked it to save files.",
    "Stop it and send a message; from then on it works.",
  ],
  rewind_none: [
    "The files were not saved for this message.",
    "They are saved from the moment Claude starts with this version. Messages a copy took over have none.",
  ],
  rewind_nothing: [
    "There is nothing to take back since this message.",
    "Changes made by commands are not seen here.",
  ],
  rewind_changed: ["More has changed since this list was made.", "Look at the new list before you go on."],
  mcp_no_page: ["{server} gave no sign-in page.", "Connect it again and look at its state."],
  mcp_bad_address: [
    "This is not the address the sign-in ended on.",
    "Copy the whole address of the page that did not open; it starts with http://localhost.",
  ],
  no_worktree: ["Git on {machine} gave no answer for this folder.", "Run git status there to see why."],
  no_listing: ["{machine} did not send the list of files.", "Try again."],
  commit_gone: ["This commit is not in the repository any more.", "Refresh the history."],
  git_owner: [
    "Git does not open this folder, because on {machine} it belongs to another user.",
    "Run git status in {folder} as {user}. Git then shows the command that allows it.",
  ],
  git_slow: [
    "Git needs too long in this folder on {machine}.",
    "Run git status there once, then it is faster.",
  ],
  path_bad: ["The hub cannot open a file with this name.", "Look at it on the machine."],
  file_not_there: ["{path} is not on {machine}, or {user} may not open it.", "Ask Claude where the file is."],
  file_several: [
    "More than one file below this session's folder is named {path}.",
    "Ask Claude for the whole path.",
  ],
  file_is_folder: ["{path} is a folder.", "Only files can be opened and downloaded."],
  file_not_plain: ["{path} is not a plain file.", "Only files can be opened and downloaded."],
  file_denied: ["{user} may not read {path} on {machine}.", "Change its rights there, then try again."],
  file_no_answer: ["{machine} did not send the file.", "Try again."],
  file_link_old: ["This link to the file is too old.", "Start the download again."],
  files_many: ["Too many files are being downloaded from {machine}.", "Wait until one of them is done."],
  previews_off: [
    "This hub has no address for previews.",
    "Whoever runs the hub sets APEX_HUB_PREVIEWS; the README says how.",
  ],
  previews_many: ["You already share {count} links.", "Close one first."],
  preview_no_link: ["This is not a link to a site on this machine.", "Ask Claude for the address again."],
  preview_not_yours: ["This link leads to no machine of yours.", "Sign in as the person who shared it."],
  preview_unopened: ["The hub does not know yet what this page loads.", "Open the page once, then share it."],
  preview_changed: ["The page loaded more things in the meantime.", "Look at the list again, then share it."],
  preview_misses_page: ["The patterns leave out the page itself.", "Add a pattern that covers its address."],
  preview_bad_pattern: [
    "{pattern} is not a regular expression the hub can read.",
    "Correct it and try again.",
  ],
  nothing_to_fork: ["Claude has not answered anything before this point.", "Open a new session instead."],
  conversation_gone: [
    "Claude no longer has this conversation on {machine}.",
    "Claude deletes old conversations after a month. Go on in a new session; this one stays readable.",
  ],
  history_missing: [
    "Claude's history of the original session is no longer on {machine}.",
    "Claude deletes old histories after a month. Open a new session instead.",
  ],
  claude_at_rest: ["Claude is not running in this session.", "It starts with your next message."],
  claude_said_no: ["Claude could not do this: {detail}"],
  claude_lacks_this: [
    "The Claude running in this session is too old for this.",
    "Stop it and send a message. If this comes again, write /update-claude.",
  ],
  message_too_large: [
    "The message is too large with its files.",
    "Turn on “Save files to the folder” in the mode menu, or send fewer files.",
  ],
  too_many_files: ["A message can hold at most {limit} files.", "Remove some of them."],
  message_too_long: ["A message can hold at most {limit} characters.", "Shorten it, or send it as a file."],
  history_busy: ["Too many old messages were asked for at once.", "Scroll again in a moment."],
  no_account_here: [
    "None of your Claude accounts is on {machine}.",
    "Open Claude accounts, press the pencil beside an account and tick {machine}.",
  ],
  account_gone: ["This account no longer exists.", "Reload the page to see how it is now."],
  account_not_on_machine: [
    "The account {account} is not on {machine}.",
    "Open Claude accounts, press the pencil beside it and tick {machine}.",
  ],
  chosen_account_not_here: [
    "{account}, the account chosen for this session, is not on {machine}.",
    "Pick another account under the message box, or tick {machine} for it on the Claude accounts page.",
  ],
  token_missing: [
    "The token of {account} is no longer on {machine}.",
    "Add the account again, then send your message.",
  ],
  sign_in_shared: [
    "Another person uses the same machine user, so its own Claude sign-in cannot be used.",
    "Pick one of your Claude accounts.",
  ],
  sign_in_shared_run: [
    "Another person uses the same machine user, so its own Claude sign-in cannot be used.",
    "Add a Claude account and pick it under the message box.",
  ],
  token_not_stored: [
    "The token is kept on the machine, and this one cannot be reached: {machines}.",
    "Start it, or pick another machine.",
  ],
  machines_gone: [
    "Your access to the chosen machines was removed meanwhile.",
    "Pick other machines and try again.",
  ],
  login_gone: ["This sign-in has ended.", "Start it again."],
  too_many_accounts: [
    "You already have {limit} Claude accounts, the most one person can have.",
    "Delete one, then add this one.",
  ],
  cut_off_again: [
    "The hub went on {count} times in a row, and Claude was cut off again each time.",
    "Look at your accounts on the Claude accounts page, then send your message again.",
  ],
  no_machine_picked: ["No machine is ticked for the token.", "Tick at least one machine."],
  login_not_waiting: ["This sign-in is not waiting for a code.", "Start the sign-in again."],
  code_not_sent: ["The code could not be sent to the machine.", "Start the sign-in again."],
  not_a_token: [
    "This is not a Claude sign-in token. It starts with sk-ant-oat.",
    "claude setup-token makes one. An API key (sk-ant-api…) does not work here.",
  ],
  accounts_changed: [
    "The accounts changed in another tab.",
    "Look at the new list and move the account again.",
  ],
  account_needs_machine: ["An account needs at least one machine.", "Tick a machine, or delete the account."],
  token_unknown: [
    "This account was added by an older version of the hub, so it cannot be copied.",
    "Add its token again.",
  ],
  token_copy_away: [
    "This account is only on {machines}, and the hub cannot reach it now.",
    "Start the machine, or add the token again.",
  ],
  copies_kept: [
    "The token did not reach {machines}, so the old machines keep it.",
    "Test the new machines on the Machines page, then try again.",
  ],
  bad_username: [
    "The user name needs 2 to 32 characters: small letters a-z, digits, dot, dash or underscore. It starts with a letter.",
    "Write your full name under Display name.",
  ],
  username_taken: ["The user name {name} is taken.", "Choose another one."],
  password_short: ["The password is too short: it needs at least {min} characters."],
  password_long: ["The password is too long: it can have at most {max} characters."],
  already_set_up: ["Someone has already set this hub up.", "Sign in, or ask the admin for a link."],
  wrong_setup_code: [
    "This code is not right.",
    "Copy it again from the hub's log. A restart prints a new one.",
  ],
  plain_http: [
    "This page was opened over plain HTTP, and the hub does not take a password that way.",
    "Open the hub with https://, or on its own computer at http://127.0.0.1.",
  ],
  cross_origin: [
    "The hub got this request under another address than the page has.",
    "If a proxy stands in front of the hub, it must pass the Host header on.",
  ],
  wrong_sign_in: [
    "The user name or the password is wrong.",
    "If you forgot it, ask an admin for a new link. Are you the only admin? Run admin recover on the hub's own machine; the README shows how.",
  ],
  wrong_password: ["The current password is wrong.", "Write the password you signed in with."],
  password_changed: ["The password was changed somewhere else meanwhile.", "Sign in again with the new one."],
  link_unknown: [
    "This link is not valid.",
    "Check that you copied all of it, or ask your admin for a new one.",
  ],
  link_used: [
    "This link was already used or has expired.",
    "If you already set your password, sign in. If not, ask your admin for a new link.",
  ],
  signed_out: ["You are signed out.", "Sign in again."],
  too_many_tries: ["Too many wrong tries.", "Try again in {seconds} seconds."],
  sign_ins_busy: ["Too many people are signing in right now.", "Try again in {seconds} seconds."],
  admin_only: [
    "Only an admin of this hub can do this, and you are not one now.",
    "Ask an admin of this hub.",
  ],
  old_page: ["This page and the hub have different versions.", "Reload the page."],
  bad_input: [
    "One of the fields holds something the hub does not take, or too much of it.",
    "Shorten what you wrote and try again.",
  ],
  upload_cut: ["The upload broke off.", "Press the file to try again."],
  last_admin: ["This is the only admin of the hub.", "Make someone else admin first."],
  person_gone: ["This person no longer exists.", "Go back to the people list."],
  own_reset_link: [
    "You cannot make a sign-in link for yourself.",
    "Change your password from the menu with your name, bottom left.",
  ],
  delete_yourself: ["You cannot delete yourself.", "Another admin can do it."],
  type_person: ["The name you typed is not the same.", "Type {name} to delete this person."],
  person_has_containers: [
    "Other people's containers run on this person's machines: {names}.",
    "Remove those containers first.",
  ],
  person_half_deleted: [
    "{name} can no longer sign in, but not everything could be deleted.",
    "Press Delete again. A machine that is off is the usual reason.",
  ],
  space_gone: ["This space no longer exists, or you are no longer in it.", "Pick another space on the left."],
  managers_only: [
    "Only the owner or an admin of the team can do this.",
    "Ask one of them; the Team page shows who they are.",
  ],
  owners_only: ["Only an owner of the team can do this.", "Ask an owner."],
  bad_team_name: ["A team name has 1 to 64 characters.", "Shorten the name."],
  type_team: ["The name you typed is not the same.", "Type {name} to delete this team."],
  nobody_called: [
    "Nobody on this hub has the user name {name}.",
    "Check the spelling. An admin adds people on the Admin page.",
  ],
  already_in_team: ["{name} is already in the team or invited."],
  invitation_gone: [
    "This invitation was taken back, or you already answered it.",
    "Ask for a new one if you still want to join.",
  ],
  last_owner_leaves: [
    "You are the only owner of this team.",
    "Make another member an owner first, or delete the team.",
  ],
  last_owner: ["A team needs at least one owner.", "Make another member an owner first."],
  member_gone: ["This person is no longer in the team."],
  owner_removes_owner: ["Only an owner can remove an owner."],
  would_stop_sessions: ["{busy} working and {looping} looping sessions would stop.", "Type {name} to go on."],
  machine_gone: ["This machine no longer exists.", "Reload the page to see how it is now."],
  machine_name_taken: ["There is already a machine called {name} here.", "Write another name."],
  bad_machine_name: [
    "{name} cannot be a machine name.",
    "Use letters, digits, spaces, dots, dashes and underscores, at most 64. It starts with a letter or a digit.",
  ],
  jump_is_hub_machine: [
    "The jump server {hop} looks like a name of the hub itself.",
    "Write the address of the server.",
  ],
  address_is_hub_machine: [
    "The address {address} looks like a name of the hub itself.",
    "Write the real address of the machine.",
  ],
  bad_host: ["{address} is not an address.", "Write a host name or an IP address."],
  bad_jump: [
    "The jump server is not written correctly: {hop}.",
    "Write it as user@address, or user@address:port. Put a comma between two.",
  ],
  machine_not_added: ["The machine could not be added.", "Check the address, the jump server and the port."],
  incus_user_jump: [
    "{user} only runs containers, so it cannot be a jump server's user.",
    "Write another user before the @.",
  ],
  key_changed_again: [
    "The machine now shows another key than the one you confirmed.",
    "Compare the new key, then confirm it again.",
  ],
  has_containers: ["Containers run on it: {names}.", "Remove them first, then this."],
  still_being_made: ["{names} is still being set up.", "Wait until it is ready, then try again."],
  leftovers_remain: [
    "{count} removed containers could not be deleted from {name} yet.",
    "Ask an admin of this hub.",
  ],
  not_a_member: [
    "This person is not in the team, or has not accepted yet.",
    "Invite them on the Team page first.",
  ],
  person_or_machine_gone: [
    "The person or the machine left the team meanwhile.",
    "Reload the page to see how it is now.",
  ],
  bad_machine_user: [
    "This is not a user name of Linux: small letters a-z, digits, dash and underscore, at most 32.",
    "Write the user you sign in to the machine with.",
  ],
  access_exists: ["This person already has the machine user {user}."],
  user_shared: [
    "Another person already uses the machine user {user}. Both could read each other's files and Claude tokens.",
    "Tick the box to go on anyway, or write another machine user.",
  ],
  hub_host_grant: ["The hub itself runs on this machine.", "Type {name} to give access anyway."],
  incus_user_only: ["{user} only runs containers; nobody works as it.", "Give another machine user."],
  cannot_look: [
    "The hub could not sign in to {name} as {user}.",
    "Add this space's SSH key (Machines, SSH key) for {user}, then try again.",
  ],
  user_runs_incus: [
    "{user} can run Incus on {name}, so it could enter every container there.",
    "As root there: gpasswd -d {user} incus-admin. Then give the access again.",
  ],
  root_runs_incus: ["{user} can enter every container on {name}.", "Give another machine user."],
  user_can_be_root: [
    "{user} can become root on {name}, so it could enter every container there.",
    "Give another machine user, one without sudo and not in the docker group.",
  ],
  machine_not_ready: ["{name} is not ready yet.", "Wait until its setup ends, then try again."],
  update_tried: ["This was tried a moment ago.", "Wait a minute and try again."],
  no_latest_version: [
    "The hub could not read which Claude version is the newest.",
    "Check the hub's internet connection and try again.",
  ],
  home_not_writable: [
    "{machine} could not write to ~/.ssh or the home folder.",
    "Check the free disk space there and who owns these folders.",
  ],
  key_has_passphrase: [
    "This key has a passphrase, and nobody could type it there.",
    "Upload a key without a passphrase, or make a new key here.",
  ],
  not_a_private_key: ["This is not an SSH private key.", "Upload the file without .pub, for example id_rsa."],
  key_unreadable: [
    "The machine could not read this as an SSH private key.",
    "Copy the whole file, with its first and last line.",
  ],
  key_type: ["Only ed25519, ecdsa and rsa keys work here.", "Upload one of these, or make a new key here."],
  key_exists: ["This machine user already has an id_ed25519 key.", "Use that one, or delete it first."],
  clone_exists: [
    "This folder already exists in the home folder, or is being cloned.",
    "Write another folder name.",
  ],
  no_git: [
    "git is not installed on {machine}.",
    "Install it there (Debian, Ubuntu: apt-get install -y git), then try again.",
  ],
  no_ssh_tools: [
    "The SSH tools are not installed on {machine}.",
    "Install them there (Debian, Ubuntu: apt-get install -y openssh-client), then try again.",
  ],
  tool_failed: [
    "{machine} answered with an error: {detail}",
    "Try again. If it stays, run the same thing on the machine.",
  ],
  bad_git_address: [
    "This is not a git address.",
    "Write it like git@github.com:owner/repo.git or https://github.com/owner/repo.",
  ],
  bad_folder_name: [
    "A folder name here can have a-z, A-Z, digits, dot, dash and underscore.",
    "Write another folder name, without spaces.",
  ],
  pool_closed: ["This container pool is closed for you.", "Ask an admin of this hub."],
  incus_busy: ["Incus on {host} is being changed right now.", "Try again in a few minutes."],
  disk_size: ["The disk can be {min} to {max} GB."],
  admin_makes_for_person: [
    "Only an admin can make a container for someone else.",
    "Ask an admin of this hub.",
  ],
  admin_makes_others: ["Only an admin can make containers for others.", "Ask an admin of this hub."],
  container_name_taken: [
    "There is already a machine called {name} there.",
    "Give the container another name.",
  ],
  pool_limit: [
    "All {limit} containers one person can have on {host} are in use.",
    "Remove one, or ask an admin to raise the limit.",
  ],
  container_not_added: ["The container could not be made.", "Try again. If it stays, ask an admin."],
  container_not_ready: ["The container is not ready yet.", "Wait until its setup ends."],
  admin_sets_pool: ["Only an admin of the hub can set up a container pool.", "Ask an admin of this hub."],
  admin_stops_pool: ["Only an admin of the hub can stop a container pool.", "Ask an admin of this hub."],
  admin_prepares: [
    "Only an admin of the hub can prepare a machine for containers.",
    "Ask an admin of this hub.",
  ],
  no_incus_user: [
    "{name} is not prepared for containers: {user} is missing there.",
    "Press “Prepare for containers” on the machine's page first.",
  ],
  same_machine_pooled: [
    "{name} is the same machine as {other}, and the pool is there.",
    "Change the pool on {other}.",
  ],
  same_machine_prepared: [
    "{name} is the same machine as {other}, and the containers are there.",
    "Do this on {other}.",
  ],
  stop_pool_first: ["{name} still has a container pool.", "Stop the pool first."],
  already_pool: ["{name} already has a container pool.", "Change it in the pool settings."],
  pool_through_other: [
    "Containers on {name} still run through {user}: {names}.",
    "Give yourself {user} there and make the pool with it, or remove those containers.",
  ],
  pool_blockers: [
    "These machine users could enter every container on {name}: {names}.",
    "As root there, take them out of incus-admin, docker and lxd (gpasswd -d <user> <group>) and end their sudo without a password.",
  ],
  per_person_range: ["Containers per person can be {min} to {max}."],
  cpu_range: ["The core limit can be {min} to {max}."],
  memory_range: ["The memory limit can be {min} to {max} GB."],
  room_range: ["The room for containers can be {min} to {max} GB."],
  team_gone: ["One of the chosen teams no longer exists.", "Reload the page to see how it is now."],
  not_isolated: [
    "The hub could not close the containers on {name} off, so it did not save the pool: {detail}",
    "Look at Incus on that machine (journalctl -u incus), then save again.",
  ],
  type_to_undo: [
    "The name you typed is not the same.",
    "Type {name} to remove Incus and everything the hub set up there.",
  ],
  hub_host_job: ["The hub itself runs on this machine.", "Type {name} to go on anyway."],
  job_running: ["Another job already runs on {host}.", "Follow it on the machine's page."],
  container_in_work: ["A container is being made or changed on {host}.", "Try again when it is done."],
  no_own_access: ["You no longer have this machine user.", "Pick another way in the list."],
  check_unanswered: [
    "{name} did not answer the check: {detail}",
    "Try again. If it stays, look at the machine.",
  ],
  check_failed: [
    "The hub could not inspect the machine: {detail}",
    "Press Test connection on the Machines page first.",
  ],
  check_first: ["The machine has to be inspected first.", "Press Inspect again, then Update."],
  disk_refused: ["Incus did not take the new disk size.", "Try a larger size."],
  disk_in_use: [
    "The container already uses more than that; 1 GB has to stay free.",
    "Choose a larger size, or delete files in the container.",
  ],
  incus_refused: [
    "Incus could not do it: {detail}",
    "Try again. If it stays, ask an admin to look at the machine.",
  ],
  terminal_gone: ["This terminal is not open any more.", "Open a new one."],
  terminals_full: ["{count} terminals are open already.", "Close one you no longer need, then try again."],
  terminal_failed: ["The shell did not start on {machine}: {detail}", "Try again."],
  folder_missing: [
    "The project folder is missing on the machine or cannot be opened.",
    "Make the folder again, or start a session in another one.",
  ],
  unsafe: [
    ".tmp/apex-hub in the project folder is a link or belongs to someone else.",
    "Delete it on the machine, then send again.",
  ],
  read_only: [
    ".tmp/apex-hub in the project folder cannot be written.",
    "Give this machine user the right to write there, then send again.",
  ],
  disk_full: ["The machine's disk is full.", "Make room there, then send again."],
  gone: ["A file is no longer on the hub.", "Add it again."],
  file_not_saved: ["The machine did not say whether {name} was saved.", "The hub tries again by itself."],
  unsent_full: ["Too many files wait to be sent.", "Send or remove some of them first."],
  hub_full: ["The hub's disk is almost full.", "Tell an admin of this hub; until then send text only."],
  file_too_large: [
    "This file is larger than {limit}.",
    "Send a smaller one, or put it on the machine yourself and write its path.",
  ],
  machine_config: [
    "The hub cannot use the address or the key of {machine}: {detail}",
    "Remove the machine and add it again.",
  ],
  claude_missing: [
    "Claude Code is not installed on {machine} for {user}.",
    "Sign in there as {user} and install it.",
  ],
  claude_too_old: [
    "Claude {version} on {machine} is too old. The hub needs {least} or newer.",
    "Sign in there as {user} and run claude update.",
  ],
  claude_signed_out: [
    "Claude is not signed in on {machine}.",
    "Add a Claude account to the hub, or sign in there as {user} and run claude.",
  ],
  account_refused: [
    "The account {account} no longer works; Claude does not accept its token.",
    "Delete it on the Claude accounts page and add it again.",
  ],
  folder_gone: [
    "The folder {folder} is no longer on {machine}, or {user} may not open it.",
    "Put it back and send again, or start a session in another folder.",
  ],
  machine_restarted: [
    "{machine} was restarted, so Claude's last work was cut off.",
    "A message that waits goes out by itself.",
  ],
  claude_cut_off: [
    "Claude on {machine} was closed from outside, for example by a shutdown, so its last work was cut off.",
    "Write again and it goes on.",
  ],
  hub_was_away: [
    "The hub was not connected to {machine} for 24 hours, so Claude there was closed and its work was cut off; your next message starts it again.",
    "A message that waits goes out by itself.",
  ],
  machine_lost: [
    "The connection to {machine} was lost.",
    "The hub keeps trying. If the machine is still on, Claude goes on working there.",
  ],
  login_no_token: ["Claude ended without giving a token.", "Start again and sign in on the page it opens."],
  login_no_claude: [
    "Claude Code is not installed on {machine}.",
    "Install it there, or pick another machine.",
  ],
  login_stopped: ["The sign-in stopped on {machine}.", "Try again, or paste a token instead."],
  login_code_refused: [
    "Claude did not accept this code.",
    "A code works once and only for a short time. Press Try again and open the new link.",
  ],
  login_too_much: ["The sign-in did not end on {machine}.", "Try again, or paste a token instead."],
  login_too_long: ["The sign-in took too long and was ended.", "Start it again."],
  login_not_started: [
    "The sign-in could not start on {machine}.",
    "Press Test connection on the Machines page.",
  ],
  login_key_unknown: [
    "The hub has never connected to {machine}.",
    "Press Test connection on the Machines page first.",
  ],
  login_machine_away: ["{machine} cannot be reached.", "Start it, or pick another machine."],
  login_not_stored: [
    "The token could not be saved on the machines.",
    "Test the machines on the Machines page, then try again.",
  ],
  container_80: [
    "Incus has no storage pool on the machine.",
    "An admin prepares the machine for containers first.",
  ],
  container_81: ["The storage pool of Incus cannot limit disk sizes.", "Use a btrfs, zfs or lvm pool."],
  container_82: ["Incus could not set up the network rules.", "An admin looks at Incus on the machine."],
  container_83: ["Incus could not set up the container network.", "An admin looks at Incus on the machine."],
  container_84: ["Incus could not set up the container profile.", "An admin looks at Incus on the machine."],
  container_86: [
    "The container cannot reach the internet.",
    "If Docker runs on that machine, its firewall may stop the container network; preparing the machine again sets the rule.",
  ],
  container_87: [
    "The hub could not build its container image.",
    "Is the machine online? Remove this one and make it again.",
  ],
  container_88: [
    "The hub could not save its container image.",
    "Check the free container room, then make it again.",
  ],
  container_89: ["Another container is still being prepared there.", "Try again in a few minutes."],
  container_92: [
    "The hub's user cannot run Incus on the machine any more.",
    "An admin adds it to the incus-admin group again.",
  ],
  container_93: [
    "Incus is not installed on the machine.",
    "An admin prepares the machine for containers first.",
  ],
  container_94: [
    "A container with this name is already on the machine.",
    "Remove this one and use another name.",
  ],
  container_95: [
    "Incus could not start the container.",
    "Remove it and make it again; if it stays, ask an admin.",
  ],
  container_96: [
    "The container did not get a network address.",
    "Remove it and make it again; if it stays, ask an admin.",
  ],
  container_97: [
    "The user or the SSH key in the container could not be set up.",
    "Remove it and make it again.",
  ],
  container_98: ["SSH did not start in the container.", "Remove it and make it again."],
  container_99: ["Incus could not delete the container.", "The hub tries again on the next check."],
  host_53: ["This Incus version is not offered any more.", "Inspect again and take the new one."],
  host_54: ["Incus cannot go back to an older version."],
  host_55: ["Removing Incus would remove other packages too.", "Remove it on the machine yourself."],
  host_56: ["Containers still live on the machine.", "Remove them first."],
  host_57: ["This hub did not set up Incus there.", "Manage it on the machine yourself."],
  host_58: ["Another job of this hub still runs there.", "Try again when it is done."],
  host_59: ["The machine could not start the job.", "Try again."],
  host_60: ["The job could not start.", "It has to run as root. Try again."],
  host_61: ["Only Debian 13 works."],
  host_62: ["Proxmox machines do not work.", "Use a virtual machine on it."],
  host_63: ["Only amd64 and arm64 work."],
  host_64: ["The machine needs systemd and cgroup v2."],
  host_65: ["LXD is installed there.", "Remove LXD first."],
  host_66: [
    "Incus is already there, and not from this hub.",
    "The prepare dialog shows how the hub can use it.",
  ],
  host_67: ["ufw or firewalld is active.", "Turn it off, then try again."],
  host_68: ["This machine is itself a container."],
  host_69: [
    "The container network could not be let through the firewall of Docker.",
    "Restart Docker, then try again.",
  ],
  host_70: [
    "The tools it needs could not be installed.",
    "Look at /var/lib/apex-hub/…/apt.log on the machine.",
  ],
  host_71: ["The Incus package key could not be downloaded.", "Check the machine's internet."],
  host_72: ["The Incus package key is not the expected one.", "Do not go on; try again later."],
  host_73: [
    "The Incus package source is already there with other settings.",
    "Remove that source file, then try again.",
  ],
  host_74: [
    "The packages could not be installed or removed.",
    "Look at /var/lib/apex-hub/…/apt.log on the machine.",
  ],
  host_75: ["The Incus service does not answer.", "On the machine: journalctl -u incus."],
  host_76: ["The room for containers could not be made.", "On the machine: journalctl -u incus."],
  host_77: ["The disk has too little room.", "Choose a smaller room for containers, or free some space."],
  host_78: ["The storage pool cannot limit disk sizes.", "Use btrfs, zfs or lvm."],
  host_79: ["The hub's Incus user could not be set up.", "Try again."],
  host_92: ["apex-incus cannot run Incus there.", "As root: usermod -aG incus-admin apex-incus."],
  host_93: ["Incus is not installed there.", "Prepare the machine first."],
  host_95: ["The test container did not start.", "On the machine: journalctl -u incus."],
  host_96: [
    "The test container got no network address.",
    "Try again; if it stays, look at the network of Incus.",
  ],
  host_lost: [
    "The hub lost the machine during the job.",
    "Check the machine, then start again; finished steps are not repeated.",
  ],
  host_too_long: ["The job did not finish in time.", "Check the machine, then start again."],
  host_other_job: ["Another job runs on {name}.", "Try again when it is done."],
  host_no_manager: [
    "The hub cannot sign in to {name} as apex-incus.",
    "Run the shown commands as root first.",
  ],
  host_manager_away: ["The hub cannot reach {name}.", "Check that it is on, then start again."],
  host_manager_no_incus: [
    "apex-incus cannot run Incus on {name}.",
    "As root: usermod -aG incus-admin apex-incus.",
  ],
  host_self_test: [
    "The test with a trial container failed; the list above shows where.",
    "Do not open it to people yet.",
  ],
  host_members_changed: [
    "These containers did not come through unchanged: {names}.",
    "Look at them on the machine.",
  ],
  host_manager_stays: ["apex-incus still works on {name}.", "Run the shown commands as root first."],
  update_no_answer: ["Claude did not answer after the update.", "On the machine: claude --version."],
  update_failed_text: ["claude update stopped with: {detail}", "Run claude update on the machine once."],
  measure_no_token: ["The token is missing on the machine.", "Save the machines of this account again."],
  measure_failed: ["Claude did not answer the measurement.", "Press Test connection on the Machines page."],
  login_connection_lost: [
    "The connection to {machine} was lost, so the sign-in ended.",
    "Start again when it is back. The old code no longer works.",
  ],
  login_half_code: ["This is not the whole code.", "Copy all of it, including the # in the middle."],
  login_no_answer: ["Claude did not answer.", "Try again."],
  login_no_internet: [
    "{machine} could not reach claude.ai.",
    "Check its internet connection, or pick another machine.",
  ],
  login_key_changed: [
    "{machine} shows a new key, so the hub does not sign in.",
    "Confirm the key on the Machines page, or pick another machine.",
  ],
  login_refused_key: [
    "{machine} does not let {user} in with the hub's key.",
    "Add the key there again (Machines, SSH key), or pick another machine.",
  ],
  login_old_claude: [
    "Claude {version} on {machine} is too old. The hub needs {least} or newer.",
    "Run claude update there as {user}, or pick another machine.",
  ],
  probe_no_host: [
    "The hub cannot find {host}.",
    "Check the spelling, or write the IP address (hostname -I shows it on the machine).",
  ],
  probe_refused: [
    "Nothing answers on port {port} of {host}.",
    "Check the port, and that the SSH server is running there.",
  ],
  probe_timeout: [
    "{host} did not answer.",
    "Is the machine on, and does its firewall let the hub in on port {port}?",
  ],
  probe_no_way: [
    "There is no way from the hub to {host}.",
    "Is it in another network? Then write a jump server.",
  ],
  probe_closed: [
    "{host} closed the connection on port {port} at once.",
    "Is this the SSH port? If it is, wait a little and try again.",
  ],
  probe_key_refused: [
    "{host} does not let {user} in with the hub's key.",
    "Check the user name, then add the key there as {user}.",
  ],
  probe_rest: [
    "{host} refused the hub's key several times in a row.",
    "Add the key there, then test again in {minutes} minutes. Many refused tries can make the machine lock the hub out.",
  ],
  probe_jump_key_refused: [
    "The jump server {host} does not let {user} in with the hub's key.",
    "Add the key there first.",
  ],
  probe_behind_jump_key_refused: [
    "The jump server {jump} works. {host} behind it does not let {user} in yet.",
    "Add the key there too.",
  ],
  probe_jump_no_host: [
    "The hub cannot find the jump server {host}.",
    "Check the name, or write its IP address.",
  ],
  probe_jump_refused: [
    "Nothing answers on port {port} of the jump server {host}.",
    "Check the port, and that the SSH server is running there.",
  ],
  probe_jump_timeout: [
    "The jump server {host} did not answer.",
    "Is it on, and does its firewall let the hub in on port {port}?",
  ],
  probe_jump_blocked: [
    "The jump server {jump} does not pass the connection on to {host}.",
    "Set AllowTcpForwarding yes in its sshd_config, and check that it can reach {host}.",
  ],
  probe_behind_jump_no_host: [
    "The jump server {jump} does not know the name {host}.",
    "Write the address it uses for this machine.",
  ],
  probe_behind_jump_refused: [
    "The jump server {jump} works, but nothing answers on port {port} of {host}.",
    "Check the port, and that the SSH server is running there.",
  ],
  probe_behind_jump_timeout: [
    "The jump server {jump} works, but {host} did not answer.",
    "Is the machine on, and may {jump} reach its port {port}?",
  ],
  probe_bad_user: [
    "{user} cannot be a machine user.",
    "Only small letters a-z, digits, dashes and underscores.",
  ],
  probe_config: [
    "The hub could not use its SSH settings for this machine: {detail}",
    "Remove the machine and add it again.",
  ],
  container_failed: [
    "The container could not be set up: {detail}",
    "Remove it and make it again. If it stays, ask an admin.",
  ],
  host_failed: ["The machine answered: {detail}", "Look at the machine, then try again."],
  probe_handshake: [
    "The SSH server of {host} is too old for the hub.",
    "Update OpenSSH there, then try again. Also check that this is its SSH port.",
  ],
  machine_lacks_tools: [
    "{machine} lacks a tool that the hub needs: {detail}",
    "Install it there, then try again.",
  ],
  machine_setup_failed: [
    "The hub could not prepare the session on {machine}: {detail}",
    "Check the free disk space and the home folder there, then send again.",
  ],
  claude_start_failed: [
    "Claude closed with an error on {machine} right after its start.",
    "Run claude there once and see what it says, then send your message again.",
  ],
  measure_token_refused: [
    "Claude does not accept this token.",
    "Delete the account and add it again with a new token.",
  ],
  measure_unreached: [
    "No machine that holds this account could be reached.",
    "Test the machine on the Machines page.",
  ],
  measure_no_internet: [
    "{machine} could not reach claude.ai, so the hub does not know yet whether this account works.",
    "Check its internet connection.",
  ],
  measure_no_figures: [
    "Claude on {machine} sent no usage figures.",
    "The hub tries again by itself. If it stays, update Claude there.",
  ],
  measure_no_answer: [
    "Claude on {machine} did not answer the measurement in time.",
    "The hub tries again by itself. If it stays, look at the machine.",
  ],
  message_given_up: [
    "The connection to {machine} was lost for too long.",
    "Send your message again when the machine is back.",
  ],
  claude_kept_ending: [
    "Claude kept closing on {machine} before it took your message.",
    "Run claude there once and see what it says, then send your message again.",
  ],
  file_given_up: [
    "The file could not be saved on {machine}, also after many tries.",
    "Check the connection and the free space there, then send your message again.",
  ],
  machine_handshake: [
    "The SSH server of {machine} is too old for the hub.",
    "Update OpenSSH there, then press Test connection.",
  ],
  container_host_away: ["The machine under {name} cannot be reached.", "Ask an admin of this hub."],
  container_away: ["The container {name} does not answer.", "Ask an admin of this hub to look at it."],
  claude_still_running: [
    "Claude is still running on {machine} and did not end.",
    "Press Stop again. If it stays, end the claude process there.",
  ],
  tool_exit_code: [
    "It ended with exit code {code} and said nothing.",
    "Look at the machine, then try again.",
  ],
  clone_key_unknown: [
    "The git server does not know the key of {machine}.",
    "Add its public key there, for example in your GitHub settings, then clone again.",
  ],
  clone_no_repo: [
    "This repository does not exist, or the machine may not read it.",
    "Check the address. For a private one, add the machine's public key to the git server.",
  ],
  clone_no_host: ["{machine} cannot reach the git server.", "Check the address and the internet connection."],
  clone_failed: ["Git answered: {detail}", "Look at the address, then clone again."],
};

const tr: Words = {
  access_gone: [
    "Bu makineye erişimin artık yok.",
    "Makineler sayfasından başka bir makine seç ya da erişimi sahibinden iste.",
  ],
  session_gone: ["Bu oturum artık yok.", "Silinmiş. Başka bir oturum seç."],
  session_read_only: [
    "Bu oturum salt okunur: makinesine erişimin kaldırıldı.",
    "Erişimi yeniden iste ya da başka bir makinede yeni oturum aç.",
  ],
  session_archived: ["Bu oturum arşivde.", "Arşivden çıkar, sonra yeniden gönder."],
  machine_access_removed: [
    "Bu makineye erişimin kaldırıldı.",
    "Erişimi yeniden iste ya da başka bir makinede devam et.",
  ],
  runs_incus: [
    "{machine} üzerinde {user} yalnız container'ları yönetir, oturum onunla çalışamaz.",
    "Bu makinede başka bir makine kullanıcısı seç.",
  ],
  can_be_root: [
    "{user}, {machine} üzerinde root olabiliyor ve orada başkalarının container'ları var.",
    "Hub'ın bir admininden başka bir makine kullanıcısı iste.",
  ],
  user_unchecked: [
    "Hub, {machine} üzerindeki {user} kullanıcısına henüz bakmadı.",
    "Makineler sayfasında Bağlantıyı dene'ye bas, sonra yeniden dene.",
  ],
  machine_away: [
    "{machine} makinesine ulaşılamıyor.",
    "Açık olduğuna bak, sonra Makineler sayfasında Bağlantıyı dene'ye bas.",
  ],
  machine_key_unknown: [
    "{machine} makinesinin anahtarı henüz onaylanmadı.",
    "Makineler sayfasında Bağlantıyı dene'ye bas ve anahtarı onayla.",
  ],
  machine_key_changed: [
    "{machine} yeni bir anahtar gösteriyor, hub bu yüzden girmiyor.",
    "Makineyi yeniden kurduysan yeni anahtarı Makineler sayfasından onayla. Kurmadıysan devam etme.",
  ],
  machine_refused_key: [
    "{machine} hub'ı {user} kullanıcısıyla artık içeri almıyor.",
    "Hub'ın anahtarını oraya yeniden ekle, sonra Bağlantıyı dene'ye bas. İkisi de Makineler sayfasında.",
  ],
  machine_stalled: ["Makine dosyayı almayı bıraktı.", "Hub kendiliğinden yeniden dener."],
  no_folder_list: ["Makine klasör listesini göndermedi.", "Yeniden dene ya da yolu kendin yaz."],
  folder_bad: ["Klasör / ya da ~/ ile başlar.", "Yolun tamamını yaz, örneğin ~/projects/shop."],
  hub_closing: ["Hub yeniden başlatılıyor.", "Biraz bekleyip yeniden dene."],
  claude_not_running: [
    "Bu oturumda çalışan bir Claude yok.",
    "Durduracak bir şey yok. Yeniden başlatmak için mesaj gönder.",
  ],
  task_over: ["Bu arka plan işi zaten bitti."],
  task_not_moved: ["Zaten bitmiş ya da arka planda sürüyor."],
  already_answered: ["Bu istek zaten cevaplandı ya da Claude geri aldı.", "Senin cevabın kullanılmadı."],
  question_gone: ["Hub, Claude'un sorduğu şeyi artık tutmuyor.", "Cevabını mesaj olarak yaz."],
  message_lost: ["Gönderirken makineyle bağlantı koptu.", "Önce sohbete bak; ulaşmadıysa yeniden yap."],
  closed_while_starting: ["Claude başlarken oturum durduruldu.", "Mesajı yeniden gönder."],
  cannot_start: [
    "Bu oturumda Claude artık başlatılamıyor.",
    "Arşivlenmiş ya da makinesine erişim kaldırılmış.",
  ],
  session_stopped: ["Mesaj ulaşmadan oturum durduruldu.", "Yeniden gönder."],
  claude_ended: ["Claude mesajı almadan kapandı.", "Hub kendiliğinden yeniden dener."],
  claude_unwritable: [
    "Hub {machine} makinesindeki Claude'u görüyor ama ona yazamıyor.",
    "Hub yeniden bağlanmayı deniyor. Böyle kalırsa Durdur'a bas, sonra mesajını gönder; Claude yeniden başlar.",
  ],
  message_taken: ["Claude bu mesajı okumaya başladı.", "İşini durdurmak istersen Kes'e bas."],
  answer_first: ["Claude senden cevap bekliyor.", "Önce onu cevapla, sonra mesajı gönder."],
  claude_no_answer: ["Claude zamanında cevap vermedi.", "Biraz sonra yeniden dene."],
  message_gone: ["Bu mesaj artık oturumda yok."],
  outside_busy: ["Claude şu an bu oturumda çalışıyor.", "Bitince yeniden dene."],
  record_unread: ["{machine} makinesindeki Claude kaydı okunamadı; yeni bir şey var mı bilinmiyor."],
  record_gone: ["{machine} makinesinde bu konuşmanın Claude kaydı yok."],
  record_older: [
    "Bu konuşmanın {folder} klasöründeki kopyası hub'dakinden eski; taşınırsa son mesajlar kaybolurdu.",
    "Claude'un kaydını oraya yeniden kopyala ya da oturumu olduğu yerde aç.",
  ],
  record_empty: ["Bu konuşmada hiçbir şey yazılmamış."],
  record_taken: ["Bu konuşmayı başka biri zaten hub'a almış."],
  no_past_list: ["{machine} konuşmaların listesini göndermedi.", "Yeniden dene."],
  rewind_busy: ["Claude şu an çalışıyor.", "Turun bitmesini bekle ya da önce kes."],
  rewind_off: [
    "Bu Claude, hub dosyaları saklamasını istemeden önce başlamış.",
    "Durdur ve yeni bir mesaj gönder; ondan sonra çalışır.",
  ],
  rewind_none: [
    "Bu mesaj için dosyaların eski hâli saklanmamış.",
    "Claude bu sürümle başladığı andan itibaren saklanır. Kopyayla gelen eski mesajlar için yoktur.",
  ],
  rewind_nothing: [
    "Bu mesajdan beri geri alınacak bir değişiklik yok.",
    "Komutların yaptığı değişiklikler burada görünmez.",
  ],
  rewind_changed: [
    "Bu liste yapıldıktan sonra dosyalar yeniden değişti.",
    "Devam etmeden önce yeni listeye bak.",
  ],
  mcp_no_page: ["{server} giriş sayfası vermedi.", "Yeniden bağla, sonra durumuna bak."],
  mcp_bad_address: [
    "Bu, girişin bittiği sayfanın adresi değil.",
    "Açılmayan sayfanın adresini baştan sona kopyala; http://localhost ile başlar.",
  ],
  no_worktree: [
    "{machine} makinesindeki git bu klasör için cevap vermedi.",
    "Nedenini görmek için orada git status çalıştır.",
  ],
  no_listing: ["{machine} dosya listesini göndermedi.", "Tekrar dene."],
  commit_gone: ["Bu kayıt artık depoda yok.", "Geçmişi yenile."],
  git_owner: [
    "Git bu klasörü açmıyor, çünkü klasör {machine} makinesinde başka bir kullanıcının.",
    "{folder} klasöründe {user} olarak git status çalıştır. Git, izin veren komutu gösterir.",
  ],
  git_slow: [
    "Git bu klasörde {machine} makinesinde çok uzun sürüyor.",
    "Orada bir kez git status çalıştır, sonra daha hızlı olur.",
  ],
  path_bad: ["Hub bu addaki dosyayı açamıyor.", "Dosyaya makinede bak."],
  file_not_there: [
    "{path} {machine} makinesinde yok ya da {user} onu açamıyor.",
    "Dosyanın nerede olduğunu Claude'a sor.",
  ],
  file_several: [
    "Bu oturumun klasöründe {path} adında birden çok dosya var.",
    "Claude'dan dosyanın tam yolunu iste.",
  ],
  file_is_folder: ["{path} bir klasör.", "Yalnız dosyalar açılıp indirilebilir."],
  file_not_plain: ["{path} normal bir dosya değil.", "Yalnız dosyalar açılıp indirilebilir."],
  file_denied: [
    "{machine} makinesinde {user} kullanıcısının {path} dosyasını okuma izni yok.",
    "Orada dosyanın iznini değiştirip yeniden dene.",
  ],
  file_no_answer: ["{machine} dosyayı göndermedi.", "Yeniden dene."],
  file_link_old: ["Bu dosya bağlantısı eskidi.", "İndirmeyi yeniden başlat."],
  files_many: ["{machine} makinesinden çok fazla dosya indiriliyor.", "Biri bitene kadar bekle."],
  previews_off: [
    "Bu hub'da önizleme adresi ayarlı değil.",
    "Hub'ı kuran kişi APEX_HUB_PREVIEWS ayarını yazar; nasıl olduğu README'de.",
  ],
  previews_many: ["Zaten {count} link paylaşıyorsun.", "Önce birini kapat."],
  preview_no_link: ["Bu, bu makinedeki bir sitenin linki değil.", "Adresi Claude'a yeniden sor."],
  preview_not_yours: ["Bu link senin bir makinene gitmiyor.", "Linki paylaşan kişinin hesabıyla gir."],
  preview_unopened: [
    "Hub bu sayfanın neler yüklediğini henüz bilmiyor.",
    "Sayfayı bir kez aç, sonra paylaş.",
  ],
  preview_changed: ["Sayfa bu arada başka şeyler de yükledi.", "Listeye yeniden bak, sonra paylaş."],
  preview_misses_page: ["Desenler sayfanın kendisini kapsamıyor.", "Sayfanın adresine uyan bir desen ekle."],
  preview_bad_pattern: ["{pattern}, hub'ın okuyabildiği bir regex değil.", "Düzeltip yeniden dene."],
  nothing_to_fork: ["Claude bu noktadan önce bir şey yanıtlamamış.", "Bunun yerine yeni oturum aç."],
  conversation_gone: [
    "Claude'da bu konuşma artık yok ({machine}).",
    "Claude eski konuşmaları bir ay sonra siler. Yeni oturumda devam et; burada yazılanlar okunabilir kalır.",
  ],
  history_missing: [
    "Claude'un asıl oturumla ilgili geçmişi artık {machine} makinesinde yok.",
    "Claude eski geçmişleri bir ay sonra siler. Bunun yerine yeni oturum aç.",
  ],
  claude_at_rest: ["Claude bu oturumda çalışmıyor.", "Bir sonraki mesajınla başlar."],
  claude_said_no: ["Claude bunu yapamadı: {detail}"],
  claude_lacks_this: [
    "Bu oturumda çalışan Claude bunun için eski.",
    "Claude'u durdur, sonra bir mesaj gönder. Yine olursa /update-claude yaz.",
  ],
  message_too_large: [
    "Mesaj, dosyalarıyla birlikte çok büyük.",
    "Mod menüsünden “Dosyaları klasöre kaydet”i aç ya da daha az dosya gönder.",
  ],
  too_many_files: ["Bir mesaja en fazla {limit} dosya eklenebilir.", "Birkaçını çıkar."],
  message_too_long: ["Bir mesaj en fazla {limit} karakter olabilir.", "Kısalt ya da dosya olarak gönder."],
  history_busy: ["Bir anda çok fazla eski mesaj istendi.", "Biraz sonra yeniden kaydır."],
  no_account_here: [
    "Claude hesaplarının hiçbiri {machine} makinesinde yok.",
    "Claude hesapları sayfasında bir hesabın kalemine bas ve {machine} makinesini işaretle.",
  ],
  account_gone: ["Bu hesap artık yok.", "Son durumu görmek için sayfayı yenile."],
  account_not_on_machine: [
    "{account} hesabı {machine} makinesinde yok.",
    "Claude hesapları sayfasında kalemine bas ve {machine} makinesini işaretle.",
  ],
  chosen_account_not_here: [
    "Bu oturum için seçilen {account} hesabı {machine} makinesinde yok.",
    "Mesaj kutusunun altından başka hesap seç ya da Claude hesapları sayfasında ona {machine} makinesini işaretle.",
  ],
  token_missing: [
    "{account} hesabının jetonu {machine} makinesinde yok.",
    "Hesabı yeniden ekle, sonra mesajını gönder.",
  ],
  sign_in_shared: [
    "Bu makine kullanıcısını başka biri de kullanıyor, bu yüzden makinenin kendi Claude girişi kullanılamaz.",
    "Kendi Claude hesaplarından birini seç.",
  ],
  sign_in_shared_run: [
    "Bu makine kullanıcısını başka biri de kullanıyor, bu yüzden makinenin kendi Claude girişi kullanılamaz.",
    "Bir Claude hesabı ekle ve mesaj kutusunun altından seç.",
  ],
  token_not_stored: [
    "Jeton makinede saklanır ama şuraya ulaşılamıyor: {machines}.",
    "Makineyi aç ya da başka bir makine seç.",
  ],
  machines_gone: ["Seçtiğin makinelere erişimin bu arada kaldırıldı.", "Başka makineler seçip yeniden dene."],
  login_gone: ["Bu giriş sona erdi.", "Yeniden başlat."],
  too_many_accounts: [
    "Zaten {limit} Claude hesabın var, bir kişi en çok bu kadar ekleyebilir.",
    "Birini sil, sonra bunu ekle.",
  ],
  cut_off_again: [
    "Hub arka arkaya {count} kez devam ettirdi, Claude her seferinde yine yarıda kaldı.",
    "Claude hesapları sayfasında hesaplarına bak, sonra mesajını yeniden gönder.",
  ],
  no_machine_picked: ["Jeton için makine işaretlenmedi.", "En az bir makine işaretle."],
  login_not_waiting: ["Bu giriş kod beklemiyor.", "Girişi yeniden başlat."],
  code_not_sent: ["Kod makineye gönderilemedi.", "Girişi yeniden başlat."],
  not_a_token: [
    "Bu bir Claude giriş jetonu değil. Jeton sk-ant-oat ile başlar.",
    "Jetonu claude setup-token oluşturur. API anahtarı (sk-ant-api…) burada çalışmaz.",
  ],
  accounts_changed: ["Hesaplar başka bir sekmede değişti.", "Yeni listeye bakıp hesabı yeniden taşı."],
  account_needs_machine: [
    "Bir hesap için en az bir makine gerekir.",
    "Bir makine işaretle ya da hesabı sil.",
  ],
  token_unknown: [
    "Bu hesap hub'ın eski sürümüyle eklenmiş, bu yüzden kopyalanamıyor.",
    "Jetonunu yeniden ekle.",
  ],
  token_copy_away: [
    "Bu hesap yalnız şurada var ve oraya ulaşılamıyor: {machines}.",
    "Makineyi aç ya da jetonu yeniden ekle.",
  ],
  copies_kept: [
    "Jeton şuraya ulaşmadı: {machines}. Bu yüzden eski makinelerde kaldı.",
    "Yeni makineleri Makineler sayfasında dene, sonra yeniden dene.",
  ],
  bad_username: [
    "Kullanıcı adı 2-32 karakter olmalı: küçük harf (a-z), rakam, nokta, tire ya da alt çizgi. Harfle başlar; boşluk ve Türkçe harf olmaz.",
    "Tam adını Görünen ad alanına yaz.",
  ],
  username_taken: ["{name} kullanıcı adı alınmış.", "Başka bir ad seç."],
  password_short: ["Parola çok kısa: en az {min} karakter olmalı."],
  password_long: ["Parola çok uzun: en fazla {max} karakter olabilir."],
  already_set_up: ["Bu hub'ı biri zaten kurmuş.", "Giriş yap ya da adminden bağlantı iste."],
  wrong_setup_code: [
    "Bu kod doğru değil.",
    "Hub'ın logundan yeniden kopyala. Yeniden başlatınca yeni kod yazılır.",
  ],
  plain_http: [
    "Bu sayfa şifresiz HTTP ile açılmış, hub böyle parola almaz.",
    "Hub'ı https:// ile ya da kurulu olduğu bilgisayarda http://127.0.0.1 ile aç.",
  ],
  cross_origin: [
    "Hub bu isteği sayfanınkinden farklı bir adresle aldı.",
    "Hub'ın önünde bir vekil sunucu varsa Host başlığını olduğu gibi iletmeli.",
  ],
  wrong_sign_in: [
    "Kullanıcı adı ya da parola yanlış.",
    "Unuttuysan bir adminden yeni bağlantı iste. Tek admin sensen hub'ın kendi makinesinde admin recover çalıştır; README nasıl yapılacağını gösterir.",
  ],
  wrong_password: ["Şu anki parola yanlış.", "Giriş yaparken kullandığın parolayı yaz."],
  password_changed: ["Parola bu arada başka bir yerde değiştirildi.", "Yeni parolayla tekrar giriş yap."],
  link_unknown: [
    "Bu bağlantı geçerli değil.",
    "Tamamını kopyaladığından emin ol ya da adminden yenisini iste.",
  ],
  link_used: [
    "Bu bağlantı kullanılmış ya da süresi dolmuş.",
    "Parolanı belirlediysen giriş yap. Belirlemediysen adminden yeni bağlantı iste.",
  ],
  signed_out: ["Girişin kapanmış.", "Yeniden giriş yap."],
  too_many_tries: ["Çok fazla yanlış deneme oldu.", "{seconds} saniye sonra yeniden dene."],
  sign_ins_busy: ["Şu anda çok kişi giriş yapıyor.", "{seconds} saniye sonra yeniden dene."],
  admin_only: [
    "Bunu yalnız hub'ın adminleri yapabilir, sen artık admin değilsin.",
    "Hub'ın bir adminine sor.",
  ],
  old_page: ["Bu sayfa ile hub'ın sürümü farklı.", "Sayfayı yenile."],
  bad_input: [
    "Alanlardan birinde hub'ın kabul etmediği ya da çok uzun bir şey var.",
    "Yazdığını kısaltıp yeniden dene.",
  ],
  upload_cut: ["Yükleme yarıda kesildi.", "Yeniden denemek için dosyaya bas."],
  last_admin: ["Bu, hub'ın tek admini.", "Önce başka birini admin yap."],
  person_gone: ["Bu kişi artık yok.", "Kişi listesine dön."],
  own_reset_link: [
    "Kendine giriş bağlantısı oluşturamazsın.",
    "Parolanı sol alttaki adının menüsünden değiştir.",
  ],
  delete_yourself: ["Kendini silemezsin.", "Bunu başka bir admin yapabilir."],
  type_person: ["Yazdığın ad aynı değil.", "Bu kişiyi silmek için {name} yaz."],
  person_has_containers: [
    "Başkalarının container'ları bu kişinin makinelerinde çalışıyor: {names}.",
    "Önce o container'ları kaldır.",
  ],
  person_half_deleted: [
    "{name} artık giriş yapamaz, ama her şeyi silinemedi.",
    "Sil'e yeniden bas. Çoğu zaman nedeni kapalı bir makinedir.",
  ],
  space_gone: ["Bu alan artık yok ya da artık içinde değilsin.", "Soldan başka bir alan seç."],
  managers_only: [
    "Bunu yalnız takımın sahibi ya da yöneticisi yapabilir.",
    "Onlardan birine sor; kim oldukları Takım sayfasında yazar.",
  ],
  owners_only: ["Bunu yalnız takımın sahibi yapabilir.", "Takımın sahibine sor."],
  bad_team_name: ["Takım adı 1-64 karakter olur.", "Adı kısalt."],
  type_team: ["Yazdığın ad aynı değil.", "Bu takımı silmek için {name} yaz."],
  nobody_called: [
    "Bu hub'da {name} kullanıcı adında biri yok.",
    "Yazılışına bak. Kişileri bir admin Yönetim sayfasından ekler.",
  ],
  already_in_team: ["{name} zaten takımda ya da davetli."],
  invitation_gone: ["Bu davet geri alınmış ya da zaten cevaplamışsın.", "Katılmak istiyorsan yenisini iste."],
  last_owner_leaves: ["Bu takımın tek sahibi sensin.", "Önce başka bir üyeyi sahip yap ya da takımı sil."],
  last_owner: ["Bir takımın en az bir sahibi olmalı.", "Önce başka bir üyeyi sahip yap."],
  member_gone: ["Bu kişi artık takımda değil."],
  owner_removes_owner: ["Bir sahibi yalnız başka bir sahip çıkarabilir."],
  would_stop_sessions: [
    "{busy} çalışan ve {looping} döngüdeki oturum durur.",
    "Devam etmek için {name} yaz.",
  ],
  machine_gone: ["Bu makine artık yok.", "Son durumu görmek için sayfayı yenile."],
  machine_name_taken: ["Burada {name} adında bir makine zaten var.", "Başka bir ad yaz."],
  bad_machine_name: [
    "{name} makine adı olamaz.",
    "Harf, rakam, boşluk, nokta, tire ve alt çizgi kullan, en çok 64 karakter. Harf ya da rakamla başlar.",
  ],
  jump_is_hub_machine: ["{hop} ara sunucusu hub'ın kendi iç adına benziyor.", "Sunucunun adresini yaz."],
  address_is_hub_machine: [
    "{address} adresi hub'ın kendi iç adına benziyor.",
    "Makinenin gerçek adresini yaz.",
  ],
  bad_host: ["{address} bir adres değil.", "Bir sunucu adı ya da IP adresi yaz."],
  bad_jump: [
    "Ara sunucu doğru yazılmamış: {hop}.",
    "kullanıcı@adres ya da kullanıcı@adres:port biçiminde yaz. İki tane varsa araya virgül koy.",
  ],
  machine_not_added: ["Makine eklenemedi.", "Adrese, ara sunucuya ve porta bak."],
  incus_user_jump: [
    "{user} yalnız container'ları yönetir, ara sunucu kullanıcısı olamaz.",
    "@ işaretinden önce başka bir kullanıcı yaz.",
  ],
  key_changed_again: [
    "Makine şimdi onayladığından farklı bir anahtar gösteriyor.",
    "Yeni anahtarı karşılaştır, sonra yeniden onayla.",
  ],
  has_containers: ["Üzerinde container'lar çalışıyor: {names}.", "Önce onları, sonra bunu kaldır."],
  still_being_made: ["{names} hâlâ kuruluyor.", "Hazır olmasını bekle, sonra yeniden dene."],
  leftovers_remain: [
    "Kaldırılan {count} container {name} makinesinden henüz silinemedi.",
    "Hub'ın bir adminine sor.",
  ],
  not_a_member: [
    "Bu kişi takımda değil ya da daveti henüz kabul etmedi.",
    "Önce Takım sayfasından davet et.",
  ],
  person_or_machine_gone: [
    "Kişi ya da makine bu arada takımdan çıktı.",
    "Son durumu görmek için sayfayı yenile.",
  ],
  bad_machine_user: [
    "Bu bir Linux kullanıcı adı değil: küçük a-z harfleri, rakam, tire ve alt çizgi; en fazla 32.",
    "Makineye girdiğin kullanıcıyı yaz.",
  ],
  access_exists: ["Bu kişinin {user} makine kullanıcısına erişimi zaten var."],
  user_shared: [
    "{user} makine kullanıcısını başka biri kullanıyor. İkisi birbirinin dosyalarını ve Claude jetonlarını okuyabilir.",
    "Yine de devam etmek için kutuyu işaretle ya da başka bir makine kullanıcısı yaz.",
  ],
  hub_host_grant: ["Hub'ın kendisi bu makinede çalışıyor.", "Yine de erişim vermek için {name} yaz."],
  incus_user_only: [
    "{user} yalnız container'ları yönetir, kimse onunla çalışmaz.",
    "Başka bir makine kullanıcısı ver.",
  ],
  cannot_look: [
    "Hub, {name} makinesine {user} olarak giremedi.",
    "{user} için bu alanın SSH anahtarını ekle (Makineler, SSH anahtarı), sonra yeniden dene.",
  ],
  user_runs_incus: [
    "{user}, {name} üzerinde Incus'u çalıştırabiliyor, bu yüzden oradaki her container'a girebilir.",
    "Orada root olarak: gpasswd -d {user} incus-admin. Sonra erişimi yeniden ver.",
  ],
  root_runs_incus: [
    "{user}, {name} üzerindeki her container'a girebilir.",
    "Başka bir makine kullanıcısı ver.",
  ],
  user_can_be_root: [
    "{user}, {name} üzerinde root olabiliyor, bu yüzden oradaki her container'a girebilir.",
    "sudo yetkisi olmayan ve docker grubunda olmayan başka bir makine kullanıcısı ver.",
  ],
  machine_not_ready: ["{name} henüz hazır değil.", "Kurulumu bitince yeniden dene."],
  update_tried: ["Bu az önce denendi.", "Bir dakika bekleyip yeniden dene."],
  no_latest_version: ["Hub, Claude'un en son sürümünü okuyamadı.", "Hub'ın internetine bakıp yeniden dene."],
  home_not_writable: [
    "{machine} ~/.ssh ya da ev klasörüne yazamadı.",
    "Oradaki boş disk yerine ve bu klasörlerin sahibine bak.",
  ],
  key_has_passphrase: [
    "Bu anahtarın parolası var, orada kimse yazamaz.",
    "Parolasız bir anahtar yükle ya da burada yeni anahtar oluştur.",
  ],
  not_a_private_key: [
    "Bu bir gizli SSH anahtarı değil.",
    "Sonunda .pub olmayan dosyayı yükle, örneğin id_rsa.",
  ],
  key_unreadable: [
    "Makine bunu gizli SSH anahtarı olarak okuyamadı.",
    "Dosyanın tamamını, ilk ve son satırıyla birlikte kopyala.",
  ],
  key_type: [
    "Burada yalnız ed25519, ecdsa ve rsa anahtarları çalışır.",
    "Bunlardan birini yükle ya da burada yeni anahtar oluştur.",
  ],
  key_exists: [
    "Bu makine kullanıcısının zaten bir id_ed25519 anahtarı var.",
    "Onu kullan ya da önce onu sil.",
  ],
  clone_exists: ["Bu klasör ev klasöründe zaten var ya da şu anda klonlanıyor.", "Başka bir klasör adı yaz."],
  no_git: [
    "{machine} makinesinde git kurulu değil.",
    "Orada kur (Debian, Ubuntu: apt-get install -y git), sonra yeniden dene.",
  ],
  no_ssh_tools: [
    "{machine} makinesinde SSH araçları kurulu değil.",
    "Orada kur (Debian, Ubuntu: apt-get install -y openssh-client), sonra yeniden dene.",
  ],
  tool_failed: ["{machine} şu hatayı verdi: {detail}", "Yeniden dene. Sürerse aynı işi makinede kendin yap."],
  bad_git_address: [
    "Bu bir git adresi değil.",
    "git@github.com:owner/repo.git ya da https://github.com/owner/repo gibi yaz.",
  ],
  bad_folder_name: [
    "Buradaki klasör adı a-z, A-Z, rakam, nokta, tire ve alt çizgiden oluşur.",
    "Boşluksuz başka bir klasör adı yaz.",
  ],
  pool_closed: ["Bu container havuzu artık sana açık değil.", "Hub'ın bir adminine sor."],
  incus_busy: ["{host} üzerindeki Incus şu anda değiştiriliyor.", "Birkaç dakika sonra yeniden dene."],
  disk_size: ["Disk {min}-{max} GB olabilir."],
  admin_makes_for_person: ["Başkası için yalnız admin container açabilir.", "Hub'ın bir adminine sor."],
  admin_makes_others: ["Başkaları için yalnız admin container açabilir.", "Hub'ın bir adminine sor."],
  container_name_taken: ["Orada {name} adında bir makine zaten var.", "Container'a başka bir ad ver."],
  pool_limit: [
    "{host} üzerinde kişi başı {limit} container hakkı dolu.",
    "Birini kaldır ya da bir adminden sınırı artırmasını iste.",
  ],
  container_not_added: ["Container oluşturulamadı.", "Yeniden dene. Sürerse bir admine sor."],
  container_not_ready: ["Container henüz hazır değil.", "Kurulumu bitene kadar bekle."],
  admin_sets_pool: ["Container havuzunu yalnız hub'ın adminleri kurabilir.", "Hub'ın bir adminine sor."],
  admin_stops_pool: ["Container havuzunu yalnız hub'ın adminleri durdurabilir.", "Hub'ın bir adminine sor."],
  admin_prepares: [
    "Bir makineyi container'a yalnız hub'ın adminleri hazırlayabilir.",
    "Hub'ın bir adminine sor.",
  ],
  no_incus_user: [
    "{name} container'a hazırlanmamış: {user} kullanıcısı yok.",
    "Önce makinenin sayfasında “Container'a hazırla”ya bas.",
  ],
  same_machine_pooled: ["{name} ile {other} aynı makine, havuz orada.", "Havuzu {other} üzerinde değiştir."],
  same_machine_prepared: [
    "{name} ile {other} aynı makine, container'lar orada.",
    "Bunu {other} üzerinde yap.",
  ],
  stop_pool_first: ["{name} üzerinde hâlâ bir container havuzu var.", "Önce havuzu durdur."],
  already_pool: ["{name} üzerinde zaten bir container havuzu var.", "Havuz ayarlarından değiştir."],
  pool_through_other: [
    "{name} üzerindeki container'lar hâlâ {user} ile çalışıyor: {names}.",
    "Orada kendine {user} erişimi verip havuzu onunla yap ya da o container'ları kaldır.",
  ],
  pool_blockers: [
    "Şu makine kullanıcıları {name} üzerindeki her container'a girebiliyor: {names}.",
    "Orada root olarak onları incus-admin, docker ve lxd gruplarından çıkar (gpasswd -d <kullanıcı> <grup>) ve şifresiz sudo yetkilerini kapat.",
  ],
  per_person_range: ["Kişi başı container {min}-{max} olabilir."],
  cpu_range: ["Çekirdek sınırı {min}-{max} olabilir."],
  memory_range: ["Bellek sınırı {min}-{max} GB olabilir."],
  room_range: ["Container yeri {min}-{max} GB olabilir."],
  team_gone: ["Seçilen takımlardan biri artık yok.", "Son durumu görmek için sayfayı yenile."],
  not_isolated: [
    "Hub, {name} üzerindeki container'ları yalıtamadı, bu yüzden havuzu kaydetmedi: {detail}",
    "O makinedeki Incus'a bak (journalctl -u incus), sonra yeniden kaydet.",
  ],
  type_to_undo: [
    "Yazdığın ad aynı değil.",
    "Incus'u ve hub'ın oraya kurduklarını kaldırmak için {name} yaz.",
  ],
  hub_host_job: ["Hub'ın kendisi bu makinede çalışıyor.", "Yine de devam etmek için {name} yaz."],
  job_running: ["{host} üzerinde zaten bir iş sürüyor.", "Makinenin sayfasından izle."],
  container_in_work: [
    "{host} üzerinde bir container kuruluyor ya da değiştiriliyor.",
    "Bitince yeniden dene.",
  ],
  no_own_access: ["Bu makine kullanıcısına erişimin artık yok.", "Listeden başka bir yol seç."],
  check_unanswered: ["{name} incelemeye cevap vermedi: {detail}", "Yeniden dene. Sürerse makineye bak."],
  check_failed: ["Hub makineyi inceleyemedi: {detail}", "Önce Makineler sayfasında Bağlantıyı dene'ye bas."],
  check_first: ["Önce makinenin incelenmesi gerekiyor.", "Tekrar incele'ye bas, sonra güncelle."],
  disk_refused: ["Incus yeni disk boyutunu kabul etmedi.", "Daha büyük bir boyut dene."],
  disk_in_use: [
    "Container şimdiden bundan fazlasını kullanıyor; 1 GB boş kalmalı.",
    "Daha büyük bir boyut seç ya da container'da dosya sil.",
  ],
  incus_refused: ["Incus yapamadı: {detail}", "Yeniden dene. Sürerse bir adminden makineye bakmasını iste."],
  terminal_gone: ["Bu terminal artık açık değil.", "Yenisini aç."],
  terminals_full: ["Zaten {count} terminal açık.", "Kullanmadığın birini kapat, sonra yeniden dene."],
  terminal_failed: ["{machine} makinesinde kabuk başlamadı: {detail}", "Yeniden dene."],
  folder_missing: [
    "Proje klasörü makinede yok ya da açılamıyor.",
    "Klasörü yeniden oluştur ya da başka bir klasörde oturum aç.",
  ],
  unsafe: [
    "Proje klasöründeki .tmp/apex-hub bir bağlantı ya da başka birine ait.",
    "Makinede onu sil, sonra yeniden gönder.",
  ],
  read_only: [
    "Proje klasöründeki .tmp/apex-hub içine yazılamıyor.",
    "Bu makine kullanıcısına orada yazma izni ver, sonra yeniden gönder.",
  ],
  disk_full: ["Makinenin diski dolu.", "Orada yer aç, sonra yeniden gönder."],
  gone: ["Bir dosya artık hub'da yok.", "Yeniden ekle."],
  file_not_saved: ["Makine {name} dosyasının kaydedildiğini söylemedi.", "Hub kendiliğinden yeniden dener."],
  unsent_full: ["Gönderilmeyi bekleyen çok dosya var.", "Önce birkaçını gönder ya da çıkar."],
  hub_full: [
    "Hub'ın diski neredeyse dolu.",
    "Hub'ın bir adminine haber ver; o zamana kadar yalnız metin gönder.",
  ],
  file_too_large: [
    "Bu dosya {limit} sınırını aşıyor.",
    "Daha küçüğünü gönder ya da makineye kendin koyup yolunu yaz.",
  ],
  machine_config: [
    "Hub, {machine} adresini ya da anahtarını kullanamıyor: {detail}",
    "Makineyi kaldırıp yeniden ekle.",
  ],
  claude_missing: [
    "{machine} makinesinde {user} kullanıcısı için Claude Code kurulu değil.",
    "Oraya {user} olarak girip kur.",
  ],
  claude_too_old: [
    "{machine} makinesindeki Claude {version} çok eski. Hub {least} ya da daha yenisini ister.",
    "Oraya {user} olarak girip claude update çalıştır.",
  ],
  claude_signed_out: [
    "{machine} makinesinde Claude'a giriş yapılmamış.",
    "Hub'a bir Claude hesabı ekle ya da oraya {user} olarak girip claude çalıştır.",
  ],
  account_refused: [
    "{account} hesabı artık çalışmıyor; jetonu kabul edilmiyor.",
    "Claude hesapları sayfasında silip yeniden ekle.",
  ],
  folder_gone: [
    "{folder} klasörü {machine} makinesinde yok ya da {user} onu açamıyor.",
    "Klasörü geri koyup yeniden gönder ya da başka bir klasörde oturum aç.",
  ],
  machine_restarted: [
    "{machine} yeniden başladı, Claude'un son işi yarıda kaldı.",
    "Bekleyen mesaj varsa kendiliğinden gider.",
  ],
  claude_cut_off: [
    "Claude {machine} makinesinde dışarıdan kapatıldı (örneğin makine kapanırken), son işi yarıda kaldı.",
    "Yeniden yazınca devam eder.",
  ],
  hub_was_away: [
    "Hub {machine} makinesine 24 saat bağlı değildi; Claude kapatıldı, işi yarıda kaldı. Sonraki mesajın onu yeniden başlatır.",
    "Bekleyen mesaj varsa kendiliğinden gider.",
  ],
  machine_lost: [
    "{machine} bağlantısı koptu.",
    "Hub denemeye devam ediyor. Makine açıksa Claude orada çalışmayı sürdürür.",
  ],
  login_no_token: ["Claude jeton vermeden kapandı.", "Yeniden başlat ve açtığı sayfada giriş yap."],
  login_no_claude: [
    "{machine} makinesinde Claude Code kurulu değil.",
    "Oraya kur ya da başka bir makine seç.",
  ],
  login_stopped: ["Giriş {machine} makinesinde yarıda durdu.", "Yeniden dene ya da jetonu kendin yapıştır."],
  login_code_refused: [
    "Claude bu kodu kabul etmedi.",
    "Kod bir kez ve kısa süre geçerlidir. Tekrar dene'ye bas ve yeni bağlantıyı aç.",
  ],
  login_too_much: ["Giriş {machine} makinesinde bitmedi.", "Yeniden dene ya da jetonu kendin yapıştır."],
  login_too_long: ["Giriş çok uzun sürdü ve kapatıldı.", "Yeniden başlat."],
  login_not_started: [
    "Giriş {machine} makinesinde başlatılamadı.",
    "Makineler sayfasında Bağlantıyı dene'ye bas.",
  ],
  login_key_unknown: [
    "Hub {machine} makinesine daha önce hiç bağlanmadı.",
    "Önce Makineler sayfasında Bağlantıyı dene'ye bas.",
  ],
  login_machine_away: ["{machine} makinesine ulaşılamıyor.", "Makineyi aç ya da başka bir makine seç."],
  login_not_stored: [
    "Jeton makinelere kaydedilemedi.",
    "Makineler sayfasında makineleri dene, sonra yeniden dene.",
  ],
  container_80: ["Makinedeki Incus'un depolama alanı yok.", "Önce bir admin makineyi container'a hazırlar."],
  container_81: [
    "Incus'un depolama alanı disk boyutunu sınırlayamıyor.",
    "btrfs, zfs ya da lvm alanı kullan.",
  ],
  container_82: ["Incus ağ kurallarını kuramadı.", "Bir admin makinedeki Incus'a baksın."],
  container_83: ["Incus container ağını kuramadı.", "Bir admin makinedeki Incus'a baksın."],
  container_84: ["Incus container profilini kuramadı.", "Bir admin makinedeki Incus'a baksın."],
  container_86: [
    "Container internete çıkamıyor.",
    "O makinede Docker varsa güvenlik duvarı container ağını engelliyor olabilir; makineyi yeniden hazırlamak kuralı ekler.",
  ],
  container_87: [
    "Hub container imajını hazırlayamadı.",
    "Makinenin interneti var mı? Bunu kaldırıp yeniden aç.",
  ],
  container_88: ["Hub container imajını kaydedemedi.", "Boş container yerine bak, sonra yeniden aç."],
  container_89: ["Orada hâlâ başka bir container hazırlanıyor.", "Birkaç dakika sonra yeniden dene."],
  container_92: [
    "Hub'ın kullanıcısı makinede artık Incus'u çalıştıramıyor.",
    "Bir admin onu incus-admin grubuna yeniden eklesin.",
  ],
  container_93: ["Makinede Incus kurulu değil.", "Önce bir admin makineyi container'a hazırlar."],
  container_94: ["Makinede bu adda bir container zaten var.", "Bunu kaldırıp başka bir ad kullan."],
  container_95: ["Incus container'ı başlatamadı.", "Kaldırıp yeniden aç; sürerse bir admine sor."],
  container_96: ["Container ağ adresi alamadı.", "Kaldırıp yeniden aç; sürerse bir admine sor."],
  container_97: ["Container'daki kullanıcı ya da SSH anahtarı kurulamadı.", "Kaldırıp yeniden aç."],
  container_98: ["Container'da SSH açılmadı.", "Kaldırıp yeniden aç."],
  container_99: ["Incus container'ı silemedi.", "Hub bir sonraki denetimde yeniden dener."],
  host_53: ["Bu Incus sürümü artık sunulmuyor.", "Yeniden incele ve yenisini kur."],
  host_54: ["Incus eski sürüme geri dönemez."],
  host_55: ["Incus'u kaldırmak başka paketleri de kaldırır.", "Makinede kendin kaldır."],
  host_56: ["Makinede hâlâ container var.", "Önce onları kaldır."],
  host_57: ["Oradaki Incus'u bu hub kurmamış.", "Makinede kendin yönet."],
  host_58: ["Orada bu hub'ın başka bir işi sürüyor.", "Bitince yeniden dene."],
  host_59: ["Makine işi başlatamadı.", "Yeniden dene."],
  host_60: ["İş başlayamadı.", "Root olarak çalışması gerekir. Yeniden dene."],
  host_61: ["Yalnız Debian 13 destekleniyor."],
  host_62: ["Proxmox makineleri desteklenmiyor.", "Üzerinde bir sanal makine kullan."],
  host_63: ["Yalnız amd64 ve arm64 destekleniyor."],
  host_64: ["Makinede systemd ve cgroup v2 gerekiyor."],
  host_65: ["Orada LXD kurulu.", "Önce LXD'yi kaldır."],
  host_66: [
    "Incus zaten var ve bu hub kurmamış.",
    "Hazırlık penceresi hub'ın onu nasıl kullanabileceğini gösterir.",
  ],
  host_67: ["ufw ya da firewalld açık.", "Kapat, sonra yeniden dene."],
  host_68: ["Bu makinenin kendisi bir container."],
  host_69: [
    "Container ağı Docker'ın güvenlik duvarından geçirilemedi.",
    "Docker'ı yeniden başlat, sonra yeniden dene.",
  ],
  host_70: ["Gereken araçlar kurulamadı.", "Makinedeki /var/lib/apex-hub/…/apt.log dosyasına bak."],
  host_71: ["Incus paket anahtarı indirilemedi.", "Makinenin internetine bak."],
  host_72: ["Incus paket anahtarı beklenen anahtar değil.", "Devam etme; sonra yeniden dene."],
  host_73: [
    "Incus paket kaynağı başka ayarlarla zaten var.",
    "O kaynak dosyasını kaldır, sonra yeniden dene.",
  ],
  host_74: [
    "Paketler kurulamadı ya da kaldırılamadı.",
    "Makinedeki /var/lib/apex-hub/…/apt.log dosyasına bak.",
  ],
  host_75: ["Incus servisi cevap vermiyor.", "Makinede: journalctl -u incus."],
  host_76: ["Container yeri açılamadı.", "Makinede: journalctl -u incus."],
  host_77: ["Diskte yeterli yer yok.", "Container yerini küçült ya da diskte yer aç."],
  host_78: ["Depolama alanı disk boyutunu sınırlayamıyor.", "btrfs, zfs ya da lvm kullan."],
  host_79: ["Hub'ın Incus kullanıcısı kurulamadı.", "Yeniden dene."],
  host_92: ["apex-incus orada Incus'u çalıştıramıyor.", "Root olarak: usermod -aG incus-admin apex-incus."],
  host_93: ["Orada Incus kurulu değil.", "Önce makineyi hazırla."],
  host_95: ["Deneme container'ı başlamadı.", "Makinede: journalctl -u incus."],
  host_96: ["Deneme container'ı ağ adresi alamadı.", "Yeniden dene; sürerse Incus'un ağına bak."],
  host_lost: [
    "İş sürerken hub makineyi kaybetti.",
    "Makineye bak, sonra yeniden başlat; bitmiş adımlar tekrarlanmaz.",
  ],
  host_too_long: ["İş zamanında bitmedi.", "Makineye bak, sonra yeniden başlat."],
  host_other_job: ["{name} üzerinde başka bir iş sürüyor.", "Bitince yeniden dene."],
  host_no_manager: [
    "Hub {name} makinesine apex-incus olarak giremiyor.",
    "Önce gösterilen komutları root olarak çalıştır.",
  ],
  host_manager_away: ["Hub {name} makinesine ulaşamıyor.", "Açık olduğundan emin ol, sonra yeniden başlat."],
  host_manager_no_incus: [
    "apex-incus, {name} üzerinde Incus'u çalıştıramıyor.",
    "Root olarak: usermod -aG incus-admin apex-incus.",
  ],
  host_self_test: [
    "Deneme container'ıyla sınama geçmedi; nerede olduğu yukarıdaki listede.",
    "Henüz kimseye açma.",
  ],
  host_members_changed: ["Şu container'lar aynen kalmadı: {names}.", "Makinede onlara bak."],
  host_manager_stays: [
    "apex-incus {name} üzerinde hâlâ çalışıyor.",
    "Önce gösterilen komutları root olarak çalıştır.",
  ],
  update_no_answer: ["Claude güncellemeden sonra cevap vermedi.", "Makinede: claude --version."],
  update_failed_text: [
    "claude update şunu yazıp durdu: {detail}",
    "Makinede bir kez claude update çalıştır.",
  ],
  measure_no_token: ["Jeton makinede yok.", "Bu hesabın makinelerini yeniden kaydet."],
  measure_failed: ["Claude ölçüme cevap vermedi.", "Makineler sayfasında Bağlantıyı dene'ye bas."],
  login_connection_lost: [
    "{machine} bağlantısı koptu, giriş yarıda kaldı.",
    "Makine dönünce yeniden başlat. Eski kod artık geçmez.",
  ],
  login_half_code: ["Bu, kodun tamamı değil.", "Ortadaki # dahil hepsini kopyala."],
  login_no_answer: ["Claude cevap vermedi.", "Yeniden dene."],
  login_no_internet: [
    "{machine} claude.ai adresine ulaşamadı.",
    "İnternet bağlantısına bak ya da başka bir makine seç.",
  ],
  login_key_changed: [
    "{machine} yeni bir anahtar gösteriyor, hub bu yüzden girmiyor.",
    "Anahtarı Makineler sayfasından onayla ya da başka bir makine seç.",
  ],
  login_refused_key: [
    "{machine}, {user} kullanıcısını hub'ın anahtarıyla içeri almıyor.",
    "Anahtarı oraya yeniden ekle (Makineler, SSH anahtarı) ya da başka bir makine seç.",
  ],
  login_old_claude: [
    "{machine} makinesindeki Claude {version} çok eski. Hub {least} ya da daha yenisini ister.",
    "Orada {user} olarak claude update çalıştır ya da başka bir makine seç.",
  ],
  probe_no_host: [
    "Hub {host} adını bulamıyor.",
    "Yazılışına bak ya da IP adresini yaz (makinede hostname -I gösterir).",
  ],
  probe_refused: [
    "{host} adresinin {port} portunda cevap veren yok.",
    "Portu ve orada SSH sunucusunun çalıştığını kontrol et.",
  ],
  probe_timeout: [
    "{host} cevap vermedi.",
    "Makine açık mı, güvenlik duvarı hub'a {port} portunda izin veriyor mu?",
  ],
  probe_no_way: ["Hub'dan {host} adresine yol yok.", "Başka bir ağda mı? O zaman bir ara sunucu yaz."],
  probe_closed: [
    "{host}, {port} portundaki bağlantıyı hemen kapattı.",
    "Bu SSH portu mu? Öyleyse biraz bekleyip yeniden dene.",
  ],
  probe_key_refused: [
    "{host}, {user} kullanıcısını hub'ın anahtarıyla içeri almıyor.",
    "Kullanıcı adını kontrol et, sonra anahtarı oraya {user} olarak ekle.",
  ],
  probe_rest: [
    "{host} hub'ın anahtarını art arda birkaç kez reddetti.",
    "Anahtarı oraya ekle, {minutes} dakika sonra yeniden dene. Çok sayıda reddedilen deneme makinenin hub'ı engellemesine yol açabilir.",
  ],
  probe_jump_key_refused: [
    "Ara sunucu {host}, {user} kullanıcısını hub'ın anahtarıyla içeri almıyor.",
    "Anahtarı önce oraya ekle.",
  ],
  probe_behind_jump_key_refused: [
    "Ara sunucu {jump} çalışıyor. Arkasındaki {host} henüz {user} kullanıcısını içeri almıyor.",
    "Anahtarı oraya da ekle.",
  ],
  probe_jump_no_host: ["Hub {host} ara sunucusunu bulamıyor.", "Adı kontrol et ya da IP adresini yaz."],
  probe_jump_refused: [
    "Ara sunucu {host}, {port} portunda cevap vermiyor.",
    "Portu ve orada SSH sunucusunun çalıştığını kontrol et.",
  ],
  probe_jump_timeout: [
    "Ara sunucu {host} cevap vermedi.",
    "Açık mı, güvenlik duvarı hub'a {port} portunda izin veriyor mu?",
  ],
  probe_jump_blocked: [
    "Ara sunucu {jump} bağlantıyı {host} adresine iletmiyor.",
    "sshd_config dosyasında AllowTcpForwarding yes olmalı. {host} adresine ulaşabildiğini de kontrol et.",
  ],
  probe_behind_jump_no_host: [
    "Ara sunucu {jump}, {host} adını bilmiyor.",
    "Bu makine için kullandığı adresi yaz.",
  ],
  probe_behind_jump_refused: [
    "Ara sunucu {jump} çalışıyor ama {host} adresinin {port} portunda cevap veren yok.",
    "Portu ve orada SSH sunucusunun çalıştığını kontrol et.",
  ],
  probe_behind_jump_timeout: [
    "Ara sunucu {jump} çalışıyor ama {host} cevap vermedi.",
    "Makine açık mı, {jump} onun {port} portuna ulaşabiliyor mu?",
  ],
  probe_bad_user: [
    "{user} makine kullanıcısı olamaz.",
    "Yalnız küçük a-z harfleri, rakam, tire ve alt çizgi olabilir.",
  ],
  probe_config: [
    "Hub bu makine için SSH ayarlarını kullanamadı: {detail}",
    "Makineyi kaldırıp yeniden ekle.",
  ],
  container_failed: ["Container kurulamadı: {detail}", "Kaldırıp yeniden aç. Sürerse bir admine sor."],
  host_failed: ["Makine şunu yazdı: {detail}", "Makineye bak, sonra yeniden dene."],
  probe_handshake: [
    "{host} üzerindeki SSH sunucusu hub için çok eski.",
    "Orada OpenSSH'ı güncelle, sonra yeniden dene. SSH portunun doğru olduğuna da bak.",
  ],
  machine_lacks_tools: [
    "{machine} makinesinde hub'ın kullandığı bir araç eksik: {detail}",
    "Orada kur, sonra yeniden dene.",
  ],
  machine_setup_failed: [
    "Hub oturumu {machine} makinesinde hazırlayamadı: {detail}",
    "Oradaki boş disk yerine ve ev klasörüne bak, sonra yeniden gönder.",
  ],
  claude_start_failed: [
    "Claude {machine} makinesinde açılır açılmaz hata verip kapandı.",
    "Orada bir kez claude çalıştırıp ne yazdığına bak, sonra mesajını yeniden gönder.",
  ],
  measure_token_refused: ["Claude bu jetonu kabul etmiyor.", "Hesabı silip yeni bir jetonla yeniden ekle."],
  measure_unreached: ["Bu hesabın bulunduğu makinelere ulaşılamadı.", "Makineler sayfasında makineyi dene."],
  measure_no_internet: [
    "{machine} claude.ai adresine ulaşamadı; hub bu hesabın çalışıp çalışmadığını henüz bilmiyor.",
    "İnternet bağlantısına bak.",
  ],
  measure_no_figures: [
    "{machine} makinesindeki Claude kullanım bilgisi vermedi.",
    "Hub kendiliğinden yeniden dener. Sürerse oradaki Claude'u güncelle.",
  ],
  measure_no_answer: [
    "{machine} makinesindeki Claude ölçüme zamanında cevap vermedi.",
    "Hub kendiliğinden yeniden dener. Sürerse makineye bak.",
  ],
  message_given_up: [
    "{machine} bağlantısı çok uzun süre kesik kaldı.",
    "Makine dönünce mesajını yeniden gönder.",
  ],
  claude_kept_ending: [
    "Claude {machine} makinesinde mesajını almadan her seferinde kapandı.",
    "Orada bir kez claude çalıştırıp ne yazdığına bak, sonra mesajını yeniden gönder.",
  ],
  file_given_up: [
    "Dosya {machine} makinesine birçok denemede de kaydedilemedi.",
    "Oradaki bağlantıya ve boş disk yerine bak, sonra mesajını yeniden gönder.",
  ],
  machine_handshake: [
    "{machine} üzerindeki SSH sunucusu hub için çok eski.",
    "Orada OpenSSH'ı güncelle, sonra Bağlantıyı dene'ye bas.",
  ],
  container_host_away: ["{name} container'ının çalıştığı makineye ulaşılamıyor.", "Hub'ın bir adminine sor."],
  container_away: ["{name} container'ı cevap vermiyor.", "Hub'ın bir admininden bakmasını iste."],
  claude_still_running: [
    "Claude {machine} makinesinde hâlâ çalışıyor, kapanmadı.",
    "Durdur'a yeniden bas. Sürerse oradaki claude sürecini kapat.",
  ],
  tool_exit_code: ["{code} çıkış koduyla bitti, başka bir şey yazmadı.", "Makineye bak, sonra yeniden dene."],
  clone_key_unknown: [
    "Git sunucusu {machine} makinesinin anahtarını tanımıyor.",
    "Açık anahtarını oraya, örneğin GitHub ayarlarına ekle, sonra yeniden klonla.",
  ],
  clone_no_repo: [
    "Böyle bir depo yok ya da makinenin onu okuma izni yok.",
    "Adrese bak. Depo gizliyse makinenin açık anahtarını git sunucusuna ekle.",
  ],
  clone_no_host: ["{machine} git sunucusuna ulaşamıyor.", "Adrese ve internet bağlantısına bak."],
  clone_failed: ["Git şu cevabı verdi: {detail}", "Adrese bak, sonra yeniden klonla."],
};

export const REASON_WORDS: Readonly<Record<Locale, Words>> = { en, tr };
