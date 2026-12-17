# Container Manager

"Container Manager" in "All apps" creates and edits the compose files of the OMV compose plugin (openmediavault-compose from omv-extras), and brings projects up, takes them down, and restarts them. It does the same job as "Services › Compose › Files" in the OMV Workbench, and can also restart projects (`docker compose restart`), which the Workbench can't. Only administrators can use it, and it only appears when the compose plugin is installed.

- The "Containers" app, which shows containers one by one and starts or stops them, is still there. Administrators see an "Open in Container Manager" button in its window, which opens the [containers view](#containers-view) of this app.
- "Images", "Networks" and "Volumes" in the sidebar let you view, create and delete Docker images, networks and volumes (see the [images view](#images-view), [networks view](#networks-view) and [volumes view](#volumes-view)).
- "Open in OMV Workbench" at the bottom of the sidebar opens the same page in the Workbench. It's only shown when the [OMV Workbench address](configuration.md#opening-the-omv-workbench) is set.

## Project list

- Each compose file is one project. The table shows the name and description, the state (number of running and stopped containers), services and images, ports, and when the file was modified. When the table area is narrow, the modified, services and images, and port columns are hidden in that order.
- Clicking a port opens it in a new tab. The host is the same one the OMV Workbench uses for port links (the host name of the URL in the compose settings, or the NAS's fully qualified host name). Ports published only on loopback and UDP ports have no link.
- Click a column header (Name, State, Services · Images, Ports, Modified) to sort by that column, and click it again to reverse the order. When the window opens, the table is sorted by state so running projects come first (all running, partly running, stopped, down, then optional services only). Projects with the same value are in name order, and projects without containers, ports or a modified time stay at the bottom in either direction. The sort is kept until you close the window.
- Drag the line between two column headers to change the width of the columns on both sides, and double-click it to go back to the default width. With the keyboard, focus the line, use the Left and Right arrow keys to resize, and press Enter to reset. The widths you set are saved per user. The container, image, network and volume tables, the process table in System Information and the tables in [Disk Usage](disk-usage.md) work the same way.
- The list refreshes every 10 seconds while the window is visible. It also refreshes right after a command finishes, and when you click the refresh button in the toolbar.
- Click a row to select it, and double-click it to open the editor. When a single project is selected, "Edit" in the toolbar also opens it. The row's "More actions" button or the right-click menu offers commands, Check file, Containers, Logs, Reload from file, and Delete.
- If no shared folder is set in the compose settings, a notice appears instead of the list. Choose a shared folder in the compose settings of the OMV Workbench first.

## Commands

Select one or more projects, then choose a command in the toolbar. Hovering over a button shows the `docker compose` command it runs.

| Command | Runs | Confirmation |
|---|---|---|
| Up | `docker compose up -d` | |
| Restart | `docker compose restart` | Asks |
| Stop | `docker compose stop` | Asks |
| Down | `docker compose down` | Asks |
| Pull images | `docker compose pull` | |
| Up (remove leftover containers) | `docker compose up -d --remove-orphans` | |
| Down (remove leftover containers) | `docker compose down --remove-orphans` | Asks |
| Build, Pull and build, Build without cache | `docker compose build`, `build --pull`, `build --no-cache` | |

- The commands that remove leftover containers and the build commands are under "More commands". Build commands are only available when every selected project uses `build` in its compose file.
- Restart stops the containers and starts them again. If you changed the compose file, run Up instead of Restart to apply the change.
- Down removes the containers and the default network. Volumes and data folders stay, and Up creates the containers again.
- When you select several projects, they run one at a time in name order, regardless of the order you selected them in or how the table is sorted. If the command fails in one project, the remaining projects still run.

## Editor

- The editor shows the compose file (`compose.yml`), the environment file (`.env`) and the override in separate tabs. Tabs you changed get a dot, and the bottom line shows the cursor position and the file type.
- It highlights YAML and environment file syntax and supports find and replace (Ctrl+F). The Tab key inserts 2 spaces. Tab characters are marked, because YAML indentation can't use them.
- Ctrl+S saves. "Save and up" saves and then brings that project up right away.
- If you leave with unsaved changes, the editor asks whether to discard them.
- To create a project, choose "New project" in the toolbar, enter a name and description, and click "Create" in the editor. The project only exists after that. The name becomes the folder name under the compose shared folder and the docker compose project name, so it can use only lowercase letters, digits, `-` and `_` (up to 64 characters), and can't be changed later.
- Each file can be up to 256 KiB. The description is a single line of up to 512 bytes.

### Values replaced on save

The editor's help button opens the table below next to the editor. When saving, OMV replaces these values with actual values in the file.

| You write | Replaced with |
|---|---|
| `CHANGE_TO_COMPOSE_DATA_PATH` | Path of the data shared folder in the compose settings |
| `CHANGE_TO_COMPOSE_NAME` | Project name |
| `${{ sf:"name" }}` | Path of the named shared folder |
| `${{ uid:"name" }}`, `${{ gid:"name" }}` | ID of the named user (UID) or group (GID) |
| `${{ tz }}` | Time zone of the NAS |
| `${{ nfp: 8080 }}` | A port, counting up from the number given, that no other compose file uses. It is saved as a number |

- Values written like `${PUID}` are read by docker compose from this project's environment file and the global environment.
- Saving leaves running containers as they are. Run Up to apply your changes.

### When saving is rejected

- Every time you save, OMV checks the file with `docker compose config` and doesn't save it if there is an error. The editor then shows OMV's error message above the editor, and if the line number is known, marks that line and offers "Go to line N".
- OMV saves the file with a comment added at the top, so line numbers in errors may differ slightly from the editor.
- "Check file" in the row menu and "Check" in the editor check the saved file the same way. In the editor, you can check after saving.

## Reloading from file and deleting

- "Reload from file" replaces what OMV has stored with the contents of the compose file on disk. Use it after editing the file on disk directly, for example over SSH. Without reloading, OMV keeps what it has stored, and the next save from the dashboard or the OMV Workbench overwrites your changes on disk.
- "Delete" first brings the project down, then deletes the compose file, environment file and override, and removes the project from the OMV list. Data folders stay. This can't be undone.
- Delete doesn't start while another task is running. It waits until Down finishes, so it can take a while.
- When a project is deleted, OMV leaves a pending compose configuration change (the same happens when you delete it in the OMV Workbench). Container Manager applies this change right after deleting, so no pending changes notice is left in the Workbench. Saving the global environment works the same way.
- Applying rewrites every compose file from what OMV has stored. If OMV has other configuration changes that haven't been applied, Container Manager doesn't delete or save the global environment, so that it doesn't apply those changes too. Apply or revert them in the OMV Workbench first.
- If applying fails after deleting or saving, the deletion or saved content stays and the change remains pending. Apply it in the OMV Workbench.

## Containers and logs

- "Containers" in the row menu shows the result of `docker compose ps`, and "Logs" the result of `docker compose logs`, inside the window.
- Logs show the last 500 lines per container and aren't updated live. Use "Reload" to get them again.
- Values in the output that look like passwords, tokens or keys (`PASSWORD=…`, `API_KEY: …` and so on) are hidden, and "Show hidden values" reveals them. They are only hidden on screen, so copied output contains the original values.

## Containers view

"Containers" in the sidebar shows all Docker containers on the NAS in one table, and starts and stops one or more of them. Containers created outside compose projects (with `docker run`, for example) are shown too.

- The table shows the name with the project and service below it ("Outside OMV projects" for containers outside projects), the state, image, CPU, memory and ports. When the table area is narrow, the image, port, and CPU and memory columns are hidden in that order. At the default window size the image column isn't shown; widen or maximize the window to see it. While the CPU and memory columns are hidden, CPU and memory aren't fetched.
- If a container has a health check, the state includes its result (healthy, unhealthy, checking), and containers that stopped with a non-zero exit code are marked with a warning color. Below it, the status text from docker (`Up 3 days` and so on) is shown in English as is.
- CPU and memory are only shown for running containers. Hover over the memory to see the limit.
- Click a column header to sort by that column. When the window opens, the table is sorted by state so running containers come first, and CPU and memory sort from the largest value when first clicked. Containers without a value stay at the bottom in either direction.
- Filter with "All", "Running" and "Stopped" in the toolbar, and find by name, image, project or service in the search box. "Running" also includes paused and restarting containers.
- While the window is visible, the list is refreshed every 10 seconds. OMV reuses the same result for the cache time in the compose settings (60 seconds by default), so changes made outside the dashboard can show up late. "More actions" › "Refresh list" in the toolbar clears OMV's cache and gets the list right away. The cache is also cleared and the list refreshed after an action here or when a compose command finishes.
- CPU and memory are fetched every few seconds without going through OMV's cache. Each `docker stats` run takes about 2 seconds, so the values change about every 5 seconds. Meanwhile the NAS keeps running `docker stats`, so if that's a burden, turn off "More actions" › "Live CPU and memory" in the toolbar. When it's off, OMV's cached values are fetched every 20 seconds, so the values change once per cache time (60 seconds by default). This setting isn't saved, so it's on again each time you open the window. CPU and memory aren't fetched while the browser tab isn't visible or the window is too narrow to show their columns.
- For a project's container, "Edit project" in the row menu opens the editor for that project.
- If the Docker service is stopped, a notice is shown instead of the list.

### Container actions

Select one or more containers, then choose an action in the toolbar, or in the row's "More actions" or the right-click menu. The menus show the `docker` command next to each action.

| Action | What it runs | Confirmation | Possible states |
|---|---|---|---|
| Start | `docker start` | | Stopped, Created, Dead |
| Stop | `docker stop` | Asks | Running, Restarting, Paused |
| Restart | `docker restart` | Asks | Running, Restarting, Stopped, Created |
| Pause | `docker pause` | | Running |
| Resume | `docker unpause` | | Paused |
| Delete | `docker rm` | Asks | Stopped, Created, Dead |

- Pause, Resume and Delete are under "More actions" in the toolbar.
- With several containers selected, the action runs one by one only on the containers it applies to. If one fails, the rest still run, and the error is shown below the failed container's row.
- A stopped container doesn't start again even with a restart policy (`restart:`). With the `always` policy, though, it starts again when the Docker service or the NAS restarts.
- Delete only deletes stopped containers. Files changed inside the container are lost; volumes and images stay. A project's containers are created again when you bring the project up.
- Actions aren't server jobs, so the window doesn't switch to the job view; the row shows the progress instead. If an action hasn't finished after 2 minutes it's shown as failed, but it may still be running on the server, so check the state in the list.
- While a compose command, an image pull or a [system update](system-updates.md) is running, actions that change the state are blocked; you can still view logs and details.

### Deleting all stopped containers

- "More actions" › "Delete all stopped containers" in the toolbar deletes every container that isn't running with `docker container prune --force`. It deletes all of them regardless of the selection, including containers created outside projects. Volumes and images stay.
- When it finishes, a dialog tells you how many containers were deleted and how much space was reclaimed.

### Logs and details

- "Logs" shows the last 500 lines of the container with `docker logs`. The time docker adds to each line is dimmed. It isn't updated live, so use "Reload" to get it again. Values that look like passwords are hidden the same way as in [Containers and logs](#containers-and-logs).
- "Details" shows the result of `docker inspect` in Overview (image, state, times, restart policy, command, ports, mounts, networks, IDs), Environment, Labels and Raw tabs.
- In the Environment and Raw tabs, values whose names contain `PASSWORD`, `SECRET`, `TOKEN`, `API_KEY` and so on are hidden; "Show hidden values" reveals them. They're only hidden on screen, so copied text contains the original values. The dashboard doesn't store the details.
- If the output is larger than 1 MiB, it isn't split into tables and only the beginning of the raw output is shown.

## Images view

"Images" in the sidebar shows the Docker images on the NAS in one table, and pulls and deletes images.

- The table shows the image (repository and tag), usage, update, size and creation date. When the table area is narrow, the created, update and usage columns are hidden in that order.
- When several untagged images are gathered into one row, that row's size is the size of the largest of them and is shown with "≥". Totals that include such a row are shown with "≥" too.
- Usage shows the projects that use the image; click a name to open the editor for that project. Images used by stopped containers are in use too. If no container uses an image, it's "Unused".
- Update is the result of the compose plugin comparing the image with the registry (up to date, update available, not checked, check failed, check timed out). It shows "Checking" while the comparison is running.
- Click a column header to sort by that column, filter with "All", "In use", "Unused" and "Updates available" in the toolbar, and find by repository, tag, project or ID in the search box.
- Turn on "Group" in the toolbar to show the tags of the same repository as one group; untagged images are gathered into one group at the bottom. Filtering and searching still apply while grouped.
- The list is shown first, and updates are checked after that. OMV checks the images against their registries one by one, so with many images or a slow registry this can take a few minutes. Meanwhile the toolbar shows how long it has taken, and the results appear all at once after every image has been checked.
- If the compose plugin uses Podman, the list may not be shown first. In that case it appears after the update check finishes.
- The list is refreshed when you open the images view, after an action here, after a compose command or image pull finishes, and every minute while it stays open. Updates are checked again when 5 minutes have passed since the last check or when you have pulled a new image here. To check again right away, use "More actions" › "Refresh list".
- If the Docker service is stopped, a notice is shown instead of the list.
- While a compose command, an image pull or a [system update](system-updates.md) is running, pulling, deleting and deleting all are blocked; you can still view details.
- To tag an image or push it to Docker Hub, use "More actions" › "Open in OMV Workbench" to open the images page in the Workbench. It's only shown when the [OMV Workbench address](configuration.md#opening-the-omv-workbench) is set.

### Pulling images

- Enter an image name (`nginx:latest`, `ghcr.io/example/app:1.0` and so on) in "Pull new image…" in the toolbar and click "Pull" to pull it with `docker image pull`. The name must follow docker's image name rules, and repository names can't contain uppercase letters.
- Select images in the table and click "Pull" to pull them again under the same name and get the new version. With several images selected, they're pulled one by one; if one fails, the rest are still pulled. Images without a name to pull can't be pulled again.
- A pull is a server job like a compose command. The window switches to the job view, the pull continues even if you close the window, and you're notified of the result ([Progress and results of commands](#progress-and-results-of-commands)). If pulling one image takes more than 2 hours, the dashboard stops waiting and marks the result as unknown.
- For an image that couldn't be pulled, the job view shows only its name. OMV doesn't pass on docker's output for a failed pull, so the reason isn't shown. Check the image name and tag, and whether the registry requires a login.
- Pulling a new version doesn't change containers that already exist; they keep using the old image. To switch to the new image, bring the project up again. When the pull finishes, the images view shows buttons that open the projects using the image.
- After a new version is pulled, the old version stays as an untagged image. To reclaim the space, delete untagged images with [Deleting all images](#deleting-all-images).

### Deleting images

- Select images and click "Delete" in the toolbar, or choose "Delete" in the row's "More actions" or the right-click menu, to delete them with `docker image rm`. If the image has other tags, only the selected tag is removed and the image stays.
- Images used by containers aren't deleted, even if only stopped containers use them. The confirmation dialog shows the names of the images left out.
- With several images selected, they're deleted one by one, and if docker refuses any of them, its output is shown.
- Deleted images can't be restored. To use one again you have to pull it again, and an image that's gone from the registry can't be pulled again.

### Deleting all images

"More actions" › "Delete all images…" in the toolbar, or "Delete all…" in the untagged images group while grouping is on, deletes one of two kinds of images. It deletes them regardless of the selection.

| Choice | What it runs | Images it deletes |
|---|---|---|
| Untagged images | `docker image prune --force` | Images without tags that no container uses |
| All unused images | `docker image prune --all --force` | Every image no container uses, tagged or not |

- The dialog shows the number and size of images counted from the current list. Docker decides which images are actually deleted at that moment.
- "All unused images" also deletes the images of projects that are down. Bringing such a project up again pulls its images again, so a project whose image is gone from the registry can no longer be brought up.
- When it finishes, a dialog tells you how many images were deleted and how much space was reclaimed.

### Image details

- "Details" in the row's "More actions" or the right-click menu, or in the toolbar with one image selected, shows the result of `docker image inspect` in Overview (tags, digests, ID, creation date, platform, size and layer count, command, working directory, user, ports, volumes), Environment, Labels and Raw tabs.
- Values that look like passwords are hidden the same way as in [Logs and details](#logs-and-details). If the output is larger than 1 MiB, only the beginning of the raw output is shown.

## Networks view

"Networks" in the sidebar shows the Docker networks on the NAS in one table, creates and deletes networks, and connects containers to them and disconnects them.

- The table shows the name, the driver (for macvlan and ipvlan, the parent interface and mode below it), the subnet and gateway, and the number and names of connected containers. When the table area is narrow, the driver and subnet columns are hidden in that order.
- `bridge`, `host` and `none`, which Docker always keeps, are marked "Built-in". You can't select or delete them.
- If a name starts with a compose project name and `_` (such as `<project>_default`), the network is assumed to come from that project, which is shown below the name, and "Edit project" in the row menu opens that project's editor. This guess is based on the name only, so it can be wrong.
- Networks with no connected containers are marked "Unused". Filter with "All", "In use" and "Unused" in the toolbar, and find by name, driver, subnet or connected container name in the search box.
- Click the triangle at the left of a row to see each connected container with its state and its IP on that network. Stopped containers have no IP.
- While the window is visible, the list is refreshed every 15 seconds. "More actions" › "Refresh list" in the toolbar clears OMV's cache and gets the list right away. If the [OMV Workbench address](configuration.md#opening-the-omv-workbench) is set, "Open in OMV Workbench" in the same menu opens the networks page of the Workbench.
- While a compose command, an image pull or a [system update](system-updates.md) is running, creating, deleting, connecting, disconnecting and deleting all are blocked; you can still view details.
- If the Docker service is stopped, a notice is shown instead of the list.

### New network

- In "New network…", set the name and driver and click "Create". The driver is one of `bridge`, `macvlan` and `ipvlan`. `overlay`, which needs Swarm, can't be created.
- With "Internal only" on a `bridge` network, its containers can't communicate outside the NAS.
- `macvlan` and `ipvlan` need a parent interface. Pick one of the devices OMV reports (the `veth` devices created for each container are left out of the list), or type a device name that isn't in the list, such as a VLAN device (`eth0.20`). If you leave the mode empty, Docker's default is used (`bridge` for macvlan, `l2` for ipvlan).
- "Advanced IP settings" sets the IPv4 subnet, gateway, IP range, auxiliary addresses (`name=IP` pairs separated by commas) and the IPv6 subnet and gateway. Leave them empty to let Docker choose. The gateway, IP range and auxiliary addresses must be inside the subnet.
- If an entry doesn't follow the rules, the reason is shown below that field and the network can't be created. If Docker refuses (a subnet that overlaps another network, a parent interface that doesn't exist and so on), Docker's output is shown, and "Edit input" takes you back to what you entered.

> [!WARNING]
> Containers on a macvlan or ipvlan network join the LAN directly. Match the subnet and IP range to the LAN, but keep them clear of the range your router's DHCP hands out and of other devices' addresses. If they overlap, addresses conflict with devices on the LAN. Also, these containers and the NAS itself can't reach each other by default.

- Networks written in a compose file are created by compose when the project is brought up. A network shared by several projects can be created here and referred to with `external: true` in the compose files.

### Connecting and disconnecting containers

- Choose the container to connect from "Connect container…" in the expanded row or the row menu. Containers that are already connected aren't listed, and containers that use the `host` or `none` network can't be chosen. Containers can't be connected to the `host` and `none` networks.
- On a network with a subnet you set yourself, you can give the container a fixed IPv4 address. Leave it empty to let Docker choose; the built-in `bridge` network doesn't accept fixed addresses.
- "Disconnect" in the expanded row disconnects right away without asking. A running container immediately loses what it was doing over that network.
- Connections made or removed here aren't written to the compose file. When the project is brought up again and its containers are recreated, they go back to the compose file's settings, so write connections you want to keep under `networks:` in the compose file.
- If Docker refuses, its output is shown in the dialog or below that container's line.

### Deleting networks

- Select one or more networks and click "Delete"; after you confirm, they're deleted one by one with `docker network rm`. For networks that fail, the reason and Docker's output are shown below the row.
- A network with connected containers can't be deleted even if only stopped containers are connected, so it's left out of the confirmation dialog, which shows the connected containers. If every selected network is like this, you're told that they can't be deleted. Disconnect the containers first, or for a project's network, bring the project down.
- "More actions" › "Delete all unused networks" in the toolbar deletes every unused network except the built-in ones with `docker network prune --force`. It deletes them regardless of the selection, and the confirmation dialog shows the networks that are expected to be deleted.
- Deleting all also deletes networks that only stopped containers are connected to. Those containers may not start until the network exists again. For a project's containers, the network is created again when you bring the project up.
- When deleting all finishes, a dialog lists the deleted networks. Deleting and deleting all can't be undone.

### Network details

- "Details" shows the result of `docker network inspect` in Overview (driver, scope, creation time, internal only, IPv6, IP settings, driver options, running connections, ID), Labels and Raw tabs. You can view them while a task is running.
- If the output is larger than 1 MiB, it isn't split into tables and only the beginning of the raw output is shown.

## Volumes view

"Volumes" in the sidebar shows the Docker volumes on the NAS in one table, and creates and deletes volumes.

- The table shows the name with the project or "Unnamed volume" below it, the size, the containers using it and the driver. The project is shown when the volume name starts with `<project name>_`. When the table area is narrow, the driver and "Used by" columns are hidden in that order.
- The size bar is drawn relative to the largest volume, and volumes that no container uses are marked with a warning color. Volumes of unknown size show "—". OMV reuses the size for the cache time in the compose settings, so it can change late.
- "Used by" includes stopped containers. Click a container name to open the [Containers view](#containers-view).
- Turn on "Split" in the toolbar to group volumes into "In use", "Unused · Named" and "Unused · Unnamed"; turn it off to see one table. It's on when the window opens, and the largest volumes come first. Find by name, container, driver or project in the search box.
- While the window is visible, the list is refreshed every 15 seconds. "More actions" › "Refresh list" in the toolbar clears OMV's cache and gets the list right away.
- "More actions" › "Create bind mount path" opens the same page in the OMV Workbench. It's only shown when the [OMV Workbench address](configuration.md#opening-the-omv-workbench) is set.

### New volume

- "New volume…" creates a volume with the `local` driver. The name must be two or more characters that start with a letter or digit and use only letters, digits, `_`, `.` and `-`, and it can't be the name of an existing volume.
- Turn on "Connect a remote share" to use a path exported by an NFS server or a CIFS (SMB) share as the volume. The options passed to Docker are shown at the bottom of the dialog. The share is connected when a container uses the volume, so a wrong server address or path still creates the volume, and starting a container that uses it fails.
- The CIFS password stays in plain text in the volume options and is visible to anyone who can run `docker volume inspect` on the NAS. Use an account only for this volume. The dashboard hides the password in the details and in error output. The password can't contain a comma (`,`).
- To set driver options or labels, create the volume in the OMV Workbench.

### Deleting volumes

- Select one or more volumes and click "Delete" to delete them with `docker volume rm`. The data in the volume is deleted with it, and this can't be undone. For volumes that fail, the reason and Docker's output are shown below the row.
- A volume that a container uses can't be deleted even if the container is stopped, so it's left out of the confirmation dialog, which shows the containers using it. Delete those containers first.
- "More actions" › "Delete all unnamed volumes" deletes every unnamed volume that no container uses with `docker volume prune`. "Delete all…" in the "Unused · Unnamed" group does the same when "Split" is on. Named volumes stay, but Docker versions older than 23 also delete unused named volumes. When it finishes, a dialog tells you how many volumes were deleted and how much space was reclaimed.
- While a compose command, an image pull or a [system update](system-updates.md) is running, creating and deleting are blocked.

### Volume details

- "Details" shows the result of `docker volume inspect` in Overview, Options, Labels and Raw tabs. Passwords (`password=`) in the options and the raw output are shown hidden and can't be revealed.

## Global environment

- "Global environment" in the sidebar edits OMV's `global.env`. When it's on, every compose project reads this content.
- Changes apply the next time a project is brought up.
- Saving applies OMV's compose configuration change right away (the same applying as in [Reloading from file and deleting](#reloading-from-file-and-deleting)).

## Progress and results of commands

- Commands run on the server. When you start a command, the window switches to the task view, which shows each project's progress (waiting, running, done, failed), exit code, time taken, and the output as it comes in.
- Closing the window or signing out doesn't stop the command. The dashboard watches it to the end and notifies the administrator who started it. "View output" in the result notification opens the task view in this window.
- A command on several projects uses the session of a signed-in administrator to start each next project. While no administrator is signed in, it only finishes the current project, and the remaining projects start when an administrator signs in again ("Waiting").
- If the command fails, the names of the failed projects appear and error lines in the output are highlighted. The "Edit …" button with the failed project's name opens that project's editor right away.
- When the window is closed, the running command appears under "Background tasks" at the top of the notification center.
- While a command is running and the window is visible (not minimized, and the browser tab isn't hidden), your session doesn't expire.
- Only one server task runs at a time. Compose commands, image pulls, and checking for and installing updates in [System updates](system-updates.md) don't overlap, so if another task is running, you can start yours after it finishes.
- How long result notifications are kept, how many are kept, and how to dismiss them work the same as in System updates ([Progress and results](system-updates.md#progress-and-results)).

## Limitations

- Container Manager is built on the behavior of compose plugin 8.2. With older plugins, some features (such as Check file) may not work.
- It is built for Docker. Using the compose plugin with Podman hasn't been checked.
- While no administrator is signed in, the dashboard can't receive the output. If the NAS restarts in the meantime, the result is unknown and projects that hadn't started are skipped. Check the actual state in the project list.
- If the command for one project hasn't finished after 2 hours, the dashboard stops waiting and marks the result as unknown. It may still be running on the server, so check the project states.
- If you open the same task in the notification panel of the OMV Workbench and watch it to the end, the dashboard can't read the result, so the result may become unknown or part of the output may be missing.
- OMV builds the list by running `docker compose` for each project, so with many projects the first load can take a few seconds. CPU and memory in the containers view also take a few seconds, because OMV runs `docker stats` to get them. With live CPU and memory on (the default), this runs every few seconds.
- Projects created in the Workbench have no naming rules, so the list can show names you can't create in the dashboard (with uppercase letters, for example). You can still edit these projects and run commands on them.
