import type { LucideIcon } from 'lucide-react';
import { NAV_SECTIONS } from './navConfig';

export type HelpTopic = {
  id: string;
  title: string;
  /** Permission key used with `canAccess`. Omit to show for every signed-in staff user. */
  permission?: string;
  /** Extra permission that also unlocks this topic (e.g. outage monitor for PPPoE staff). */
  altPermission?: string;
  modulePath?: string;
  keywords?: string[];
  what: string;
  how: string[];
};

export type HelpSection = {
  title: string;
  icon: LucideIcon;
  topics: HelpTopic[];
};

function sectionIcon(title: string): LucideIcon {
  const section = NAV_SECTIONS.find((s) => s.title === title);
  return section?.items[0]?.icon ?? NAV_SECTIONS[0].items[0].icon;
}

/**
 * Staff help catalog, grouped like the sidebar. Anchor `id`s are the deep-link
 * targets that page `(i)` buttons will use in later steps.
 */
export const HELP_SECTIONS: HelpSection[] = [
  {
    title: 'Overview',
    icon: sectionIcon('Overview'),
    topics: [
      {
        id: 'dashboard',
        title: 'Dashboard & Command Center',
        permission: 'dashboard',
        modulePath: '/',
        keywords: ['home', 'command center', 'mrr', 'traffic', 'ctrl k'],
        what: 'Licensed home screen for collections, aging, outages, and work that needs a person today. The classic dashboard (host CPU/RAM/disk, router status, sales, live traffic) stays one click away.',
        how: [
          'Open Dashboard from the sidebar. Unlicensed panels show System Overview instead of Command Center.',
          'On Command Center, press Ctrl/Cmd+K to open the command palette, or / to focus search.',
          'Use the classic dashboard toggle when you need host vitals and per-router graphs.',
        ],
      },
    ],
  },
  {
    title: 'Subscribers & Access',
    icon: sectionIcon('Subscribers & Access'),
    topics: [
      {
        id: 'pppoe',
        title: 'PPPoE Management',
        permission: 'pppoe',
        modulePath: '/pppoe',
        keywords: ['secrets', 'plans', 'expiry', 'usage', 'users'],
        what: 'Subscriber workspace for PPPoE secrets, billing plans, live sessions, usage, and fair-use alerts.',
        how: [
          'Create or edit a user, assign a billing plan and MikroTik profile, then save so the secret is written to the active router.',
          'Use Users, Offline, Active Connections, Profiles, Servers, Billing Plans, Usage, and Fair Use tabs.',
          'Record a payment or resend a pay link from the user row. Disable for non-payment follows the expiry protocol, not a silent delete.',
        ],
      },
      {
        id: 'expiry-recheck',
        title: 'Expiry recheck',
        permission: 'pppoe',
        modulePath: '/pppoe',
        keywords: ['recheck', 'grace', 'disable', 'restore', 'non-payment'],
        what: 'Applies billing expiry rules: mark overdue accounts, disable after grace, and restore paid accounts on the router.',
        how: [
          'From PPPoE (or IPoE), run Recheck expiry. The panel first previews accounts to expire, disable, or restore.',
          'Confirm to start a background job. Large batches poll progress so Cloudflare timeouts do not hide the result.',
          'If nothing is overdue, past grace, or waiting to restore, the panel reports that no actions were found.',
        ],
      },
      {
        id: 'mikrotik-sync',
        title: 'MikroTik sync',
        permission: 'pppoe',
        modulePath: '/pppoe',
        keywords: ['fetch', 'sync', 'profiles', 'secrets', 'router'],
        what: 'Pulls live PPPoE/IPoE secrets, profiles, and sessions from the selected MikroTik so the panel matches the router.',
        how: [
          'Select the target router in the top bar before syncing.',
          'Use Fetch from MikroTik on the subscriber page. Profiles and servers load from the same device.',
          'If the router is unreachable, the panel falls back to database records so you can still browse offline.',
        ],
      },
      {
        id: 'fair-use',
        title: 'Fair-use alerts',
        permission: 'pppoe',
        modulePath: '/pppoe?tab=fair-use',
        keywords: ['throttle', 'cap', 'usage', 'bandwidth'],
        what: 'Flags subscribers who stay near their plan cap and can optionally move them onto a throttle profile.',
        how: [
          'Open PPPoE → Fair Use. Set the cap percent, sustain minutes, and email/SMS notify flags.',
          'Enable auto-throttle only after you choose a MikroTik throttle profile that already exists on the router.',
          'Review open alerts and clear them after you have contacted the subscriber or the usage drops.',
        ],
      },
      {
        id: 'operations-desk',
        title: 'Operations desk',
        permission: 'pppoe',
        modulePath: '/ops',
        keywords: ['aging', 'nap', 'cgnat', 'receipts', 'subscriber'],
        what: 'One desk for the subscriber record, partial payments, official receipts, aging SMS, NAP dispatch, and CGNAT lookup.',
        how: [
          'Search a subscriber, then take a payment if your role can collect (sales, invoices, or finance).',
          'Aging lists overdue accounts for SMS. NAP dispatch and CGNAT/sessions help field and NOC lookups.',
          'Drawer close lives with deposits on Payment Links. Public area-outage notices are published from Outage Monitor.',
        ],
      },
      {
        id: 'ipoe',
        title: 'IPoE Management',
        permission: 'ipoe',
        modulePath: '/ipoe',
        keywords: ['dhcp', 'lease', 'rogue', 'mac', 'csv'],
        what: 'DHCP/IPoE subscribers: leases, pay links, CSV import, expiry recheck, and rogue MAC blocking.',
        how: [
          'Manage IPoE users the same way as PPPoE: plans, payments, and pay-link resend.',
          'Import or export CSV when onboarding a batch of leases.',
          'Open the Rogue MACs tab to review unknown devices and block them on the access router.',
        ],
      },
      {
        id: 'hotspot',
        title: 'Hotspot',
        permission: 'hotspot',
        modulePath: '/hotspot',
        keywords: ['voucher', 'guest', 'wifi'],
        what: 'Hotspot vouchers, user profiles, and guest Wi-Fi sessions on the selected MikroTik.',
        how: [
          'Select the hotspot router in the top bar, then generate vouchers for a plan (1 hour, 1 day, 1 week, 30 days).',
          'Watch active sessions and remove unused or abused vouchers.',
          'Keep voucher plans aligned with the hotspot user profiles on the router.',
        ],
      },
    ],
  },
  {
    title: 'Billing & Payments',
    icon: sectionIcon('Billing & Payments'),
    topics: [
      {
        id: 'sales',
        title: 'Sales Report',
        permission: 'sales',
        modulePath: '/sales',
        keywords: ['collections', 'cashier', 'daily'],
        what: 'Daily and period collections with charts for cashiers and owners.',
        how: [
          'Filter by date range and review posted payments.',
          'Print or export the period when you close a cashier shift.',
          'Cancel a payment only when you intend to restore the invoice balance and roll back months that payment added.',
        ],
      },
      {
        id: 'invoices',
        title: 'Invoices & AR',
        permission: 'invoices',
        modulePath: '/invoices',
        keywords: ['receivable', 'aging', 'print', 'invoice'],
        what: 'Accounts receivable and printable invoices tied to subscribers.',
        how: [
          'Filter open, overdue, paid, or void invoices. Aging buckets show 1–30, 31–60, and 61+ days.',
          'Print an invoice or receipt from the row actions.',
          'Renewals keep the subscriber’s day-of-month; posting a payment extends the due date from that cycle.',
        ],
      },
      {
        id: 'finance',
        title: 'Finance & MRR',
        permission: 'finance',
        modulePath: '/finance',
        keywords: ['mrr', 'expenses', 'cashflow'],
        what: 'Projected monthly recurring revenue, income, expenses, and printable finance snapshots.',
        how: [
          'Review MRR against collections and outstanding AR.',
          'Record expenses in the ledger so owner snapshots stay accurate.',
          'Print the finance snapshot for a period when you report to owners.',
        ],
      },
      {
        id: 'payment-links',
        title: 'Payment Links',
        permission: 'sales',
        modulePath: '/pay-portal',
        keywords: ['pay portal', 'proof', 'resend', 'merchant', 'cashier close'],
        what: 'Public 15-day pay links, proof review, merchant deposits, cashier close, and portal setup.',
        how: [
          'Create or resend a link for a near-expiry subscriber (resend is offered within 10 days of expiry).',
          'Approve or reject uploaded GCash/Maya/cash proofs. Manual wallet proof always needs staff approval.',
          'Use Merchant deposits and Cashier close at the end of a shift. Portal setup controls what subscribers see on /pay/…',
        ],
      },
      {
        id: 'paymongo',
        title: 'PayMongo checkout',
        permission: 'sales',
        modulePath: '/pay-portal',
        keywords: ['gcash', 'maya', 'qrph', 'webhook', 'online'],
        what: 'Hosted PayMongo checkout (GCash, Maya, QR Ph) that can activate a subscriber as soon as the webhook confirms payment.',
        how: [
          'On Payment Links → Portal setup, save the PayMongo keys and enable only the methods your PayMongo account is approved for.',
          'With PayMongo on, you can hide duplicate manual wallet options and keep Cash if merchants still collect.',
          'Subscribers can still pay online while a proof is under review. Prefer PayMongo when you want instant activation.',
        ],
      },
      {
        id: 'portal-accounts',
        title: 'Subscriber portal accounts',
        permission: 'portal',
        modulePath: '/subscriber-portal',
        keywords: ['portal', 'password', 'account number'],
        what: 'Staff admin for /portal logins. Accounts use the subscriber account number and phone; the subscriber sets a password after first login.',
        how: [
          'Enable portal access for a PPPoE/IPoE user to create the login.',
          'Reset a portal password from this page if the subscriber is locked out.',
          'Share /portal (or the Android portal app) so subscribers can see balance, pay, and open tickets.',
        ],
      },
      {
        id: 'portal-extensions',
        title: 'Portal service extensions',
        permission: 'portal',
        modulePath: '/subscriber-portal',
        keywords: ['extension', 'grace', 'due date'],
        what: 'Subscribers can request a short due-date extension from the portal. Staff approve or deny those requests here.',
        how: [
          'Open Subscriber Portal and review pending extension requests.',
          'Approving moves the due date; it does not clear the unpaid balance.',
          'Respect the extension cap. After the last allowed extension, the subscriber must pay to keep service.',
        ],
      },
      {
        id: 'portal-proration',
        title: 'Portal plan-change proration',
        permission: 'portal',
        modulePath: '/subscriber-portal',
        keywords: ['plan change', 'proration', 'upgrade'],
        what: 'Subscribers request plan changes from /portal. Accepting applies the new plan and replaces open invoices with a 30-day proration.',
        how: [
          'Review Plan change requests on Subscriber Portal.',
          'Accepting charges consumed days at the old rate plus remaining days at the new rate.',
          'Reject with a note if the requested plan is not available on that router or NAP.',
        ],
      },
      {
        id: 'notifications',
        title: 'Notifications',
        permission: 'notifications',
        modulePath: '/notifications',
        keywords: ['sms', 'email', 'smtp', 'reminder', 'dunning'],
        what: 'Email and SMS templates for expiry, payment, portal, fair-use, outage, and dunning messages.',
        how: [
          'Configure SMTP and the SMS gateway, then send a test before enabling automation.',
          'Use Reminders & Auto-disable to schedule expiry notices. Keep templates short enough for SMS.',
          'Check delivery logs on System Logs if a subscriber says they did not receive a message.',
        ],
      },
    ],
  },
  {
    title: 'Field Operations',
    icon: sectionIcon('Field Operations'),
    topics: [
      {
        id: 'job-orders',
        title: 'Job Orders',
        permission: 'job-orders',
        modulePath: '/job-orders',
        keywords: ['install', 'repair', 'technician', 'ticket'],
        what: 'Install, repair, follow-up, and disconnect tickets for field technicians.',
        how: [
          'Create a job with type, subscriber, and NAP notes. Assign it to a technician.',
          'Technicians update status: Open → In Progress → Follow-up or Completed.',
          'Close the job only after the CPE is online and the subscriber record is updated.',
        ],
      },
      {
        id: 'inventory',
        title: 'Stock & Inventory',
        permission: 'inventory',
        modulePath: '/inventory',
        keywords: ['onu', 'fiber', 'stock', 'materials'],
        what: 'Fiber, ONU, and materials on hand for jobs and installs.',
        how: [
          'Keep ONU serials and cable quantities current before dispatching a job.',
          'Issue stock against a job order so remaining quantity stays honest.',
          'Watch Low Stock and Out of Stock badges before a large install batch.',
        ],
      },
      {
        id: 'tech-tools',
        title: 'Tech Tools',
        permission: 'tech-tools',
        modulePath: '/tech-tools',
        keywords: ['splitter', 'optical', 'budget', 'dbm'],
        what: 'Splitter loss tables and optical-budget calculators for outdoor teams.',
        how: [
          'Look up FBT, PLC, or FBTC splitter loss before splicing a NAP.',
          'Use the optical budget panel to estimate ONU receive power along the feeder and NAP chain.',
          'Save splitter models the field team actually uses so later jobs reuse the same numbers.',
        ],
      },
    ],
  },
  {
    title: 'Network & Infrastructure',
    icon: sectionIcon('Network & Infrastructure'),
    topics: [
      {
        id: 'network-routers',
        title: 'Network routers',
        permission: 'network',
        modulePath: '/network?tab=routers',
        keywords: ['mikrotik', 'credentials', 'api', 'wan', 'firewall'],
        what: 'MikroTik router inventory, API credentials, and live WAN, firewall, routes, and VLAN views.',
        how: [
          'Add each router with host, API user, and password. Probe until status is online.',
          'Select the active router in the top bar before opening WAN, Firewall, or Routes tabs.',
          'Live tabs read the device directly. If credentials are missing, those tabs stay empty rather than showing sample data.',
        ],
      },
      {
        id: 'olts',
        title: 'OLTs',
        permission: 'network',
        modulePath: '/network?tab=olt',
        keywords: ['onu', 'pon', 'optical'],
        what: 'OLT inventory and ONU/subscriber matching for fiber plants.',
        how: [
          'Add an OLT with a management host or web URL so the panel can probe it.',
          'Open ONUs / subscribers to match optical terminals to billing accounts.',
          'An OLT without an address can be stored, but ONU reads stay unavailable until a host is set.',
        ],
      },
      {
        id: 'topology',
        title: 'Topology',
        permission: 'map',
        modulePath: '/map',
        keywords: ['map', 'nap', 'cable', 'onu'],
        what: 'OLT → NAP → ONU map with online/offline cable colors and weather overlays.',
        how: [
          'Place NAPs and clients, then draw cables so outages are visible on the plant.',
          'Use weather overlays when planning outdoor work.',
          'Click a client pin to jump to the subscriber record.',
        ],
      },
      {
        id: 'terminal',
        title: 'Network Terminal',
        permission: 'terminal',
        modulePath: '/terminal',
        keywords: ['ssh', 'console', 'cli'],
        what: 'In-browser SSH session to routers or NOC devices. MikroTik routers can fall back to API/demo when SSH is unavailable.',
        how: [
          'Pick a device that has SSH credentials saved.',
          'Use the terminal for short diagnostics; save lasting config changes through the proper Network tools.',
          'NOC device SSH sessions open here with that device already selected.',
        ],
      },
      {
        id: 'tr069',
        title: 'CPE / TR-069',
        permission: 'network',
        modulePath: '/cpe-tr069',
        keywords: ['genieacs', 'cpe', 'cwmp', 'wifi', 'ont'],
        what: 'Manage customer Huawei and other TR-069 CPEs through GenieACS. MikroTik stays the access server; ACS configures the CPE over CWMP.',
        how: [
          'Enable GenieACS in System Settings → TR-069, then open CPE / TR-069.',
          'Link a CPE to a subscriber so install jobs can autolink and push provisioning tags.',
          'Change Wi-Fi SSID or password from the device panel, then wait for the next inform or refresh.',
        ],
      },
      {
        id: 'tr069-telemetry',
        title: 'TR-069 telemetry',
        permission: 'network',
        modulePath: '/cpe-tr069',
        keywords: ['optical', 'rx', 'wan', 'hosts', 'refresh', 'inform'],
        what: 'Per-CPE telemetry: device info, WAN, Wi-Fi radios, optical Rx/Tx, and LAN hosts pulled from GenieACS.',
        how: [
          'Open a CPE. If the view is sparse, GenieACS only has the last inform — use Refresh or Fetch all parameters.',
          'Check Rx optical power before dispatching a repair. Missing values mean the CPE did not report that path.',
          'After a parameter push, poll until the new value appears; CWMP writes are not instant.',
        ],
      },
      {
        id: 'ai-scripting',
        title: 'AI Scripting',
        permission: 'ai',
        modulePath: '/ai-scripting',
        keywords: ['routeros', 'script', 'claude', 'grok'],
        what: 'Generate and review RouterOS scripts with Claude (Anthropic) or Grok / Cursor (xAI and OpenAI-compatible gateways).',
        how: [
          'Save API keys on the Setup tab before generating.',
          'Describe the change, review the script, then apply it on the router yourself or through Network tools.',
          'Keep history so you can reuse a known-good script.',
        ],
      },
      {
        id: 'files',
        title: 'Mikrotik Files',
        permission: 'files',
        modulePath: '/files',
        keywords: ['backup', 'rsc', 'router files'],
        what: 'Browse and manage files stored on the connected MikroTik.',
        how: [
          'Select the router in the top bar, then list files.',
          'Download backups before upgrades. Upload only files you intend the router to keep.',
        ],
      },
    ],
  },
  {
    title: 'Remote Access',
    icon: sectionIcon('Remote Access'),
    topics: [
      {
        id: 'twingate',
        title: 'Twingate',
        permission: 'twingate',
        modulePath: '/twingate',
        keywords: ['ztna', 'remote', 'olt'],
        what: 'Zero-trust remote access so the panel can reach OLTs and devices on other subnets without exposing the LAN.',
        how: [
          'Install the connector, authenticate, and confirm the resource is reachable.',
          'Use Twingate for staff/device access. It is separate from the public Cloudflare pay portal.',
        ],
      },
      {
        id: 'zerotier',
        title: 'ZeroTier',
        permission: 'zerotier',
        modulePath: '/zerotier',
        keywords: ['overlay', 'vpn', 'network id'],
        what: 'Overlay network for routers and technicians.',
        how: [
          'Save the controller token and network ID, then authorize members.',
          'Confirm the panel host and routers share the same ZeroTier network before relying on overlay IPs.',
        ],
      },
      {
        id: 'cloudflare',
        title: 'Cloudflare Tunnel',
        permission: 'settings',
        modulePath: '/cloudflare',
        keywords: ['tunnel', 'public url', 'pay portal', 'nginx'],
        what: 'Publishes public pay links (and staff login when nginx is in full-panel mode) without opening inbound ports.',
        how: [
          'Paste the tunnel token, start the tunnel, and confirm the public hostname.',
          'Copy the public pay URL for subscribers. Keep the LAN admin login for on-site staff.',
          'If the tunnel is down, local LAN access still works; public /pay links will not.',
        ],
      },
    ],
  },
  {
    title: 'Monitoring',
    icon: sectionIcon('Monitoring'),
    topics: [
      {
        id: 'noc',
        title: 'NOC Suite',
        permission: 'noc',
        modulePath: '/noc',
        keywords: ['probe', 'uptime', 'latency', 'device'],
        what: '5-minute uptime health for custom hosts, linked routers, and OLTs.',
        how: [
          'Add devices with a probe target. Watch up/down state and latency.',
          'Open SSH from a NOC device to land in Network Terminal with that device selected.',
        ],
      },
      {
        id: 'status-hub',
        title: 'Status Hub',
        permission: 'uptime',
        modulePath: '/status-hub',
        keywords: ['services', 'backbone', 'uptime', 'philippines'],
        what: 'Service feeds, backbone health, and global / Asia / Philippines reachability in one place.',
        how: [
          'Review Services, Uplink, and Uptime tabs during an incident.',
          'Add custom monitors for upstream portals your NOC actually depends on.',
        ],
      },
      {
        id: 'outage-monitor',
        title: 'Outage Monitor',
        permission: 'uptime',
        altPermission: 'pppoe',
        modulePath: '/outage-monitor',
        keywords: ['mass offline', 'area', 'publish'],
        what: 'Correlates mass offline events and publishes public area-outage notices.',
        how: [
          'Watch clustered offline subscribers by NAP or area.',
          'Publish an area status notice when customers need a public update. Operations Desk points here for that job.',
          'Staff with PPPoE access can open this page even without the uptime permission.',
        ],
      },
      {
        id: 'logs',
        title: 'System Logs',
        permission: 'logs',
        modulePath: '/logs',
        keywords: ['audit', 'sms', 'email', 'router logs'],
        what: 'Panel, router, web server, email, and SMS delivery logs.',
        how: [
          'Filter by source when tracing a failed payment notice or router sync.',
          'Refresh after a send so the latest delivery result appears.',
        ],
      },
    ],
  },
  {
    title: 'System',
    icon: sectionIcon('System'),
    topics: [
      {
        id: 'company',
        title: 'Company',
        permission: 'company',
        modulePath: '/company',
        keywords: ['branding', 'logo', 'receipt'],
        what: 'Business name, logo, and contact details used on receipts, invoices, and the login screen.',
        how: [
          'Set the company name and logo before printing receipts for customers.',
          'Keep phone and address current so pay links and notices show the right ISP identity.',
        ],
      },
      {
        id: 'system-settings',
        title: 'System Settings',
        permission: 'settings',
        modulePath: '/settings',
        keywords: ['theme', 'currency', 'timezone', '2fa', 'acs', 'android'],
        what: 'Panel preferences: currency, theme, AI keys, timezone, account security, GenieACS, and Android app links.',
        how: [
          'Set timezone and currency first so due dates and peso amounts match the business.',
          'Use Account & Security for password and optional 2FA.',
          'TR-069 / GenieACS settings belong here; day-to-day CPE work is on CPE / TR-069.',
        ],
      },
      {
        id: 'backup-restore',
        title: 'Backup & restore',
        permission: 'settings',
        modulePath: '/settings?tab=database',
        keywords: ['sqlite', 'backup', 'restore', 'database'],
        what: 'SQLite backups, selective category exports, auto-backup, and restore for the panel database.',
        how: [
          'Create a full backup before upgrades or bulk imports. Download a copy off the appliance.',
          'Restore replaces matching data. Confirm you have a current backup before uploading a .db file.',
          'Selective restore replaces only the chosen categories. Auto-backup can run on a schedule.',
        ],
      },
      {
        id: 'hub-edge-sync',
        title: 'Hub / edge sync',
        permission: 'settings',
        modulePath: '/settings?tab=sync',
        keywords: ['local pc', 'hub', 'edge', 'offline', 'sync token'],
        what: 'Keeps a central Hub and branch Edge PCs on the same billing database. Offline PCs keep working and flush queued changes later.',
        how: [
          'Set the central server role to Hub and each branch PC to Edge, with the same sync token.',
          'While an Edge PC is offline it uses its local database. Coming online flushes the queue and pulls the latest hub data.',
          'Standalone is the default when you only run one panel.',
        ],
      },
      {
        id: 'panel-roles',
        title: 'Panel Roles',
        permission: 'roles',
        modulePath: '/roles',
        keywords: ['permissions', 'technician', 'viewer', 'merchant', 'readonly'],
        what: 'Staff users with role-based menu permissions, including read-only viewers and merchant portal partners.',
        how: [
          'Give each staff account only the menus they need. Technicians typically land on Job Orders; NOC users land on NOC Suite.',
          'Read-only / viewer accounts can browse but cannot save. Unlicensed panels are also read-only.',
          'Merchant partners sign in at /merchant with email; the initial password is their mobile number.',
        ],
      },
      {
        id: 'updater',
        title: 'Updater',
        permission: 'updater',
        modulePath: '/updater',
        keywords: ['github', 'upgrade', 'release'],
        what: 'Pulls the latest panel build from GitHub onto the appliance.',
        how: [
          'Take a database backup first.',
          'Check the available version, then run the update and wait for the panel to come back.',
          'Reload the browser after the updater finishes so the new UI assets load.',
        ],
      },
      {
        id: 'license',
        title: 'License',
        permission: 'license',
        modulePath: '/license',
        keywords: ['hwid', 'activate', 'write access'],
        what: 'Hardware-bound license activation. Until a valid key is applied, every menu is visible but the panel stays read-only.',
        how: [
          'Copy the Hardware ID and send it to your vendor.',
          'Paste the duration-bound key and activate. Write access unlocks after a successful activation.',
          'If activation fails, confirm the key matches this machine’s Hardware ID and has not expired.',
        ],
      },
    ],
  },
];

export const HELP_TOPIC_IDS = HELP_SECTIONS.flatMap((s) => s.topics.map((t) => t.id));

export function topicVisible(
  topic: HelpTopic,
  canAccess: (permission: string) => boolean
): boolean {
  if (!topic.permission) return true;
  if (canAccess(topic.permission)) return true;
  if (topic.altPermission && canAccess(topic.altPermission)) return true;
  return false;
}

export function topicMatchesQuery(topic: HelpTopic, sectionTitle: string, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const hay = [
    topic.id,
    topic.title,
    topic.what,
    sectionTitle,
    ...(topic.how || []),
    ...(topic.keywords || []),
  ]
    .join(' ')
    .toLowerCase();
  return hay.includes(q);
}
