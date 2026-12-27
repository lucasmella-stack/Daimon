# systemd — Reference manual you have studied and remember

> systemd for a desktop user: user services, transient units with a memory cap, logs. Verified against systemd 259. Commands are exact.

## Canonical facts (key = value)

- systemd.user.flag = --user
- systemd.user.units_dir = ~/.config/systemd/user
- systemd.reload_units = systemctl --user daemon-reload
- systemd.enable_and_start = systemctl --user enable --now <unit>
- systemd.status = systemctl --user status <unit>
- systemd.failed = systemctl --user --failed
- systemd.logs.user_unit = journalctl --user -u <unit>
- systemd.logs.kernel = journalctl -k
- systemd.transient.command = systemd-run --user
- systemd.transient.scope = systemd-run --user --scope
- systemd.memory.hard_cap = MemoryMax=
- systemd.run_after_logout = loginctl enable-linger

## System manager and user manager

There are two managers. Without a flag `systemctl` talks to the system manager (needs root to change
things). With `--user` it talks to your own user manager: services that run as you, with unit files in
`~/.config/systemd/user/`. Every command below takes `--user` for user units; drop it (and add `sudo`)
for system units.

## Managing a unit

```bash
systemctl --user start my-app.service
systemctl --user stop my-app.service
systemctl --user restart my-app.service
systemctl --user status my-app.service
systemctl --user enable my-app.service        # start it at every login
systemctl --user enable --now my-app.service  # enable and start right away
systemctl --user disable --now my-app.service
systemctl --user is-active my-app.service
systemctl --user is-enabled my-app.service
systemctl --user list-units                   # units currently in memory
systemctl --user list-unit-files              # installed unit files
systemctl --user list-timers
systemctl --user --failed                     # shortcut for --state=failed
systemctl --user reset-failed                 # clear the failed state
systemctl --user cat my-app.service           # show the unit file and its drop-ins
systemctl --user edit my-app.service          # edit a drop-in override
systemctl --user kill my-app.service          # send a signal to the unit's processes
```

After creating or editing a unit file by hand, run `systemctl --user daemon-reload`; until then the
manager keeps the old definition.

## A user service file

```ini
# ~/.config/systemd/user/my-app.service
[Unit]
Description=My app

[Service]
ExecStart=/home/deploy/bin/my-app --port 8080
WorkingDirectory=/home/deploy/my-app
Environment=APP_ENV=production
Restart=on-failure
MemoryMax=2G

[Install]
WantedBy=default.target
```

- `WantedBy=default.target` is what `enable` hooks the service to for a user unit.
- User services stop when your last session ends. `loginctl enable-linger` keeps your user manager
  running without a login, so the services start at boot and survive logout.

## Transient units: `systemd-run`

`systemd-run` starts a command as a unit without writing a file.

```bash
systemd-run --user --unit=my-job ./long-task.sh        # as a transient service, in the background
systemd-run --user --scope --unit=my-job ./task.sh     # as a scope: runs in the foreground, in your terminal
systemd-run --user --scope -p MemoryMax=18G -p MemoryHigh=16G ./start-everything.sh
systemd-run --user -E DISPLAY=:0 --working-directory=/home/deploy/app ./gui-app
systemd-run --user --on-calendar='*-*-* 03:00:00' ./nightly.sh   # realtime timer
systemd-run --user --on-active=600 ./later.sh                    # run after a delay in seconds
```

- `--scope` runs the command as a scope instead of a service: the process stays a child of your
  shell but is placed in its own cgroup, so limits apply to it and to everything it spawns.
- `-p, --property=NAME=VALUE` sets a unit property. `MemoryMax=` is the hard cap: when the cgroup
  goes over it, the kernel kills inside that cgroup only, not the rest of the session.
  `MemoryHigh=` is the soft limit: above it the cgroup is throttled and reclaimed.
- `-u, --unit=` names the unit; `-E, --setenv=NAME=VALUE` sets an environment variable;
  `--working-directory=` sets the directory; `--wait` waits until the service stops;
  `-G, --collect` unloads the unit after it ran, even when it failed.
- A transient service does not inherit your shell's environment: pass what it needs with `-E`.
  `systemctl --user show-environment` prints what the user manager has; `import-environment VAR`
  and `set-environment VAR=VALUE` change it.
- To check which cgroup a process is in: `cat /proc/<pid>/cgroup`.

## Logs: `journalctl`

```bash
journalctl --user -u my-app.service        # logs of a user unit
journalctl --user-unit=my-app.service      # same, from the system journal view
journalctl -u nginx.service                # logs of a system unit
journalctl -f                              # follow
journalctl -n 100                          # last 100 entries
journalctl -b                              # current boot
journalctl -k                              # kernel messages of the current boot (like dmesg)
journalctl --since "10 minutes ago"
journalctl -p err                          # priority range: errors and worse
journalctl -e                              # jump to the end in the pager
journalctl --no-pager -o short-precise
```

- An out-of-memory kill shows up in the kernel log: `journalctl -k | grep -i "out of memory"`.
- A process that exits with status `137` was killed with SIGKILL, often by the OOM killer.
