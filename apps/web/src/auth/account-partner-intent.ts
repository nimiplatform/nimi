const resumeKey = 'nimi.home.partner:resume';

// Only the intended account and PC in this tab survive refresh. Realm verifies each new session.
export function hasPartnerIntent(scope: string) {
  try { return sessionStorage.getItem(resumeKey) === scope; }
  catch { return false; }
}

export function rememberPartnerIntent(scope: string | null) {
  try {
    if (scope) sessionStorage.setItem(resumeKey, scope);
    else sessionStorage.removeItem(resumeKey);
  } catch { /* Without session storage the next visit requires an explicit connection. */ }
}
