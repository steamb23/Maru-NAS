# Disk usage

"Disk Usage" in "All apps" scans a disk or folder, shows what takes up the space, and lets you delete or move large files and folders on the spot. Administrators analyze whole disks, and regular users analyze their own home folder and the shared folders shown in the [file explorer](files.md). A scan runs only when you start one; there are no scheduled scans.

## Getting ready

- `ncdu` does the disk scanning. The dashboard does not install `ncdu`. Connect to the NAS over SSH and install it with the following command. The app becomes available within a few minutes.

    ```sh
    sudo apt install ncdu
    ```

- The [privileged helper](helper.md) is required. Without it the app cannot be used.
- Only administrators who can elevate to root can run a full scan. Accounts that cannot elevate (such as OMV's built-in `admin`) can only scan with their own permissions.
- A separate service installed together with the helper does full scans. If you upgraded from a version without this feature and see "The full scan service isn't installed", run `./install.sh` on the NAS again.

## Scanning

| Type | Who can use it | What is counted |
|---|---|---|
| Full scan | Administrators who can elevate to root | Every user's files. It is read-only and reads names and sizes, not file contents |
| Scan with my permissions | Everyone | Files your account can read. Folders that can't be read are left out, and you are told how many there were |

- You can analyze data disks, the system disk (`/`, view only), shared folders and your home folder. Data disks and the system disk are shown to administrators who can run a full scan. With [Show disk tops](files.md#show-disk-tops) turned on for the file explorer, other administrators can also scan data disks with their own permissions.
- A scan continues if you close the window, sign out, or the 5 minutes of root access end. The user who started it gets a notification when it finishes.
- While one disk or shared folder is being scanned, you can scan others at the same time: up to 6 scans per user and 8 in total. Scanning targets on the same hard disk together can take longer than scanning them one after another.
- A scan can take up to 6 hours. Administrators can also stop other users' scans.
- A stopped scan stays as partial results with what was counted so far. In partial results you can't manage files or compare growth.
- Scans run at low priority but read the disk continuously, and sleeping disks wake up. Depending on the disk's speed and the number of files, a scan takes from a few seconds to several hours.
- If you haven't scanned a shared folder or your home folder separately, it is shown from the results of the disk it is on. In that case file types, old files, owners and growth cover the whole disk.

### Scanning one folder again

After cleaning up, right-click a folder in the folder view and choose "Scan only this folder again". Only that folder is read and that part of the latest results is replaced, so it is faster than scanning the whole disk again. No new record is created, and the results are marked "Partly rescanned". In full scan results this also requires root access.

## Viewing results

- **Folders**: expand folders to see their size and their share of the parent folder. Choose the chart with "Off", "Treemap" and "Sunburst" at the top right; your choice is saved per user. Selecting an area of the treemap or sunburst also selects that item in the list. The sunburst groups small items into "Everything else". Click a column header (Name, Size, Growth, Files) to sort by that column, and click it again to reverse the order. The list starts with the largest items, and sorting by name shows folders first. The sort is kept until you close the window.
- **Large files**: large files in order of size. Filter by location, type and size, and find files by name.
- **File types**: size by type, such as videos, photos and archives, and by extension. The type is decided by the extension.
- **Old files**: size by the time files were last modified. Select a bar to see only files older than that. The last opened time is often not recorded, so it is not used.
- **Owners**: the size each account takes up. Shown only to administrators. Files whose account no longer exists are shown by UID.
- **Growth**: compares two records of the same location scanned the same way and shows the folders that grew or shrank. Records of a full scan and of a scan with your permissions are not compared with each other.

Double-click a file, or press Enter, in the lists of the folder view, large files and old files to open it in the same [preview](files.md#preview) window as the file explorer. In the treemap and sunburst, double-click a file to open it. Files in formats that can't be previewed don't open. Use "[Open as](files.md#open-as)" in the right-click menu of the lists to choose a format, and the defaults set in File types in Settings apply here as in the file explorer. Files are read with your own account's permissions, so files you can't open in the file explorer can't be opened here either.

Drag the line between two column headers in a table to change the column widths, and double-click it to go back to the default width. The widths you set are saved per user.

## Cleaning up files

- Select an item and use the bar at the bottom to move it to the trash, move it to another folder, or open it in the file explorer. Permanent deletion is in the dialog that confirms moving to the trash and in the right-click menu of the folder view.
- Deleting and moving are **always done with your own account's permissions**, even in full scan results. There is no way to delete files as root. What you can't do in the file explorer you can't do here either, and the bar at the bottom shows why.
- Items in places not shown in the file explorer (the top of a disk, or folders that aren't shared folders) can't be managed. If an administrator turns on [Show disk tops](files.md#show-disk-tops), administrators can manage them as far as their own account's permissions reach.
- The trash is on the same disk, so moving items to the trash alone does not free space. Emptying the [trash](files.md#trash) does.
- Moving to a different disk copies the items and then moves the originals to the trash. The original of an item that wasn't copied completely stays where it is, and you are told. You become the owner of the copies, and the original permissions and ACLs are not carried over.
- If a [security policy](security.md#security-policy) applies to the file explorer, the same check applies here.
- Items you delete or move also disappear from the results right away. Files changed elsewhere are reflected only after you scan again.

> [!WARNING]
> Deleting `docker` data or folders the system uses can stop services. If you don't know what a folder is, don't delete it, however large it is.

## Scan records

- The 12 most recent records are kept for each location and scan type, and older ones are deleted first. Only the last stopped or interrupted scan is kept.
- Open or delete records with "Manage records" on the Growth tab, or with "Scan records…" in the More menu at the top right of the window. "Delete all but the latest…" keeps only the most recent completed record among those you can delete.
- Deleted records can't be restored, but the files you scanned aren't deleted. The remaining records can still be compared with each other.
- Records of disks you have detached are collected under "Disconnected locations" on the start screen.

## Who can see the results

- Results of a scan with your permissions are visible only to the user who scanned.
- **Full scan results store the folder names of every user, including other users' home folders, and the names of files of 1 MiB or larger.** Any administrator who can elevate to root can see these results, whoever ran the scan. They are not asked for a password each time, but if the [security hardening mode](security.md) sets a level for root elevation, the results open only in sessions that have passed that level.
- Results are stored in the dashboard's state directory. If the dashboard is compromised, the stored names can be exposed even while no administrator is signed in. If that concerns you, delete the records when you are done. Backing up the state directory copies these names too.

## Limitations

- Sizes are the space actually taken up on disk. Hard links are counted once, and btrfs compression and shared blocks (reflinks) are not reflected.
- The disk's used space and the counted size differ slightly. Snapshots, folders that couldn't be read, files that were deleted but are still open, and the file system's own space are not counted.
- For files smaller than 1 MiB only a total per folder is stored, shown as "Small files". You can't find them by name or delete them one by one. With more than 500,000 folders or 300,000 large files, the smallest are folded into the totals of their parent folders.
- Results for the system disk leave out regular users' home folders and `/var/tmp`.
- Folders where another disk is mounted and btrfs `.snapshots` are not counted.
- A mergerfs pool shows the same files as its member disks, so don't add the two sizes together.
- Remote mounts such as NFS and SMB, and other FUSE file systems, can't be scanned with a full scan.
- Items whose names aren't UTF-8 are shown but can't be managed.
