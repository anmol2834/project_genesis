# Production Deployment Blueprint (AWS ECS / Fargate, RDS, Managed Redis, S3, Cognito)

No cloud infrastructure is provisioned automatically by this repository. Use the contract below when configuring production deployments:

- **Compute (`API` + `Worker`):** Run two separate ECS Fargate task definitions built from `server/` (`npm run build`):
  - **API service:** `npm run start:prod` (`node dist/main.js`) with `PORT=4000`, `OTEL_SERVICE_NAME=proxipilot-api`, `TRUST_PROXY=true`.
  - **Worker service:** `npm run worker:prod` (`node dist/worker.js`) with `OTEL_SERVICE_NAME=proxipilot-worker`, Chromium + Noto Sans (`₹`) fonts installed in the container image.
- **Database (`RDS PostgreSQL` or `Neon Lakebase Postgres`):**
  - Separate `MIGRATION_DATABASE_URL` (schema owner running `npm run db:migrate` as a one-off release task) and `DATABASE_URL` (`proxipilot_app` restricted role with `NOBYPASSRLS` and `pgvector` + `pg_trgm` enabled).
- **Queue (`ElastiCache Valkey / Redis`):** `REDIS_URL=rediss://...` with TLS enabled and `QUEUE_PREFIX=proxipilot-prod`.
- **Storage (`Private S3`):** Omit `S3_ENDPOINT`, `S3_PUBLIC_SIGNING_ENDPOINT`, `S3_LOCAL_ACCESS_KEY_ID`, and `S3_LOCAL_SECRET_ACCESS_KEY`, set `S3_FORCE_PATH_STYLE=false`, and attach an IAM task role with least-privilege `s3:GetObject`, `s3:PutObject`, `s3:DeleteObject`, and `textract:*` permissions.
- **Identity (`Amazon Cognito`):** Set `OIDC_ENABLED=true`, `OIDC_ISSUER_URL=https://cognito-idp.<region>.amazonaws.com/<userPoolId>`, real `OIDC_CLIENT_ID` / `OIDC_CLIENT_SECRET`, HTTPS `OIDC_REDIRECT_URI`, and a Secrets Manager injected `SESSION_SECRET` (`>= 32` bytes).
- **AI / OCR:** Set `AI_PROVIDER=openai` and `OCR_PROVIDER=textract` (production startup validation rejects `mock` providers and placeholder credentials).
