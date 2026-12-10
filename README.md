# 덱빌딩 DPS 대결 프로토타입 (웹)

같은 덱풀로 누가 덱을 더 잘 짜는지 겨루는 1대1 카드 대결의 재미 검증용 프로토타입입니다.
기획서: 덱빌딩 DPS 대결 프로토타입 기획서 (Claude Doc)

## 실행 (Windows cmd)
Node.js 20 이상이 필요합니다.

```
git clone https://github.com/slpzjvl0102/deck-duel-prototype.git
cd deck-duel-prototype
git checkout claude/project-thread-mz7vam
npm install
npm run dev
```

`npm run dev`가 화면을 빌드하고 서버를 켭니다. 브라우저 탭 두 개에서 http://localhost:3000 을 열고, 각각 닉네임을 넣고 "대결 찾기"를 누르면 서로 매칭됩니다.
서버를 끄려면 cmd 창에서 Ctrl+C를 누릅니다. 포트를 바꾸려면 `set PORT=4000 && npm run dev`.

## 조작
- 덱 구성: 왼쪽 덱풀 카드를 눌러 추가, 오른쪽 목록을 눌러 빼기. 16장 이상이면 "준비 완료".
- 대결: 손패 카드를 위(상대 쪽)로 끌어서 사용 (두 번 클릭도 가능). `E` 턴 종료, 증강 질문은 `Y`/`N`.
- 상대 캐릭터를 누르면 상대 개인 덱 목록을 봅니다(덱 숨기기 증강이면 1~2턴 동안 숨김).

## 구조
| 경로 | 내용 |
|---|---|
| `packages/shared` | 규칙 엔진(순수 로직): 카드, 행동 단계, 결산, 덱풀 생성, 한 판 진행. 화면과 분리되어 있고 테스트가 있음 |
| `packages/server` | Node WebSocket 서버: 매칭, 양쪽 행동 수집, 서버 결산, 로그 저장 |
| `packages/client` | Vite + TypeScript, HTML/CSS 화면 |
| `tools/build-synergy.mjs` | 런 데이터로 카드 쌍 연관도 계산 → `packages/shared/src/data/synergy.json` |
| `docs/` | 임시 카드 제외 목록, 구현 세부 처리 |
| `logs/` | 판 로그 (실행하면 생김, git 제외) |

## 개발 명령
```
npm test             규칙 엔진 테스트
npm run typecheck    타입 검사
npm run synergy      연관도 다시 계산 (기본: asc 10 이상 727런)
```

에셋 크레딧은 [CREDITS.md](CREDITS.md).
