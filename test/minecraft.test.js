import assert from 'node:assert/strict';
import test from 'node:test';
import { idleSeconds, minecraftController } from '../backend/minecraft.js';

function fixture(replicas = 1) {
  let time = 0;
  const workload = { spec: { replicas }, status: { readyReplicas: replicas, replicas } };
  const changes = [];
  const game = {
    players: 0,
    advance: seconds => { time += seconds * 1000; },
    changes,
    controller: minecraftController({
      now: () => time,
      load: async () => workload,
      scale: async (_, count) => {
        changes.push(count);
        workload.spec.replicas = count;
      },
      query: async () => {
        if (game.players === null) throw new Error('Game status unavailable');
        return { players: game.players, capacity: 10 };
      },
    }),
  };
  return game;
}

test('the first confirmed empty sample starts a ten-minute countdown', async () => {
  const { advance, changes, controller } = fixture();
  assert.equal((await controller.refresh()).remaining, 600);
  advance(idleSeconds - 1);
  assert.equal((await controller.refresh()).remaining, 1);
  assert.deepEqual(changes, []);
  advance(1);
  assert.equal((await controller.refresh()).phase, 'stopping');
  assert.deepEqual(changes, [0]);
});

test('joining or losing status restarts the idle window', async () => {
  const game = fixture();
  await game.controller.refresh();
  game.advance(599);
  game.players = 1;
  assert.equal((await game.controller.refresh()).phase, 'online');
  game.advance(10);
  game.players = 0;
  assert.equal((await game.controller.refresh()).remaining, 600);
  game.advance(600);
  game.players = null;
  assert.equal((await game.controller.refresh()).phase, 'unavailable');
  game.players = 0;
  assert.equal((await game.controller.refresh()).remaining, 600);
  assert.deepEqual(game.changes, []);
});

test('simultaneous starts scale once and an explicit stop closes an active server', async () => {
  const { changes, controller } = fixture(0);
  assert.equal((await controller.refresh()).phase, 'offline');
  const starts = await Promise.all([controller.start(), controller.start()]);
  assert.deepEqual(starts.map(status => status.phase), ['starting', 'starting']);
  assert.deepEqual(changes, [1]);
  assert.equal((await controller.stop()).phase, 'stopping');
  assert.deepEqual(changes, [1, 0]);
});
