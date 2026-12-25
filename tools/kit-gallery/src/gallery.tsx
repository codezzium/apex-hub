import {
  Avatar,
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ConfirmDialog,
  Dialog,
  Menu,
  Popover,
  Progress,
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
  Slider,
  SliderLabel,
  SliderValue,
  Spinner,
  Switch,
  Toaster,
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
  toast,
} from "@apex-hub/web-kit";
import {
  AlertTriangle,
  ArrowRight,
  Bell,
  Check,
  ChevronDown,
  CircleCheck,
  Copy,
  Ellipsis,
  Inbox,
  Info,
  Moon,
  Pencil,
  Plus,
  Search,
  Server,
  Settings,
  Sun,
  Trash2,
} from "lucide-react";
import { type ReactNode, useState } from "react";

function Section({ title, children }: { readonly title: string; readonly children: ReactNode }) {
  return (
    <section className="gal-section">
      <h2 className="gal-title">{title}</h2>
      <div className="gal-body">{children}</div>
    </section>
  );
}

function Row({ children }: { readonly children: ReactNode }) {
  return <div className="gal-row">{children}</div>;
}

function Buttons() {
  const [busy, setBusy] = useState(false);
  return (
    <Section title="Button">
      <Row>
        <button type="button" className="btn btn-primary">
          Primary
        </button>
        <button type="button" className="btn btn-secondary">
          Secondary
        </button>
        <button type="button" className="btn btn-outline">
          Outline
        </button>
        <button type="button" className="btn btn-ghost">
          Ghost
        </button>
        <button type="button" className="btn btn-destructive">
          <Trash2 className="icon" />
          Destructive
        </button>
        <button type="button" className="btn btn-ghost-destructive">
          Ghost destructive
        </button>
        <button type="button" className="btn btn-link">
          Link
        </button>
      </Row>
      <Row>
        <button type="button" className="btn btn-outline btn-xs">
          Extra small
        </button>
        <button type="button" className="btn btn-outline">
          Small
        </button>
        <button type="button" className="btn btn-outline btn-lg">
          Default
        </button>
        <button type="button" className="btn btn-outline btn-xl">
          Large
        </button>
        <button type="button" className="btn btn-outline btn-icon" aria-label="Settings">
          <Settings className="icon" />
        </button>
        <button type="button" className="btn btn-primary btn-icon btn-round" aria-label="Add">
          <Plus className="icon" />
        </button>
        <button type="button" className="btn btn-primary" disabled>
          Disabled
        </button>
        <button
          type="button"
          className="btn btn-primary btn-lg"
          aria-busy={busy}
          onClick={() => {
            setBusy(true);
            window.setTimeout(() => setBusy(false), 1500);
          }}
        >
          {busy ? <Spinner /> : <Check className="icon" />}
          {busy ? "Saving" : "Save"}
        </button>
      </Row>
      <Row>
        <div className="btn-group">
          <button type="button" className="btn btn-outline">
            Archive
          </button>
          <button type="button" className="btn btn-outline">
            Report
          </button>
          <button type="button" className="btn btn-outline btn-icon" aria-label="More">
            <ChevronDown className="icon" />
          </button>
        </div>
        <div className="btn-group">
          <span className="btn-group-text">https://</span>
          <input className="input" placeholder="example.com" />
        </div>
      </Row>
    </Section>
  );
}

function Badges() {
  return (
    <Section title="Badge">
      <Row>
        <span className="badge">Outline</span>
        <span className="badge badge-success">
          <span className="badge-dot" />
          Healthy
        </span>
        <span className="badge badge-info">
          <Info />
          Info
        </span>
        <span className="badge badge-warning">
          <AlertTriangle />
          Near limit
        </span>
        <span className="badge badge-destructive">
          <span className="badge-dot" />
          Blocked
        </span>
        <span className="badge badge-muted">Muted</span>
        <span className="badge badge-solid">Solid</span>
        <span className="badge badge-solid badge-success">Solid success</span>
        <span className="badge badge-solid badge-destructive badge-pill">Pill</span>
        <span className="badge badge-sm">Small</span>
        <span className="badge badge-lg">Large</span>
      </Row>
    </Section>
  );
}

