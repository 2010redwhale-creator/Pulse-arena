import { fighters, arena, arenaMaps, arenaModes, concealed } from './fighters.mjs';
import { createArena, clearRange, setArenaMap } from './arena.mjs';

const $ = id => document.getElementById(id);
const touchControls = matchMedia('(pointer: coarse)').matches ||
  (navigator.maxTouchPoints>0 && /Android|iPhone|iPad|Macintosh/i.test(navigator.userAgent));
document.documentElement.classList.toggle('touch-controls',touchControls);
const make = (tag, className, value) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (value !== undefined) node.textContent = value;
  return node;
};
const pick = id => fighters.find(fighter => fighter.id === id);
const api = async (path, data) => {
  const response = await fetch('/api/' + path, data === undefined ? {} : {
    method: 'POST', signal: AbortSignal.timeout(path === 'input' && !data.resync ? 1600 : 5000), headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
  });
  if (response.status === 401) {
    location.replace('/login');
    throw new Error('다시 로그인해 주세요.');
  }
  if (response.status === 204) return null;
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result.error || '요청을 처리할 수 없습니다.'), {status: response.status});
  return result;
};

let account;
let field;
let connected = false;
let inMatch = false;
let pending = false;
let chosen = pick(localStorage.getItem('pulse-pilot')) || fighters[0];
let snapshot;
let myPilot;
let receivedAt = 0;
let scoreKey = '';
let hudKey = '';
let bannerKey = '';
let linkToShare = '';

const buttons = new Map();
for (const [index, fighter] of fighters.entries()) {
  const card = make('button', 'card');
  card.type = 'button';
  card.style.setProperty('--color', fighter.color);
  card.style.setProperty('--dark', fighter.dark);
  card.style.setProperty('--portrait', (index % 3) * 50 + '% ' + Math.floor(index / 3) * 100 + '%');
  const portrait = make('span', 'portrait');
  portrait.setAttribute('aria-hidden', 'true');
  const label = make('span', 'card-label');
  label.append(make('span', 'card-name', fighter.name), make('span', 'card-role', fighter.title));
  const light = make('span', 'card-light', '✓');
  light.setAttribute('aria-hidden', 'true');
  card.append(portrait, label, light);
  card.addEventListener('click', () => select(fighter));
  buttons.set(fighter.id, card);
  $('roster').append(card);
}

function select(fighter) {
  chosen = fighter;
  $('lobby').style.setProperty('--pilot', fighter.color);
  localStorage.setItem('pulse-pilot', fighter.id);
  for (const [id, button] of buttons) button.setAttribute('aria-pressed', String(id === fighter.id));
  const details = $('details');
  details.style.setProperty('--pilot', fighter.color);
  const touch = touchControls;
  const kit = [
    ['평타', touch ? '탭 / 드래그' : '좌클릭', fighter.basic, fighter.basicText],
    ['스킬', (touch ? '◆' : 'E') + (fighter.activeMs ? ' · 종료 후 쿨타임 ' : ' · 쿨타임 ') + fighter.cooldown + '초', fighter.ability, fighter.abilityText],
    ['궁극기', (touch ? '✦' : 'Space') + ' · 100%', fighter.ultimate, fighter.ultimateText],
  ];
  details.replaceChildren(...kit.map(([type, key, name, text],i) => {
    const column = make('div', 'ability-info');
    const label = make('div', 'ability-label', type);
    label.append(make('small', null, key));
    const icon=make('span','skill-symbol');
    icon.setAttribute('aria-hidden','true');
    const shapes=['M3 12h18M12 3v18M5 9a8 8 0 0 1 4-4M15 5a8 8 0 0 1 4 4M19 15a8 8 0 0 1-4 4M9 19a8 8 0 0 1-4-4','M13 2 4 14h7l-1 8 10-13h-8z','M12 2l3 7 7 3-7 3-3 7-3-7-7-3 7-3zM4 4l2 2m12 12 2 2M4 20l2-2M18 6l2-2'];
    icon.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-linecap="round" stroke-width="2"><path d="'+shapes[i]+'"/></svg>';
    column.append(icon,label, make('strong', null, name), make('p', 'selected-desc', text));
    return column;
  }));
  $('strategy').textContent = fighter.tip;
  $('stats').textContent = '체력 ' + fighter.hp + '   /   속도 ' + fighter.speed + '   /   사거리 ' + fighter.range;
  $('stats').style.color = fighter.color;
  $('join').firstChild.textContent = fighter.name + ' 입장 ';
}
select(chosen);

for (const button of document.querySelectorAll('[data-close]')) {
  button.addEventListener('click', () => $(button.dataset.close).close());
}
$('help').addEventListener('click', () => $('help-dialog').showModal());

let audio;
let soundOn = false;
$('sound').addEventListener('click', async () => {
  try {
    soundOn = !soundOn;
    if (soundOn) {
      audio ||= new AudioContext();
      await audio.resume();
    }
    const label = soundOn ? '소리 끄기' : '소리 켜기';
    $('sound').setAttribute('aria-pressed', String(soundOn));
    $('sound').setAttribute('aria-label', label);
    $('sound').title = label;
    if (soundOn) beep(460, 700, .085, .05);
  } catch {
    soundOn = false;
  }
});

function beep(start, end, seconds, volume, type = 'triangle') {
  if (!soundOn || audio?.state !== 'running') return;
  const now = audio.currentTime;
  const osc = audio.createOscillator();
  const gain = audio.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(start, now);
  osc.frequency.exponentialRampToValueAtTime(end, now + seconds);
  gain.gain.setValueAtTime(volume, now);
  gain.gain.exponentialRampToValueAtTime(.001, now + seconds);
  osc.connect(gain).connect(audio.destination);
  osc.start();
  osc.stop(now + seconds);
}

$('logout').addEventListener('click', async () => {
  try {
    await api('logout', {roomCode:roomInfo?.code});
    location.replace('/login');
  } catch (error) {
    $(inMatch ? 'match-message' : 'lobby-message').textContent = error.message;
  }
});

let scoped = false;
const matchActions=make('div','match-actions');
$('leave').before(matchActions);
matchActions.append($('leave'),$('scope'));
const screenButton=$('fullscreen');
matchActions.append(screenButton);
const match = $('match');
const mobileHud = $('mobile-hud');
if (touchControls) {
  $('hud').hidden = true;
  mobileHud.hidden = false;
}
const nativeScreen=()=>document.fullscreenElement||document.webkitFullscreenElement;
function screenLayout(active){
  document.documentElement.classList.toggle('arena-full',active);
  screenButton.setAttribute('aria-pressed',String(active));
  screenButton.title=active?'전체화면 종료':'전체화면';
  screenButton.setAttribute('aria-label',screenButton.title);
  if(active)window.scrollTo(0,0);
  clearControls();
}
async function closeScreen(){
  screenLayout(false);
  if(nativeScreen()===match){
    const exit=document.exitFullscreen||document.webkitExitFullscreen;
    try{await exit?.call(document);}catch{}
  }
}
screenButton.addEventListener('click',async()=>{
  if(document.documentElement.classList.contains('arena-full'))return closeScreen();
  const request=match.requestFullscreen||match.webkitRequestFullscreen;
  screenLayout(true);
  // Keep the viewport-filling layout if the browser declines native fullscreen.
  if(request)try{await request.call(match);}catch{}
});
for(const type of ['fullscreenchange','webkitfullscreenchange']){
  document.addEventListener(type,()=>screenLayout(nativeScreen()===match));
}
window.addEventListener('keydown',e=>{
  if(e.key==='Escape'&&document.documentElement.classList.contains('arena-full'))closeScreen();
});

function setScope(active) {
  scoped = active;
  if(active){
    held=false;
    tapUntil=0;
    pendingShot=null;
    stopAttack();
    if(castTouch&&!castTouch.ult)cancelCast();
    if(!castFacing?.ult)castFacing=null;
    sentAbility=abilitySeq;
  }
  attackPad.setAttribute('aria-disabled',String(active));
  if(myPilot&&snapshot)renderHud(myPilot,snapshot.pilots.indexOf(myPilot)+1);
  $('stage').classList.toggle('scoped',active);
  field.setScope(active);
  $('scope').setAttribute('aria-pressed', String(active));
  $('scope').textContent = active ? '줌 해제' : '정찰 줌';
  mouse = null;
}

