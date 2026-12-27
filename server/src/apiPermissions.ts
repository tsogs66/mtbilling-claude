/**
 * Path-based permission gates for the authenticated /api surface.
 *
 * The sidebar already hides menus a role cannot use; this is the server-side
 * enforcement so a direct API call cannot step around it. Rules are evaluated
 * in order and the FIRST match decides, so a specific path must be listed
 * before the prefix that would otherwise swallow it.
 *
 * Kept in its own module so the table can be unit-tested (apiPermissions.test.ts)
 * instead of only being exercised by booting the whole server.
 */
export type ApiPermissionRule = { re: RegExp; perms: string[]; writeOnly?: boolean };

export const API_PERMISSION_RULES: ApiPermissionRule[] = [
  { re: /^\/(roles|panel-users)(\/|$)/, perms: ['roles'] },
  { re: /^\/(db\/backup|db\/backups|db\/restore)/, perms: ['settings'] },
  { re: /^\/payment-links(\/|$)/, perms: ['sales'] },
  { re: /^\/merchant-settlement(\/|$)/, perms: ['sales', 'invoices', 'finance'] },
  { re: /^\/payment-merchants(\/|$)/, perms: ['sales'] },
  // Voiding a posted payment is cashier work, same as reversing an official receipt.
  { re: /^\/sales\/transactions\/\d+\/reverse$/, perms: ['sales', 'invoices', 'finance'] },
  { re: /^\/merchant-deposits(\/|$)/, perms: ['sales'] },
  { re: /^\/merchants(\/|$)/, perms: ['roles'] },
  { re: /^\/cashiers(\/|$)/, perms: ['roles'] },
  { re: /^\/job-orders(\/|$)/, perms: ['job-orders'] },
  { re: /^\/invoices(\/|$)/, perms: ['invoices'] },
  { re: /^\/finance(\/|$)/, perms: ['finance'] },
  // Command Center (dashboard) and Outage Monitor (uptime) send the same
  // reminders as the Notifications page. Listed before the broader rule.
  {
    re: /^\/notifications\/(templates|send|merge-fields|audience)(\/|$)/,
    perms: ['notifications', 'dashboard', 'uptime'],
  },
  { re: /^\/notifications(\/|$)/, perms: ['notifications'] },
  { re: /^\/inventory(\/|$)/, perms: ['inventory'] },
  { re: /^\/pppoe(\/|$)/, perms: ['pppoe'] },
  // Operations desk. Specific paths first — the generic /isp rule below is the
  // catch-all, and the first matching rule wins.
  // Cleartext PPPoE secrets for a RADIUS server: treat like a settings export.
  { re: /^\/isp\/radius-users(\/|$)/, perms: ['settings'] },
  // Branch name, BIR receipt series and RADIUS NAS are per-site policy.
  // Enforcement and dunning SMS are /notifications/settings, not this row.
  { re: /^\/isp\/settings(\/|$)/, perms: ['settings'], writeOnly: true },
  // Taking money, reversing a receipt and closing a drawer are cashier work.
  { re: /^\/isp\/(payments|cashier-close)(\/|$)/, perms: ['sales', 'invoices', 'finance'] },
  { re: /^\/isp\/finance(\/|$)/, perms: ['sales', 'invoices', 'finance'] },
  // Pushing config to a customer's router is a network action, not a billing one.
  { re: /^\/isp\/subscribers\/\d+\/cpe(\/|$)/, perms: ['network', 'tech-tools'] },
  // ONU reboot (TR-069 or OLT) is the same class of plant action as a CPE push.
  { re: /^\/isp\/subscribers\/\d+\/onu-reboot(\/|$)/, perms: ['network', 'tech-tools'] },
  // Combined subscriber drawer: billing, portal, map, jobs, Command Center, and field techs.
  { re: /^\/isp\/subscribers\/\d+\/network(\/|$)/, perms: ['pppoe', 'ipoe', 'network', 'tech-tools', 'map', 'dashboard', 'job-orders', 'invoices', 'portal'] },
  // Public area notices are published from Outage Monitor (uptime) and used to
  // live on Operations Desk (pppoe). Either permission may post or clear them.
  { re: /^\/isp\/outages(\/|$)/, perms: ['pppoe', 'uptime'] },
  { re: /^\/isp(\/|$)/, perms: ['pppoe'] },
  // TR-069 / GenieACS: same gate the sidebar uses for /cpe-tr069. Without this
  // any authenticated role could repoint the ACS or push parameters to any CPE.
  { re: /^\/acs(\/|$)/, perms: ['network'] },
  // OLTs live on the Network page; the SNMP scan reaches plant equipment, so
  // it takes the same gate rather than being open to any authenticated role.
  // ONU reboot from the OLT panel: field techs with tech-tools may do this too.
  { re: /^\/olts\/\d+\/onus\/reboot(\/|$)/, perms: ['network', 'tech-tools'] },
  // On-demand optical poll for list badges. Writable network / tech-tools only.
  { re: /^\/olts\/poll-all(\/|$)/, perms: ['network', 'tech-tools'] },
  // Cross-OLT optical health: same plant view as /naps/grouped. Listed before /olts.
  { re: /^\/olts\/optical-health(\/|$)/, perms: ['pppoe', 'network', 'tech-tools', 'map'] },
  { re: /^\/olts(\/|$)/, perms: ['network'] },
  // Grouped NAP boxes page: plant view for Network / Map / Tech Tools, and
  // subscriber staff who already open PPPoE. Listed before the per-id rule.
  { re: /^\/naps\/grouped(\/|$)/, perms: ['pppoe', 'network', 'tech-tools', 'map'] },
  // A NAP's subscriber list is subscriber data, so it is gated like /pppoe —
  // but a field tech with network/tech-tools access is exactly who needs it.
  { re: /^\/naps\/\d+\/subscribers(\/|$)/, perms: ['pppoe', 'network', 'tech-tools'] },
  // Port occupancy names the subscriber holding a line, so it is gated the same.
  { re: /^\/topology\/ports(\/|$)/, perms: ['pppoe', 'network', 'tech-tools'] },
  { re: /^\/ipoe(\/|$)/, perms: ['ipoe'] },
  { re: /^\/hotspot(\/|$)/, perms: ['hotspot'] },
  { re: /^\/usage(\/|$)/, perms: ['pppoe'] },
  { re: /^\/license(\/|$)/, perms: ['license'] },
  { re: /^\/updater(\/|$)/, perms: ['updater'] },
  { re: /^\/company(\/|$)/, perms: ['company'], writeOnly: true },
  { re: /^\/settings(\/|$)/, perms: ['settings'], writeOnly: true },
  { re: /^\/paymongo(\/|$)/, perms: ['settings', 'sales'] },
  { re: /^\/sync\/(settings|now)/, perms: ['settings'] },
  // Pages whose sidebar permission had no API rule. Specific paths stay above
  // any prefix that would swallow them. `network` is also granted by the legacy
  // `routers` and `super-router` keys (see userHasPermission).
  { re: /^\/client-portal(?!\/events(\/|$))(\/|$)/, perms: ['portal'] },
  { re: /^\/portal-requests(\/|$)/, perms: ['portal'] },
  { re: /^\/rogue-macs(\/|$)/, perms: ['rogue'] },
  { re: /^\/ai(\/|$)/, perms: ['ai'] },
  { re: /^\/terminal(\/|$)/, perms: ['terminal'] },
  { re: /^\/cloudflare-tunnel(\/|$)/, perms: ['settings'] },
  { re: /^\/ngrok(\/|$)/, perms: ['settings'] },
  { re: /^\/network(\/|$)/, perms: ['network'] },
  { re: /^\/zerotier(\/|$)/, perms: ['zerotier'] },
  { re: /^\/twingate(\/|$)/, perms: ['twingate'] },
  { re: /^\/files(\/|$)/, perms: ['files'] },
  { re: /^\/noc\/summary(\/|$)/, perms: ['noc', 'dashboard'] },
  { re: /^\/noc\/devices\/\d+\/info(\/|$)/, perms: ['noc', 'terminal'] },
  { re: /^\/noc$/, perms: ['noc', 'terminal'] },
  { re: /^\/noc(\/|$)/, perms: ['noc'] },
  { re: /^\/uptime(\/|$)/, perms: ['uptime'] },
  { re: /^\/status-hub(\/|$)/, perms: ['uptime'] },
  { re: /^\/outage-monitor(\/|$)/, perms: ['uptime'] },
  { re: /^\/outage-notices(\/|$)/, perms: ['uptime', 'portal'] },
  { re: /^\/logs(\/|$)/, perms: ['logs'] },
  { re: /^\/audit-log(\/|$)/, perms: ['logs'] },
  // Sales report, the finance trend, and the classic dashboard chart.
  { re: /^\/sales(\/|$)/, perms: ['sales', 'finance', 'dashboard'] },
  { re: /^\/dashboard(\/|$)/, perms: ['dashboard'] },
  // PPPoE location picker reads the saved map center and geocoder.
  { re: /^\/map\/default-center$/, perms: ['map'], writeOnly: true },
  { re: /^\/geocode(\/|$)/, perms: ['map', 'pppoe'] },
  { re: /^\/map(\/|$)/, perms: ['map'] },
];

/**
 * Which permissions (if any) a request needs. `null` means no rule matched and
 * the request is allowed through to the route by this gate.
 */
export function requiredPermissionsForApiPath(path: string, method = 'GET'): string[] | null {
  const p = String(path || '').split('?')[0].replace(/^\/api/, '') || '/';
  const m = String(method || 'GET').toUpperCase();
  // Merchant partners use /merchant/* with requireCashier — skip the staff gate.
  if (/^\/merchant(\/|$)/.test(p)) return null;
  for (const rule of API_PERMISSION_RULES) {
    if (!rule.re.test(p)) continue;
    if (rule.writeOnly && (m === 'GET' || m === 'HEAD' || m === 'OPTIONS')) return null;
    return rule.perms;
  }
  return null;
}