function Inputs() {
  return (
    <Section title="Input · Field · Input group">
      <div className="gal-grid">
        <label className="field">
          <span>Machine name</span>
          <input className="input" placeholder="dev-box" />
          <small>Shown in the sidebar and on every session.</small>
        </label>
        <label className="field">
          <span>Invalid</span>
          <input className="input" aria-invalid="true" defaultValue="bad host" />
          <small className="tone-bad">Host cannot contain spaces.</small>
        </label>
        <label className="field">
          <span>Disabled</span>
          <input className="input" disabled defaultValue="read only" />
        </label>
        <label className="field">
          <span>Sizes</span>
          <input className="input input-sm" placeholder="Small" />
          <input className="input input-lg" placeholder="Large" />
        </label>
        <label className="field">
          <span>Textarea</span>
          <textarea className="input" placeholder="Write a message" />
        </label>
        <div className="field">
          <span>Input group</span>
          <div className="input-group">
            <span className="input-group-addon">
              <Search className="icon" />
            </span>
            <input placeholder="Search sessions" />
            <span className="input-group-addon">
              <span className="kbd">⌘K</span>
            </span>
          </div>
          <div className="input-group">
            <input defaultValue="ssh dev@build-1" />
            <span className="input-group-addon">
              <button type="button" className="btn btn-ghost btn-icon btn-xs" aria-label="Copy">
                <Copy className="icon-sm" />
              </button>
            </span>
          </div>
        </div>
      </div>
    </Section>
  );
}

function Choices() {
  const [on, setOn] = useState(true);
  const [ok, setOk] = useState(false);
  const [tab, setTab] = useState("usage");
  const [pressed, setPressed] = useState(true);
  return (
    <Section title="Checkbox · Radio · Switch · Tabs · Toggle">
      <Row>
        <label className="label">
          <input type="checkbox" className="checkbox" defaultChecked />
          Run on build-1
        </label>
        <label className="label">
          <input type="checkbox" className="checkbox" />
          Run on dev-box
        </label>
        <label className="label">
          <input type="checkbox" className="checkbox" disabled />
          Disabled
        </label>
        <label className="label">
          <input type="radio" name="gal-radio" className="radio" defaultChecked />
          Browser
        </label>
        <label className="label">
          <input type="radio" name="gal-radio" className="radio" />
          Paste token
        </label>
      </Row>
      <Row>
        <span className="label">
          <Switch checked={on} onChange={setOn} aria-label="Notifications" />
          Notifications
        </span>
        <span className="label">
          <Switch checked={ok} onChange={setOk} tone="success" aria-label="Auto switch" />
          Auto switch
        </span>
        <span className="label">
          <Switch checked size="sm" onChange={() => undefined} aria-label="Small" />
          Small
        </span>
        <span className="label">
          <input type="checkbox" className="switch" defaultChecked />
          Native
        </span>
      </Row>
      <Row>
        <div className="tabs-list" role="tablist">
          {["usage", "machines", "tokens"].map((key) => (
            <button
              key={key}
              type="button"
              role="tab"
              className="tab"
              aria-selected={tab === key}
              onClick={() => setTab(key)}
            >
              {key}
            </button>
          ))}
        </div>
        <div className="tabs-list tabs-line gal-line" role="tablist">
          {["usage", "machines", "tokens"].map((key) => (
            <button
              key={key}
              type="button"
              role="tab"
              className="tab"
              aria-selected={tab === key}
              onClick={() => setTab(key)}
            >
              {key}
            </button>
          ))}
        </div>
      </Row>
      <Row>
        <button
          type="button"
          className="toggle"
          aria-pressed={pressed}
          aria-label="Bell"
          onClick={() => setPressed(!pressed)}
        >
          <Bell className="icon" />
        </button>
        <button type="button" className="toggle toggle-outline" aria-pressed={false}>
          <Moon className="icon" />
          Outline
        </button>
        <button type="button" className="toggle toggle-sm" aria-pressed>
          Small
        </button>
      </Row>
    </Section>
  );
}

