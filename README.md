# 펄스 아레나

Cloudflare Workers에서 게임을 제공하고 D1에 방과 입장 시도 정보를 저장합니다. 현재 사이트의 실행 소스와 브라우저 자산은 `dist/server/index.js`에 함께 들어 있습니다. 기존 Sites의 입장 코드와 방 데이터는 새 배포에 복사되지 않습니다.

## GitHub에 올리기

새 GitHub 저장소의 main에 ZIP의 내용을 올립니다. ZIP을 GitHub에 먼저 올렸다면 Codespaces의 터미널에서 아래 명령을 실행합니다.

```bash
git pull --ff-only
unzip -o PulseArena.zip && rm PulseArena.zip
git add -A
git commit -m "Add Pulse Arena"
git push
```

## Cloudflare 연결

저장소의 Settings → Secrets and variables → Actions에서 다음 Repository secrets를 등록합니다.

| 이름 | 값 |
| --- | --- |
| `CLOUDFLARE_ACCOUNT_ID` | Afterkick을 배포한 Cloudflare 계정 ID |
| `CLOUDFLARE_API_TOKEN` | 그 계정에 Workers Scripts 편집과 D1 편집 권한이 있는 토큰 |
| `ARENA_ACCESS_CODE` | 친구들과 공유할 새 입장 코드. 영문과 숫자 8~40자 |
| `ARENA_SESSION_KEY` | 입장 세션을 서명하는 비밀값. 터미널에서 `openssl rand -hex 32`를 실행해 생성하고 GitHub에만 저장 |

Actions의 Deploy Pulse Arena에서 Run workflow를 누릅니다. 같은 Cloudflare 계정에 배포하면 주소는 https://pulse-arena.2010redwhale.workers.dev 입니다. 이후 main에 변경을 올릴 때마다 자동 배포됩니다. 배포는 pulse-arena-rooms라는 D1을 만들거나 재사용하고 drizzle의 마이그레이션을 적용합니다.
