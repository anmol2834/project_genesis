import { Module } from '@nestjs/common';
import { AuthController } from './controllers/auth.controller.js';
import { PasswordAuthController } from './controllers/password-auth.controller.js';
import { CognitoPasswordService } from './services/cognito-password.service.js';
import { IdTokenVerifier } from './services/id-token-verifier.service.js';
import { LoginTransactionService } from './services/login-transaction.service.js';
import { OidcService } from './services/oidc.service.js';
import { SessionService } from './services/session.service.js';
import { SignInService } from './services/sign-in.service.js';
import { UsersService } from './services/users.service.js';

@Module({
  controllers: [AuthController, PasswordAuthController],
  providers: [
    SessionService,
    OidcService,
    LoginTransactionService,
    UsersService,
    SignInService,
    CognitoPasswordService,
    IdTokenVerifier,
  ],
  exports: [SessionService, OidcService, UsersService],
})
export class IdentityModule {}