function Cards() {
  return (
    <Section title="Card · Item">
      <div className="gal-grid">
        <div className="card">
          <div className="card-head">
            <h3 className="card-title">build-1</h3>
            <p className="card-desc">Incus VM · Debian 13 · 4 sessions</p>
            <div className="card-action">
              <span className="badge badge-success">
                <span className="badge-dot" />
                Online
              </span>
            </div>
          </div>
          <div className="card-body">
            <div className="progress-row">
              <span className="progress-label">Disk</span>
              <span className="progress-value">62%</span>
              <Progress value={62} label="Disk" />
            </div>
          </div>
          <div className="card-foot">
            <button type="button" className="btn btn-outline">
              Open terminal
            </button>
            <button type="button" className="btn btn-ghost">
              Details
              <ArrowRight className="icon" />
            </button>
          </div>
        </div>
        <div className="card card-sm card-muted">
          <div className="card-head">
            <h3 className="card-title">Muted small card</h3>
            <p className="card-desc">Uses the small spacing scale.</p>
          </div>
          <div className="card-body">Content sits here.</div>
        </div>
        <div className="item-group">
          <a className="item" href="#item">
            <span className="item-media">
              <Server />
            </span>
            <span className="item-body">
              <span className="item-title">dev-box</span>
              <span className="item-desc">16 vCPU · 28 GB</span>
            </span>
            <span className="item-actions">
              <span className="badge">SSH</span>
            </span>
          </a>
          <a className="item" href="#item">
            <span className="item-media">
              <Server />
            </span>
            <span className="item-body">
              <span className="item-title">build-1</span>
              <span className="item-desc">Test VM in the apex-test project</span>
            </span>
          </a>
        </div>
        <div className="item item-outline">
          <Avatar name="Claude Max" size="sm" />
          <span className="item-body">
            <span className="item-title">Outlined item</span>
            <span className="item-desc">A single row with an outline.</span>
          </span>
          <span className="item-actions">
            <button type="button" className="btn btn-outline btn-xs">
              Action
            </button>
          </span>
        </div>
      </div>
    </Section>
  );
}

const ROWS = [
  { name: "Personal Max", five: 38, seven: 71, tone: "warning" as const },
  { name: "Team A", five: 92, seven: 64, tone: "destructive" as const },
  { name: "Spare", five: 4, seven: 12, tone: "primary" as const },
];