$('scope').addEventListener('click', () => setScope(!scoped));

function showMatch(active) {
  resetNotices(snapshot?.round,myPilot?.score);
  setScope(false);
  $('scope').hidden = true;
  inMatch = active;
  document.documentElement.classList.toggle('arena-playing', active);
  $('lobby').hidden = active;
  $('match').hidden = !active;
  window.scrollTo(0, 0);
  clearControls();
  lastMoveAngle = null;
  if (active) {
    field.start();
    if (snapshot) field.update(snapshot);
  } else {
    if(document.documentElement.classList.contains('arena-full'))closeScreen();
    field.stop();
    $('join').focus({ preventScroll: true });
  }
}
const squad=make('dialog','squad');
squad.id='squad';
squad.innerHTML='<div class="sq-head"><div><small id="sq-code"></small><h2>팀 선택</h2></div><button id="sq-back">로비로</button></div><div class="map-options" role="group" aria-label="맵 선택"></div><p id="map-state" role="status"></p><div class="sq-aim"><div><b>평타 오토 에임</b><small id="aim-rule"></small></div><button type="button" role="switch" aria-label="평타 오토 에임" aria-describedby="aim-rule" id="sq-aim" disabled></button></div><p id="team-hint">내 이름을 끌거나 원하는 칸을 눌러 이동하세요.</p><div class="sq-board"></div><section id="solo-panel" hidden><strong id="solo-count"></strong><div id="solo-list"></div></section><p id="sq-note" role="status"></p><button id="sq-go">경기 시작</button>';
document.body.append(squad);
$('sq-aim').onclick=()=>draftAction('aim',roomInfo.autoAim===false);
const mapButtons=[];
for(const [id,map] of Object.entries(arenaMaps)){
  const btn=make('button','map-choice');
  btn.type='button';
  btn.dataset.map=id;
  btn.append(make('b',null,map.name),make('small',null,'선택'));
  btn.addEventListener('click',()=>{
    if(!draft||draft.busy||btn.disabled||roomInfo.mapId===id)return;
    $('map-state').textContent=map.name+' 적용 중…';
    draftAction('map',id);
  });
  squad.querySelector('.map-options').append(btn);
  mapButtons.push(btn);
}
function lockDraft(value){
  $('sq-aim').disabled=value||$('sq-aim').dataset.locked==='true';
  for(const b of mapButtons)b.disabled=value||b.dataset.locked==='true';
  $('sq-go').disabled=value||$('sq-go').dataset.locked==='true';
}
function participant(p){
  const entry=make('div','sq-person'+(p.mine?' sq-me':''));
  const hero=pick(p.fighter);
  entry.append(make('b',null,(p.leader?'★ ':'')+p.name),make('small',null,(p.mine?'나 · ':'')+hero.name+(p.playing?' · 경기 중':'')));
  entry.title=p.name;
  return entry;
}
let draft=null, dragSeat=null, draftKey='';
const lanes=[['blue','블루 팀'],['wait','대기'],['red','레드 팀']];
for(const [side,label] of lanes){
  const lane=make('button','sq-lane');
  lane.type='button';
  lane.dataset.side=side;
  lane.append(make('strong',null,label),make('div','sq-list'),make('span','sq-action'));
  squad.querySelector('.sq-board').append(lane);
  lane.addEventListener('click',()=>{if(!dragSeat)draftAction('pick',side)});
}
function drawDraft(data){
  const mine=data.rows.find(p=>p.mine);
  const key=JSON.stringify(data);
  if(key===draftKey || (dragSeat&&!data.go))return;
  draftKey=key;
  if(roomInfo.autoAim!==data.autoAim||roomInfo.host!==data.host||roomInfo.mapId!==data.mapId||roomInfo.capacity!==data.capacity){
    setRoom({...roomInfo,autoAim:data.autoAim,host:data.host,mapId:data.mapId,capacity:data.capacity});
  }
  $('sq-code').textContent=roomInfo.code;
  const team=roomInfo.mode==='team';
  const locked=!data.host||data.started||data.go;
  const toggle=$('sq-aim');
  toggle.dataset.locked=String(locked);
  toggle.disabled=locked;
  toggle.setAttribute('aria-checked',String(data.autoAim));
  toggle.textContent=data.autoAim?'켜짐':'꺼짐';
  $('aim-rule').textContent='전원 적용 · 탭 시 '+(data.autoAim?'가까운 적 조준':'마지막 이동 방향 발사');
  squad.querySelector('h2').textContent=team?'팀 선택':'자유 난투 대기실';
  squad.querySelector('.sq-board').hidden=!team;
  $('team-hint').hidden=!team;
  $('solo-panel').hidden=team;
  for(const btn of mapButtons){
    const selected=btn.dataset.map===data.mapId;
    btn.setAttribute('aria-pressed',String(selected));
    btn.querySelector('small').textContent=selected?'✓ 선택됨':locked?'':'선택';
    btn.dataset.locked=String(locked);
    btn.disabled=locked;
  }
  $('map-state').textContent=data.started||data.go?'경기 중에는 맵이 고정됩니다.':data.host?'맵 선택 · 방장인 내가 변경할 수 있어요.':'맵은 방장만 변경할 수 있어요.';
  if(!team){
    $('solo-count').textContent='참가자 '+data.rows.length+' / '+data.capacity;
    $('solo-list').replaceChildren(...data.rows.map(participant));
  }
  const cap=data.capacity/2;
  if(team)for(const [side,label] of lanes){
    const lane=squad.querySelector('[data-side="'+side+'"]');
    const list=lane.querySelector('.sq-list');
    const players=data.rows.filter(p=>p.side===side);
    lane.querySelector('strong').textContent=label+' '+players.length+(side==='wait'?'':'/'+cap);
    lane.setAttribute('aria-pressed',String(side===mine.side));
    list.replaceChildren();
    for(const p of players)list.append(participant(p));
    if(side!=='wait')for(let i=players.length;i<cap;i++)list.append(make('div','sq-slot','+ 빈자리'));
    lane.querySelector('.sq-action').textContent=mine.side===side?'현재 위치':side==='wait'?'선택 취소':players.length>=cap?'정원 마감':'이 팀 선택';
  }
  const waiting=team&&data.rows.some(p=>p.side==='wait');
  $('sq-go').hidden=!data.leader&&!data.started;
  $('sq-go').textContent=data.started?'경기 합류':'경기 시작';
  $('sq-go').disabled=team&&(data.started?mine.side==='wait':waiting);
  $('sq-go').dataset.locked=String($('sq-go').disabled);
  $('sq-note').textContent=data.started?'진행 중인 경기에 합류할 수 있어요.':waiting?'모두 팀을 선택하면 시작할 수 있어요.':data.leader?'빈자리는 봇이 채웁니다.':'★ 표시가 있는 참가자가 경기를 시작합니다.';
}
async function enterDraft(fighter){
  const code=roomInfo.code;
  const data=await api('rooms/squad',{op:'enter',roomCode:code,fighter,nickname:$('player-name').value.trim()});
  nameDialog.close();
  draft={code,busy:false,seq:0};
  draftKey='';
  squad.showModal();
  drawDraft(data);
  if(data.go)queueMicrotask(()=>draftAction('poll'));
}
function closeDraft(){
  draft=null;dragSeat=null;squad.close();
}
async function draftAction(op,side){
  const d=draft;
  if(!d||d.busy||(op==='poll'&&d.polling))return;
  const seq=++d.seq;
  if(op==='poll')d.polling=true;else {d.busy=true;lockDraft(true)}
  try{
    const data=await api('rooms/squad',{roomCode:d.code,op,side,autoAim:op==='aim'?side:undefined,mapId:op==='map'?side:undefined});
    if(draft!==d||seq!==d.seq)return;
    if(op==='back'){closeDraft();lobbyStatus();return;}
    drawDraft(data);
    if(data.go){
      d.busy=true;
      const me=data.rows.find(p=>p.mine);
      roomInfo.capacity=data.capacity;
      $('player-name').value=me.name;
      await connectMatch(me.fighter);
      closeDraft();
      showMatch(true);
    }
  }catch(e){
    if(draft!==d||seq!==d.seq)return;
    if([403,404,410].includes(e.status)&&!((op==='map'||op==='aim')&&e.status===403)){
      closeDraft();$('lobby-message').textContent=e.message;lobbyStatus();
    }else{
      $('sq-note').textContent=e.message;
      draftKey='';
    }
  }finally{
    if(op==='poll')d.polling=false;
    if(seq===d.seq){d.busy=false;if(draft===d)lockDraft(false)}
  }
}
$('sq-go').onclick=()=>draftAction('start');
$('sq-back').onclick=()=>draftAction('back');
squad.addEventListener('cancel',e=>{e.preventDefault();draftAction('back')});
squad.addEventListener('pointerdown',e=>{
  const el=e.target.closest('.sq-lane .sq-me');
  if(!el||!e.isPrimary||e.button!==0)return;
  el.setPointerCapture(e.pointerId);
  dragSeat={el,id:e.pointerId,x:e.clientX,y:e.clientY};
});
const seatAt=e=>document.elementsFromPoint(e.clientX,e.clientY).find(el=>el.classList.contains('sq-lane'));
squad.addEventListener('pointermove',e=>{
  if(dragSeat?.id!==e.pointerId)return;
  const {el,x,y}=dragSeat;
  el.style.transform='translate('+(e.clientX-x)+'px,'+(e.clientY-y)+'px)';
  el.classList.add('sq-drag');
  const lane=seatAt(e);
  for(const item of squad.querySelectorAll('.sq-lane'))item.classList.toggle('sq-over',item===lane);
});
function endSeat(e){
  if(dragSeat?.id!==e.pointerId)return;
  const target=seatAt(e);
  dragSeat.el.style.transform='';
  dragSeat.el.classList.remove('sq-drag');
  for(const el of squad.querySelectorAll('.sq-over'))el.classList.remove('sq-over');
  if(e.type==='pointerup'&&target)draftAction('pick',target.dataset.side);
  dragSeat=null;
}
squad.addEventListener('pointerup',endSeat);
squad.addEventListener('pointercancel',endSeat);
setInterval(()=>{if(draft&&!dragSeat)draftAction('poll')},800);

