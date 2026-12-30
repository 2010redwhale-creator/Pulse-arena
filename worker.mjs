const json = (value, status = 200, headers = {}) =>
  Response.json(value, { status, headers: { 'Cache-Control': 'no-store', ...headers } });

function serveFile(path, publicAsset = false) {
  if (!Object.hasOwn(files, path)) return new Response('Not found', {status:404});
  const [type, content] = files[path];
  const data = type === 'image/webp' ? Uint8Array.from(atob(content), c => c.charCodeAt(0)) : content;
  const headers = {
    'Content-Type': type,
    'Cache-Control': publicAsset ? 'public, max-age=300' : 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
  };
  if (type.startsWith('text/html')) {
    headers['Content-Security-Policy'] = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'self'";
    headers['Vary'] = 'Cookie';
  }
  return new Response(data, { headers });
}

// Encode consecutive identical controls once for peers that support runs.
// Version the wire format separately from saved games. Unknown fields
// fall back to the regular object so a new skill can't lose its state.
const playerFields = 'id fighter name team bot x y angle hp ammo score deaths dealt charge input lastInput abilityAt fireAt reloadAt lastHit revealUntil shield armor slow reflect phaseUntil phaseHits respawn echo nextThink strafe abilitySequence skillSequence castMove emptyReload'.split(' ');
const shotFields = 'id owner x y dx dy speed range size damage skill color group'.split(' ');
const effectFields = 'id kind x y born life scale owner source victim accent point damage tx ty dx dy length pulseIndex delay fired nextPulse slowRadius'.split(' ');
function packRows(rows, fields, known) {
  return rows.map(row => {
    for (const key in row) if (!known.has(key)) return row;
    let length = fields.length;
    while (length && row[fields[length - 1]] === undefined) length--;
    const result = new Array(length);
    for (let i = 0; i < length; i++) result[i] = row[fields[i]];
    return result;
  });
}
const playerKeys = new Set(playerFields);
const shotKeys = new Set(shotFields);
const effectKeys = new Set(effectFields);
function wireGame(game, version) {
  if (!game || version !== 1) return game;
  return {
    ...game, format:1,
    players:packRows(game.players,playerFields,playerKeys),
    shots:packRows(game.shots,shotFields,shotKeys),
    effects:packRows(game.effects,effectFields,effectKeys)
  };
}


function packControlRuns(queue) {
  const rows = [];
  let last;
  for (const row of packPeerFrames(queue)) {
    if (last && last.length <= 6 && row.length === 5 &&
        row[0] === last[0] + (last[5] || 1) &&
        row[1] === last[1] && row[2] === last[2] &&
        row[3] === last[3] && row[4] === last[4]) {
      last[5] = (last[5] || 1) + 1;
    } else {
      last = row;
      rows.push(row);
    }
  }
  return rows;
}

function packPeerFrames(queue) {
  return Object.entries(queue).map(([frame,c]) => {
    const row = [Number(frame), c.x, c.y, c.angle, c.scoped ? 2 : c.fire];
    if (c.ability || c.skill) row.push(c.ability, c.abilitySeq, c.skill, c.seq);
    return row;
  });
}

function validateFrames(frames, wall) {
  const commands = {};
  let latest = 0;
  for (const row of Array.isArray(frames) ? frames.slice(-100) : []) {
    const c = Array.isArray(row)
      ? {frame:row[0], x:row[1], y:row[2], angle:row[3], fire:row[4]===true, scoped:row[4]===2,
         ability:row[5], abilitySeq:row[6], skill:row[7], seq:row[8]}
      : row;
    if (!Number.isSafeInteger(c?.frame) || c.frame <= wall - 100 || c.frame > wall + 15) continue;
    if (![c.x, c.y, c.angle].every(Number.isFinite)) continue;
    commands[c.frame] = {
      x: c.x, y: c.y, angle: c.angle, fire: c.fire === true, scoped:c.scoped===true,
      ability: c.ability === true, abilitySeq: Number.isSafeInteger(c.abilitySeq) ? c.abilitySeq : 0,
      skill: c.skill === true, seq: Number.isSafeInteger(c.seq) ? c.seq : 0
    };
    latest = Math.max(latest, c.frame);
  }
  return {frames:packPeerFrames(commands), latest};
}

