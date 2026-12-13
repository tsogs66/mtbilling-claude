# MT-Billing

A self-hosted **MikroTik billing and PPPoE/IPoE management panel** (branding: *Pa-North*),
designed to run on **Ubuntu** (e.g. an Ubuntu VM/LXC on Proxmox).

It gives WISP / fiber ISP operators a licensed **Command Center** home screen to
manage RouterOS devices, PPPoE & IPoE subscribers, billing plans, a fiber clients
map (OLT → NAP → client topology), sales reporting, hotspot vouchers, inventory
and more. The classic dashboard (host stats, per-router status, sales chart,
queue-tree ranking) stays one click away from that home.

## Features

- **Command Center** – licensed home screen for collections, aging, outages, and the work that needs a person today. The classic dashboard (live host stats, per-router status, sales overview, queue-tree ranking) is the alternate view on the same home route
- **PPPoE & IPoE Management** – users, active sessions, profiles, billing plans
- **Clients Map** – OLT → NAP → ONU topology with live online/offline markers
- **Billing / Payments** – day-of-month preserving renewals; payment links with proof review
- **PayMongo** – hosted checkout (GCash / Maya / QRPh) with webhook auto-activation
- **Merchant portal** (`/merchant`) – partner cash/online collect + deposit remittance (PWA + offline queue)
- **Subscriber portal** (`/portal`) – self-serve balance, pay, tickets, plan change
- **Notifications** – SMTP + SMS (iSMS / Semaphore / SMSGate) with system SMS logs
- **Finance / Invoices / Job orders / Inventory / Hotspot / Fair-use / NOC / Outage monitor**
- **Remote access** – Cloudflare Tunnel (preferred); Twingate; ZeroTier
- **Local PC sync** – hub ↔ edge SQLite sync for offline branch PCs
- **Windows installer** + flashable PC/SBC appliances
- **Android** – Capacitor shell (panel URL on first launch)
- **CPE / TR-069 (GenieACS)** – CPE manager, autolink, provisioning tags on install (optional dedicated LXC)
- **License, roles, updater, auto-backups, audit trail**

## Tech stack

| Layer    | Technology |
|----------|------------|
| Frontend | React 18, Vite, TypeScript, Tailwind CSS, React Router, Recharts, Leaflet, Capacitor (Android) |
| Backend  | Node.js, Express, TypeScript (run via `tsx`), better-sqlite3, JWT auth |
| Database | SQLite (auto-created and seeded on first run at `server/data/mt-billing.db`) |

## Requirements

See **[SYSTEM_REQUIREMENTS.md](./SYSTEM_REQUIREMENTS.md)** for full hardware and software minimums.

