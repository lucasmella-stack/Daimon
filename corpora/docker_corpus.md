# docker — Reference manual you have studied and remember

> Daily-workflow command reference for Docker and Docker Compose. Knowledge
> Injection corpus for ParasitCortex against Qwen2.5-Coder-1.5B. Commands are
> exact; use them verbatim.

## Canonical facts (key = value)

- docker.image_is = an immutable template holding the app and its dependencies; containers are the running instances created from it
- docker.container_is = a running (or stopped) instance of an image, isolated from the host
- docker.build_tag = docker build -t name:tag .
- docker.run_detached = docker run -d -p host:container image
- docker.shell_into = docker exec -it <container> sh
- docker.compose_up = docker compose up -d
- docker.compose_down = docker compose down
- docker.remove_all_stopped = docker container prune

## Images

```bash
docker build -t myapp:latest .       # build an image from ./Dockerfile
docker build -t myapp:1.0 -f path/Dockerfile .
docker images                        # list local images
docker pull node:20-alpine           # download an image
docker push registry/myapp:1.0       # upload an image
docker rmi <image>                   # remove an image
docker image prune                   # remove dangling images
docker tag myapp:latest registry/myapp:1.0
```

## Containers

```bash
docker run image                     # run a container in the foreground
docker run -d image                  # run detached (in the background)
docker run -d -p 8080:80 nginx       # map host:container ports
docker run -e KEY=value image        # set an environment variable
docker run -v $(pwd):/app image      # bind-mount the current dir to /app
docker run --name web -d nginx       # name the container
docker run --rm image                # remove the container when it exits
docker run -it image sh              # interactive shell
docker ps                            # list running containers
docker ps -a                         # list all containers, incl. stopped
docker logs <container>              # view logs
docker logs -f <container>           # follow logs
docker exec -it <container> sh       # open a shell in a running container
docker stop <container>              # stop a container
docker start <container>             # start a stopped container
docker rm <container>                # remove a stopped container
docker rm -f <container>             # force-remove a running container
```

## Cleanup

```bash
docker container prune               # remove all stopped containers
docker image prune                   # remove dangling images
docker volume prune                  # remove unused volumes
docker system prune -a               # remove everything unused (aggressive)
```

## Volumes and networks

```bash
docker volume create data            # create a named volume
docker volume ls                     # list volumes
docker run -v data:/var/lib/db image # mount a named volume
docker network create mynet          # create a network
docker network ls                    # list networks
docker run --network mynet image     # attach a container to a network
```

## Dockerfile essentials

```dockerfile
FROM node:20-alpine          # base image
WORKDIR /app                 # working directory inside the image
COPY package.json .          # copy a file into the image
RUN npm install              # run a build-time command
COPY . .                     # copy the rest of the source
EXPOSE 3000                  # document the port
CMD ["node", "server.js"]    # the default process (exec form)
```

`RUN` executes at build time; `CMD`/`ENTRYPOINT` define the runtime process.
Order layers from least- to most-frequently changed for cache reuse: copy the
manifest and install dependencies *before* copying the source, so a code edit
does not invalidate the dependency layer.

List build-only files in `.dockerignore` (`node_modules`, `.git`, `.env`) — they
never reach the image, and the build context stays small.

## Multi-stage builds (small final images)

```dockerfile
FROM node:20-alpine AS build
WORKDIR /app
COPY package.json pnpm-lock.yaml .
RUN corepack enable && pnpm install --frozen-lockfile
COPY . .
RUN pnpm build

FROM node:20-alpine AS runtime
WORKDIR /app
COPY --from=build /app/dist ./dist
COPY --from=build /app/node_modules ./node_modules
EXPOSE 3000
HEALTHCHECK CMD wget -qO- http://localhost:3000/health || exit 1
CMD ["node", "dist/server.js"]
```

Only the last stage ships: build tools and dev dependencies stay behind.
`docker build --target build .` stops at a named stage.

## Inspecting a running system

```bash
docker inspect <container>           # full JSON config and state
docker stats                         # live CPU/memory per container
docker top <container>               # processes inside the container
docker cp <container>:/app/log.txt . # copy a file out of a container
docker diff <container>              # files changed since the image
docker history <image>               # the layers and their sizes
```

## Docker Compose

```bash
docker compose up                    # start the services in docker-compose.yml
docker compose up -d                 # start detached
docker compose up --build            # rebuild images first
docker compose down                  # stop and remove containers, networks
docker compose down -v               # also remove volumes
docker compose ps                    # list compose services
docker compose logs -f               # follow logs of all services
docker compose exec <service> sh     # shell into a service
docker compose build                 # build/rebuild service images
```

A minimal `docker-compose.yml`:

```yaml
services:
  web:
    build: .
    ports:
      - "3000:3000"
    environment:
      - NODE_ENV=production
    depends_on:
      - db
  db:
    image: postgres:16
    volumes:
      - dbdata:/var/lib/postgresql/data
volumes:
  dbdata:
```