// 30 Hz. Give active players time to send batched input, without letting
// a suspended browser stall the whole room.
const inputGraceFrames = 8;
const idlePeerMs = 500;

// Keep a single checkpoint writer while its D1 save is in flight. A short
// lease lets another request take over if the original worker disappears.
async function postFrames(db, code, id, frames, now, writer) {
  // Each packet contains the full unacknowledged history. A delayed request
  // must never replace a more recent packet from the same player.
  const packet = validateFrames(frames, Math.floor(now * .03));
  const path = '$.inbox."' + id + '"';
  return db.prepare(`UPDATE arena_rooms SET
      body=CASE WHEN COALESCE(json_extract(body, ?), 0) <= ?
        THEN json_set(body, ?, json(?), '$.writer', CASE
          WHEN COALESCE(CAST(json_extract(body,'$.writer') AS INTEGER),0) > ?
            THEN json_extract(body,'$.writer')
          WHEN json_extract(body,'$.frame') <= ? OR (json_extract(body,'$.frame') < ? AND NOT EXISTS (
            SELECT 1 FROM json_each(body,'$.active') AS player
            WHERE player.key <> ?
              AND COALESCE(json_extract(body, '$.inbox."' || player.key || '".seen'), player.value) >= ?
              AND COALESCE(
              json_extract(body, '$.inbox."' || player.key || '".latest'), 0
            ) <= json_extract(body,'$.frame')
          )) THEN ?
          ELSE NULL END)
        ELSE body END,
      updated_at=MAX(updated_at, ?)
    WHERE code=? AND updated_at>?
      AND json_extract(body, ?) IS NOT NULL
    RETURNING revision, updated_at, body`)
    .bind(path + '.latest', Math.max(packet.latest, Math.floor(now * .03) - 100), path, JSON.stringify({...packet, seen:now}),
      now, Math.floor(now * .03) - inputGraceFrames, packet.latest, id, now-idlePeerMs, writer, now, code, now-roomLifetime,
      '$.active."' + id + '"').first();
}

function unpackCommands(frames) {
  if (!Array.isArray(frames)) return frames;
  const commands = {};
  for (const [frame,x,y,angle,attack,ability,abilitySeq,skill,seq] of frames) {
    commands[frame] = {x,y,angle,fire:attack === true,scoped:attack === 2,
      ability:ability === true,abilitySeq:abilitySeq ?? 0,skill:skill === true,seq:seq ?? 0};
  }
  return commands;
}

function mergeInputs(room) {
  room.received ??= {};
  for (const id of Object.keys(room.received)) {
    if (!Object.hasOwn(room.active,id)) delete room.received[id];
  }
  room.queue ??= {};
  for (const id of Object.keys(room.queue)) room.queue[id] = unpackCommands(room.queue[id]);
  for (const [id, packet] of Object.entries(room.inbox ?? {})) {
    if (!Object.hasOwn(room.active, id)) continue;
    room.active[id] = Math.max(room.active[id], packet.seen);
    const queue = room.queue[id] ??= {};
    const commands = unpackCommands(packet.frames ?? packet.commands);
    const previous = room.received[id] ?? room.frame - 15;
    let latest = previous;
    let late;
    let ability;
    let ultimate;
    let tap;
    for (const [key, command] of Object.entries(commands)) {
      const frame = Number(key);
      if (frame > room.frame) queue[frame] = command;
      if (frame <= previous || frame < room.frame - 15) continue;
      latest = Math.max(latest, frame);
      if (frame > room.frame) continue;
      late = command;
      if (command.ability) ability = command;
      if (command.skill) ultimate = command;
      if (command.fire) tap = command;
    }
    // A delayed packet cannot rewrite committed hits. Forward its newest
    // movement and still-unseen actions to the next open tick, once.
    if (late) {
      const next = room.frame + 1;
      const current = queue[next] ?? late;
      const action = ultimate ?? ability ?? tap;
      const recovered = {...current};
      if (action && !current.ability && !current.skill && !current.fire) {
        recovered.angle = action.angle;
      }
      if (tap && !current.scoped) recovered.fire = true;
      if (ability && !current.ability && !current.scoped) {
        recovered.ability = true;
        recovered.abilitySeq = ability.abilitySeq;
      }
      if (ultimate && !current.skill) {
        recovered.skill = true;
        recovered.seq = ultimate.seq;
      }
      queue[next] = recovered;
    }
    room.received[id] = latest;
  }
  delete room.inbox;
}