const nameDialog = $('nickname-dialog');
const nameForm = $('nickname-form');
const nameError = nameForm.querySelector('.message');
$('join').addEventListener('click', () => {
  if (roomBusy || pending || !connected) return;
  nameError.textContent = '';
  nameDialog.showModal();
  $('player-name').select();
});
nameForm.addEventListener('submit', async event => {
  event.preventDefault();
  if (!$('player-name').value.trim()) {
    nameError.textContent = '닉네임을 입력해 주세요.';
    return;
  }
  if (pending || !connected) return;
  pending = true;
  $('join').disabled = true;
  $('lobby-message').textContent = '';
  try {
    const fighter = myPilot?.fighter || chosen.id;
    await enterDraft(fighter);
  } catch (error) {
    nameError.textContent = error.message;
    if (!nameDialog.open) $('lobby-message').textContent = error.message;
  } finally {
    pending = false;
    $('join').disabled = !connected;
  }
});

async function leave() {
  if (!inMatch || pending) return;
  pending = true;
  try {
    await Promise.all(session?.requests ?? []);
    try { await api('leave', {roomCode:roomInfo?.code}); }
    catch (error) {
      if (![403,404].includes(error.status)) throw error;
      session=null; myPilot=null; showMatch(false); setRoom(null);
      return;
    }
    session=null;
    myPilot = null;
    showMatch(false);
  } catch (error) {
    $('match-message').textContent = error.message;
  } finally {
    pending = false;
  }
}
$('leave').addEventListener('click', leave);
$('brand').addEventListener('click', leave);

function showOnline(status) {
  connected = status;
  $('live-dot').classList.toggle('connected', status);
  const label = status ? (snapshot?.online ?? 1) + '명 경기 중' : '재연결 중';
  if ($('online').textContent !== label) $('online').textContent = label;
  $('join').disabled = !status || pending;
  const message = status ? '' : '서버에 다시 연결하고 있습니다.';
  if (inMatch && $('match-message').textContent !== message) $('match-message').textContent = message;
}

let noticeRound, shownScore=0, lastKill=-Infinity, chain=0;
const feed=make('div','kill-feed');
feed.setAttribute('role','status');
$('stage').append(feed);
function resetNotices(round,score=0){
  noticeRound=round;
  shownScore=score;
  lastKill=-Infinity;
  chain=0;
  feed.replaceChildren();
}
function showKills(data,pilot){
  if(noticeRound!==data.round)resetNotices(data.round);
  // The same point can appear in multiple predicted and authoritative updates.
  while(shownScore<pilot.score){
    const point=++shownScore;
    const event=data.effects.find(f=>f.kind==='burst'&&f.source===pilot.id&&f.point===point);
    const victim=event&&pick(event.victim);
    const at=event?.born??data.now;
    chain=at-lastKill<=3500?chain+1:1;
    lastKill=at;
    const item=make('div','kill-notice');
    item.style.setProperty('--accent',pick(pilot.fighter).color);
    if(victim)item.append(badge(victim));
    item.append(make('strong',null,victim?victim.name+' 처치':'처치'),make('b',null,'+1'));
    if(chain>1)item.append(make('span','chain',chain+'연속'));
    feed.prepend(item);
    setTimeout(()=>item.remove(),1600);
    beep(515,810+Math.min(5,chain-1)*95,.16,.085,'sine');
  }
}

const teamBar=make('div','team-bar');
  teamBar.hidden=true;
  $('stage').append(teamBar);
  const teamName=side=>side==='blue'?'블루':'레드';
  const sideLabel=p=>p.team?teamName(p.team)+' · ':'';
  const teamScore=p=> '블루 '+p.blue+' : '+p.red+' 레드';
  let teamKey;
  function receive(data, online=true) {
  const previous = myPilot;
  snapshot = data;
  receivedAt = performance.now();
  myPilot = data.pilots.find(pilot => pilot.id === account.id);
  $('scope').hidden = !inMatch || myPilot?.fighter !== 'ion' || !myPilot.hp || Boolean(data.restartAt);
  if (scoped && $('scope').hidden) setScope(false);
  showOnline(online);
  field.update(data);
  if (!inMatch) return;
  if (myPilot) showKills(data,myPilot);
  const nextTeamKey=data.points?[myPilot?.team,data.points.blue,data.points.red].join('/'):'ffa';
  if(teamKey!==nextTeamKey){
    teamKey=nextTeamKey;
    teamBar.hidden=!data.points;
    document.querySelector('.match-mode strong').textContent=data.points?'팀전':'자유 난투';
    document.querySelector('.score-note').textContent=data.points?'팀 합산 15킬을 먼저 달성하면 승리합니다.':'10킬을 달성하면 즉시 승리합니다.';
    if(data.points) teamBar.replaceChildren(...['blue','red'].map(side=>
      make('span',side,(myPilot?.team===side?'★ ':'')+teamName(side)+' '+data.points[side])));
  }
  if (myPilot && previous && previous.hp && data.roundEnd && !data.restartAt) {
    if (myPilot.abilityLeft > previous.abilityLeft) {
      const pitch = 230 + fighters.indexOf(pick(myPilot.fighter)) * 68;
      beep(pitch, pitch * 2.2, .23, .085);
    }
    if (myPilot.charge < previous.charge) beep(160, 850, .39, .12);
    if (myPilot.ammo < previous.ammo) beep(305, 125, .095, .085, 'square');
    if (myPilot.hp < previous.hp) beep(135, 70, .14, .12);
    if (myPilot.charge === 100 && previous.charge < 100) beep(415, 670, .20, .07);
  }
  if ($('round-number').textContent !== 'R' + data.round) $('round-number').textContent = 'R' + data.round;
  const ranks = data.pilots.map(({ id, fighter, score, deaths, team }) => [id, fighter, score, deaths, team].join(':')).join('|');
  if (scoreKey !== ranks) {
    scoreKey = ranks;
    $('scores').replaceChildren(...data.pilots.map((pilot, index) => {
      const row = make('div', 'leader' + (pilot.id === account.id ? ' me' : ''));
      const name = make('strong', null, pick(pilot.fighter).name);
      const nickname = make('small', null, sideLabel(pilot)+(pilot.bot ? '봇' : pilot.name));
      if(pilot.team)nickname.style.color=pilot.team==='blue'?'#74d6ff':'#ff91a2';
      name.append(nickname);
      name.title = name.textContent;
      row.style.setProperty('--pilot', pick(pilot.fighter).color);
      row.style.setProperty('--kills', Math.min(100,pilot.score*10)+'%');
      row.append(make('small', null, index + 1), badge(pick(pilot.fighter)),name, make('b', null, pilot.score));
      return row;
    }));
  }
  if (myPilot) renderHud(myPilot, data.pilots.indexOf(myPilot) + 1);
}

