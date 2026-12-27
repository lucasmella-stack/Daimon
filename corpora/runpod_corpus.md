# runpod — Reference manual you have studied and remember

> `runpodctl`, the Runpod command-line tool for GPU Pods. Taken from the official Runpod documentation. Commands are exact; use them verbatim.

## Canonical facts (key = value)

- runpod.cli = runpodctl
- runpod.install = curl -fsSL https://cli.runpod.net | sudo bash
- runpod.config.api_key = runpodctl config --apiKey YOUR_API_KEY
- runpod.setup.guided = runpodctl doctor
- runpod.pod.create = runpodctl pod create
- runpod.pod.list = runpodctl pod list
- runpod.pod.stop = runpodctl pod stop <pod-id>
- runpod.pod.delete = runpodctl pod delete <pod-id>
- runpod.pod.logs = runpodctl pod logs <pod-id>
- runpod.gpu.list = runpodctl gpu list
- runpod.create.container_disk.default_gb = 20
- runpod.create.volume_mount.default = /workspace
- runpod.create.cloud_type.default = SECURE

## Install and configure

```bash
curl -fsSL https://cli.runpod.net | sudo bash   # install script
brew install runpod/runpodctl/runpodctl          # Homebrew
runpodctl version                                # verify the installation
runpodctl doctor                                 # guided setup
runpodctl config --apiKey YOUR_API_KEY           # manual setup: saves the key into config.toml
```

Every Pod you deploy comes preinstalled with `runpodctl` and a Pod-scoped API key.

## Quick start

```bash
runpodctl doctor
runpodctl gpu list
runpodctl template search pytorch
runpodctl pod create --template-id runpod-torch-v21 --gpu-id "NVIDIA RTX 4090"
runpodctl pod list
```

## Command groups

| Group | What it manages |
| --- | --- |
| `runpodctl pod` | Pods (create, list, start, stop, delete) |
| `runpodctl serverless` (alias `sls`) | Serverless endpoints |
| `runpodctl template` (alias `tpl`) | list, search and manage templates |
| `runpodctl hub` | browse and deploy from the Runpod Hub |
| `runpodctl network-volume` (alias `nv`) | network volumes |
| `runpodctl registry` (alias `reg`) | container registry authentications |
| `runpodctl gpu` | list available GPUs |
| `runpodctl datacenter` (alias `dc`) | list datacenters |
| `runpodctl billing` | view billing history |
| `runpodctl user` (alias `me`) | view account information |
| `runpodctl ssh` | manage SSH keys and get connection info |

`runpodctl help` and `runpodctl [command] --help` print the help; `runpodctl completion` generates
shell completions.

## Managing Pods

```bash
runpodctl pod list
runpodctl pod list --all
runpodctl pod list --status exited
runpodctl pod list --since 24h
runpodctl pod get <pod-id>
runpodctl pod start <pod-id>
runpodctl pod stop <pod-id>
runpodctl pod restart <pod-id>
runpodctl pod update <pod-id> --name "new-name"
runpodctl pod delete <pod-id>           # there is no `remove` subcommand: the command is `delete`
runpodctl pod logs <pod-id>
runpodctl pod logs <pod-id> --follow
runpodctl pod logs <pod-id> --since 30m --source system
```

## Creating a Pod: `runpodctl pod create`

```bash
runpodctl pod create --template-id runpod-torch-v21 --gpu-id "NVIDIA GeForce RTX 4090"
runpodctl pod create --image "runpod/pytorch:1.0.3-cu1281-torch291-ubuntu2404" --gpu-id "NVIDIA GeForce RTX 4090"
runpodctl pod create --compute-type cpu --image ubuntu:22.04
```

| Flag | Default | Meaning |
| --- | --- | --- |
| `--template-id` | none | template ID to use for the Pod configuration |
| `--image` | none | Docker image to use |
| `--name` | none | custom name for the Pod |
| `--gpu-id` | none | GPU type, e.g. `NVIDIA GeForce RTX 4090`; required for GPU Pods |
| `--gpu-count` | `1` | number of GPUs to allocate |
| `--compute-type` | `GPU` | `GPU` or `CPU` |
| `--container-disk-in-gb` | `20` | container disk size in GB |
| `--volume-in-gb` | none | persistent volume size in GB (CPU Pods can't have one) |
| `--volume-mount-path` | `/workspace` | mount path for the persistent volume |
| `--ports` | none | comma-separated ports to expose, e.g. `8888/http,22/tcp` |
| `--env` | none | environment variables as a JSON object, e.g. `'{"KEY":"value"}'` |
| `--cloud-type` | `SECURE` | `SECURE` or `COMMUNITY` |
| `--data-center-ids` | none | comma-separated preferred datacenter IDs |
| `--ssh` | `true` | enable SSH on the Pod |
| `--network-volume-id` | none | network volume ID to attach |
| `--min-cuda-version` | none | minimum CUDA version required, e.g. `12.4` |
| `--docker-args` | none | Docker arguments passed at runtime, e.g. `"sleep infinity"` |
| `--wait` | none | block until the Pod is reachable over SSH |
| `--wait-for` | `ssh` | what `--wait` waits for: `ssh` (port 22 reachable) or `running` |
| `--wait-timeout` | `10m` | maximum time to wait with `--wait`, such as `90s`, `10m` or `1h` |

- Community Cloud Pods aren't guaranteed a public IP address.
- `--ports` uses the form `<port>/<protocol>`: `22/tcp` for SSH, `8888/http` for a web service.
