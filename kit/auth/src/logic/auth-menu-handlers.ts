import { toAuthUiErrorMessage } from './oauth-helpers.js';
import type { FormEvent } from 'react';
import {
  NIMI_REALM_OAUTH_LOGIN_STATE,
  ReasonCode,
  createNimiError,
  toNimiRealmAuthUserRecord,
  type NimiRealmOAuthLoginResult,
} from '@nimiplatform/kit/core/sdk-contract';
import type { SocialOauthProvider } from './social-oauth.js';
import type { AuthView } from '../types/auth-types.js';
import type { WebAccountAuthAdapter } from '../platform/web-account-auth-adapter.js';
import {
  authMessage,
  MIN_NEW_PASSWORD_LENGTH,
} from './auth-copy.js';
import { saveRememberedLogin, clearRememberedLogin } from './remember-login.js';
import { getGoogleClientId, requestGoogleIdToken } from './google-helpers.js';

type OAuthLoginResultDto = NimiRealmOAuthLoginResult;

function browserSessionContractError(message: string): Error {
  return createNimiError({
    message,
    reasonCode: ReasonCode.SDK_REALM_AUTH_RESPONSE_INVALID,
    actionHint: 'check_realm_auth_response',
    source: 'sdk',
  });
}

// ---------------------------------------------------------------------------
// State setter interface — passed by the AuthMenu component
// ---------------------------------------------------------------------------

export type AuthMenuSetters = {
  setView: (view: AuthView) => void;
  setPending: (pending: boolean) => void;
  setLoginError: (error: string | null) => void;
  setPendingPasswordSetup: (pending: boolean) => void;
  setOtpCode: (code: string) => void;
  setOtpResendCountdown: (countdown: number) => void;
  setTempToken: (token: string) => void;
  setTwoFactorCode: (code: string) => void;
  setTwoFactorReturnView: (view: AuthView) => void;
  setStatusBanner: (banner: { kind: string; message: string } | null) => void;
  setAuthSession: (user: Record<string, unknown> | null) => void;
};

// ---------------------------------------------------------------------------
// Browser-session completion never receives or persists bearer material.
// ---------------------------------------------------------------------------

export async function completeBrowserSession(
  successMessage: string,
  setters: AuthMenuSetters,
  adapter: WebAccountAuthAdapter,
): Promise<void> {
  const user = toNimiRealmAuthUserRecord(await adapter.completeBrowserSessionLogin());
  if (!user) throw browserSessionContractError(authMessage('browserSessionMissingCurrentUser'));
  setters.setAuthSession(user);

  if (adapter.syncAfterLogin) {
    await adapter.syncAfterLogin();
  }

  setters.setStatusBanner({
    kind: 'success',
    message: successMessage,
  });
  setters.setLoginError(null);
  setters.setView('main');
}

// ---------------------------------------------------------------------------
// handleLoginResult — process OAuthLoginResultDto
// ---------------------------------------------------------------------------

export async function handleLoginResult(
  result: OAuthLoginResultDto,
  successMessage: string,
  setters: AuthMenuSetters,
  adapter: WebAccountAuthAdapter,
  twoFactorReturnView: AuthView = 'main',
): Promise<void> {
  if (result.tokens != null) {
    throw browserSessionContractError(
      'Realm browser-session authentication returned forbidden bearer material.',
    );
  }

  if (result.loginState === NIMI_REALM_OAUTH_LOGIN_STATE.BLOCKED) {
    setters.setLoginError(String(result.blockedReason || authMessage('disabled')));
    return;
  }

  if (result.loginState === NIMI_REALM_OAUTH_LOGIN_STATE.NEEDS_TWO_FACTOR) {
    setters.setTempToken(String(result.tempToken || ''));
    setters.setTwoFactorCode('');
    setters.setTwoFactorReturnView(twoFactorReturnView);
    setters.setView('email_2fa');
    return;
  }

  if (
    result.loginState !== NIMI_REALM_OAUTH_LOGIN_STATE.OK
    && result.loginState !== NIMI_REALM_OAUTH_LOGIN_STATE.NEEDS_ONBOARDING
  ) {
    throw browserSessionContractError(
      'Realm authentication response did not establish a browser session.',
    );
  }
  await completeBrowserSession(successMessage, setters, adapter);

  if (result.loginState === NIMI_REALM_OAUTH_LOGIN_STATE.NEEDS_ONBOARDING) {
    setters.setStatusBanner({
      kind: 'warning',
      message: authMessage('onboardingPending'),
    });
  }
}

