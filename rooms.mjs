
const roomLifetime = 6 * 60 * 60 * 1000;
const memberTimeout = 90 * 1000;

function roomCode(value) {
  const code = typeof value === 'string' ? value.trim().toUpperCase() : '';
  return /^[A-Z]{3}-[0-9]{3}$/.test(code) ? code : null;
}

function generateRoomCode() {
  const values = crypto.getRandomValues(new Uint32Array(4));
  return [...values.slice(0,3)].map(value => String.fromCharCode(65 + value % 26)).join('') +
    '-' + String(values[3] % 1000).padStart(3,'0');
}

function roomSummary(code, room, user) {
  const playing = Object.values(room.active).filter(seen => Date.now() - seen <= 12000).length;
  return { code, ...room.settings, players: Object.keys(room.members).length, playing, host:room.host === user.id };
}

function pruneRoomMembers(room, now) {
  for (const [id, seen] of Object.entries(room.members)) {
    if (now - Math.max(seen, room.active[id] ?? 0) > memberTimeout) delete room.members[id];
  }
}

async function createRoom(db, user, { capacity, mapId, mode }) {
  if (!Number.isInteger(capacity) || capacity < 2 || capacity > 8 || (mode==='team' && capacity%2) ||
      typeof mapId !== 'string' || !Object.hasOwn(arenaMaps, mapId) ||
      typeof mode !== 'string' || !Object.hasOwn(arenaModes, mode)) {
    return json({ error: '인원, 맵, 게임 모드를 확인해 주세요.' }, 400);
  }
  const now = Date.now();
  await db.prepare('DELETE FROM arena_rooms WHERE updated_at < ?').bind(now - roomLifetime).run();
  const room = { host:user.id, settings: { capacity, mapId, mode }, members: { [user.id]: now }, active: {}, game: null };
  for (let attempt = 0; attempt < 8; attempt++) {
    const code = generateRoomCode();
    const result = await db.prepare('INSERT OR IGNORE INTO arena_rooms(code,revision,updated_at,body) VALUES(?,1,?,?)')
      .bind(code, now, JSON.stringify(room)).run();
    if (result.meta.changes) return json(roomSummary(code, room, user), 201);
  }
  return json({ error: '방을 만들지 못했어요. 다시 시도해 주세요.' }, 503);
}

async function saveRoom(db, code, row, room, now) {
  // Input writes do not change the checkpoint revision. Preserve packets that
  // arrived after our read, but discard mail for players leaving this match.
  const removed = (row.originalPlayers ?? Object.keys(JSON.parse(row.body).active))
    .filter(id => !Object.hasOwn(room.active, id));
  const inbox = "COALESCE(json_extract(body,'$.inbox'), '{}')";
  const retained = removed.length
    ? `json_remove(${inbox}, ${removed.map(() => '?').join(',')})`
    : inbox;
  const queue = {};
  for (const [id, commands] of Object.entries(room.queue ?? {})) {
    if (Object.keys(commands).length) queue[id] = packPeerFrames(commands);
  }
  const result = await db.prepare(`UPDATE arena_rooms
    SET revision=revision+1, updated_at=MAX(updated_at, ?),
        body=json_set(?, '$.inbox', json(${retained}))
    WHERE code=? AND revision=?`)
    .bind(now, JSON.stringify({...room, queue}), ...removed.map(id => '$."' + id + '"'), code, row.revision).run();
  return Boolean(result.meta.changes);
}
