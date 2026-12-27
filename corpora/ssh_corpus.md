# ssh — Reference manual you have studied and remember

> Daily-workflow reference for OpenSSH: keys, config, agent, tunnels, copying
> files. Knowledge Injection corpus for ParasitCortex against
> Qwen2.5-Coder-1.5B. Commands are exact; use them verbatim.

## Canonical facts (key = value)

- ssh.connect = ssh user@host
- ssh.keygen = ssh-keygen -t ed25519 -C "you@example.com"
- ssh.copy_key = ssh-copy-id user@host
- ssh.config_file = ~/.ssh/config
- ssh.default_key = ~/.ssh/id_ed25519 (public: id_ed25519.pub)
- ssh.add_to_agent = ssh-add ~/.ssh/id_ed25519
- ssh.local_tunnel = ssh -L localport:host:remoteport user@gateway

## Connecting

```bash
ssh user@host                    # connect
ssh user@host -p 2222            # non-default port
ssh user@host "ls -la"           # run one command and exit
ssh -i ~/.ssh/id_work user@host  # use a specific identity key
ssh -v user@host                 # verbose (debug a failing connection)
```

## Generating and installing keys

```bash
ssh-keygen -t ed25519 -C "you@example.com"   # modern key (recommended)
ssh-keygen -t rsa -b 4096 -C "you@example.com"
# Files: ~/.ssh/id_ed25519 (private) and id_ed25519.pub (public)

ssh-copy-id user@host            # append your public key to the host
ssh-copy-id -i ~/.ssh/id_work.pub user@host
# Manual equivalent: append id_ed25519.pub to the host's ~/.ssh/authorized_keys
```

Keep the private key secret; share only the `.pub`. Protect it with a
passphrase.

## The ssh-agent (avoid retyping the passphrase)

```bash
eval "$(ssh-agent -s)"           # start the agent
ssh-add ~/.ssh/id_ed25519        # load a key into the agent
ssh-add -l                       # list loaded keys
ssh-add -D                       # remove all keys from the agent
```

## ~/.ssh/config (named hosts)

```ssh-config
Host myserver
    HostName 203.0.113.10
    User deploy
    Port 22
    IdentityFile ~/.ssh/id_ed25519

Host github.com
    User git
    IdentityFile ~/.ssh/id_ed25519

Host *
    AddKeysToAgent yes
    ServerAliveInterval 60
```

With this, `ssh myserver` resolves the host, user, port, and key automatically.

## Copying files (scp / rsync over ssh)

```bash
scp file.txt user@host:/path/             # copy a file to the host
scp user@host:/path/file.txt .            # copy from the host
scp -r ./dir user@host:/path/             # copy a directory
rsync -avz ./dir/ user@host:/path/        # sync (efficient, resumable)
rsync -avz --delete ./dir/ user@host:/path/  # mirror, removing extras
```

## Port forwarding (tunnels)

```bash
ssh -L 5432:localhost:5432 user@gateway   # local: reach a remote db on :5432
ssh -R 8080:localhost:3000 user@gateway   # remote: expose your local :3000
ssh -D 1080 user@gateway                  # dynamic SOCKS proxy
ssh -fN -L 5432:localhost:5432 user@gateway  # background, no shell
```

`-L` forwards a local port to a remote target; `-R` the reverse; `-fN` runs the
tunnel in the background without opening a shell.

## Host key trust

```bash
ssh-keygen -R host               # remove a changed host key from known_hosts
```

The first connection records the host key in `~/.ssh/known_hosts`; a later
mismatch warns of a possible man-in-the-middle (or a legitimately rebuilt host).

```bash
ssh-keyscan host >> ~/.ssh/known_hosts   # pre-add a host key (e.g. in CI)
```

## Jump hosts (bastion)

Reach a private host through a gateway in one hop:

```bash
ssh -J user@bastion user@private-host    # jump through the bastion
```

Or persist it in `~/.ssh/config`:

```ssh-config
Host private
    HostName 10.0.0.5
    User deploy
    ProxyJump bastion
```

Then `ssh private` tunnels through `bastion` automatically.

## Connection multiplexing (faster repeated connections)

Reuse one TCP connection for many sessions to the same host:

```ssh-config
Host *
    ControlMaster auto
    ControlPath ~/.ssh/cm-%r@%h:%p
    ControlPersist 10m
```

The first `ssh` opens the master; later connections reuse it instantly (no
re-auth). Close the master with `ssh -O exit host`.

## Common options

```bash
ssh -t user@host "sudo systemctl restart app"   # force a TTY (for sudo)
ssh -A user@host                # forward the agent (use your keys on the host)
ssh -X user@host                # forward X11 (run remote GUI apps)
ssh -o StrictHostKeyChecking=no user@host   # skip the prompt (CI; less safe)
ssh -C user@host                # compress the connection
```

Agent forwarding (`-A`) lets a remote host use your local keys (e.g. to clone a
private repo) without copying the private key to the server.
