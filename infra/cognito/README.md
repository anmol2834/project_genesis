# Cognito setup: email + password and Google sign-in

ProxiPilot uses one Amazon Cognito user pool for every sign-in method:

| Method | Where the user types | What happens |
| --- | --- | --- |
| Email + password (sign up, sign in, reset) | ProxiPilot's own `/signup`, `/login`, `/forgot-password` pages | The Next proxy forwards to the API, which calls the Cognito user-pool API with `SECRET_HASH`. Sign-in uses SRP (`USER_SRP_AUTH`), so the password itself is never sent to Cognito. Cognito stores the password verifier, emails codes and locks out brute force. |
| Google | "Continue with Google" / "Sign up with Google" | Authorization code + PKCE redirect through Cognito (`identity_provider=Google`). |
| MFA (TOTP) | ProxiPilot sign-in page (code step) | Users who enabled TOTP are asked for the code; enrolment uses the hosted page. |

In every case the API verifies Cognito's ID token, creates its own server-side session in an HttpOnly cookie, and discards Cognito's tokens; the refresh token is revoked straight away. Passwords and provider tokens never reach browser storage, API responses or logs.

## 1. Google Cloud OAuth client

1. In Google Cloud Console, go to **APIs & Services → OAuth consent screen**. Configure it (External, app name, support email, scopes `openid`, `email`, `profile`) and publish it.
2. Go to **Credentials → Create credentials → OAuth client ID → Web application**.
3. **Authorized redirect URIs**: add `https://<CognitoDomainPrefix>.auth.<region>.amazoncognito.com/oauth2/idpresponse`. This is the stack output `GoogleAuthorizedRedirectUri`; the URI is predictable before you deploy.
4. Keep the client ID and secret for the next step. Don't put them in any file in this repository.

## 2. Deploy the user pool

```powershell
aws cloudformation deploy `
  --stack-name proxipilot-identity `
  --template-file infra/cognito/user-pool.yaml `
  --region ap-south-1 `
  --parameter-overrides `
    AppUrl=https://app.example.com `
    LocalDevUrl=http://localhost:3000 `
    CognitoDomainPrefix=proxipilot-yourcompany `
    GoogleClientId=<google-client-id> `
    GoogleClientSecret=<google-client-secret>
```

- For a production-only stack, use `LocalDevUrl=""`.
- Before real users sign up, verify an SES identity and pass `SesFromEmailArn` and `SesFromAddress`. Cognito's built-in sender has a low daily limit.
- The pool has `DeletionProtection` enabled and is retained if the stack is deleted.

Read the outputs, then the app client secret (it is printed only to your terminal):

```powershell
aws cloudformation describe-stacks --stack-name proxipilot-identity --query "Stacks[0].Outputs"
aws cognito-idp describe-user-pool-client --user-pool-id <UserPoolId> --client-id <OidcClientId> --query "UserPoolClient.ClientSecret" --output text
```

## 3. Configure `server/.env` (never committed)

```dotenv
OIDC_ENABLED=true
OIDC_ISSUER_URL=<OidcIssuerUrl output>        # https://cognito-idp.<region>.amazonaws.com/<pool-id>
OIDC_CLIENT_ID=<OidcClientId output>
OIDC_CLIENT_SECRET=<secret from describe-user-pool-client>
OIDC_REDIRECT_URI=http://localhost:3000/api/v1/auth/callback
OIDC_GOOGLE_IDENTITY_PROVIDER=Google
OIDC_LOGOUT_ENDPOINT=<OidcLogoutEndpoint output>
COGNITO_PASSWORD_AUTH_ENABLED=true
PASSWORD_MIN_LENGTH=10                         # keep equal to the pool's policy
COGNITO_USERNAME_MODE=email                    # 'alias' for an existing pool where email is an alias
COGNITO_PASSWORD_FLOW=srp                      # default; 'password' needs ALLOW_USER_PASSWORD_AUTH
SESSION_SECRET=<random 64 hex chars>
```

Then restart the API (`npm run build && npm run start:prod`, or `npm run start:dev`). `GET /api/v1/auth/config` should report `oidcEnabled`, `passwordEnabled` and `googleEnabled` as `true`.

## What the template configures

- **Sign-in:** email is the username (case-insensitive) and is auto-verified with a code.
- **Password policy:** at least 10 characters, with upper case, lower case and a number.
- **MFA:** optional TOTP.
- **Account recovery:** verified email only.
- **App client:**
  - Confidential (has a secret), with token revocation enabled.
  - Auth flows `ALLOW_USER_SRP_AUTH` (used by default), `ALLOW_USER_PASSWORD_AUTH` (only for `COGNITO_PASSWORD_FLOW=password`) and `ALLOW_REFRESH_TOKEN_AUTH`.
  - OAuth code flow only, scopes `openid email profile`.
  - Callback and sign-out URLs exactly as the API expects.
  - `PreventUserExistenceErrors=ENABLED`.
  - 3-minute auth sessions.
- **Google:** maps `email`, `email_verified` and `name`.

## Existing pools where email is an alias

A pool created with **email as an alias** (not as the username) rejects email-shaped usernames on sign-up. Set `COGNITO_USERNAME_MODE=alias`: ProxiPilot then signs users up with a stable generated username (`pp-<hash of the email>`), and they still sign in, verify and reset with their email. If the variable is unset, the API detects this from Cognito's first answer and logs a warning.

## Account linking

A Google user and a password user with the same email are **separate Cognito users** (different `sub`). ProxiPilot never merges accounts by email. To let one person use both methods as one account, link them inside Cognito with a pre-sign-up Lambda that calls `AdminLinkProviderForUser`, and only for verified emails.

## Local testing without AWS

`server/test/support/oidc-test-issuer.mjs` emulates the Cognito user-pool API, including `SECRET_HASH` checks, codes, MFA and reset. `npm run test:authz` and `npm run test:browser` exercise every flow against it.