function badge(fighter){
  const node=make('span','avatar');
  node.setAttribute('aria-hidden','true');
  node.style.backgroundPosition=buttons.get(fighter.id).style.getPropertyValue('--portrait');
  return node;
}
function renderHud(pilot, rank) {
  const cooldown = Math.ceil(pilot.abilityLeft / 1000);
  const active = Math.ceil((pilot.activeLeft || 0) / 100) / 10;
  const key = [scoped, cooldown, pilot.fighter, pilot.hp, pilot.ammo, pilot.charge, pilot.score, active, rank].join(':');
  if (hudKey === key) return;
  hudKey = key;
  const fighter = pick(pilot.fighter);
  const returning = Boolean(pilot.echo);
  if (touchControls) {
    const hp = make('b', 'mobile-health', '체력 ' + pilot.hp + '/' + fighter.hp);
    hp.classList.toggle('critical', pilot.hp < fighter.hp * .25);
    mobileHud.replaceChildren(hp, make('b', null, pilot.score + '킬'), make('b','mobile-rank',rank + '위'));
    const abilityButton = $('touch-ability');
    abilityButton.disabled = scoped || (!returning && cooldown > 0);
    abilityButton.textContent = scoped ? '잠금' : returning ? '↶' : active ? '지속 중' : cooldown ? cooldown + '초' : 'E';
    const ultimateButton = $('touch-skill');
    ultimateButton.disabled = pilot.charge < 100;
    ultimateButton.textContent = pilot.charge === 100 ? '궁' : pilot.charge + '%';
    ultimateButton.classList.toggle('ready', pilot.charge >= 100);
    return;
  }
  const hud = $('hud');
  hud.style.setProperty('--pilot', fighter.color);
  const hp = make('div');
  const meter = make('span', 'hud-health');
  const amount = make('span');
  amount.style.width = pilot.hp / fighter.hp * 100 + '%';
  meter.append(amount);
  hp.append(badge(fighter),make('b', null, fighter.name), meter, make('small', null, pilot.hp + ' / ' + fighter.hp));
  hp.classList.toggle('critical',pilot.hp<fighter.hp*.25);
  const fire = make('div');
  const ammo = make('span', 'ammo');
  for (let i = 0; i < 3; i++) ammo.append(make('i', i < pilot.ammo ? 'ready' : ''));
  fire.append(make('small', null, scoped?'잠금':'탄약'), ammo);
  const ability = make('div', 'gauge');
  const progress = active ? 100 * pilot.activeLeft / fighter.activeMs : 100 - pilot.abilityLeft / (fighter.cooldown * 10);
  ability.style.setProperty('--progress', progress + '%');
  const status = scoped ? '잠금' : active ? (returning ? '귀환 ' : '지속 ') + active + '초' : cooldown ? cooldown + '초' : '준비';
  ability.append(make('b', 'charge', 'E'), make('small', 'skill-name', fighter.ability), make('span','skill-value',status));
  const special = make('div', 'gauge');
  special.classList.toggle('charged',pilot.charge===100);
  special.style.setProperty('--progress', pilot.charge + '%');
  special.append(make('b', 'charge', 'Space'), make('small', 'skill-name', fighter.ultimate), make('span','skill-value',pilot.charge+'%'));
  const kills = make('div');
  kills.append(make('small', null, rank + '위 · '), make('b', null, pilot.score + '킬'));
  const skills=make('div','skill-stack');
  skills.append(ability,special);
  hud.replaceChildren(hp, fire, kills, skills);
}

function showResults(banner, detail) {
  const rows = snapshot.results ?? snapshot.pilots;
  const heading = make('strong', 'result-title', snapshot.points? (snapshot.winner?snapshot.winner+' 승리':'무승부')+' · '+teamScore(snapshot.points):snapshot.winner ? snapshot.winner + ' 승리' : '경기 종료');
  const tabs = make('div','result-tabs');
  const table = make('div','result-list');
  const countdown = make('small','result-time',detail);
  const options = [['score','킬 순위 보기'],['dealt','딜량 순위 보기']];
  const buttons = options.map(([key,label])=>{
    const button = make('button',null,label);
    button.type='button';
    button.addEventListener('click',()=>render(key));
    tabs.append(button);
    return button;
  });
  function render(key) {
    buttons.forEach((b,i)=>b.setAttribute('aria-pressed',String(options[i][0]===key)));
    const value = p => Math.round(p[key] || 0);
    const sorted = [...rows].sort((a,b)=>value(b)-value(a)||b.score-a.score||a.deaths-b.deaths);
    table.replaceChildren(...sorted.map((p,i)=>{
      const hero=pick(p.fighter);
      const mine=p.id===account.id;
      const row=make('div','result-row'+(mine?' mine':''));
      row.style.setProperty('--hero',hero.color);
      if(p.team)row.style.color=p.team==='blue'?'#74d6ff':'#ff91a2';
      row.append(make('b',null,i+1),make('span',null,sideLabel(p)+(mine?'나 · ':'')+(p.bot?'봇':p.name)),make('span',null,hero.name),make('strong',null,value(p).toLocaleString('ko-KR')+(key==='score'?' 킬':' 피해')));
      return row;
    }));
    table.scrollTop=0;
  }
  render('score');
  banner.replaceChildren(heading,tabs,table,countdown);
}

function clock() {
  if (!inMatch || !snapshot) return;
  const now = snapshot.now + performance.now() - receivedAt;
  const seconds = Math.ceil(Math.max(0, snapshot.roundEnd - now) / 1000);
  $('timer').classList.toggle('urgent',seconds<=10);
  $('timer').textContent = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
  let title = '';
  let detail = '';
  if (!connected) {
    title = '재연결 중';
  } else if (snapshot.restartAt) {
    title = snapshot.winner ? snapshot.winner + ' 승리' : '경기 종료';
    detail = (snapshot.points?'팀 선택 대기실로 돌아가기까지 ':'자유 난투 대기실로 돌아가기까지 ') + Math.max(1, Math.ceil((snapshot.restartAt - now) / 1000)) + '초';
  } else if (myPilot?.respawn) {
    title = '재출격';
    detail = Math.max(1, Math.ceil((myPilot.respawn - now) / 1000)) + '초';
  }
  const finished = connected && snapshot.restartAt;
  const key = finished ? 'results-'+snapshot.restartAt : title + detail;
  if(finished && key===bannerKey){
    $('battle-banner').querySelector('.result-time').textContent=detail;
    return;
  }
  if (bannerKey !== key) {
    bannerKey = key;
    const banner = $('battle-banner');
    banner.hidden = !title;
    banner.classList.toggle('results',Boolean(finished));
    if(finished) showResults(banner,detail);
    else banner.replaceChildren(document.createTextNode(title), make('small', null, detail));
  }
}
setInterval(clock, 110);

const pressed = new Set();
const moveKeys = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']);
const skillKeys = new Set(['Space', 'KeyE']);
const aimKeys = new Set(['KeyI','KeyJ','KeyK','KeyL','ShiftLeft','ShiftRight']);
const moveStick = { x: 0, y: 0 };
let lastMoveAngle = null;
let aim = 0;
let mouse = null;
let held = false;
let tapUntil = 0;
let abilitySeq = 0;
let castMove;
let sentAbility = 0;
let skillSeq = 0;
let sentSkill = 0;
let session;