async function play(db, user, action, input, ctx) {
  const code = roomCode(input.roomCode);
  if (!code) return json({ error: '룸코드는 ABC-123 형식으로 입력해 주세요.' }, 400);
  const streaming = action === 'input' && input.version === 2;
  const sentAt = Date.now();
  const writer = streaming ? (sentAt + 140) + ':' + crypto.randomUUID() : null;
  // Recovery uses the regular revision-checked transaction and always returns
  // a complete checkpoint, even when every buffered command has expired.
  const recovering = streaming && input.resync === true;
  const posted = streaming && !recovering && await postFrames(db, code, user.id, input.frames, sentAt, writer);
  // Joins and exits still need a confirmed checkpoint before responding.
  for (let attempt=0;attempt<6;attempt++) {
    const row=(attempt === 0 && posted) || await db.prepare('SELECT revision,updated_at,body FROM arena_rooms WHERE code=?').bind(code).first();
    const now=Date.now();
    if (!row || now - row.updated_at >= roomLifetime) return json({error:'방을 찾을 수 없어요. 룸코드를 확인해 주세요.'},404);
    const room=JSON.parse(row.body);
    row.originalPlayers = Object.keys(room.active);
    if (room.settings.mapId === 'crossroads' || (room.settings.mapId === 'oasis' && room.game?.tiles?.[0]?.x === 800)) {
      room.settings.mapId = 'oasis';
      room.game = null;
      room.active = {};
      room.queue = {};
      room.inbox = {};
      room.frame = Math.floor(now * .03);
      await saveRoom(db, code, row, room, now);
      continue;
    }
    const ownsWrite = room.writer === writer;
    delete room.writer;
    mergeInputs(room);
    pruneRoomMembers(room, now);
    if (recovering && Object.hasOwn(room.members,user.id) && Object.hasOwn(room.active,user.id)) {
      room.active[user.id] = now;
      const packet = validateFrames(input.frames, Math.floor(now * .03));
      const queue = room.queue[user.id] ??= {};
      for (const [frame, command] of Object.entries(unpackCommands(packet.frames))) {
        if (+frame > room.frame) queue[frame] ??= command;
      }
    }
    if(room.game?.restartAt && now>=room.game.restartAt){
      // Commit one shared transition before processing any new room actions.
      room.seats ??= {};
      for(const p of room.game.players){
        if(p.bot || !room.members[p.id] || now-(room.active[p.id]||0)>12000)continue;
        room.seats[p.id]={name:p.name,fighter:p.fighter,seen:now,side:'wait',go:false};
        room.members[p.id]=now;
      }
      for(const seat of Object.values(room.seats)){seat.go=false;seat.side='wait';}
      room.game=null;
      room.active={};
      room.queue={};
      room.inbox={};
      room.frame=Math.floor(now*.03);
      await saveRoom(db,code,row,room,now);
      continue;
    }
    if (!room.members[room.host]) room.host = Object.keys(room.members)[0] ?? user.id;
    const member = Object.hasOwn(room.members, user.id);
    if (action === 'enter' || action === 'status') {
      if (action === 'status' && !member) return json({error:'룸코드로 방에 다시 참가해 주세요.'},403);
      if (!member && Object.keys(room.members).length >= room.settings.capacity) {
        return json({error:'방이 가득 찼어요.'},409);
      }
      if (member && now - room.members[user.id] < 20000) return json(roomSummary(code, room, user));
      room.members[user.id] = now;
      if (await saveRoom(db, code, row, room, now)) return json(roomSummary(code, room, user));
      continue;
    }
    if (!member) return json({error:'룸코드로 방에 먼저 참가해 주세요.'},403);
    // Live input packets have already refreshed the player's heartbeat.
    // Rebuild the team selection list only for lobby and membership changes.
    if (!streaming || !posted || attempt > 0) if (!streaming || !Object.hasOwn(room.active,user.id)) {
      const teamMode=room.settings.mode==='team';
      const seats=room.seats ??= {};
      const id=user.id;
      const live=key=>now-(room.active[key]||0)<=12000;
      for(const [key,p] of Object.entries(seats)){
        if(!room.members[key] || (!live(key) && now-p.seen>18000)) delete seats[key];
      }
      const playing=(room.game?.players||[]).filter(p=>!p.bot&&live(p.id));
      for(const p of playing) seats[p.id]={name:p.name,fighter:p.fighter,side:teamMode?p.team:'wait',seen:now,go:true};
      const count=side=>Object.values(seats).filter(p=>p.side===side).length;
      if(action==='capacity' && ['blue','red'].some(side=>count(side)>input.capacity/2))
        return json({error:'선택한 팀 인원보다 정원을 줄일 수 없어요.'},409);
      if(action==='leave'||action==='exit') delete seats[id];
      if(action==='squad'){
        const op=input.op;
        if(op==='back'){
          if(!live(id)) delete seats[id];
          if(await saveRoom(db,code,row,room,now)) return json({ok:true});
          continue;
        }
        if(op==='enter' && !live(id)){
          const name=typeof input.nickname==='string'?input.nickname.normalize('NFC').trim():'';
          if(!name||name.length>12||/[\p{Cc}\p{Cf}]/u.test(name))return json({error:'닉네임은 1~12자로 입력해 주세요.'},400);
          if(!fighters.some(f=>f.id===input.fighter))return json({error:'캐릭터를 선택해 주세요.'},400);
          seats[id]={name,fighter:input.fighter,side:seats[id]?.side||'wait',seen:now,go:seats[id]?.go||false};
        }
        const me=seats[id];
        if(!me)return json({error:'대기 시간이 만료됐어요. 다시 입장해 주세요.'},410);
        const ids=Object.keys(seats);
        const captain=seats[room.host]?room.host:ids[0];
        const started=ids.some(key=>seats[key].go);
        if(op==='aim'){
          if(room.host!==id)return json({error:'방장만 오토 에임을 변경할 수 있어요.'},403);
          if(started)return json({error:'경기 중에는 변경할 수 없어요.'},409);
          if(typeof input.autoAim!=='boolean')return json({error:'설정값을 확인해 주세요.'},400);
          room.settings.autoAim=input.autoAim;
        }
        if(op==='map'){
          if(room.host!==id)return json({error:'방장만 맵을 변경할 수 있어요.'},403);
          
          if(started)return json({error:'경기가 시작되면 맵을 바꿀 수 없어요.'},409);
          if(typeof input.mapId!=='string'||!Object.hasOwn(arenaMaps,input.mapId))return json({error:'맵을 확인해 주세요.'},400);
          if(room.settings.mapId!==input.mapId){
            room.settings.mapId=input.mapId;
            room.game=null;
            room.active={};room.queue={};room.inbox={};room.frame=Math.floor(now*.03);
          }
        }
        if(op==='pick'){
          if(!teamMode)return json({error:'자유 난투에서는 팀을 선택하지 않아요.'},400);
          if(me.go)return json({error:'이미 시작된 경기예요.'},409);
          const side=input.side;
          if(!['wait','red','blue'].includes(side))return json({error:'팀을 선택해 주세요.'},400);
          if(side!=='wait' && me.side!==side && count(side)>=room.settings.capacity/2)
            return json({error:'팀이 가득 찼어요.'},409);
          me.side=side;
        }
        if(op==='start'){
          if(started){
            if(teamMode&&me.side==='wait')return json({error:'팀을 선택해 주세요.'},409);
            me.go=true;
          }else{
            if(id!==captain)return json({error:'대기실 대표가 시작할 수 있어요.'},403);
            if(teamMode&&count('wait'))return json({error:'모두 팀을 선택해야 합니다.'},409);
            for(const p of Object.values(seats))p.go=true;
          }
        }
        const reply={autoAim:room.settings.autoAim!==false,host:room.host===id,mapId:room.settings.mapId,capacity:room.settings.capacity,started,leader:captain===id,go:me.go,
          rows:ids.map(key=>{const p=seats[key];return {mine:key===id,leader:key===captain,name:p.name,fighter:p.fighter,side:p.side,playing:live(key)}})};
        if(op==='poll' && now-me.seen<4500)return json(reply);
        me.seen=room.members[id]=now;
        if(await saveRoom(db,code,row,room,now))return json(reply);
        continue;
      }
      if(action==='input' && !live(id) && seats[id] && !seats[id].go)return json({returnToSquad:true});
      if(action==='join'||(action==='input'&&!live(id))){
        const me=seats[id];
        if(!me?.go||(teamMode&&!['blue','red'].includes(me.side)))return json({error:'대기 화면에서 경기를 시작해 주세요.'},409);
        input.nickname=me.name;
        input.fighter=me.fighter;
      }
    }

    const previousPlayers = Object.keys(room.active).length;
    if (streaming && !posted && !Object.hasOwn(room.active, user.id)) {
      return json({error:'경기 연결이 종료됐습니다. 다시 참가해 주세요.'}, 409);
    }
    if (action === 'capacity') {
      if (room.host !== user.id) return json({error:'방장만 정원을 변경할 수 있어요.'},403);
      const minimum = Math.max(2, Object.keys(room.members).length);
      if(room.settings.mode==='team' && input.capacity%2) return json({error:'팀전은 짝수 정원만 가능합니다.'},409);
      if (!Number.isInteger(input.capacity) || input.capacity < minimum || input.capacity > 8)
        return json({error:'현재 정원은 ' + minimum + '~8명으로 설정할 수 있어요.'},409);
      room.settings.capacity = input.capacity;
    }
    // restore mutates its input. Capture the reply before simulating any ticks.
    const fast = posted && attempt === 0 && ctx?.waitUntil &&
      Object.values(room.active).every(seen => now - seen <= 12000);
    const response = fast && json({
      revision: row.revision,
      checkpoint: input.revision === row.revision ? undefined : wireGame(room.game,input.packed),
      frame: room.frame, wall: Math.floor(now * .03),
      online: previousPlayers,
      peers: Object.keys(room.active).filter(id => id !== user.id && room.queue[id])
        .map(id => [id, input.runs ? packControlRuns(room.queue[id]) : input.compact ? packPeerFrames(room.queue[id]) : room.queue[id]])
    });
    // A stale room must be able to advance even if the last packet was empty.
    if (fast && !ownsWrite && Math.floor(now * .03) - room.frame <= 90) return response;
    const game = createGame({...room.settings, fillTo:room.settings.capacity});
    if (room.game) game.restore(room.game);
    for (const [id,seen] of Object.entries(room.active)) {
      if (now-seen>12000) {
        game.leave(id,now);
        delete room.active[id];
      }
    }
    if (action === 'capacity') {
      game.refreshBots(now);
      room.game = game.save();
      room.members[user.id] = now;
      if (await saveRoom(db,code,row,room,now)) return json(roomSummary(code,room,user));
      continue;
    }
    const wall=Math.floor(now*.03);
    room.frame ??= wall;
    room.queue ??= {};
    const ids=Object.keys(room.active);
    if (!ids.length) room.frame=wall;
    const previousFrame = room.frame;
    const previousEvent = room.game?.next ?? 0;
    // Commit complete frames immediately. Bound the wait for slow or suspended peers.
    const waitingFor = ids.filter(id => now - room.active[id] <= idlePeerMs);
    const grace = ids.length > 1 ? inputGraceFrames : 65;
    room.frame=Math.max(room.frame,wall-90);
    while (room.frame<wall) {
      const frame=room.frame+1;
      if (input.version===2 && frame>wall-grace &&
          waitingFor.some(id=>!room.queue[id]?.[frame])) break;
      room.frame=frame;
      const stamp=Math.floor(frame*1000/30);
      for (const id of ids) {
        const command=room.queue[id]?.[frame];
        if (command) game.input(id,command,stamp);
      }
      game.tick(stamp);
    }
    if (action==='leave' || action==='exit') {
      game.leave(user.id,now);
      delete room.active[user.id];
      if (action === 'exit') delete room.members[user.id];
      else room.members[user.id] = now;
      if (action === 'exit' && !Object.keys(room.members).length) {
        const removed = await db.prepare('DELETE FROM arena_rooms WHERE code=? AND revision=?').bind(code, row.revision).run();
        if (removed.meta.changes) return json({ok:true});
        continue;
      }
    } else {
      if (action==='join' || !(user.id in room.active)) {
        const name = typeof input.nickname === 'string' ? input.nickname.normalize('NFC').trim() : user.name;
        if (!name || name.length > 12 || /[\p{Cc}\p{Cf}]/u.test(name))
          return json({error:'닉네임은 1~12자로 입력해 주세요.'},400);
        const error=game.join(user.id,name,input.fighter,now,room.settings.mode==='team'?room.seats?.[user.id]?.side:undefined);
        if (error) return json({error},409);
        game.rename(user.id,name);
      }
      if (action==='input' && input.version!==2) game.input(user.id,input,now);
      room.active[user.id]=now;
    }
    for (const [id,queue] of Object.entries(room.queue)) {
      if (!room.active[id]) delete room.queue[id];
      else for (const frame of Object.keys(queue)) if (+frame<=room.frame) delete queue[frame];
    }
    const online=Object.keys(room.active).length;
    room.game=game.save();
    // Send the freshly committed elimination in the response that processed it.
    // Use the existing compare-and-swap retry below if another writer won.
    const eliminated = room.game.effects.some(fx => fx.kind === 'burst' && fx.id > previousEvent);
    if (fast && !eliminated) {
      if (room.frame > previousFrame) {
        ctx.waitUntil(saveRoom(db, code, row, room, now));
      }
      return response;
    }
    // Include validated peer inputs waiting for the other players to catch up.
    const state = input.version === 2
      ? {checkpoint: wireGame(room.game,input.packed), frame: room.frame, wall, online}
      : game.state(now, online);
    if (input.version === 2 && online > 1) {
      state.peers = Object.keys(room.active)
        .filter(id => id !== user.id && room.queue[id])
        .map(id => [id, input.runs ? packControlRuns(room.queue[id]) : input.compact ? packPeerFrames(room.queue[id]) : room.queue[id]]);
    }
    if (input.version === 2) state.revision = row.revision + 1;
    if (await saveRoom(db, code, row, room, now)) return json(state);
  }
  return json({error:'연결을 다시 시도합니다.'},503);
}

