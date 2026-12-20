# Settings app

Open it with "Settings" in "All apps", the header (your user name) of the profile menu on the taskbar, or "Open screen settings" in the desktop's right-click menu. It covers only dashboard settings, your own account's profile, security methods, addon package management and information.

| Page | Contents | Who |
|---|---|---|
| Profile | Profile photo (upload and crop), changing email and tags (the same values as Tags in the OMV user editor), opening the OMV user editor (administrators) | All users |
| Screen | Theme (Automatic, Light, Dark), desktop wallpaper (the default wallpaper or an uploaded image), taskbar icon alignment (Center, Left), mobile layout (Automatic, Always, Never; this browser only) | All users |
| General | Language (applies to this browser only) and animations | All users |
| File types | The format each extension opens in when you double-click a file in the file explorer, including files without an extension ([Open as](files.md#open-as)) | All users |
| Security | This session's verification level and "Verify now", whether this browser offers two-step verification at sign-in, managing passkeys, the authenticator app and recovery codes, device codes for a new device, browsers that sign in with a passkey ([Security hardening mode](security.md), [Passkey sign-in](passkey-login.md)) | All users |
| Login screen | Sign-in background, turning the idle animation on or off | Administrators |
| Default screen | The default theme and wallpaper for users who have not chosen their own screen settings | Administrators |
| Server | Changing the workbench address, the SMART check time and whether the web terminal is allowed ([Settings you can change on the web](configuration.md#settings-you-can-change-on-the-web)), privileged helper status and root elevation, file explorer options (reading the shared folder list, showing disk tops, following OMV shared folder privileges, creating disk trashes), current settings and how to change them | Administrators |
| Security policy | Hardening level per feature (web terminal, root elevation, file explorer and its check scope), how long passkey sign-in lasts, passkey public address status, resetting users' sign-in methods | Administrators |
| Addons | Uploading addon packages (`.maru-addon`), reviewing permissions before installing, turning installed packages on or off and removing them, package details (permissions, SHA-256, who installed it), the sync status of addon backends and syncing again ([Addon packages](addons.md)) | Administrators |
| Update | [Update channel](upgrade.md#update-channel), checking for a new version, the commit list and new settings, [upgrading from the dashboard](upgrade.md#upgrading-from-the-dashboard) | Administrators |
| About | Version, license, open source notices | All users |

- Administrator pages are visible only to OMV administrator accounts, and their settings apply to all users.
- With the mobile layout, windows fill the screen one at a time and a bottom bar replaces the taskbar. Tap the pill in the middle of the bar to line up the open windows as cards. Swipe sideways and tap a card to switch to that window, or swipe a card up or tap × to close it. While the cards are shown, tap the pill again to go to the desktop. Swipe the pill sideways to switch straight to the previous or next window, or touch and hold it for the current window's menu (new window, go to the desktop, close). The browser's back button closes whatever is open on top (a dialog, a menu, All apps, the notification center or the cards), and while a window is shown it goes to the desktop without closing the window. "Automatic (phones only)" turns it on only on devices whose screen is less than 600px on its shorter side. Unlike the other screen settings, it is saved in this browser only.
- Wallpapers can be PNG, JPEG or WebP, up to 20 MB. The reverse proxy's request body size limit must also be larger than that ([Proxy requirements](reverse-proxy.md#proxy-requirements)).
- Addon package files can be up to 64 MiB. Installing, updating, turning a package back on and deleting backend data happen only after you enter your password again (and confirm with a security method if you registered one).
- The sign-in background is shown before signing in, so anyone who can reach the dashboard address can see it.
- Email and tags in the profile are OMV account information. Saving them leaves pending "Apply changes" in OMV, so for administrator accounts saving also applies them (it does not save if OMV has changes that were not applied yet), and for regular user accounts an administrator has to apply them in the OMV web UI. System accounts such as the OMV default administrator (`admin`), and accounts that OMV does not allow to be edited, cannot be changed.
- Change the password, groups and other account information, and any other OMV or operating system settings, in the OMV web UI.
