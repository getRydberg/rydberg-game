# Rydberg Game

A Rydberg command center for the Integrated Boogaloo Minecraft Java server. Sign in with the guest password to request the server or with the admin password to also close it. The existing world runs as a k0s StatefulSet and saves on shutdown. The 10-minute idle countdown starts when Minecraft first reports zero players, resets when someone joins, and starts fresh after a failed status check. ARK is marked as in the works.

## Deploy

The `game` Rydberg module serves the frontend and backend in one Docker container on `rydberg-net`. The separate local deployment runs a dedicated k0s controller and worker in Docker. Minecraft itself runs in k0s. The web backend can read the Minecraft StatefulSet and change its replica count through its scoped Kubernetes service account. The Kubernetes API has no published host port.

Run as the host user who owns the Minecraft data and can use Docker. From this directory, run `./deploy/setup-local.sh [path-to-prepared-server-pack]`. The script prepares a persistent working copy of the supplied server pack under `.runtime/minecraft`, starts k0s, provisions the workload at zero replicas, and builds the web app. Keep backups of the working copy to preserve player progress. The template runs the included NeoForge 21.1.267 launcher with Java 21.

When the module is registered as `game` in Rydberg, use `rydberg up game` and `rydberg restart web-game`. Use `rydberg restart cluster-game` when the Minecraft workload is offline to restart the k0s node. For a standalone install, use the `game` Compose profile.

Set distinct passwords in the private `.env` as `GAME_GUEST_PASSWORD` and `GAME_ADMIN_PASSWORD`. Apply a credential change with `rydberg up web-game` or, in a standalone install, `docker compose --profile game up -d web-game`. Recreating the web container ends existing login sessions.

## Addresses

- **Web:** `https://game.rydberg.app` uses the existing Rydberg Cloudflare Tunnel and Traefik HTTP route.
- **Minecraft Java:** `minecraft.rydberg.app` uses a DNS-only A record pointing to the router. Forward TCP 25565 to the host port in `GAME_BIND_PORT`, and set `GAME_BIND_IP=0.0.0.0` for that deployment. Set `GAME_PUBLIC_JOIN_READY=true` once verified externally. The client needs the Integrated Boogaloo 1.3.4 pack.

The world and runtime credentials are excluded from the Docker build and Git. The cover artwork is original ImageGen art showing a terraced voxel river valley and a prehistoric rainforest. The Pixelify Sans font is self-hosted under its included license.

Run the controller checks with `npm test`.
