# 다마고치 – 클라우드플레어(Cloudflare Pages) 배포 가이드

계정, 게임 저장, 유저 이름 검색, 교배/분양 요청, 마스터 지급을 모두 **Cloudflare D1(내부 데이터베이스)** 에 저장해요.
다른 기기에서 같은 이름·비밀번호로 로그인하면 이어서 할 수 있어요.

## 폴더 구성
- `public/` – 게임 화면 (index.html + img, 총 약 5MB)
- `functions/api/` – 서버 (Pages Functions: `[[path]].js` 진입점, `handler.js` 기능, `store.js` D1 저장)
- `wrangler.toml` – 설정

## 배포 방법 (CLI, 가장 간단)
1. Node.js 설치 후 이 폴더에서:
   ```
   npx wrangler login
   npx wrangler d1 create tamagotchi
   ```
   출력된 `database_id` 를 `wrangler.toml` 의 `database_id` 에 붙여넣어요.
2. 배포:
   ```
   npx wrangler pages deploy public --project-name tamagotchi
   ```
   (첫 배포 때 프로젝트를 만들지 물으면 Yes)
3. 마스터 비밀번호 설정 (**꼭 0000에서 바꾸세요**):
   ```
   npx wrangler pages secret put MASTER_PW --project-name tamagotchi
   ```
   (설정 안 하면 0000이에요)

표(테이블)는 처음 접속할 때 자동으로 만들어져서 따로 SQL을 실행할 필요가 없어요.

## 대시보드로 연결하고 싶다면
- GitHub 저장소로 올려 Cloudflare Pages에서 연결 (빌드 명령 없음, 출력 폴더 `public`)
- Settings → Bindings → **D1 database** 추가: 변수 이름 `DB`
- Settings → Variables and Secrets → `MASTER_PW` 추가
- 대시보드의 "파일 끌어놓기 업로드"는 서버 함수(`functions`)가 올라가지 않아서 쓸 수 없어요.

## 마스터 계정
로그인 화면에서 이름 `마스터` + `MASTER_PW` 비밀번호. 가입자 실시간 목록, 알(동물 지정)/아이템/코인 지급이 가능해요.

## 알아 둘 점
- 처음 로그인하는 이름은 그 비밀번호로 계정이 자동 생성돼요. 비밀번호 분실 복구는 없어요.
- 비밀번호는 서버에서 PBKDF2로 암호화해 저장하고, 8번 틀리면 5분간 잠겨요.
- 두 기기에서 동시에 하면 먼저 저장된 쪽이 우선이에요(나중 기기는 불러오기 안내가 떠요).
- 화면은 8초마다 서버와 동기화해요(`public/index.html`의 `POLL_MS`). 무료 요금제는 하루 요청 10만 건까지라서 유저가 많으면 값을 늘려 주세요.
