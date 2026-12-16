export const idleSeconds = 600;

export function minecraftController({ load, scale, query, now = Date.now }) {
  let idleSince;
  let status = { phase: 'checking' };
  let pending = Promise.resolve();

  function serialize(operation) {
    const result = pending.then(operation);
    pending = result.catch(() => {});
    return result;
  }

  async function refresh() {
    return serialize(async () => {
      try {
        const server = await load();
        if (!server.spec.replicas || !server.status?.readyReplicas) {
          idleSince = undefined;
          const phase = server.spec.replicas ? 'starting' : server.status?.replicas ? 'stopping' : 'offline';
          return status = { phase };
        }

        const { players, capacity } = await query();
        if (!Number.isInteger(players) || players < 0 || !Number.isInteger(capacity) || capacity < 1) {
          throw new Error('Minecraft returned an invalid player count');
        }

        if (players > 0) {
          idleSince = undefined;
          return status = { phase: 'online', players, capacity };
        }

        const observedAt = now();
        idleSince ??= observedAt;
        const remaining = idleSeconds - Math.floor((observedAt - idleSince) / 1000);
        if (remaining > 0) return status = { phase: 'idle', players, capacity, remaining };

        await scale(server, 0);
        console.info('Minecraft scaled down after 10 minutes without players.');
        idleSince = undefined;
        return status = { phase: 'stopping' };
      } catch (error) {
        // Rebuild the idle window after an outage so missing samples cannot trigger a stop.
        idleSince = undefined;
        if (status.phase !== 'unavailable') console.error('Minecraft status:', error.message);
        return status = { phase: 'unavailable' };
      }
    });
  }

  function start() {
    return serialize(async () => {
      const server = await load();
      if (server.spec.replicas) return status;
      if (server.status?.replicas) return status = { phase: 'stopping' };
      await scale(server, 1);
      console.info('Minecraft start requested.');
      idleSince = undefined;
      return status = { phase: 'starting' };
    });
  }

  function stop() {
    return serialize(async () => {
      const server = await load();
      if (!server.spec.replicas) return status = { phase: server.status?.replicas ? 'stopping' : 'offline' };
      await scale(server, 0);
      console.info('Minecraft shutdown requested by an administrator.');
      idleSince = undefined;
      return status = { phase: 'stopping' };
    });
  }

  return { refresh, start, stop, get status() { return status; } };
}