export default {
  async fetch(request,env,ctx) {
    const url=new URL(request.url);
    const path = url.pathname;
    if (request.method === 'GET' && (path === '/theme.css' || path === '/gate.mjs')) {
      return serveFile(path, true);
    }
    const admission = await getAdmission(env);
    if (!admission) return json({error: '입장 코드를 설정하고 있어요. 잠시 뒤 다시 시도해 주세요.'}, 503);
    if (path === '/api/login') {
      if (!sameOriginPost(request, url)) return json({}, 403);
      return enterArena(request, env, admission);
    }
    const user = await admittedUser(request, admission);
    if (request.method === 'GET' && path === '/login') {
      return user ? new Response(null, {status:303, headers:{Location:'/', 'Cache-Control':'no-store'}})
        : serveFile('/login');
    }
    if (!user) {
      if (request.method === 'GET' && path === '/') return serveFile('/login');
      return json({error: '입장 코드를 입력해 주세요.'}, 401);
    }
    if (path === '/api/logout') {
      if (!sameOriginPost(request, url)) return json({}, 403);
      const input = await request.json().catch(() => null);
      if (roomCode(input?.roomCode)) await play(env.DB, user, 'exit', input);
      return new Response(null, {status:204, headers:{'Set-Cookie':cookieHeader('', 0), 'Cache-Control':'no-store'}});
    }
    if (path==='/api/me') return json(user);
    if (['/api/rooms/create','/api/rooms/enter','/api/rooms/status','/api/rooms/exit','/api/rooms/capacity',
      '/api/rooms/squad','/api/input','/api/join','/api/leave'].includes(path)) {
      if (!sameOriginPost(request, url)) return json({},403);
      const input=await request.json().catch(()=>null);
      if (!input || typeof input!=='object' || Array.isArray(input)) return json({},400);
      if (path === '/api/rooms/create') return createRoom(env.DB,user,input);
      return play(env.DB,user,path.split('/').at(-1),input,ctx);
    }
    if (request.method !== 'GET') return json({}, 405);
    return serveFile(path);
  }
};