function clearControls() {
  pressed.clear();
  held = false;
  tapUntil = 0;
  mouse = null;
  cancelCast();
  castFacing=null;
  stopMove();
  stopAttack();
  pendingShot=null;
  sentAbility = abilitySeq;
  sentSkill = skillSeq;
}

function ability() {
  if(scoped)return;
  if (!inMatch || !myPilot?.hp || (!myPilot.echo && myPilot.abilityLeft)) return;
  castMove = movement();
  abilitySeq = Math.max(Date.now(), abilitySeq + 1);
}

function ultimate() {
  if (inMatch && myPilot?.charge === 100) skillSeq = Math.max(Date.now(), skillSeq + 1);
}

window.addEventListener('keydown', event => {
  if (event.altKey || event.ctrlKey || event.metaKey || document.querySelector('dialog[open]')) return;
  if (!inMatch) return;
  if (event.code === 'KeyZ' && !event.repeat && !$('scope').hidden) setScope(!scoped);
  if (moveKeys.has(event.code) || skillKeys.has(event.code) || aimKeys.has(event.code)) {
    if (event.target instanceof HTMLButtonElement && event.code === 'Space') event.target.blur();
    event.preventDefault();
    if (moveKeys.has(event.code)||aimKeys.has(event.code)) {
      pressed.add(event.code);
      rememberMoveDirection();
    }
    if (!event.repeat && event.code === 'KeyE') ability();
    if (!event.repeat && event.code === 'Space') ultimate();
  }
});
window.addEventListener('keyup', event => {
  if (pressed.delete(event.code)) rememberMoveDirection();
});
window.addEventListener('blur', clearControls);
document.addEventListener('visibilitychange', () => { if (document.hidden) clearControls(); });
const canvas = $('field');
function point(event) {
  if (event.pointerType === 'touch' && touchControls && !scoped) return;
  mouse = { x: event.clientX, y: event.clientY };
  
}
canvas.addEventListener('pointermove', point);
canvas.addEventListener('pointerdown', event => {
  if (event.button !== 0) return;
  if (event.pointerType === 'touch' && touchControls) {
    const box=touchLayer.getBoundingClientRect();
    const left=event.clientX-box.left<box.width*.48;
    const lower=event.clientY-box.top>box.height*(scoped ? .66 : .35) && event.clientY<box.bottom;
    if(left && lower)startMove(event);
    else if(scoped)point(event);
    return;
  }
  event.preventDefault();
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  point(event);
  if(scoped)return;
  held = true;
  tapUntil = performance.now() + 125;
  canvas.setPointerCapture(event.pointerId);
});
canvas.addEventListener('lostpointercapture', () => { held = false; });
window.addEventListener('pointerup', event => { if (event.pointerType !== 'touch') held = false; });
canvas.addEventListener('contextmenu', event => event.preventDefault());

const movePad = $('move-stick');
const attackPad = $('aim-stick');
const stage = $('stage');
const touchLayer = $('touch-layer');
let moveTouch, attackTouch, pendingShot;
function setKnob(pad,x,y){
  const limit=(pad.clientWidth-pad.firstElementChild.offsetWidth)/2;
  pad.firstElementChild.style.transform='translate('+x*limit+'px,'+y*limit+'px)';
}
function updateMove(e){
  if(moveTouch?.id!==e.pointerId)return;
  const dx=e.clientX-moveTouch.x,dy=e.clientY-moveTouch.y;
  const d=Math.hypot(dx,dy);
  // Short thumb travel reaches full speed. Keep the input origin near a drifting thumb.
  const reach=moveTouch.reach;
  if(d>reach*1.65){
    moveTouch.x+=dx*(1-reach*1.65/d);
    moveTouch.y+=dy*(1-reach*1.65/d);
  }
  const power=d<=3?0:Math.min(1,(d-3)/(reach-3));
  moveStick.x=dx/Math.max(1,d)*power;
  moveStick.y=dy/Math.max(1,d)*power;
  rememberMoveDirection();
  const r=touchLayer.getBoundingClientRect(),half=movePad.offsetWidth/2;
  const x=Math.min(Math.max(half,moveTouch.x-r.left),r.width*.48);
  const y=Math.max(half,Math.min(r.height-half,moveTouch.y-r.top));
  movePad.style.transform='translate('+(x-movePad.offsetLeft-half)+'px,'+(y-movePad.offsetTop-half)+'px)';
  setKnob(movePad,moveStick.x,moveStick.y);
}
function startMove(e){
  if(moveTouch||!inMatch)return;
  e.preventDefault();
  const box=movePad.getBoundingClientRect();
  const fixed=movePad.contains(e.target);
  moveTouch={id:e.pointerId,x:fixed?box.left+box.width/2:e.clientX,
    y:fixed?box.top+box.height/2:e.clientY,reach:Math.min(32,box.width*.33)};
  movePad.classList.add('active');
  stage.setPointerCapture(e.pointerId);
  updateMove(e);
}
function stopMove(){
  moveTouch=null;
  moveStick.x=moveStick.y=0;
  movePad.classList.remove('active');
  movePad.style.transform='';
  setKnob(movePad,0,0);
}
function autoAim(reach,throughWalls=false,fallback=myPilot.angle){
  const f=pick(myPilot.fighter);
  let nearest=Infinity,angle=fallback;
  for(const target of session?.aimTargets ?? snapshot.pilots){
    if(target.id===myPilot.id||(myPilot.team && myPilot.team===target.team)||!target.hp||target.invulnerable||concealed(arenaMaps[roomInfo?.mapId],myPilot,target))continue;
    const dx=target.x-myPilot.x,dy=target.y-myPilot.y;
    const distance=Math.hypot(dx,dy);
    if(distance>=nearest||distance>reach)continue;
    const direction=Math.atan2(dy,dx);
    if(!throughWalls&&clearRange(myPilot,direction,distance,f.shotSize??(f.id==='bastion'?7:4))<distance)continue;
    nearest=distance;
    angle=direction;
  }
  return angle;
}
function updateAttack(e){
  if(attackTouch?.id!==e.pointerId)return;
  const dx=e.clientX-attackTouch.x,dy=e.clientY-attackTouch.y,d=Math.hypot(dx,dy);
  if(d>=10)attackTouch.dragged=true;
  if(!attackTouch.dragged)return;
  const cancelled=d<8;
  attackTouch.cancelled=cancelled;
  attackPad.classList.toggle('cancel',cancelled);
  const scale=Math.max(25,d);
  setKnob(attackPad,dx/scale,dy/scale);
  if(!cancelled){
    aim=Math.atan2(dy,dx);
    mouse=null;
    attackTouch.angle=aim;
  }
  field.previewAim(cancelled?null:aim);
}
function stopAttack(){
  attackTouch=null;
  attackPad.classList.remove('active','cancel');
  setKnob(attackPad,0,0);
  field?.previewAim(null);
}
movePad.addEventListener('pointerdown',startMove);
attackPad.addEventListener('pointerdown',e=>{
  if(scoped||attackTouch||!inMatch||!myPilot?.hp)return;
  e.preventDefault();
  attackTouch={id:e.pointerId,x:e.clientX,y:e.clientY,dragged:false};
  attackPad.classList.add('active');
  stage.setPointerCapture(e.pointerId);
});
stage.addEventListener('pointermove',e=>{
  updateMove(e);
  updateAttack(e);
});
function releaseTouch(e){
  if(e.type==='lostpointercapture'&&e.target!==stage)return;
  if (moveTouch?.id === e.pointerId) {
    stopMove();
    rememberMoveDirection();
  }
  if(attackTouch?.id!==e.pointerId)return;
  if(e.type==='pointerup'&&myPilot?.hp&&!snapshot.restartAt){
    updateAttack(e);
    if(!attackTouch.cancelled){
      const fallback=lastMoveAngle ?? myPilot.angle;
        aim = attackTouch.dragged ? attackTouch.angle : roomInfo?.autoAim===false ? fallback : autoAim(pick(myPilot.fighter).range,false,fallback);
      mouse=null;
      pendingShot={angle:aim,until:performance.now()+155};
    }
  }
  stopAttack();
}
for(const type of ['pointerup','pointercancel','lostpointercapture'])stage.addEventListener(type,releaseTouch);
window.addEventListener('orientationchange', clearControls);
stage.addEventListener('contextmenu',e=>e.preventDefault());

