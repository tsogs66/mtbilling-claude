import type { LucideIcon } from 'lucide-react';
import { NAV_SECTIONS } from './navConfig';

export type HelpTopic = {
  id: string;
  title: string;
  /** Permission key used with `canAccess`. Omit to show for every signed-in staff user. */
  permission?: string;
  /** Extra permission that also unlocks this topic (e.g. outage monitor for PPPoE staff). */
  altPermission?: string;
  /** Additional permissions that also unlock this topic. */
  altPermissions?: string[];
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
          'Command Center saved views keep the lens, filters, queue tab, and runway window. The page URL also carries them so a view can be shared.',
          'When cached ONU health shows unhealthy, needs-attention, or offline ONUs, a warning strip above the KPI row links into the filtered optical health list.',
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
          'Billing plan names live only in this panel and in the PPP secret comment. They point at an existing /ppp/profile and are never created on the router.',
          'Bulk plan change updates the panel plan, secret comment, and MikroTik profile, then disables each secret for 2 seconds so active sessions pick up the new plan.',
          'Bulk MikroTik profile change updates /ppp/secret only. Billing plan and comment stay the same. Sessions are bounced for 2 seconds the same way.',
          'After a payment on an expired or non-payment account, MikroTik disables the secret for 2 seconds then enables it to refresh the live session.',
          'Usage sampling: the first sample sets a baseline from each <pppoe-*> interface; later samples accumulate download and upload. The Services tab is a DNS cache popularity snapshot, not bytes per website.',
          'CSV import row numbers match the file with the header excluded (row 1 is the first data row).',
          'Filter Users by optical RX: All, Weak & Critical, Critical, or Unknown. Poll OLTs refreshes the cached readings when your role can write network or tech-tools.',
        ],
      },
      {
        id: 'optical-rx',
        title: 'Optical RX signal badges',
        permission: 'pppoe',
        altPermission: 'ipoe',
        altPermissions: ['network', 'tech-tools', 'map'],
        modulePath: '/pppoe',
        keywords: ['optical', 'rx', 'dbm', 'olt', 'tr-069', 'poll', 'stale', 'cache'],
        what: 'Cached ONU receive-power badges on subscriber lists, NAP Boxes, Clients Map, Command Center, and Operations Desk.',
        how: [
          'Healthy RX is about −8 to −27 dBm. Weaker than −27 dBm is warning; weaker than −30 dBm (or a positive reading) is critical. A missing reading shows as Unknown.',
          'The badge source is OLT when a cached ONU poll matched the subscriber, otherwise TR-069 from the linked CPE. Hover a badge for the reading, source, and age.',
          'A dashed badge means the last reading is stale — typically kept after an ONU reboot until the next successful poll.',
          'List pages read the shared optical cache only. Optical cache age shows how fresh those badges are. Writable network or tech-tools staff can use Poll OLTs to refresh every configured OLT; a short cooldown returns if you poll again too soon.',
        ],
      },
      {
        id: 'subscriber-drawer',
        title: 'Subscriber Info Drawer',
        permission: 'pppoe',
        altPermission: 'ipoe',
        altPermissions: ['network', 'tech-tools', 'map'],
        modulePath: '/pppoe',
        keywords: ['drawer', 'subscriber', 'onu', 'olt', 'tr-069', 'optical'],
        what: 'Side panel (bottom sheet on phones) with billing, live session, NAP, OLT, TR-069, and optical details for one subscriber.',
        how: [
          'Open it from a subscriber name, the eye action, a NAP row, a map client, or Command Center.',
          'Refresh pulls live OLT / network data when your role is allowed. List badges themselves stay cache-only.',
          'If several ONUs match the same MAC or serial, the drawer reports an ambiguous OLT match and disables OLT reboot until the CPE MAC or ONU serial is unique.',
        ],
      },
      {
        id: 'onu-reboot',
        title: 'ONU Reboot (TR-069 & OLT)',
        permission: 'network',
        altPermission: 'tech-tools',
        modulePath: '/ops',
        keywords: ['reboot', 'onu', 'tr-069', 'olt', 'cooldown', 'rbac'],
        what: 'Reboot a subscriber ONU from TR-069 when a CPE is linked, or from the OLT when exactly one ONU matches the subscriber MAC.',
        how: [
          'Reboot controls appear only for writable staff with network or tech-tools permission. Read-only and unlicensed sessions cannot reboot.',
          'TR-069 reboot talks to the linked CPE. OLT reboot is MAC-verified and refused when the ONU match is missing or ambiguous.',
          'On Operations Desk, Reboot CPE (TR-069) is the GenieACS CPE action. Reboot ONU in the network panel can use TR-069 or a verified OLT path.',
          'Each ONU reboot starts a 60-second safety cooldown. A second attempt during that window is rejected until the wait ends.',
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
          'Grace is counted from each account’s due date. Within grace the PPP profile switches to non-payment; past grace the secret is disabled; a later due-date extension restores the plan profile.',
          'Recheck does not send expiry-reminder or non-payment SMS/email. Notifications come from Notification settings and when an account is disabled after grace.',
          'Execute still refreshes MikroTik grace/disable schedules even when no accounts need a profile change.',
          'IPoE recheck marks overdue leases non-payment and blocks leases past grace on the DHCP server.',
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
          'After bulk plan or profile changes, each secret is disabled for 2 seconds and enabled again so the live session uses the new profile.',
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
          'Drawer close lives with deposits on Payment Links. Daily collections are on Sales Report and Finance. Public area-outage notices are published from Outage Monitor.',
          'Extending months on a partial payment settles open invoices, restores the MikroTik profile, and re-arms expiry for the new due date.',
          'Reboot CPE (TR-069) restarts the linked CPE. Reboot ONU in the network panel is the MAC-verified OLT or TR-069 ONU path.',
          'The official receipt series is per site and is not shared by hub/edge sync.',
          'CGNAT paste format: 2026-10-23T01:00:00Z 10.0.0.5:1234 203.0.113.8:54321 tcp',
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
          'IPoE billing plans are stored separately from PPPoE plans.',
          'Rogue MAC scan compares live DHCP leases against known IPoE panel MACs and trusted entries. Unknown hardware can be blocked on the router.',
          'Filter leases by optical RX: All, Weak & Critical, Critical, or Unknown.',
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
          'Create or resend a link for a near-expiry subscriber (resend is offered within 10 days of expiry). Fresh links last 15 days.',
          'Approve or reject uploaded GCash/Maya/cash proofs. Manual wallet proof always needs staff approval. Approve restores internet when needed.',
          'Collectors on LAN/VPN use this panel’s LAN IP. Internet subscribers use Cloudflare Tunnel or DynDNS. Staff admin login stays on the LAN IP.',
          'Entries tagged Portal were opened by the subscriber. QR photos and cash merchants live under Subscriber Portal → Payments.',
          'Merchant cash collections are remitted with deposit proof or PayMongo. Online / PayMongo subscriber payments settle to the ISP and are not queued.',
          'Merchant deposits lists pending, accepted, rejected, and awaiting-payment remittances. Rejected rows keep the staff reason.',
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
          'On Payment Links → Portal setup, save the PayMongo keys and enable only the methods your PayMongo account is approved for. Leave secret fields blank to keep the saved value.',
          'Payment confirms via webhook and activates the subscriber automatically. Copy the webhook URL into the PayMongo dashboard.',
          'With PayMongo on, hide duplicate manual GCash/Maya QR proof and keep Cash for merchant walk-ins.',
          'Test connection creates a ₱10 checkout against the saved key and ticked methods — the same call as the subscriber Pay online button. Nothing is charged.',
          'Subscribers can still pay online while a proof is under review. Prefer PayMongo when you want instant activation. Manual wallet proof still requires staff approval.',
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
          'Enable portal access for a PPPoE/IPoE user to create the login. Default login is account number + phone. After first login they can keep it or set a new password.',
          'Reset a portal password from this page if the subscriber is locked out. Manage contacts in PPPoE.',
          'Portal page settings appear on the public /portal login. Company name and pay numbers still come from Company settings.',
          'Portal link is used in SMS as {portal_url}. Leave blank to auto-detect from Public URL / Cloudflare. Prefer without https://. Session length is 1–90 days.',
          'PANORTH Android app: subscribers are prompted when the published build number is higher than the installed APK. Installing replaces the app in place. Set version code to 0 to disable update prompts.',
          'Portal theme changes the look of /portal. Share /portal (or the Android portal app) so subscribers can see balance, pay, and open tickets.',
          'Subscribers sign in with account number and password. First login can keep the phone-number password or set a new one. Forgot-password sends a temporary password by SMS.',
          'Payment history lists official receipts plus pending or rejected proofs. Failed loads show Retry instead of “No payments yet”.',
          '/portal shows cache-only connection and optical health (RX, Healthy / Needs Attention / Unhealthy / Offline). Refresh never live-polls OLTs on page load.',
          'Active outage notices pin to the top of /portal. Notices sent to selected subscribers stay limited to those accounts.',
          'Self-service ONU reboot is off by default. When enabled, subscribers confirm before reboot; billing-disabled, suspended, and inactive lines stay blocked.',
        ],
      },
      {
        id: 'merchant-portal',
        title: 'Merchant portal',
        permission: 'roles',
        altPermission: 'sales',
        modulePath: '/merchant',
        keywords: ['merchant', 'cashier', 'shift', 'offline', 'remittance', 'queue'],
        what: 'Partner cash and online collections at /merchant, with shift summaries, remittance history, and a per-account offline queue.',
        how: [
          'Create merchant logins under Panel Roles. Partners sign in with email; the initial password is their mobile number and must be changed before collecting.',
          'Search shows each subscriber’s open balance. Cash collections activate immediately and stay in the remittance queue until deposit proof or PayMongo is accepted.',
          'Shift collection summary totals cash and online for a date range and exports CSV. Transaction count is the paid collections in that window.',
          'Remittance history includes rejected deposits and the staff reason. Abandoned PayMongo remittances can be resumed or cancelled so cash returns to the open queue.',
          'The offline queue is scoped to the signed-in merchant. Retry posts one item; Discard drops it. Switching merchant logins never flushes another account’s queue.',
          'Deleting a merchant is blocked while unremitted cash remains. Remit or cancel those collections first.',
        ],
      },
      {
        id: 'portal-extensions',
        title: 'Portal service extensions',
        permission: 'portal',
        modulePath: '/subscriber-portal',
        keywords: ['extension', 'grace', 'due date'],
        what: 'Subscribers can request a short due-date extension from the portal. Staff approve or deny leftover requests here.',
        how: [
          'New requests are approved automatically: 3 days each, up to 3 times until the subscriber pays.',
          'After the third extension, an unpaid account goes non-payment and is disabled.',
          'Only requests left over from before that rule appear on Subscriber Portal. Accept grants the days you enter (at most 3, and never more than they asked). The 3-use limit still applies.',
          'Approving moves the due date; it does not clear the unpaid balance.',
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
          'One policy covers expiry reminders, the non-payment grace window, auto-disable, and past-due dunning SMS. One scheduler runs them together about every 5 minutes.',
          'SMS/email are sent for expiry reminders and when the account is disabled — not when it first moves to the non-payment profile during grace or Recheck expiry.',
          'Dunning warn days are comma-separated (0 = due today). The disconnect day is named in the SMS; grace hours is when the account is actually disabled. Send a batch immediately from Operations Desk → Aging.',
          'Configure SMTP to deliver email. Leave SMTP empty to keep messages in simulated mode. Send a test before enabling automation.',
          'SMSGate uses a free Android phone as the gateway (Cloud or Local Server). Local mode needs the phone IP on the same LAN. Semaphore sender name must be approved on the account. iSMS is bulksms.com.ph.',
          'On Send, tick NAP boxes to select everyone on them, then untick anyone who should be skipped. Keep templates short enough for SMS. Check delivery logs on System Logs if a subscriber says they did not receive a message.',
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
          'Splitter loss rows are typical reference values. Verify against the hardware datasheet for precision-critical budgets. Every row is editable.',
          'Available NAPs are splitter capacity minus assigned clients, computed from the live topology and sorted by most free ports first.',
          'Topology lookup walks OLT PON → fiber spans → FBT trunk or tap, or a PLC cassette. A box with no splitter is a direct connection (0 dB splitter loss). Downstream fiber is 1490 nm; the upstream estimate uses 1310 nm.',
          'Optical budget counts connectors and splices on the span once. Splitter insertion loss is the reference value only. A direct OLT-to-NAP link and an end-of-line PLC cassette both compute with no splitter error.',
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
          'Leave the API password blank on edit to keep the saved value.',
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
          'The OLT name is the same record as the Topology map pin. Saving the pin updates this record; map coordinates stay where the map left them.',
          'OLT web address reads per-ONU optical power when SNMP is unavailable, and defaults to the management host. If that UI is behind Cloudflare Access, paste a Zero Trust service token so the panel can still read ONUs.',
          'ONU Rx is graded against thresholds the OLT reports. Subscribers match on CPE MAC, ONU serial, or live PPPoE caller-id; ⊂ marks a last-digit match and ± a near one.',
          'Poll OLTs on NAP Boxes or PPPoE refreshes the shared optical cache used by list badges. The on-demand poll has a short cooldown.',
          'SNMP discover only reads the OLT. It does not change configuration. Send the OID table if the per-ONU poller needs wiring to the right columns.',
        ],
      },
      {
        id: 'naps',
        title: 'NAP Boxes',
        permission: 'network',
        altPermission: 'map',
        altPermissions: ['tech-tools', 'pppoe'],
        modulePath: '/naps',
        keywords: ['nap', 'plc', 'splitter', 'onu', 'optical', 'rx'],
        what: 'NAP boxes grouped with the subscribers on each PLC port, cached optical RX, and unassigned accounts.',
        how: [
          'Open NAP Boxes from Network. The page loads every box in one request, using cached ONU RX only.',
          'Search by NAP name or code, OLT, PON port, or subscriber name, username, phone, MAC, or ONU serial.',
          'Filter to offline subscribers or weak/critical RX, then tap a row to open the subscriber drawer.',
          'Optical cache age shows how fresh the RX badges are. Writable network or tech-tools staff can Poll OLTs to refresh the cache.',
          'Use the map link on a box that has coordinates to jump to that NAP on Topology.',
        ],
      },
      {
        id: 'optical-health',
        title: 'ONU Optical Health',
        permission: 'network',
        altPermission: 'map',
        altPermissions: ['tech-tools', 'pppoe'],
        modulePath: '/optical-health',
        keywords: ['optical', 'onu', 'rx', 'olt', 'pon', 'nap', 'unhealthy', 'offline', 'csv', 'warning'],
        what: 'Cross-OLT ONU health from the last cached optical poll, including unmatched ONUs and billable subscribers with no matched ONU. Command Center and the classic dashboard show a compact warning strip when cached plant needs attention.',
        how: [
          'Open ONU Optical Health from Network. The page reads the shared optical cache only and never waits on a live OLT poll.',
          'Healthy means the ONU is online with in-range RX. Needs Attention is weak RX or a stale reading. Unhealthy is critical RX. Offline is an ONU that is down. Unknown is a missing or ungraded reading.',
          'ONU online/offline is kept separate from PPPoE or IPoE session state, so a billing-disabled account is not misread as a fiber cut.',
          'Filter by OLT, PON port, NAP box, Below Standard RX, or unmatched ONUs. Tap a health card or use a shared link such as ?health=unhealthy.',
          'Export CSV downloads the currently filtered rows for network analysis. Writable network or tech-tools staff can Poll OLTs or reboot a matched subscriber ONU, or an unmatched ONU from the OLT.',
          'On Command Center and the classic dashboard, the optical warning strip appears only when Unhealthy, Needs Attention, or Offline counts are above zero. Each pill opens that filtered list, and View all opens the full page.',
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
          'Cable colors: Online green, Offline red, Expired rose, Non-payment amber, Disabled gray. Paths animate OLT → NAP → ONU.',
          'Default map coordinates are used when a device has no location yet.',
          'An OLT pin is the same record as Network → OLT. Saving the pin updates ONU scans and NOC. Web login stays on the Network form.',
          'One cable path per topology connection. Choose an existing Server/OLT/NAP/Client link, then Edit path.',
          'One splitter output line carries one downstream unit. A NAP’s own clients draw from its tap leg; a cascaded NAP continues on the through leg.',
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
          'The device list includes Network routers and NOC custom devices that have SSH credentials. MikroTik routers can fall back to API/demo when SSH is unavailable.',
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
          'Enable GenieACS in System Settings → TR-069, then open CPE / TR-069. CPEs must inform to GenieACS CWMP on port 7547.',
          'Link a CPE to a subscriber so install jobs can autolink and push provisioning tags. If the parameter view is unavailable, linking still saves the device ID.',
          'Change Wi-Fi SSID or password from the device panel, then wait for the next inform or refresh. The Wi-Fi password is write-only over TR-069 — enter a new password to update.',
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
          'Automatic telemetry refresh: on the ONU inform, GenieACS re-reads optical power, device info, WAN/PPPoE, Wi-Fi, and LAN hosts only when the cached copy is older than the interval. A 5-minute inform does not start a connection request or walk the whole tree. A CPE is not asked for another vendor’s optical object.',
          'Default refresh interval is 12 hours (allowed 1–168). Saving installs or removes the GenieACS provision and presets. CPE data-model tags update in the background; a new ONU is picked up on the next pass, about every 15 minutes.',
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
          'A claude.ai subscription is not an Anthropic API key. Create keys in Anthropic Console.',
          'Grok and Cursor share one key, model, and base URL. Leave the base URL blank for xAI. grok and the older cursor provider name both call this same integration.',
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
          'Connectors (Admin → Connectors) sit on a LAN and publish it into Twingate. This page installs a headless Client with a Service Key (Admin → Services) so the panel can reach Resources through existing Connectors. Paste a Service Key, not a Connector deploy token.',
          'Paste the entire Service Key JSON (version, network, and the full private_key). Headless auth is automatic — there is no Accept click. You need an online Connector, Resources as specific OLT/router IPs, and this Service granted those Resources. Then Save, then Install & connect.',
          'Cloudflare Tunnel can run side-by-side. After connecting Twingate, the panel pins local LAN routes and puts public DNS first. Use Fix LAN coexistence if routes look wrong. Never define Resources as broad CIDRs that include this panel’s LAN.',
          'Twingate rewrites DNS to 100.95.* by default. If the panel looks offline, click Emergency restore, or SSH: sudo bash /opt/mt-billing/install/mt-billing-twingate.sh emergency-restore. If SSH dies, use a monitor and keyboard, then reconnect by LAN IP. A network watchdog rewrites DNS every minute if Twingate puts 100.95.* first again.',
          'Missing /dev/net/tun: load the tun module (sudo modprobe tun). Raspberry Pi 3 must be 64-bit. Proxmox LXC needs TUN passed in (scripts/proxmox-enable-twingate-tun.sh). Twingate Client supports amd64 and arm64 only.',
          'Stuck on authenticating: confirm the Connector is Online, this Service is granted Resources, the Service Key is Active, and the host can reach HTTPS/443. Then Refresh.',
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
          'Leave the API token blank on save to keep the stored token. Create a token at my.zerotier.com → Account → API Access.',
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
          'Create a tunnel in Cloudflare Zero Trust, add a Public Hostname to http://127.0.0.1:PORT, paste the connector token, then start the tunnel. Public hostname must be on your Cloudflare zone; local port must match Cloudflare → http://127.0.0.1:PORT.',
          'Copy the public pay URL for subscribers. Staff login on the tunnel works after Apply heals nginx. Disable Cloudflare Access and Bot Fight Mode on this hostname — they block POST /api/login. Prefer LAN IP when on-site.',
          'Same machine check: if NOC / Dashboard look different on LAN IP vs the tunnel hostname, the tunnel is usually installed on another PC. Both URLs must show the same hostname and counts. Point the public hostname at the machine with the full data and stop the tunnel on the other host.',
          'Cloudflare 502 Bad gateway / Host Error means this PC/RPi stopped answering the tunnel (often after Twingate DNS changes). Staff login stays on the LAN IP. On the console: sudo bash /opt/mt-billing/install/mt-billing-net-rescue.sh — then Update so the network watchdog can auto-restart cloudflared.',
          'Works with Twingate: cloudflared is outbound-only and does not take over the LAN. After starting Twingate, use Fix LAN coexistence. If Install fails once, run sudo bash /opt/mt-billing/install/mt-billing-grant-updater-root.sh.',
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
          'The device host must be reachable from this panel. Use Twingate if it sits on another subnet.',
          'Empty TCP ports default to 161, 23, 22, 80, 443, and 8080. Leave the SSH password blank on edit to keep the saved value.',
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
          'Via Router probes from the selected MikroTik (subscriber WAN view). Internet feeds use public and crowdsourced status. The Uptime tab uses the same probe mode.',
          'The monitor catalog only enables public internet feeds. It does not run local network probes.',
          'Prometheus scrape: GET /api/status-hub/metrics.',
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
          'This page is separate from Status Hub router probes. It combines crowdsourced public outages and portal subscriber reports.',
          'Publishing an area-status notice does not send SMS. NAP broadcasts still text the subscribers on the boxes you select.',
          'NAP notify lets you untick subscribers. SMS, email, and in-portal activity use that subscriber’s own name, account, and portal address.',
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
          'Payment QR photos and cash merchants are managed under Subscriber Portal → Payments. They appear on the public payment portal.',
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
          'Set timezone and currency first so due dates and peso amounts match the business. Public pay portal URL is the globally reachable base for subscriber payment links; it is also editable under Payment Links.',
          'Cloudflare Tunnel, Twingate, ZeroTier, and AI Scripting live on their own pages. Use Account & Security for password and optional 2FA. Password reset needs the current password or a vendor recovery key.',
          'Restart API after configuration changes that need a full service restart. Active sessions disconnect briefly.',
          'Staff Android APK is auto-built from the latest update. Allow Install unknown apps. Debug builds may show “app not verified”. In-place updates need the published version code to match the GitHub release; if Android says App not installed, uninstall once then install from GitHub CI builds.',
          'GenieACS: run on this host or a management VM. CPEs must reach CWMP on TCP 7547. MikroTik PPPoE/IPoE is unchanged. Autolink matches PPP username, tags, CPE MAC, and MikroTik caller-id. Optional CWMP ACS URL is pushed to the CPE on install.',
          'TR-069 / GenieACS settings belong here; day-to-day CPE work is on CPE / TR-069. Telemetry refresh details are under TR-069 telemetry.',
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
          'Auto-backup schedules periodic full database backups and keeps the newest N copies.',
          'Selective backups are JSON files for settings, clients, network, reports, and operations. Selective restore replaces only those tables.',
          'Full restore uses a panel .db / .sqlite file. After upload the API restarts to load it. Confirm you have a current backup first.',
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
          'Set the central server role to Hub and each branch PC to Edge, with the same sync token. Keep the token secret. Edge Hub URL is the central server base URL.',
          'While an Edge PC is offline it uses its local database. Coming online flushes the queue and pulls the latest hub data. Standalone is the default when you only run one panel.',
          'Windows installer: unzip mt-billing-windows-x64.zip, run install.cmd as administrator, open http://127.0.0.1/, then set the PC as Edge.',
          'PC USB installer: write mt-billing-pc-usb-amd64.img.xz with Balena Etcher or Rufus, boot UEFI with Ethernet connected. The installer wipes the largest internal disk. Firstboot needs internet. Then set Edge sync.',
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
          'If Update from GitHub fails, run install/mt-billing-fix-now.sh once as root on the Pi or LXC, then retry Update from this page without SSH.',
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
          'The vendor picks the key duration (30 days, 90 days, 1 year, or lifetime) when generating the key from this Hardware ID.',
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
  if (topic.altPermissions?.some((p) => canAccess(p))) return true;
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