// ---------------------------------------------------------------------------
// handleGoogleLogin
// ---------------------------------------------------------------------------

export async function handleGoogleLogin(
  setters: AuthMenuSetters,
  adapter: WebAccountAuthAdapter,
): Promise<void> {
  const googleClientId = adapter.googleClientId ?? getGoogleClientId();
  setters.setLoginError(null);
  if (!googleClientId) {
    setters.setLoginError(authMessage('googleClientIdMissing'));
    return;
  }

  setters.setPending(true);
  try {
    const idToken = await requestGoogleIdToken(googleClientId);
    const result = await adapter.oauthLogin({ provider: 'GOOGLE', idToken });
    await handleLoginResult(
      result,
      authMessage('providerSuccess', 'Google'),
      setters,
      adapter,
    );
  } catch (error) {
    setters.setLoginError(toAuthUiErrorMessage(error, authMessage('googleInitFailed')));
  } finally {
    setters.setPending(false);
  }
}

// ---------------------------------------------------------------------------
// handleSocialLogin
// ---------------------------------------------------------------------------

export async function handleSocialLogin(
  provider: SocialOauthProvider,
  setters: AuthMenuSetters,
  adapter: WebAccountAuthAdapter,
): Promise<void> {
  const providerLabel = 'TikTok';
  setters.setLoginError(null);
  setters.setPending(true);
  try {
    if (!adapter.beginSocialOAuth) {
      throw new Error(authMessage('socialOauthBridgeMissing'));
    }
    const oauthResult = await adapter.beginSocialOAuth(provider);
    if (!oauthResult) return;
    const result = await adapter.oauthLogin(oauthResult);
    await handleLoginResult(
      result,
      authMessage('providerSuccess', providerLabel),
      setters,
      adapter,
    );
  } catch (error) {
    setters.setLoginError(
      toAuthUiErrorMessage(error, authMessage('providerFailure', providerLabel)),
    );
  } finally {
    setters.setPending(false);
  }
}

// ---------------------------------------------------------------------------
// handleEmailLogin
// ---------------------------------------------------------------------------

export async function handleEmailLogin(
  event: FormEvent,
  email: string,
  password: string,
  rememberMe: boolean,
  setters: AuthMenuSetters,
  adapter: WebAccountAuthAdapter,
): Promise<void> {
  event.preventDefault();
  const identifier = email.trim();
  if (!identifier || !password) {
    setters.setLoginError(authMessage('emailAndPasswordRequired'));
    return;
  }

  setters.setPending(true);
  setters.setLoginError(null);
  try {
    if (typeof adapter.passwordLogin !== 'function') {
      throw new Error(authMessage('passwordLoginUnsupported'));
    }
    const result = await adapter.passwordLogin(identifier, password);

    if (rememberMe) {
      saveRememberedLogin({ email: identifier, rememberMe: true });
    } else {
      clearRememberedLogin();
    }

    await handleLoginResult(result, authMessage('emailLoginSuccess'), setters, adapter, 'main');
  } catch (error) {
    setters.setLoginError(toAuthUiErrorMessage(error, authMessage('emailLoginFailed')));
  } finally {
    setters.setPending(false);
  }
}

// ---------------------------------------------------------------------------
// handleSetPasswordAfterOtp
// ---------------------------------------------------------------------------

export async function handleSetPasswordAfterOtp(
  event: FormEvent,
  password: string,
  confirmPassword: string,
  setters: AuthMenuSetters,
  adapter: WebAccountAuthAdapter,
): Promise<void> {
  event.preventDefault();
  if (Array.from(password).length < MIN_NEW_PASSWORD_LENGTH) {
    setters.setLoginError(authMessage('passwordTooShort'));
    return;
  }

  if (password !== confirmPassword) {
    setters.setLoginError(authMessage('passwordMismatch'));
    return;
  }

  setters.setPending(true);
  setters.setLoginError(null);
  try {
    await adapter.updatePassword(password);
    setters.setPendingPasswordSetup(false);
    await completeBrowserSession(authMessage('setPasswordSuccess'), setters, adapter);
  } catch (error) {
    setters.setLoginError(toAuthUiErrorMessage(error, authMessage('setPasswordFailed')));
  } finally {
    setters.setPending(false);
  }
}
