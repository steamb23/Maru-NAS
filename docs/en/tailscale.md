# Tailscale

"Tailscale" in "All apps" shows the connection status of the Tailscale installed on this NAS and the devices in your tailnet, and lets you connect, sign in, and change common settings. OMV has no Tailscale plugin, so the app uses the NAS's `tailscale` command directly. The device list contains the login names (email addresses) of tailnet users and the addresses of every device, so only administrators can use it.

> [!NOTE]
> Maru NAS is not affiliated with Tailscale Inc. Tailscale is a registered trademark of Tailscale Inc. The app icon is the Tailscale project's icon (BSD-3-Clause), used unmodified.

## Before you start

- The dashboard does not install Tailscale. Connect to the NAS over SSH and install it by following Tailscale's Linux installation guide. Once it is installed, the app becomes available within a few minutes.
- The dashboard only uses a root-owned executable at `/usr/bin/tailscale` or `/usr/local/bin/tailscale`. If the file is somewhere else, or a user other than root can modify it, Tailscale shows as not installed.
- Viewing the status needs no privileges. Connecting, signing in and changing settings are root operations of the [privileged helper](helper.md), so you need to enter your password again to elevate to root. Accounts that cannot elevate (such as OMV's built-in `admin`) and installations without the helper can only view the status, and the top of the window says why.
- If the Tailscale service (`tailscaled`) is stopped, the window shows the command that starts it (`sudo systemctl enable --now tailscaled`).

## Connecting and signing in

- Connect and disconnect with the "Tailscale connection" switch on the Overview page. Disconnecting keeps you signed in, so you can connect again at any time.
- If a sign-in is needed, press "Sign in…". When the sign-in link appears as a link and a QR code, open it in a new tab or scan the QR code with your phone, and sign in with your Tailscale account. The dialog closes by itself when the sign-in is done. Getting the link can take about 10 seconds.
- This NAS joins the tailnet of whoever signs in with the link. Don't send the link to anyone else. The dashboard does not log or store it.
- If your tailnet requires new devices to be approved, "Waiting for admin approval" appears. Approve this device in the Tailscale admin console.
- Signing in from the dashboard keeps the current settings (device name, subnet routes and so on). However, a device that advertises tags or is connected to another control server (Headscale and the like) cannot sign in again from the dashboard. Sign in with `sudo tailscale up` over SSH.
- "Sign out…" at the bottom of the Settings page expires this device's key and removes it from the tailnet. To use it again you must sign in, and you may need to approve its subnet routes and the like again in the admin console.

## Pages

- **Overview**: the connection status, this NAS's Tailscale addresses (IPv4, IPv6 and MagicDNS name, with copy buttons), the version and key expiry, network roles such as subnet routes and exit node, a device summary, and warnings reported by Tailscale.
- **Devices**: every device in the tailnet. Filter to online devices or exit nodes, and search by name, address or owner. "Ping" on a row gets the Diagnostics page ready to ping that device.
- **Routes & exit nodes** and **Settings**: see "Changing settings" below.
- **Diagnostics**: ping a device (whether the connection is direct or relayed, and the latency), the DNS settings, services shared with Serve or Funnel, and the Tailnet Lock status.
- "Open admin console" in the sidebar opens the Tailscale admin console in a new tab. It only appears when you use Tailscale's control server.
- The desktop widget shows the connection status and IPv4 address, and when placed larger, also the number of devices and the exit node in use. A warning line appears when the key expires within 14 days.
- The status is read again every 5 seconds while the window is open, and every 30 seconds for the widget.

## Changing settings

Values you change on the "Routes & exit nodes" and "Settings" pages are not applied right away. A bar with the number of changes appears at the bottom of the window. Press "Apply…" to review what changes and what to watch out for, and apply them all at once. "Revert" discards all changes.

| Setting | What it does |
|---|---|
| Device name | The name shown in the tailnet. Only lowercase letters, digits and hyphens (-) are allowed. If left empty, the OS host name is used |
| Update notices | Shows a notice on the Overview page when a new version is out |
| Automatic updates | Tailscale installs new versions by itself and restarts its service. Tailscale runs apt directly, so if it overlaps with a [System Updates](system-updates.md) task, one of them may fail to start because of the package lock |
| Use tailnet DNS | Uses MagicDNS and the name servers set by the tailnet administrator. Tailscale changes the NAS's DNS configuration, so the NAS may fail to resolve names if the tailnet name servers don't respond. How this works together with the DNS in OMV's network settings has not been checked |
| Accept subnet routes | This NAS can reach subnets shared by other devices. A route that overlaps this NAS's LAN can cut off the LAN, so overlapping routes are flagged with a warning |
| Block incoming connections | Other devices in the tailnet cannot connect to this NAS |
| Tailscale SSH | Users allowed by the tailnet access rules can log in to this NAS over SSH regardless of OMV's SSH settings |
| Web interface (port 5252) | Tailscale's own web interface can be opened from the tailnet |
| SNAT for subnet routes | Replaces the source address that devices on the subnet see with this NAS's address. When off, the subnet's router needs a separate route to the tailnet |
| Stateful filtering | Blocks connections that did not start from inside, in traffic this NAS forwards (subnet routes, exit node) |
| Subnet routes, exit node | See "Subnet routes and exit nodes" below |

Firewall rule management and the operator account are view-only. To change them, use `sudo tailscale set` over SSH. If an operator account is set, that account can change Tailscale settings without root privileges.

## Subnet routes and exit nodes

- **Subnet routes**: lets tailnet devices reach the LAN through this NAS. Enter a subnet in CIDR form (for example `192.168.1.0/24`), or press one of the NAS's LAN subnets shown under "This NAS's networks". Up to 64 subnets can be added. The full route (`0.0.0.0/0`) is not shared as a subnet; offer the NAS as an exit node instead.
- **Offer as exit node**: other tailnet devices can reach the internet through this NAS.
- Shared subnets and the exit node offer only work after you approve them in the Tailscale admin console. Until then, "Pending approval" appears.
- **Use an exit node**: sends this NAS's internet traffic through another device. Choose from the devices that offer themselves as exit nodes. Outgoing connections of containers running on this NAS, and updates, also go through that device.
- Choosing an exit node when none was in use also turns on "Allow LAN access while using an exit node". If you turn this setting off, other devices on the LAN (including the PC you open this dashboard on) cannot reach this NAS.
- While this NAS is offered as an exit node, it cannot use another exit node.

Subnet routes and the exit node offer need IP forwarding to be on in the NAS. If it is off while you share subnets or offer an exit node, the Overview and Routes & exit nodes pages show a warning, and applying such a change warns you too. To turn it on, connect to the NAS over SSH and run the following command (the same as "How to turn it on" on the Routes & exit nodes page). It stays on after a restart. OMV does not manage this file, so it is not overwritten when OMV regenerates its configuration.

```sh
printf 'net.ipv4.ip_forward = 1\nnet.ipv6.conf.all.forwarding = 1\n' | sudo tee /etc/sysctl.d/99-tailscale.conf && sudo sysctl -p /etc/sysctl.d/99-tailscale.conf
```

## When you reach the dashboard through Tailscale

- If you reach this dashboard through a Tailscale address, the disconnect and sign-out confirmations warn that this page will lose its connection, and applying "Block incoming connections" warns you too. Afterwards, connect using the NAS's LAN address.
- If you reach the LAN address through a subnet route shared by another device, the dashboard cannot tell and does not warn you. It is safer to disconnect or change routes from the LAN.

## Limitations

- The dashboard does not log the sign-in link, but the Tailscale service itself writes it to the system log (`journalctl -u tailscaled`). Accounts that can read the system log can see the link, so finish signing in as soon as you get it.
- Network checks (`tailscale netcheck`), exit node suggestions, choosing another control server (Headscale and the like), advertising tags, switching accounts, signing in with an auth key, and configuring Serve or Funnel are not done from the dashboard. Use the `tailscale` command over SSH.
- There is no way to install Tailscale updates. If you installed it from the APT repository, its updates appear in [System Updates](system-updates.md), and you can also turn on automatic updates.
- If ports are exposed to the internet with Funnel, the Diagnostics page only warns about it. Maru NAS is built for local networks only, so don't expose the dashboard with Funnel.
- Tested with Tailscale 1.104.7. If Tailscale changes its status output format, some items may appear empty.