// A secondary finger doesn't necessarily synthesize a click.
let castTouch=null, castFacing=null;
function cancelCast(){
  if(!castTouch)return;
  castTouch.button.classList.remove('targeting','cancel');
  castTouch=null;
  field?.previewCast(null);
}
function castDirection(ult){
  const id=myPilot.fighter;
  if(ult && id==='vex'){
    const v=movement();
    if(Math.hypot(v.x,v.y)>.15)return Math.atan2(v.y,v.x);
  }
  if(attackTouch?.dragged&&!attackTouch.cancelled)return attackTouch.angle;
  const distances=ult?{bolt:707,ion:1110,vex:245,flare:310}:{bolt:370,ion:740,nyx:370,flare:347};
  return autoAim(distances[id]??0,ult&&id==='ion');
}
function refreshPreview(){
  if(!castTouch)return;
  if(!myPilot?.hp||snapshot.restartAt||castTouch.button.disabled){cancelCast();return;}
  const c=castTouch;
  if(!c.dragged)c.angle=castDirection(c.ult);
  field.previewCast(c.cancelled?null:{ult:c.ult,angle:c.angle,move:movement()});
}
function trackCast(event){
  const c=castTouch;
  if(!c||event.pointerId!==c.id)return;
  const x=event.clientX-c.x,y=event.clientY-c.y;
  const d=Math.hypot(x,y);
  if(d>=10)c.dragged=true;
  c.cancelled=c.dragged&&d<8;
  c.button.classList.toggle('cancel',c.cancelled);
  if(c.dragged&&!c.cancelled)c.angle=Math.atan2(y,x);
  refreshPreview();
}
function triggerCast(ult,angle){
  if(scoped&&!ult)return;
  if(!inMatch||!myPilot?.hp||snapshot.restartAt)return;
  if(ult?myPilot.charge!==100:(!myPilot.echo&&myPilot.abilityLeft))return;
  if(ult)ultimate();else ability();
  castFacing={angle,ult,seq:ult?skillSeq:abilitySeq};
  pendingShot=null;
  mouse=null;
  aim=angle;
}
for(const [button,ult] of [[$('touch-ability'),false],[$('touch-skill'),true]]){
  button.addEventListener('pointerdown',event=>{
    if((scoped&&!ult)||castTouch||button.disabled||!inMatch||!myPilot?.hp||snapshot.restartAt)return;
    event.preventDefault();
    castTouch={button,ult,id:event.pointerId,x:event.clientX,y:event.clientY,dragged:false};
    button.setPointerCapture(event.pointerId);
    button.classList.add('targeting');
    refreshPreview();
  });
  button.addEventListener('pointermove',trackCast);
  button.addEventListener('pointerup',event=>{
    if(castTouch?.id!==event.pointerId)return;
    event.preventDefault();
    trackCast(event);
    if(castTouch&&!castTouch.cancelled)triggerCast(ult,castTouch.angle);
    cancelCast();
  });
  for(const type of ['pointercancel','lostpointercapture'])button.addEventListener(type,event=>{
    if(castTouch?.id===event.pointerId)cancelCast();
  });
  button.addEventListener('click',event=>{
    if(event.detail===0&&!event.pointerType&&myPilot?.hp)triggerCast(ult,castDirection(ult));
  });
}


const shifting = () => pressed.has('ShiftLeft') || pressed.has('ShiftRight');
const down = (a, b) => Number(pressed.has(a) || (!shifting() && pressed.has(b)));
const firing = (a,b) => Number(pressed.has(a) || (shifting() && pressed.has(b)));
function movement() {
  return {
    x: down('KeyD', 'ArrowRight') - down('KeyA', 'ArrowLeft') + moveStick.x,
    y: down('KeyS', 'ArrowDown') - down('KeyW', 'ArrowUp') + moveStick.y,
  };
}

function rememberMoveDirection() {
  const { x, y } = movement();
  if (Math.hypot(x, y) > .1) lastMoveAngle = Math.atan2(y, x);
}

function sample() {

  const modal = document.querySelector('dialog[open]');
  const { x, y } = sentAbility !== abilitySeq && myPilot?.fighter === 'ion' ? castMove : movement();
  const aimX=firing('KeyL','ArrowRight')-firing('KeyJ','ArrowLeft');
  const aimY=firing('KeyK','ArrowDown')-firing('KeyI','ArrowUp');
  const keyFire = Math.hypot(aimX, aimY) > .19;
  if (keyFire) {
    aim = Math.atan2(aimY, aimX);
    mouse = null;
    
  } else if (mouse) aim = field.aim(mouse.x, mouse.y) ?? aim;
  const touchShot = pendingShot && performance.now()<pendingShot.until && myPilot?.hp && !snapshot.restartAt;
  if(touchShot)aim=pendingShot.angle;
  else if(attackTouch?.dragged&&!attackTouch.cancelled)aim=attackTouch.angle;
  if(castTouch)refreshPreview();
  if(castFacing){
    const {ult,seq,angle}=castFacing;
    if(ult ? seq===skillSeq&&sentSkill!==seq : seq===abilitySeq&&sentAbility!==seq)aim=angle;
    else castFacing=null;
  }
  const seq = skillSeq;
  const cast = abilitySeq;
  // Use the same precision for local prediction and network replay.
  const command = {
    x: modal ? 0 : Math.round(x*10000)/10000,
    y: modal ? 0 : Math.round(y*10000)/10000,
    angle: aim,
      scoped, fire: !scoped && !modal && (held || touchShot || keyFire || tapUntil > performance.now()),
      ability: !scoped && !modal && sentAbility !== cast, abilitySeq: cast,
      skill: !modal && sentSkill !== seq, seq };
  if (!modal) {
    sentSkill=seq;
    sentAbility=cast;
  }
  return command;
}

import {createGame} from './engine.mjs';
const timeAt = frame => Math.floor(frame*1000/30);
// Replaying a corrected tick replaces its old prediction in the same slot.
const poseSlots = 8;
function recordPoses(s) {
  if (s.online < 2) return;
  s.poses[s.frame % poseSlots] = {frame:s.frame, players:s.game.remotePoses(account.id)};
}

function advance(s,command) {
  const time=timeAt(command.frame);
  for (const [id, frames] of s.peers) {
    const peer = frames[command.frame];
    if (peer) s.game.input(id, peer, time);
  }
  s.game.input(account.id,command,time);
  s.game.tick(time);
  s.frame=command.frame;
  recordPoses(s);
}
// Copy before restore and replay mutate the checkpoint players and team totals.
const playerFields = 'id fighter name team bot x y angle hp ammo score deaths dealt charge input lastInput abilityAt fireAt reloadAt lastHit revealUntil shield armor slow reflect phaseUntil phaseHits respawn echo nextThink strafe abilitySequence skillSequence castMove emptyReload'.split(' ');
const shotFields = 'id owner x y dx dy speed range size damage skill color group'.split(' ');
const effectFields = 'id kind x y born life scale owner source victim accent point damage tx ty dx dy length pulseIndex delay fired nextPulse slowRadius'.split(' ');
function unpackGame(game) {
  if (game?.format !== 1) return;
  for (const [rows, fields] of [[game.players, playerFields], [game.shots, shotFields], [game.effects, effectFields]]) {
    for (let i = 0; i < rows.length; i++) {
      const values = rows[i];
      if (!Array.isArray(values)) continue;
      const row = {};
      for (let j = 0; j < values.length; j++) row[fields[j]] = values[j];
      rows[i] = row;
    }
  }
  delete game.format;
}

function confirmedCombat(checkpoint) {
  const players = new Map();
  for (const p of checkpoint.players) {
    players.set(p.id, {
      score:p.score, deaths:p.deaths, hp:Math.ceil(p.hp),
      respawn:p.respawn, x:p.x, y:p.y
    });
  }
  return {
    players,
    points:checkpoint.points && {...checkpoint.points},
    restartAt:checkpoint.restartAt,
    winner:checkpoint.winner,
    results:checkpoint.results
  };
}