function Tables() {
  return (
    <Section title="Table">
      <div className="table-wrap">
        <div className="table-scroll">
          <table className="table">
            <thead>
              <tr>
                <th>Account</th>
                <th>5 hours</th>
                <th>7 days</th>
                <th data-align="end">Sessions</th>
              </tr>
            </thead>
            <tbody>
              {ROWS.map((row, index) => (
                <tr key={row.name}>
                  <td>
                    <span className="gal-cell">
                      <Avatar name={row.name} size="sm" />
                      {row.name}
                    </span>
                  </td>
                  <td className="gal-meter">
                    <Progress
                      value={row.five}
                      label="5 hours"
                      tone={row.five >= 90 ? "destructive" : row.five >= 75 ? "warning" : "primary"}
                    />
                  </td>
                  <td className="gal-meter">
                    <Progress value={row.seven} label="7 days" tone={row.tone} />
                  </td>
                  <td data-align="end">{index * 3 + 1}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="table-caption">3 accounts</div>
      </div>
    </Section>
  );
}

function Feedback() {
  return (
    <Section title="Progress · Skeleton · Spinner · Alert">
      <div className="gal-grid">
        <div className="gal-stack">
          <Progress value={25} label="Primary" />
          <Progress value={50} label="Success" tone="success" />
          <Progress value={80} label="Warning" tone="warning" size="lg" />
          <Progress value={95} label="Destructive" tone="destructive" />
          <Progress value={null} label="Indeterminate" size="sm" />
        </div>
        <div className="gal-stack">
          <div className="gal-cell">
            <div className="skeleton gal-sk-avatar" />
            <div className="gal-stack gal-fill">
              <div className="skeleton gal-sk-line" />
              <div className="skeleton gal-sk-line gal-sk-short" />
            </div>
          </div>
          <Row>
            <Spinner size="sm" />
            <Spinner />
            <Spinner size="lg" />
            <Spinner variant="ring" size="lg" label="Loading" />
            <Spinner size="xl" />
          </Row>
        </div>
      </div>
      <div className="gal-stack">
        <div className="alert">
          <Info />
          <div className="alert-title">Outline alert</div>
          <div className="alert-desc">The token on build-1 expires in 21 days.</div>
          <div className="alert-action">
            <button type="button" className="btn btn-outline btn-xs">
              Renew
            </button>
          </div>
        </div>
        <div className="alert alert-soft alert-success">
          <CircleCheck />
          <div className="alert-title">Account added</div>
          <div className="alert-desc">It will be measured the next time a hub tab is in front.</div>
        </div>
        <div className="alert alert-soft alert-warning">
          <AlertTriangle />
          <div className="alert-title">Near the 5-hour limit</div>
        </div>
        <div className="alert alert-soft alert-destructive">
          <AlertTriangle />
          <div className="alert-title">Could not measure</div>
          <div className="alert-desc">claude exited with code 1 after 120 seconds.</div>
        </div>
      </div>
    </Section>
  );
}

function Display() {
  return (
    <Section title="Empty · Kbd · Separator · Avatar">
      <div className="gal-grid">
        <div className="empty empty-muted empty-in">
          <div className="empty-head">
            <div className="empty-media">
              <Inbox />
            </div>
            <h3 className="empty-title">No sessions yet</h3>
            <p className="empty-desc">Start a session on a machine and it shows up here.</p>
          </div>
          <div className="empty-body">
            <button type="button" className="btn btn-primary">
              <Plus className="icon" />
              New session
            </button>
          </div>
        </div>
        <div className="empty empty-sm">
          <div className="empty-head">
            <div className="empty-media">
              <Search />
            </div>
            <h3 className="empty-title">Nothing matches</h3>
            <p className="empty-desc">Try another word.</p>
          </div>
        </div>
      </div>
      <Row>
        <span className="kbd-group">
          <span className="kbd">⇧</span>
          <span className="kbd">Tab</span>
        </span>
        <span className="kbd kbd-sm">Esc</span>
        <span className="kbd kbd-lg">Enter</span>
      </Row>
      <div className="separator">or continue with</div>
      <hr className="sep" />
      <Row>
        <Avatar name="Kit User" size="xs" />
        <Avatar name="Night Shift" size="sm" status="online" />
        <Avatar name="Build Bot" status="busy" />
        <Avatar name="Spare" size="lg" square />
        <Avatar name="Broken Image" size="xl" src="/missing.png" status="away" />
        <span className="sep sep-v gal-vsep" />
        <span className="muted">After a vertical separator</span>
      </Row>
    </Section>
  );
}

function Overlays() {
  const [dialog, setDialog] = useState(false);
  const [confirm, setConfirm] = useState(false);
  return (
    <Section title="Menu · Popover · Dialog">
      <Row>
        <Menu
          className="btn btn-outline"
          title="Actions"
          sections={[
            {
              key: "main",
              items: [
                {
                  key: "copy",
                  label: "Copy link",
                  icon: <Copy className="icon" />,
                  onSelect: () => undefined,
                },
                { key: "check", label: "Checked item", checked: true, onSelect: () => undefined },
                { key: "off", label: "Disabled item", disabled: true, onSelect: () => undefined },
              ],
            },
            {
              key: "danger",
              title: "Danger zone",
              items: [
                {
                  key: "delete",
                  label: "Delete session",
                  icon: <Trash2 className="icon" />,
                  danger: true,
                  onSelect: () => undefined,
                },
              ],
            },
          ]}
        >
          <Ellipsis className="icon" />
          Menu
        </Menu>
        <Popover
          className="btn btn-outline"
          panelClassName="popover"
          label="Popover"
          panel={() => (
            <>
              <p className="popover-title">Popover title</p>
              <p className="popover-desc">A small surface for extra details and quick actions.</p>
            </>
          )}
        >
          Popover
        </Popover>
        <button type="button" className="btn btn-outline" onClick={() => setDialog(true)}>
          Dialog
        </button>
        <button type="button" className="btn btn-destructive" onClick={() => setConfirm(true)}>
          Confirm dialog
        </button>
      </Row>
      {dialog ? (
        <Dialog
          title="Add account"
          closeLabel="Close"
          onClose={() => setDialog(false)}
          className="dialog-wide"
        >
          <div className="dialog-body gal-stack">
            <label className="field">
              <span>Name</span>
              <input className="input" placeholder="Personal Max" />
            </label>
            <div className="dialog-acts">
              <button type="button" className="btn btn-outline" onClick={() => setDialog(false)}>
                Cancel
              </button>
              <button type="button" className="btn btn-primary" onClick={() => setDialog(false)}>
                Continue
              </button>
            </div>
          </div>
        </Dialog>
      ) : null}
      {confirm ? (
        <ConfirmDialog
          title="Delete this account?"
          body="The hub forgets the account. Tokens on machines stay where they are."
          confirmLabel="Delete"
          cancelLabel="Cancel"
          danger
          onConfirm={() => setConfirm(false)}
          onCancel={() => setConfirm(false)}
        />
      ) : null}
    </Section>
  );
}

const REGIONS = [
  "Amsterdam",
  "Berlin",
  "Dubai",
  "Frankfurt",
  "Helsinki",
  "İstanbul",
  "İzmir",
  "Londra",
  "Madrid",
  "New York",
  "Paris",
  "Singapur",
  "Tokyo",
  "Varşova",
].map((label) => ({ label, value: label.toLocaleLowerCase("tr") }));

const HOSTS = [
  "dev-box",
  "build-1",
  "build-2",
  "gpu-node",
  "ci-runner",
  "staging-web",
  "staging-db",
  "backup-01",
].map((label) => ({ label, value: label }));

const MODELS = [
  { label: "Opus", value: "opus" },
  { label: "Sonnet", value: "sonnet" },
  { label: "Haiku", value: "haiku" },
  { label: "Fable", value: "fable" },
];

function wait(ms: number): Promise<string> {
  return new Promise((resolve) => setTimeout(() => resolve("build-1"), ms));
}

function Behaviour() {
  return (
    <Section title="Select · Combobox · Tooltip · Toast · Slider">
      <Row>
        <Select items={REGIONS}>
          <SelectTrigger className="gal-wide">
            <SelectValue placeholder="Region" />
          </SelectTrigger>
          <SelectContent>
            {REGIONS.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select items={MODELS} defaultValue="sonnet">
          <SelectTrigger size="sm">
            <SelectValue />
          </SelectTrigger>
          <SelectContent alignItemWithTrigger={false}>
            <SelectGroup>
              <SelectLabel>Current</SelectLabel>
              {MODELS.slice(0, 3).map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  <Server className="icon" />
                  {item.label}
                </SelectItem>
              ))}
            </SelectGroup>
            <SelectSeparator />
            <SelectItem value="fable" disabled>
              Fable
            </SelectItem>
          </SelectContent>
        </Select>
        <Combobox items={HOSTS} autoHighlight>
          <ComboboxInput
            className="gal-wide"
            placeholder="Find a machine…"
            openLabel="Open list"
            clearLabel="Clear"
          />
          <ComboboxContent>
            <ComboboxEmpty>No machine matches</ComboboxEmpty>
            <ComboboxList>
              {(item: (typeof HOSTS)[number]) => (
                <ComboboxItem key={item.value} value={item}>
                  {item.label}
                </ComboboxItem>
              )}
            </ComboboxList>
          </ComboboxContent>
        </Combobox>
      </Row>
      <Row>
        <TooltipProvider>
          <Tooltip>
            <TooltipTrigger className="btn btn-outline btn-icon" aria-label="Copy">
              <Copy className="icon" />
            </TooltipTrigger>
            <TooltipContent>Copy</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger className="btn btn-outline btn-icon" aria-label="Rename">
              <Pencil className="icon" />
            </TooltipTrigger>
            <TooltipContent arrow>Rename</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger className="btn btn-outline btn-icon" aria-label="Delete">
              <Trash2 className="icon" />
            </TooltipTrigger>
            <TooltipContent side="bottom" arrow>
              Delete the session and its worktree
            </TooltipContent>
          </Tooltip>
        </TooltipProvider>
      </Row>
      <Row>
        <button type="button" className="btn btn-outline" onClick={() => toast("Session renamed")}>
          Default
        </button>
        <button
          type="button"
          className="btn btn-outline"
          onClick={() => toast.success("Saved", { description: "build-1 picked up the change." })}
        >
          Success
        </button>
        <button
          type="button"
          className="btn btn-outline"
          onClick={() => toast.error("Connection lost", { description: "dev-box stopped answering." })}
        >
          Error
        </button>
        <button
          type="button"
          className="btn btn-outline"
          onClick={() =>
            toast.warning("Limit is close", {
              description: "The account has about ten minutes of usage left before the next one takes over.",
            })
          }
        >
          Warning
        </button>
        <button
          type="button"
          className="btn btn-outline"
          onClick={() => toast.info("New version", { action: { label: "Reload", onClick: () => undefined } })}
        >
          With action
        </button>
        <button
          type="button"
          className="btn btn-outline"
          onClick={() =>
            toast.promise(wait(1500), {
              loading: "Connecting…",
              success: (name) => `Connected to ${name}`,
              error: "Could not connect",
            })
          }
        >
          Promise
        </button>
      </Row>
      <div className="gal-sliders">
        <Slider defaultValue={40} thumbLabel="Volume">
          <div className="gal-slider-head">
            <SliderLabel>Volume</SliderLabel>
            <SliderValue />
          </div>
        </Slider>
        <Slider defaultValue={[20, 70]} thumbLabel="Range">
          <div className="gal-slider-head">
            <SliderLabel>Range</SliderLabel>
            <SliderValue />
          </div>
        </Slider>
        <Slider defaultValue={60} thumbLabel="Locked" size="sm" disabled>
          <div className="gal-slider-head">
            <SliderLabel>Locked</SliderLabel>
            <SliderValue />
          </div>
        </Slider>
      </div>
    </Section>
  );
}

export function Gallery() {
  const [dark, setDark] = useState(() => document.documentElement.classList.contains("dark"));
  return (
    <main className="gal">
      <header className="gal-head">
        <h1>apex-hub kit</h1>
        <button
          type="button"
          className="btn btn-outline"
          onClick={() => {
            document.documentElement.classList.toggle("dark", !dark);
            setDark(!dark);
          }}
        >
          {dark ? <Sun className="icon" /> : <Moon className="icon" />}
          {dark ? "Light" : "Dark"}
        </button>
      </header>
      <Buttons />
      <Badges />
      <Inputs />
      <Choices />
      <Cards />
      <Tables />
      <Feedback />
      <Display />
      <Overlays />
      <Behaviour />
      <Toaster closeLabel="Close" />
    </main>
  );
}