| Deployment | Minimum |
|------------|---------|
| **App (any host)** | 2 CPU · 2 GB RAM · 16 GB disk · Node.js 20+ · Ubuntu 22.04/24.04 or Debian 12 |
| **Proxmox LXC** | Proxmox VE 7.4+ · **2 vCPU · 4 GB RAM · 32 GB disk** (script defaults) |
| **Raspberry Pi** | Pi 3/4/5 64-bit · 16 GB+ microSD · flash `mt-billing-rpi-arm64.img.xz` |
| **Orange Pi 5** | OPi 5 · 16 GB+ storage · flash `mt-billing-opi-arm64.img.xz` |
| **Orange Pi One** | OPi One (H3) · 16 GB+ microSD · flash `mt-billing-opi-one-armhf.img.xz` |
| **PC (amd64) appliance** | UEFI x86_64 · 16 GB+ USB/SSD · flash `mt-billing-pc-amd64.img.xz` (run from media) |
| **PC USB installer** | UEFI x86_64 · flash `mt-billing-pc-usb-amd64.img.xz` to USB → installs onto internal disk |
| **Windows** | Windows 10/11 or Server x64 · [Windows installer zip](https://github.com/tsogs66/MT-Billing/releases/tag/windows-latest) |

## Getting started (development)

```bash
# From the repository root – installs root, server and client deps
npm install

# Start the API (http://localhost:4000) and the web UI (http://localhost:5173) together
npm run dev
```

Then open <http://localhost:5173> and sign in with the default credentials:

```
username: admin
password: admin123
```

The SQLite database is created and seeded automatically on first run.

### Android app (Capacitor)

Wraps the same React UI in a native Android shell. Full steps: **[client/ANDROID.md](./client/ANDROID.md)**.

**Prebuilt APK:** every push to `main` auto-builds a debug APK and publishes it to the
[`android-latest` release](https://github.com/tsogs66/MT-Billing/releases/tag/android-latest) — no Android Studio needed.

### Windows installer

Download [`mt-billing-windows-x64.zip`](https://github.com/tsogs66/MT-Billing/releases/download/windows-latest/mt-billing-windows-x64.zip),
unzip, and run **`install.cmd` as Administrator**. That installs Node if needed, builds the panel,
and registers the **MTBillingAPI** Windows service (UI + API on port 80 by default).

Full steps: **[docs/WINDOWS_INSTALL.md](./docs/WINDOWS_INSTALL.md)** · **[install/windows/README.md](./install/windows/README.md)**.

**Build it yourself:**

```bash
npm install
npm run android:sync   # build web UI → sync into client/android
npm run android:open   # Android Studio → Build → Build APK(s)
# Debug APK: client/android/app/build/outputs/apk/debug/app-debug.apk
```

On first launch, enter your public panel URL (e.g. `https://billing.example.com`), then sign in as usual.

### Configuration

Server settings are read from `server/.env` (see `server/.env.example`):

| Variable     | Default                  | Purpose |
|--------------|--------------------------|---------|
| `PORT`       | `4000`                   | API port (Windows installer often uses `80`) |
| `SERVE_STATIC` | unset                  | Set `1` to serve `client/dist` from Express (Windows) |
| `MT_DATA_DIR` | `server/data`           | SQLite + secrets directory |
| `JWT_SECRET` | `change-me-in-production`| JWT signing secret |
| `ADMIN_USER` | `admin`                  | Default admin username (first run only) |
| `ADMIN_PASS` | `admin123`               | Default admin password (first run only) |

To connect a real router, add its host / API credentials in the `routers` table
(the API layer will use live RouterOS data when reachable and fall back to seeded
data otherwise).

## Useful scripts

| Command             | Description |
|---------------------|-------------|
| `npm run dev`       | Run server + client together (development) |
| `npm run build`     | Type-check and build the frontend for production |
| `npm run lint`      | Lint the frontend |
| `npm --prefix server run build` | Compile the backend to `server/dist` |
| `npm --prefix server run start` | Run the compiled backend |
| `npm run android:sync` | Build web UI and sync into the Capacitor Android project |
| `npm run android:open` | Open `client/android` in Android Studio |
| `scripts/proxmox-install.sh` | Proxmox host helper → `ct/mt-billing.sh` |
| `scripts/proxmox-genieacs.sh` | Proxmox host: new GenieACS LXC + auto-wire MT-Billing TR-069 |
| `scripts/proxmox-update.sh` | Proxmox host helper → pull/build/restart inside LXC |
| `scripts/proxmox-reinstall.sh` | Proxmox host helper → clean reinstall to Git defaults |
| `scripts/fetch-update-from-github.sh` | Copy updater files from GitHub raw into `install/` |
| `install/mt-billing-update.sh` | Guest update script (git pull + build + restart) |
| `install/mt-billing-fix-now.sh` | One-shot: grant updater sudo + full update (Updater workaround) |
| `install/mt-billing-self-update.sh` | Unprivileged pull/build for the panel service user |
| `install/mt-billing-grant-updater-root.sh` | Allow panel UI to start root update / restart API |
| `install/mt-billing-reinstall.sh` | Guest reinstall script (wipe + reclone + optional DB reset) |
| `scripts/build-rpi-img.sh` | Build Raspberry Pi `.img` (+ `.img.xz`) for Etcher/Rufus |
| `scripts/build-opi-img.sh` | Build Orange Pi **5** `.img` (+ `.img.xz`) for Etcher/Rufus |
| `scripts/build-opi-one-img.sh` | Build Orange Pi **One** `.img` (+ `.img.xz`) for Etcher/Rufus |
| `scripts/build-pc-img.sh` | Build PC amd64 appliance `.img` (+ `.img.xz`) for Etcher/Rufus |
| `scripts/build-pc-usb-img.sh` | Build PC USB installer `.img` (+ `.img.xz`) → internal disk |
| `scripts/build-all-flash-images.sh` | Build RPi + OPi 5 + OPi One + PC + PC-USB flash images |
| `scripts/build-sbc-flash-image.sh` | Shared builder (`--board rpi\|opi\|opi-one\|pc\|pc-usb\|all`) |
| `scripts/build-windows-zip.sh` / `npm run windows:zip` | Package Windows installer zip |
| `scripts/sync-proxmox-embed.sh` | Sync `install/` into embedded Proxmox guest script |

## Deploying on Ubuntu (Proxmox)

### One-liner (public repo only)

GitHub raw URLs return **404 on private repositories**. Make the repo public first, or use the **local install** below.

```bash
bash -c "$(curl -fsSL https://raw.githubusercontent.com/tsogs66/mtbilling-claude/main/ct/mt-billing.sh)"
```

Unattended:

```bash
mode=default bash -c "$(curl -fsSL https://raw.githubusercontent.com/tsogs66/mtbilling-claude/main/ct/mt-billing.sh)"
```

### Local install (private repo — use this if curl returns 404)

On the **Proxmox host** as root:

```bash
git clone https://github.com/tsogs66/MT-Billing.git
cd MT-Billing
mode=default bash ct/mt-billing.sh
```

The guest install script is **embedded** inside `ct/mt-billing.sh`, so no second download is needed during container setup.

Optional environment variables:

| Variable | Default | Purpose |
|----------|---------|---------|
| `var_repo_branch` | `main` | Git branch to deploy |
| `var_admin_user` | `admin` | First-run admin username |
| `var_admin_pass` | `admin123` | First-run admin password |
| `var_jwt_secret` | *(random)* | JWT signing secret |
| `var_auto_update` | `1` | Enable systemd timer to pull `main` every 10 minutes |

Uses [community-scripts](https://github.com/community-scripts/ProxmoxVE) `build.func` for storage/network prompts and container creation. Guest install script: `install/mt-billing-install.sh`.

### GenieACS / TR-069 (separate LXC)

Run on the **Proxmox host as root**. Creates or reuses a dedicated **GenieACS** container (MongoDB + CWMP/NBI/UI), downloads the guest installer on the **host** (fresh Ubuntu CTs often have no `curl`), pushes it with `pct push`, and wires **MT-Billing** SQLite settings + restarts the API when a billing LXC is found.

```bash
# Example: reuse existing containers (adjust CTIDs to yours)
GENIEACS_CTID=109 BILLING_CTID=125 bash -c "$(curl -fsSL https://raw.githubusercontent.com/tsogs66/mtbilling-claude/main/scripts/proxmox-genieacs.sh)"
```

**Panel code:** pull the latest `main` on the billing LXC if it was installed before TR-069 shipped (inside the LXC or via `scripts/proxmox-update.sh` on the host):

```bash
sudo bash /opt/mt-billing/install/mt-billing-update.sh
```

Then open **System Settings → TR-069** and **CPE / TR-069** (`/cpe-tr069`). Forward **TCP 7547** on your edge to the GenieACS LXC if CPEs reach the public internet.

**GenieACS web UI** (port 3000): on first install the guest script seeds **`admin` / `admin`** (override with `GENIEACS_UI_USER` / `GENIEACS_UI_PASSWORD` on `pct exec`). Credentials are also in `/opt/genieacs/ui-login.txt` inside the GenieACS LXC — change the password under **Admin → Users** after login.

If login fails or the browser shows **401** on `/api/*`, reset the UI user inside the GenieACS LXC: `sudo bash /opt/genieacs/genieacs-reset-ui-admin.sh` (or `install/genieacs-reset-ui-admin.sh` from the repo before copy).

**MikroTik (all `/ip pool` → GenieACS CWMP):** from a host that reaches RouterOS API (8728), e.g. the billing LXC:

```bash
cd /opt/mt-billing
node scripts/mikrotik-setup-tr069-genieacs.mjs \
  --host <mikrotik-bridge-ip> --user <api-user> --password '<api-pass>' \
  --genieacs 192.168.0.107 --acs-front <IP-ONTs-use-for-ACS-URL>
```

This builds address-list `tr069-cpe-pools` from every pool range, dst-nats `acs-front:7547` → GenieACS, and allows/forwards TR-069 from those ranges. Set the same ACS URL on Huawei ONTs and in **System Settings → TR-069 → CWMP ACS URL**.

### Updating after new commits (Proxmox)

**Automatic (default on new installs):** a systemd timer inside the LXC polls GitHub every 10 minutes and applies fast-forward updates when `main` moves.

```bash
# Inside the LXC
systemctl status mt-billing-auto-update.timer
journalctl -u mt-billing-auto-update.service -n 50
```

**Copy update scripts only** (no full app pull yet):

```bash
# One-liner inside the LXC (copy scripts only)
curl -fsSL https://raw.githubusercontent.com/tsogs66/mtbilling-claude/main/scripts/fetch-update-from-github.sh | sudo bash

# One-liner inside the LXC (copy scripts + run update) — note: bash -s --
curl -fsSL https://raw.githubusercontent.com/tsogs66/mtbilling-claude/main/scripts/fetch-update-from-github.sh | sudo bash -s -- --run

# Proxmox host → copy into container, then run update
sudo bash scripts/fetch-update-from-github.sh --run

# Copy + enable 10-minute auto-update timer (inside LXC)
curl -fsSL https://raw.githubusercontent.com/tsogs66/mtbilling-claude/main/scripts/fetch-update-from-github.sh | sudo bash -s -- --enable-timer
```

**Manual — from Proxmox host:**

```bash
sudo bash scripts/proxmox-update.sh
# or: CTID=101 sudo bash scripts/proxmox-update.sh
```

**Manual — inside the LXC/VM:**

```bash
sudo bash /opt/mt-billing/install/mt-billing-update.sh
```

**If the panel Updater button fails** (needs root once — grants privilege and updates):

```bash
curl -fsSL https://raw.githubusercontent.com/tsogs66/mtbilling-claude/main/install/mt-billing-fix-now.sh | sudo bash
```

Or grant UI updates only, then use **Update from GitHub** again:

```bash
curl -fsSL https://raw.githubusercontent.com/tsogs66/mtbilling-claude/main/install/mt-billing-grant-updater-root.sh | sudo bash
```

### Public pay links (LAN IP)

For collectors on the same LAN/VPN as the LXC (no Cloudflare / DynDNS):

```bash
sudo bash /opt/mt-billing/install/mt-billing-public-host.sh --local-ip
```

Or in the panel: **Payment Links → Use LAN IP**. Links become
`http://<lxc-ip>/pay/...`.

### Public pay links (Cloudflare Tunnel)

Best option when the panel is behind NAT / CGNAT and you cannot port-forward.
Uses your Cloudflare account — no open ports on the router.

1. In [Cloudflare Zero Trust](https://one.dash.cloudflare.com/) → **Networks → Tunnels**,
   create a Cloudflared tunnel and copy the **install token**.
2. Add a **Public Hostname** (e.g. `pay.yourisp.com`) with service
   `http://127.0.0.1:80` (nginx) or your panel port.
3. On the LXC:

```bash
# One-shot from the shell
sudo bash /opt/mt-billing/install/mt-billing-cloudflare-tunnel.sh \
  --token 'eyJh...' --hostname pay.yourisp.com

# Or from the panel: System Settings → Cloudflare Tunnel
# (first enable panel root helpers if needed)
sudo bash /opt/mt-billing/install/mt-billing-grant-updater-root.sh
```

Pay links become `https://pay.yourisp.com/pay/...`. Confirm under **Payment Links**.

### Public pay links (DynDNS)

Point a DynDNS (DuckDNS, No-IP, Dynu, etc.) hostname at your public IP, forward
ports **80** (and **443** for HTTPS) to the MT-Billing LXC, then inside the guest:

```bash
# HTTP (quick)
sudo bash /opt/mt-billing/install/mt-billing-public-host.sh yourname.duckdns.org

# HTTPS + pay-only public site (recommended)
sudo bash /opt/mt-billing/install/mt-billing-public-host.sh yourname.duckdns.org --https --pay-only
```

This configures nginx for that hostname and sets the panel **Public pay portal URL**
so copied links look like `https://yourname.duckdns.org/pay/...`.

Check only (exit 0 if an update is available):

```bash
bash /opt/mt-billing/install/mt-billing-update.sh --check
```

Disable auto-update on install: `var_auto_update=0 bash ct/mt-billing.sh`

### Reinstall to defaults (big Git update)

Use this when a normal pull is not enough (major schema/UI rewrite, broken tree, or you want a factory-fresh panel). Backs up `server/data` + `.env` under `/var/backups/mt-billing/`, reclones `main`, rebuilds, and by default **resets the SQLite DB** to seeded defaults.

**From the Proxmox host:**

```bash
sudo bash scripts/proxmox-reinstall.sh --yes
# or: CTID=101 sudo bash scripts/proxmox-reinstall.sh --yes --reset-db
# keep existing clients/routers DB:
CTID=101 sudo bash scripts/proxmox-reinstall.sh --yes --keep-db
```

**Inside the LXC:**

```bash
sudo bash /opt/mt-billing/install/mt-billing-reinstall.sh --yes
# keep database:
sudo bash /opt/mt-billing/install/mt-billing-reinstall.sh --yes --keep-db
# regenerate admin password / JWT:
sudo bash /opt/mt-billing/install/mt-billing-reinstall.sh --yes --fresh-env
```

One-liner from GitHub (inside LXC):

```bash
curl -fsSL https://raw.githubusercontent.com/tsogs66/mtbilling-claude/main/install/mt-billing-reinstall.sh | sudo bash -s -- --yes
```

**Enable on an existing LXC** (after pulling this repo change):

```bash
# Inside the LXC
cd /opt/mt-billing && git pull
sudo chmod +x install/mt-billing-update.sh
sudo cp install/mt-billing-auto-update.timer /etc/systemd/system/
sudo sed "s|var_repo_branch=main|var_repo_branch=main|g" install/mt-billing-auto-update.service | sudo tee /etc/systemd/system/mt-billing-auto-update.service
sudo systemctl daemon-reload
sudo systemctl enable --now mt-billing-auto-update.timer
```

### Manual install (inside an existing VM/LXC)

```bash
curl -fsSL https://raw.githubusercontent.com/tsogs66/mtbilling-claude/main/install/mt-billing-install.sh | bash
```

Or step by step:

1. Create an Ubuntu 22.04/24.04 VM or LXC on Proxmox.
2. Install Node.js 20+ and `git`.
3. Clone the repo, run `npm install`, then `npm run build` and
   `npm --prefix server run build`.
4. Serve `client/dist` with nginx and run the compiled API (`npm --prefix server run start`) via
   `systemd`. Point the reverse proxy at the API on `PORT`.

## Deploying on Raspberry Pi / Orange Pi / PC (flash image)

Build one disk image **per platform**, then flash with **Balena Etcher** or **Rufus** (DD Image mode):

```bash
sudo bash scripts/build-rpi-img.sh              # → dist/flash/mt-billing-rpi-arm64.img
sudo bash scripts/build-opi-img.sh              # → Orange Pi 5
sudo bash scripts/build-opi-one-img.sh          # → Orange Pi One
sudo bash scripts/build-pc-img.sh               # → appliance (run from USB/SSD)
sudo bash scripts/build-pc-usb-img.sh           # → USB installer → internal disk
sudo bash scripts/build-all-flash-images.sh
```

Details: [flash/README.md](./flash/README.md) · [SYSTEM_REQUIREMENTS.md](./SYSTEM_REQUIREMENTS.md).

### Updating after new commits (flash images)

**Automatic (all flash images built from this point on):** first boot enables the same 10-minute GitHub polling timer used by the Proxmox LXC install. Set `MT_AUTO_UPDATE=0` before first boot to opt out.

```bash
# On the device
systemctl status mt-billing-auto-update.timer
journalctl -u mt-billing-auto-update.service -n 50
```

**Retrofit a device flashed before this existed** (or re-enable it after a factory image reset), on any board — RPi, Orange Pi, Orange Pi One, PC, PC-USB:

```bash
curl -fsSL https://raw.githubusercontent.com/tsogs66/mtbilling-claude/main/scripts/fetch-update-from-github.sh | sudo bash -s -- --enable-timer
```

**Manual, one-time pull** (no timer): `sudo bash /opt/mt-billing/install/mt-billing-update.sh`, or from the panel's Application Updater page.
