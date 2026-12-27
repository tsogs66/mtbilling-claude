import {
  LayoutDashboard, Bot, TerminalSquare, Network, Users, Share2, Map,
  BarChart3, Boxes, Wifi, FileCode2, Globe, Building2, Settings, ShieldCheck,
  DownloadCloud, ScrollText, KeyRound, Activity, Bell, Link2,
  Cloud, Satellite, RadioTower, Cable, ClipboardList, FileText,
  TrendingUp, Globe2,   UserRoundCog, Wrench, HelpCircle,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

export type NavItem = {
  to: string;
  label: string;
  icon: LucideIcon;
  end?: boolean;
  permission: string;
  /** Extra permissions that also reveal this item (any one is enough). */
  anyOf?: string[];
};

/** Staff who can open Network, Topology, Tech Tools, or PPPoE can open NAP Boxes. */
export const NAPS_PAGE_PERMISSIONS = ['network', 'map', 'tech-tools', 'pppoe'] as const;

export function canAccessNavItem(
  item: Pick<NavItem, 'permission' | 'anyOf'>,
  canAccess: (permission: string) => boolean
): boolean {
  if (item.anyOf?.length) return item.anyOf.some((p) => canAccess(p));
  return canAccess(item.permission);
}

export function canAccessPath(pathname: string, canAccess: (permission: string) => boolean): boolean {
  if (pathname === '/help' || pathname.startsWith('/help/')) return true;
  if (pathname === '/naps' || pathname.startsWith('/naps/')) {
    return NAPS_PAGE_PERMISSIONS.some((p) => canAccess(p));
  }
  if (pathname === '/optical-health' || pathname.startsWith('/optical-health/')) {
    return NAPS_PAGE_PERMISSIONS.some((p) => canAccess(p));
  }
  if (pathname === '/outage-monitor' && canAccess('pppoe')) return true;
  return canAccess(permissionForPath(pathname));
}

export type NavSection = { title: string; items: NavItem[] };

/**
 * Sidebar grouped by operator purpose (matches Snapshot product IA).
 * Overview → Subscribers & Access → Billing & Payments → Field Operations →
 * Network & Infrastructure → Remote Access → Monitoring → System
 */
export const NAV_SECTIONS: NavSection[] = [
  {
    title: 'Overview',
    items: [
      { to: '/', label: 'Dashboard', icon: LayoutDashboard, end: true, permission: 'dashboard' },
    ],
  },
  {
    title: 'Subscribers & Access',
    items: [
      { to: '/pppoe', label: 'PPPoE Management', icon: Users, permission: 'pppoe' },
      { to: '/ops', label: 'Operations desk', icon: ClipboardList, permission: 'pppoe' },
      { to: '/ipoe', label: 'IPoE Management', icon: Share2, permission: 'ipoe' },
      { to: '/hotspot', label: 'Hotspot', icon: Wifi, permission: 'hotspot' },
    ],
  },
  {
    title: 'Billing & Payments',
    items: [
      { to: '/sales', label: 'Sales Report', icon: BarChart3, permission: 'sales' },
      { to: '/invoices', label: 'Invoices & AR', icon: FileText, permission: 'invoices' },
      { to: '/finance', label: 'Finance & MRR', icon: TrendingUp, permission: 'finance' },
      { to: '/pay-portal', label: 'Payment Links', icon: Link2, permission: 'sales' },
      { to: '/subscriber-portal', label: 'Subscriber Portal', icon: UserRoundCog, permission: 'portal' },
      { to: '/notifications', label: 'Notifications', icon: Bell, permission: 'notifications' },
    ],
  },
  {
    title: 'Field Operations',
    items: [
      { to: '/job-orders', label: 'Job Orders', icon: ClipboardList, permission: 'job-orders' },
      { to: '/inventory', label: 'Stock & Inventory', icon: Boxes, permission: 'inventory' },
      { to: '/tech-tools', label: 'Tech Tools', icon: Cable, permission: 'tech-tools' },
    ],
  },
  {
    title: 'Network & Infrastructure',
    items: [
      { to: '/network', label: 'Network', icon: Network, permission: 'network' },
      { to: '/naps', label: 'NAP Boxes', icon: Boxes, permission: 'network', anyOf: [...NAPS_PAGE_PERMISSIONS] },
      { to: '/optical-health', label: 'ONU Optical Health', icon: Activity, permission: 'network', anyOf: [...NAPS_PAGE_PERMISSIONS] },
      { to: '/map', label: 'Topology', icon: Map, permission: 'map' },
      { to: '/terminal', label: 'Network Terminal', icon: TerminalSquare, permission: 'terminal' },
      { to: '/cpe-tr069', label: 'CPE / TR-069', icon: RadioTower, permission: 'network' },
      { to: '/ai-scripting', label: 'AI Scripting', icon: Bot, permission: 'ai' },
      { to: '/files', label: 'Mikrotik Files', icon: FileCode2, permission: 'files' },
    ],
  },
  {
    title: 'Remote Access',
    items: [
      { to: '/twingate', label: 'Twingate', icon: Globe2, permission: 'twingate' },
      { to: '/zerotier', label: 'ZeroTier', icon: Globe, permission: 'zerotier' },
      { to: '/cloudflare', label: 'Cloudflare Tunnel', icon: Cloud, permission: 'settings' },
    ],
  },
  {
    title: 'Monitoring',
    items: [
      { to: '/noc', label: 'NOC Suite', icon: Activity, permission: 'noc' },
      { to: '/status-hub', label: 'Status Hub', icon: Satellite, permission: 'uptime' },
      { to: '/outage-monitor', label: 'Outage Monitor', icon: RadioTower, permission: 'uptime' },
      { to: '/logs', label: 'System Logs', icon: ScrollText, permission: 'logs' },
    ],
  },
  {
    title: 'System',
    items: [
      { to: '/company', label: 'Company', icon: Building2, permission: 'company' },
      { to: '/settings', label: 'System Settings', icon: Settings, permission: 'settings' },
      { to: '/roles', label: 'Panel Roles', icon: ShieldCheck, permission: 'roles' },
      { to: '/updater', label: 'Updater', icon: DownloadCloud, permission: 'updater' },
      { to: '/license', label: 'License', icon: KeyRound, permission: 'license' },
      { to: '/help', label: 'Help & About', icon: HelpCircle, permission: 'help' },
    ],
  },
];

export type BottomTab = {
  to: string;
  label: string;
  icon: LucideIcon;
  end?: boolean;
  permission: string;
  matchPaths: string[];
};

export const BOTTOM_NAV_TABS: BottomTab[] = [
  {
    to: '/',
    label: 'Home',
    icon: LayoutDashboard,
    end: true,
    permission: 'dashboard',
    matchPaths: ['/'],
  },
  {
    to: '/pppoe',
    label: 'Subs',
    icon: Users,
    permission: 'pppoe',
    matchPaths: ['/pppoe', '/ipoe', '/hotspot', '/usage', '/fair-use', '/ops', '/rogue-macs'],
  },
  {
    to: '/job-orders',
    label: 'Field',
    icon: Wrench,
    permission: 'job-orders',
    matchPaths: ['/job-orders', '/inventory', '/tech-tools'],
  },
  {
    to: '/network',
    label: 'Network',
    icon: Network,
    permission: 'network',
    matchPaths: [
      '/network', '/naps', '/optical-health', '/map', '/terminal', '/cpe-tr069', '/ai-scripting', '/files',
      '/super-router', '/routers',
      '/twingate', '/zerotier', '/cloudflare',
    ],
  },
  {
    to: '/sales',
    label: 'Billing',
    icon: BarChart3,
    permission: 'sales',
    matchPaths: [
      '/sales', '/invoices', '/finance', '/pay-portal', '/subscriber-portal',
      '/notifications',
    ],
  },
];

export function buildNavSections(
  canAccess: (permission: string) => boolean,
  user: { licenseActivated?: boolean } | null
): NavSection[] {
  return NAV_SECTIONS.map((section) => ({
    ...section,
    items: section.items
      .filter((item) => canAccessNavItem(item, canAccess))
      .map((item) =>
        item.to === '/'
          ? { ...item, label: user?.licenseActivated ? 'Dashboard' : 'System Overview' }
          : item
      ),
  })).filter((s) => s.items.length > 0);
}

export function permissionForPath(pathname: string): string {
  if (pathname === '/' || pathname === '') return 'dashboard';
  if (pathname === '/help' || pathname.startsWith('/help/')) return 'help';
  if (pathname.startsWith('/ops')) return 'pppoe';
  const map: Record<string, string> = {
    '/terminal': 'terminal',
    '/ai-scripting': 'ai',
    '/routers': 'network',
    '/network': 'network',
    '/naps': 'network',
    '/optical-health': 'network',
    '/cpe-tr069': 'network',
    '/pppoe': 'pppoe',
    '/ipoe': 'ipoe',
    '/map': 'map',
    '/noc': 'noc',
    '/twingate': 'twingate',
    '/zerotier': 'zerotier',
    '/super-router': 'network',
    '/tech-tools': 'tech-tools',
    '/files': 'files',
    '/sales': 'sales',
    '/invoices': 'invoices',
    '/finance': 'finance',
    '/job-orders': 'job-orders',
    '/rogue-macs': 'rogue',
    '/pay-portal': 'sales',
    '/subscriber-portal': 'portal',
    '/usage': 'pppoe',
    '/fair-use': 'pppoe',
    '/inventory': 'inventory',
    '/hotspot': 'hotspot',
    '/notifications': 'notifications',
    '/uptime': 'uptime',
    '/status-hub': 'uptime',
    '/outage-monitor': 'uptime',
    '/logs': 'logs',
    '/company': 'company',
    '/cloudflare': 'settings',
    '/settings': 'settings',
    '/roles': 'roles',
    '/updater': 'updater',
    '/license': 'license',
  };
  return map[pathname] || 'dashboard';
}

export function isBottomTabActive(pathname: string, tab: BottomTab): boolean {
  if (tab.end && (pathname === '/' || pathname === '')) return true;
  return tab.matchPaths.some((p) => p !== '/' && (pathname === p || pathname.startsWith(`${p}/`)));
}

export function isMoreMenuRoute(pathname: string): boolean {
  const onPrimary = BOTTOM_NAV_TABS.some((tab) => isBottomTabActive(pathname, tab));
  return !onPrimary;
}