function applyConfirmedCombat(state, combat, confirmedTime) {
  state.points = combat.points;
  state.restartAt = combat.restartAt;
  state.winner = combat.winner;
  state.results = combat.results;
  state.effects = state.effects.filter(fx => fx.kind !== 'burst' || fx.born <= confirmedTime);
  for (const pilot of state.pilots) {
    const confirmed = combat.players.get(pilot.id);
    if (!confirmed) continue;
    pilot.score = confirmed.score;
    pilot.deaths = confirmed.deaths;
    // A predicted lethal hit can be overturned by another player's late movement.
    // Keep one life visible until both death and respawn are confirmed.
    if (!confirmed.hp) {
      Object.assign(pilot, confirmed);
    } else if (!pilot.hp) {
      // Preserve the actual impact position instead of snapping back in time.
      pilot.hp = confirmed.hp;
      pilot.respawn = 0;
    }
  }
  state.pilots.sort((a,b) => b.score-a.score || a.deaths-b.deaths);
}

function reconcile(s,data) {
  s.game=createGame(s.rules);
  // The engine takes ownership of objects passed to restore. Keep a pristine
  // checkpoint for replies containing only newly arrived peer commands.
  if (data.checkpoint) {
    unpackGame(data.checkpoint);
    s.combat = confirmedCombat(data.checkpoint);
    s.combatFrame = data.frame;
    s.revision = data.revision;
    s.checkpoint = JSON.stringify(data.checkpoint);
  }
  s.game.restore(data.checkpoint ?? JSON.parse(s.checkpoint));
  s.online=data.online;
  s.peers = (data.peers ?? []).map(([id, frames]) => {
    if (!Array.isArray(frames)) return [id, frames];
    const queue = {};
    for (const row of frames) {
      const [frame, x, y, angle, fire, ability, abilitySeq, skill, seq] = row;
      if (row.length === 6) {
        const held = {x,y,angle,fire:fire===true,scoped:fire===2};
        for (let i=0; i<row[5]; i++) queue[frame+i] = held;
        continue;
      }
      queue[frame] = {x, y, angle, fire:fire===true, scoped:fire===2, ability, abilitySeq, skill, seq};
    }
    return [id, queue];
  });
  s.frame=data.frame;
  s.poses ??= [];
  if (s.online < 2) s.poses.length = 0;
  recordPoses(s);
  s.history=s.history.filter(c=>c.frame>data.frame);
  for (const command of s.history) advance(s,command);
  s.lastOK=performance.now();
}

function displayEliminations(s, state) {
  const bursts = s.bursts ??= new Map();
  const effects = [];
  for (const fx of state.effects) {
    if (fx.kind !== 'burst') {
      effects.push(fx);
      continue;
    }
    // Use local playback time so network travel doesn't skip the initial flash.
    if (!bursts.has(fx.id)) bursts.set(fx.id, {...fx, born: state.now});
  }
  for (const [id,fx] of bursts) {
    if (state.now - fx.born >= fx.life) bursts.delete(id);
    else effects.push(fx);
  }
  state.effects = effects;
}

function displayState(s) {
  const state = s.game.state(timeAt(s.frame), s.online);
  const local = state.pilots.find(p => p.id === account.id);
  const verified = s.combat.players.get(account.id);
  const awaitingKill = local && verified && (local.score > verified.score || local.deaths > verified.deaths);
  if (awaitingKill && !s.awaitingKill) {
    s.urgent = true;
    s.killDeadline = performance.now() + 260;
  }
  s.awaitingKill = awaitingKill;
  applyConfirmedCombat(state, s.combat, timeAt(s.combatFrame));
  displayEliminations(s,state);
  s.aimTargets = state.pilots;
  const previous = s.visual;
  state.tickStart = s.base + s.frame * 1000 / 30;
  s.visual = state;
  if (s.online < 2 || !previous || previous.round !== state.round || state.restartAt) return state;
  const elapsed = (state.now - previous.now) / 1000;
  if (elapsed <= 0 || elapsed > .15) return state;

  // Play back a short history so late turns can replace guessed positions.
  // Only the drawn pose is buffered. Hits and controls use the current tick.
  const targetDelay = Math.max(0.6, Math.min(2.5, (s.rtt ?? 100) / 75));
  const adjustment = elapsed * 3;
  s.bufferTicks += Math.max(-adjustment, Math.min(adjustment, targetDelay - s.bufferTicks));
  const cursor = s.frame - s.bufferTicks;
  const frame = Math.floor(cursor);
  const next = s.poses[(frame + 1) % poseSlots];
  const sample = s.poses[frame % poseSlots];
  const latest = s.poses[s.frame % poseSlots];
  if (latest?.frame !== s.frame) return state;
  state.pilots = state.pilots.map(p => latest.players.has(p.id) ? {...p} : p);
  for (const p of state.pilots) {
    const current = latest.players.get(p.id);
    if (!current) continue;
    const prior = previous.pilots.find(v => v.id === p.id);
    if (!prior?.hp || prior.deaths !== p.deaths || prior.fighter !== p.fighter) continue;
    const past = sample?.frame === frame ? sample.players.get(p.id) : null;
    const sameLife = past && past.round === state.round && past.deaths === p.deaths &&
      past.fighter === p.fighter;
    // Never trail a teleport or pull a newly spawned player back to the old path.
    if (sameLife && Math.hypot(current.x - past.x, current.y - past.y) > 75) continue;
    const after = next?.frame === frame + 1 ? next.players.get(p.id) : null;
    const goal = sameLife && after && after.deaths === p.deaths && after.round === state.round
      ? {x:past.x + (after.x - past.x) * (cursor - frame),
         y:past.y + (after.y - past.y) * (cursor - frame)}
      : current;
    const dx = goal.x - prior.x;
    const dy = goal.y - prior.y;
    const gap = Math.hypot(dx, dy);
    if (gap > 170) continue;
    // Recover from corrections quickly without a visible position snap.
    const maxTravel = current.speed * elapsed * 1.15 + gap * (1 - Math.exp(-elapsed * 8));
    const fraction = gap > maxTravel ? maxTravel / gap : 1;
    p.x = prior.x + dx * fraction;
    p.y = prior.y + dy * fraction;
    const turn = current.angle - prior.angle;
    p.angle = prior.angle + Math.atan2(Math.sin(turn), Math.cos(turn)) * (1 - Math.exp(-elapsed / .04));
  }
  return state;
}
async function connectMatch(fighter) {
  const start=performance.now();
  if (!roomInfo) throw new Error('방을 먼저 선택해 주세요.');
  const { code, mapId, capacity } = roomInfo;
  const data=await api('join',{fighter,version:2,roomCode:code,nickname:$('player-name').value.trim()});
  const s={fighter,code,rules:{mode:roomInfo.mode,mapId,capacity,fillTo:capacity},history:[],requests:new Set(),nextSend:0,latestReply:0};
  reconcile(s,data);
  // Refine the initial clock offset with subsequent round trips.
  s.base=s.lastOK-Math.min(400,(s.lastOK-start)/2)-data.wall*1000/30;
  s.confirmed=data.frame;
  s.bufferTicks = 2;
  s.failures = 0;
  s.recoveryUntil = 0;
  session=s;
  receive(displayState(s));
}
function packFrame(c) {
  // Compact attack field: false = idle, true = fire, 2 = Ion scouting.
  const row = [c.frame, c.x, c.y, c.angle, c.scoped ? 2 : c.fire];
  if (c.ability || c.skill) row.push(c.ability, c.abilitySeq, c.skill, c.seq);
  return row;
}

function needsPromptSend(command, sent) {
  return !sent || command.ability || command.skill || command.scoped !== sent.scoped || command.fire !== sent.fire ||
    Math.hypot(command.x - sent.x, command.y - sent.y) > .35;
}

