
const roomKey = 'pulse-arena-room';
let roomInfo = null;
let roomBusy = false;

function setRoom(info) {
  if (roomInfo?.code !== info?.code) {
    snapshot = null;
    myPilot = null;
    if (info) setArenaMap(info.mapId);
  }
  roomInfo = info;
  try {
    if (info) sessionStorage.setItem(roomKey, info.code);
    else sessionStorage.removeItem(roomKey);
  } catch {}
  $('lobby').classList.toggle('room-home', !info);
  $('room-menu').hidden = Boolean(info);
  $('room-details').hidden = !info;
  $('room-pilots').hidden = !info;
  showOnline(Boolean(info));
  if (!info) {
    $('online').textContent = '방을 선택해 주세요';
    return;
  }
  const mode = info.mode==='team'?'팀전 '+info.capacity/2+' 대 '+info.capacity/2:arenaModes[info.mode];
  $('edit-capacity').hidden = !info.host;
  const capacity = $('new-capacity');
  capacity.value = String(info.capacity);
  for (const option of capacity.options) option.disabled = Number(option.value) < info.players || (info.mode==='team' && Number(option.value)%2!==0);
  $('active-room-code').value = info.code;
  $('room-settings').textContent = arenaMaps[info.mapId].name + ' · ' + mode + ' · ' + info.players + '/' + info.capacity + '명';
  $('room-mode-note').textContent = mode + ' · 최대 ' + info.capacity + '명';
  $('online').textContent = info.players + '명 대기실';
}

async function lobbyStatus() {
  if (!roomInfo || pending || inMatch || roomBusy) return;
  const code = roomInfo.code;
  try {
    const info = await api('rooms/status', { roomCode: code });
    if (roomInfo?.code === code && !pending && !inMatch && !roomBusy) setRoom(info);
  } catch (error) {
    if (roomInfo?.code !== code || pending || inMatch || roomBusy) return;
    if ([403,404].includes(error.status)) {
      setRoom(null);
      $('lobby-message').textContent = error.message;
    } else showOnline(false);
  }
}

async function initRoomLobby() {
  let previousCode;
  try { previousCode = sessionStorage.getItem(roomKey); } catch {}
  $('room-panel').hidden = false;
  setRoom(null);
  const addOptions = (select, options) => {
    for (const [value, label] of options) select.add(new Option(label, value));
  };
  addOptions($('room-capacity'), Array.from({length:7}, (_, i) => [i + 2, (i + 2) + '명 (봇 포함)']));
  $('room-capacity').value = '5';
  const capacity = $('new-capacity');
  addOptions(capacity, Array.from({length:7}, (_, i) => [i + 2, (i + 2) + '명']));
  capacity.addEventListener('change', async () => {
    if (!roomInfo?.host || roomBusy || pending) return;
    roomBusy = capacity.disabled = true;
    try {
      const info = await api('rooms/capacity', {roomCode:roomInfo.code, capacity:Number(capacity.value)});
      setRoom(info);
      $('lobby-message').textContent = '정원을 ' + info.capacity + '명으로 변경했어요.';
    } catch (error) {
      capacity.value = String(roomInfo.capacity);
      $('lobby-message').textContent = error.message;
    } finally {
      roomBusy = capacity.disabled = false;
    }
  });
  addOptions($('room-map'), Object.entries(arenaMaps).map(([id, map]) => [id, map.name]));
  addOptions($('room-mode'), Object.entries(arenaModes));
  const modeSelect=$('room-mode'), size=$('room-capacity');
  function syncMode(){
    const team=modeSelect.value==='team';
    if(team && Number(size.value)%2) size.value=String(Number(size.value)+1);
    for(const option of size.options){
      const n=Number(option.value);
      option.disabled=option.hidden=team && n%2!==0;
      option.textContent=team && !(n%2)?(n/2)+' 대 '+(n/2)+' · '+n+'명 (봇 포함)':n+'명 (봇 포함)';
    }
    $('team-rules').hidden=!team;
  }
  modeSelect.addEventListener('change',syncMode);
  syncMode();

  for (const kind of ['create','join']) {
    const form = $(kind + '-room-form');
    const dialog = $(kind + '-room-dialog');
    const message = form.querySelector('.message');
    $('open-' + kind + '-room').addEventListener('click', () => {
      message.textContent = '';
      if(kind==='create')syncMode();
      dialog.showModal();
    });
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (roomBusy) return;
      const button = form.querySelector('button[type=submit]');
      roomBusy = button.disabled = true;
      message.textContent = '';
      try {
        const values = Object.fromEntries(new FormData(form));
        if (kind === 'create') values.capacity = Number(values.capacity);
        const info = await api(kind === 'create' ? 'rooms/create' : 'rooms/enter', values);
        setRoom(info);
        $('lobby-message').textContent = '';
        dialog.close();
        $('active-room-code').focus();
      } catch (error) {
        message.textContent = error.message;
        if (!dialog.open) $('lobby-message').textContent = error.message;
      } finally {
        roomBusy = button.disabled = false;
      }
    });
  }
  $('copy-room-code').addEventListener('click', async () => {
    const code = $('active-room-code');
    try {
      await navigator.clipboard.writeText(code.value);
      $('lobby-message').textContent = '룸코드를 복사했어요.';
    } catch {
      code.select();
      $('lobby-message').textContent = '선택된 룸코드를 복사해 주세요.';
    }
  });
  $('exit-room').addEventListener('click', async () => {
    if (!roomInfo || roomBusy || pending) return;
    const button = $('exit-room');
    roomBusy = button.disabled = true;
    try {
      await api('rooms/exit', { roomCode: roomInfo.code });
      setRoom(null);
      $('lobby-message').textContent = '';
      $('open-create-room').focus();
    } catch (error) {
      if ([403,404].includes(error.status)) setRoom(null);
      $('lobby-message').textContent = error.message;
    } finally {
      roomBusy = button.disabled = false;
    }
  });
  if (previousCode) {
    roomBusy = true;
    try { setRoom(await api('rooms/status', { roomCode: previousCode })); }
    catch (error) { if (![403,404].includes(error.status)) $('lobby-message').textContent = error.message; }
    finally { roomBusy = false; }
  }
  setInterval(lobbyStatus, 4000);
}
