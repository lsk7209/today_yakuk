# 약국오늘 (Today Yakuk)

약국 검색, 주변 약국 탐색, 건강기능식품·의약품 위키와 복약 정보 콘텐츠를 제공하는 Next.js 애플리케이션입니다. 데이터 저장소는 Turso(libSQL)를 사용합니다.

## 로컬 실행

요구 사항: Node.js 20 이상, npm.

```powershell
npm ci
Copy-Item .env.example .env.local
npm run dev
```

브라우저에서 `http://localhost:3000`을 엽니다. DB 환경변수가 없으면 공개 DB 기반 화면은 빈 데이터로 안전하게 동작하지만, 수집·동기화·발행 작업은 실패하도록 구성되어 있습니다.

## 필수 환경변수

- `TURSO_DATABASE_URL`
- `TURSO_AUTH_TOKEN`
- `NEXT_PUBLIC_SITE_URL`
- `ADMIN_PASSWORD` — 충분히 긴 임의 문자열을 사용하고 저장소에 커밋하지 않습니다.

공공 API 동기화에는 `PUBLIC_DATA_API_KEY`, 지도 기능에는 `GOOGLE_MAPS_API_KEY`가 추가로 필요합니다. 전체 예시는 [.env.example](.env.example)를 참고하세요.

## 검증

```powershell
npm run lint
npx tsc --noEmit
npx tsc --noEmit --project tsconfig.sync.json
npm run test:unit
npm run build
npx playwright test --reporter=line
```

## 동기화 최신성 조회

`npm run check:sync-freshness`는 수집을 실행하지 않고 `public_data_sync_runs`에서 원천별로 공개 검증까지 통과한 마지막 성공 기록을 읽습니다. 원격 Turso에는 URL과 토큰이 모두 필요합니다. 기존 SQLite 파일을 조회할 때는 `TURSO_DATABASE_URL`에 `file:/절대경로/todaypharm.sqlite`를 지정하면 토큰 없이 실행할 수 있습니다.

- `finished_at`은 UTC 기준입니다. `db_count_before`와 `db_count_after`는 실행 전후 행 수입니다. `inserted_count`는 행 수의 양수 증가분만 기록하므로 기존 행 수정 건수는 알 수 없습니다. `null`은 미기록입니다.
- 약국 36시간, 건기식·의약품 9일을 초과하면 `delayed`, 검증된 성공 이력이 없으면 `missing`으로 표시합니다. 두 상태는 기존 워치독용 `stale_sources`에 포함됩니다. 재수집 전에는 대상 DB와 다른 스케줄의 실행 여부를 확인하세요.
- 선택된 기록의 시각이 잘못됐거나 미래라면 `invalid`로 표시하고 워치독 출력을 쓰지 않고 실패합니다. DB 경로와 서버 시계를 점검하세요.

## 데이터 작업

데이터 작업은 운영 DB를 변경할 수 있으므로 자격증명과 실행 범위를 먼저 확인해야 합니다.

```powershell
npm run sync:public-data
npm run sync:supplements
npm run publish:queue
```

DB 자격증명이 없으면 위 작업은 성공으로 가장하지 않고 종료됩니다. 스키마 초기화는 `node scripts/init-turso-schema.mjs`이며 하나라도 실패하면 비정상 종료합니다.

## 프로젝트 상태

- 현재 정본: [PROJECT_STATE.md](PROJECT_STATE.md)
- 검증 증거: [.goal-harness/EVIDENCE.md](.goal-harness/EVIDENCE.md)
- 완료 기준: [.goal-harness/ACCEPTANCE.md](.goal-harness/ACCEPTANCE.md)
- 과거 보고서는 `docs/reports`에 보관하며 현재 상태 판단에 사용하지 않습니다.

배포 작업의 경계는 GitHub `git push`까지입니다. Vercel 설정이나 배포는 별도 명시적 승인 없이는 수행하지 않습니다.