async function sync(s, resync) {
  const started = performance.now();
  s.lastSend = started;
  s.sent = s.history.at(-1);
  s.urgent = false;
  // Keep immediate sends for firing and movement changes. Stagger routine
  // updates in busy rooms to reduce concurrent database writes.
  const cadence = s.online === 1 ? 160 : Math.min(100, 65 + 9 * (s.online - 2));
  s.nextSend = started + (resync ? 180 : cadence);
  try {
    const data = await api('input', {
      version:2, fighter:s.fighter, roomCode:s.code, revision:resync ? undefined : s.revision, compact:true, runs:true, packed:1, resync,
      frames:s.history.slice(-100).map(packFrame)
    });
    if(session!==s||!inMatch||pending)return;
    if(data.returnToSquad){
      session=null;
      snapshot=null;
      myPilot=null;
      showMatch(false);
      bannerKey='';
      $('battle-banner').hidden=true;
      $('battle-banner').classList.remove('results');
      draft={code:s.code,busy:false,seq:0};
      draftKey='';
      $('sq-go').hidden=true;
      lockDraft(true);
      $('sq-note').textContent='대기실에 연결하고 있어요.';
      for(const list of squad.querySelectorAll('.sq-list'))list.replaceChildren();
      squad.showModal();
      await draftAction('poll');
      return;
    }
    if(started<=s.latestReply||data.frame<s.confirmed)return;
    if (!data.checkpoint && data.revision !== s.revision) return;
    if (data.revision < s.revision) return;
    const interrupted = !connected || started - s.lastOK > 2400 || data.wall - s.frame > 90;
    if (interrupted && !data.checkpoint) {
      s.recoveryUntil = performance.now() + 1000;
      return;
    }
    if (interrupted) {
      // Rebuild the missed interval without repeating held controls or shots.
      s.history = [];
      s.poses.length = 0;
      s.visual = null;
      clearControls();
    }
    const previousCombat = s.combat;
    const peerKey = JSON.stringify(data.peers ?? []);
    if (data.checkpoint || peerKey !== s.peerKey) {
      reconcile(s,data);
      s.peerKey = peerKey;
    } else {
      s.lastOK = performance.now();
    }
    s.latestReply = started;
    s.confirmed = data.frame;
    s.failures = 0;
    if (!interrupted && previousCombat !== s.combat &&
        [...s.combat.players].some(([id,p]) => p.deaths > (previousCombat.players.get(id)?.deaths ?? 0))) {
      receive(displayState(s));
    }
    const rtt = s.lastOK - started;
    if (interrupted) {
      s.base = s.lastOK - Math.min(250,rtt/2) - data.wall*1000/30;
      const target = Math.floor((s.lastOK - s.base) * .03);
      if (target - s.frame > 90) {
        s.recoveryUntil = s.lastOK + 1000;
        return;
      }
      while (s.frame < target) {
        const idle = {frame:s.frame+1, x:0, y:0, angle:myPilot?.angle ?? 0, fire:false};
        s.history.push(idle);
        advance(s,idle);
      }
      receive(displayState(s));
      return;
    }
    s.rtt = s.rtt === undefined ? rtt : s.rtt * .85 + rtt * .15;
    const drift = data.wall - (s.lastOK - s.base - rtt / 2) * .03;
    if (Math.abs(drift) > 20) s.base -= drift * 1000 / 30;
    else if (rtt < 350) s.base -= Math.max(-2, Math.min(2, drift * 2));
  } catch (error) {
    if (started <= s.latestReply || session !== s) return;
    if ([403,404,409].includes(error.status) && !pending) {
      session = null;
      myPilot = null;
      showMatch(false);
      setRoom(null);
      $('lobby-message').textContent = error.message;
    }
    s.failures++;
    const now = performance.now();
    if (s.failures >= 2 && !resync) s.recoveryUntil = now + 3500;
    // Keep the first retries quick, then back off during a sustained outage.
    const retryDelay = s.failures <= 2 ? 100 : s.failures <= 8 ? 180 : 400;
    s.nextSend = now + retryDelay;
  }
}
function predict() {
  const s=session;
  if (!s || !inMatch || pending) return;
  const now=performance.now();
  const target=Math.floor((now-s.base)*.03);
  const stalled = now - s.lastOK > 2400 || target - s.frame > 90;
  if (stalled) {
    if (connected) showOnline(false);
  } else if (target>s.frame) {
    while (s.frame<target) {
      const command={...sample(),frame:s.frame+1};
      if (s.online > 1 && needsPromptSend(command, s.sent)) s.urgent = true;
      s.history.push(command);
      advance(s,command);
    }
    receive(displayState(s));
  }
  // Reserve one extra slot for turns and actions during a slow round trip.
  const resync = stalled || now < s.recoveryUntil;
  const checkingKill = s.awaitingKill && now < s.killDeadline;
  const priority = !resync && !s.failures && (s.urgent || checkingKill) && now - s.lastSend >= 35;
  const limit = resync ? 1 : priority ? 3 : s.online === 1 ? 1 : 2;
  if (s.requests.size < limit && (priority || now >= s.nextSend)) {
    const request = sync(s, resync);
    s.requests.add(request);
    request.finally(() => s.requests.delete(request));
  }
}
setInterval(predict, 10);

function resumeMatch() {
  if (!session || !inMatch || pending || document.hidden) return;
  session.nextSend = 0;
  session.recoveryUntil = performance.now() + 1000;
  predict();
}
window.addEventListener('online', resumeMatch);
document.addEventListener('visibilitychange', resumeMatch);


function manageError(error) {
  $('invite-message').textContent = error.message;
}

async function showAccounts() {
  const list = await api('invites');
  $('invite-list').replaceChildren(...list.map(item => {
    const row = make('div', 'invite-row');
    row.append(make('span', null, item.name));
    if (item.owner) {
      row.append(make('small', null, '관리자'));
    } else {
      const remove = make('button', 'quiet', '접속 해제');
      remove.type = 'button';
      remove.addEventListener('click', async () => {
        if (!window.confirm(item.name + ' 님의 초대와 현재 접속을 해제할까요?')) return;
        $('invite-message').textContent = '';
        remove.disabled = true;
        try {
          await api('revoke', { id: item.id });
          if ($('issued-name').textContent === item.name) {
            $('issued').hidden = true;
            $('issued-code').textContent = '';
          }
          await showAccounts();
        } catch (error) {
          manageError(error);
          remove.disabled = false;
        }
      });
      row.append(remove);
    }
    return row;
  }));
}

$('manage').addEventListener('click', () => {
  $('invite-message').textContent = '';
  $('issued').hidden = true;
  $('issued-code').textContent = '';
  $('invite-dialog').showModal();
  showAccounts().catch(manageError);
});
$('invite-form').addEventListener('submit', async event => {
  event.preventDefault();
  const button = event.currentTarget.querySelector('button');
  button.disabled = true;
  $('invite-message').textContent = '';
  try {
    const result = await api('invites', { name: $('invite-name').value });
    $('issued-name').textContent = result.name;
    $('issued-code').textContent = result.code;
    $('issued').hidden = false;
    $('copy-code').textContent = '복사';
    $('invite-name').value = '';
    await showAccounts();
  } catch (error) {
    manageError(error);
  } finally {
    button.disabled = false;
  }
});

$('copy-code').addEventListener('click', async () => {
  const text = '펄스 아레나\n이름 ' + $('issued-name').textContent + '\n접속 코드 ' +
    $('issued-code').textContent + (linkToShare ? '\n주소 ' + linkToShare : '');
  try {
    if (navigator.clipboard) {
      await navigator.clipboard.writeText(text);
    } else {
      const area = make('textarea', 'sr-only');
      area.value = text;
      $('invite-dialog').append(area);
      area.select();
      const copied = document.execCommand('copy');
      area.remove();
      if (!copied) throw new Error('코드를 선택해 복사해 주세요.');
    }
    $('copy-code').textContent = '복사됨';
  } catch (error) {
    manageError(error);
  }
});

async function start() {
  account = await api('me');
  linkToShare = account.shareUrl || '';
  field = createArena(canvas, account.id);
  $('identity').textContent = account.name;
  $('manage').hidden = !account.owner;
  await initRoomLobby();
}


const roomKey = 'pulse-arena-room';
let roomInfo = null;
let roomBusy = false;

function setRoom(info) {
  if (roomInfo?.code !== info?.code || roomInfo?.mapId !== info?.mapId) {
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
  if(draft)return;
  if (!roomInfo || pending || inMatch || roomBusy) return;
  const code = roomInfo.code;
  try {
    const info = await api('rooms/status', { roomCode: code });
    if (!draft && roomInfo?.code === code && !pending && !inMatch && !roomBusy) setRoom(info);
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

start().catch(error => { $('lobby-message').textContent = error.message; });
