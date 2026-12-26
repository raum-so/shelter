import { loginDestination } from '@/lib/login-destination';
import { BrandFooter } from '@/components/BrandFooter';
import { type FormEvent, useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, CircleAlert, Eye, EyeOff, ShieldCheck } from 'lucide-react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { api, ApiError, setCsrfToken } from '../api/client';
import { Field as FieldRoot, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Brand } from '../components/Brand';
import { Button, Field } from '../components/ui';
import { ThemeToggle } from '@/components/ThemeToggle';
import { LanguageToggle } from '@/components/LanguageToggle';
import { useI18n } from '@/i18n';
import type { Session } from '../types';
import { BRAND_NAME, useBranding } from '../lib/brand';

function LoginBackdrop() {
  return (
    <svg aria-hidden="true" viewBox="0 0 1440 900" preserveAspectRatio="xMidYMid slice"
      className="pointer-events-none absolute inset-0 -z-10 size-full text-foreground/[.085] dark:text-foreground/[.1]" fill="none" stroke="currentColor">
      {Array.from({ length: 42 }, (_, i) => (
        <path key={i} d={`M-20 ${200 + i * 19} C 235 ${10 + i * 23} 314 ${440 + i * 10} 680 ${442 + i * 14} S 1150 ${-180 + i * 26} 1500 ${140 + i * 13}`} />
      ))}
    </svg>
  );
}

export function LoginPage() {
  const { t } = useI18n();
  const { profile } = useBranding();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [mfaRequired, setMfaRequired] = useState(false);
  const [code, setCode] = useState('');

  useEffect(() => {
    document.title = `${t('Sign in', 'Anmelden')} · ${BRAND_NAME}`;
  }, [t]);

  const login = useMutation({
    mutationFn: () => mfaRequired ? api.verifyMfa(code.trim().toLowerCase().replace(/\s/g, "")) : api.login({ email: email.trim(), password }),
    onSuccess: async (session) => {
      if ("mfaRequired" in session) { setMfaRequired(true); setPassword(""); setShowPassword(false); return; }
      if (session?.user) {
        setCsrfToken(session.csrfToken);
        queryClient.setQueryData<Session>(['session'], session);
      } else {
        await queryClient.invalidateQueries({ queryKey: ['session'] });
      }
      navigate(loginDestination(location.state), { replace: true });
    },
  });

  function loginErrorMessage(error: unknown) {
    const details = error instanceof ApiError ? error.details : null;
    const code = details && typeof details === "object" && "code" in details ? details.code : null;
    if (code === "MFA_INVALID") return t("The code is invalid or expired. Use a new authenticator code, a recovery code, or start sign-in again.", "Der Code ist ungültig oder abgelaufen. Verwende einen neuen Authenticator-Code, einen Wiederherstellungscode oder starte die Anmeldung neu.");
    if (code === "INVALID_CREDENTIALS") return t("Email or password is incorrect.", "E-Mail-Adresse oder Passwort ist falsch.");
    return t("Sign-in could not be completed. Check your details and try again shortly.", "Die Anmeldung konnte nicht abgeschlossen werden. Prüfe deine Angaben und versuche es in Kürze erneut.");
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (login.isPending || (mfaRequired ? !code.trim() : !email.trim() || !password)) return;
    login.mutate();
  }

  return (
    <main className="relative isolate grid min-h-svh grid-cols-1 place-items-center overflow-hidden bg-muted/50 px-4 pt-20 pb-12 sm:px-6 sm:py-20" aria-labelledby="login-title">
      <LoginBackdrop />
      <div className="absolute top-4 right-4 flex items-center gap-2 sm:top-6 sm:right-6">
        <LanguageToggle />
        <ThemeToggle />
      </div>
      <div className="workspace-panel min-w-0 w-full max-w-[26rem]">
        <div className="mb-6 flex justify-center">
          <Brand linkTo="/login" showClaim />
        </div>

        <Card className="gap-6 rounded-2xl shadow-dialog [--card-spacing:--spacing(5)] sm:[--card-spacing:--spacing(8)]">
          <CardHeader className="gap-2">
            <CardTitle className="text-2xl font-semibold tracking-tight">
              <h1 id="login-title">{mfaRequired ? t("Verify it’s you", "Anmeldung bestätigen") : t('Sign in', 'Anmelden')}</h1>
            </CardTitle>
            <CardDescription>
              {mfaRequired ? t('Enter the code from your authenticator app or use a recovery code.', 'Gib den Code aus deiner Authenticator-App oder einen Wiederherstellungscode ein.') : profile.loginMessage || t('Use your Shelter administrator account.', 'Verwende dein Shelter-Administratorkonto.')}
            </CardDescription>
          </CardHeader>

          <CardContent>
            <form className="grid min-w-0 grid-cols-1 gap-5" onSubmit={submit}>
              {mfaRequired ? <Field label={t("Verification code", "Bestätigungscode")} name="code" value={code} onChange={event => { setCode(event.target.value); login.reset(); }} autoComplete="one-time-code" autoFocus maxLength={24} disabled={login.isPending} required /> : <FieldGroup className="gap-4">
                <Field
                  label={t('Email address', 'E-Mail-Adresse')}
                  name="email"
                  className="[&_input]:h-11"
                  type="email"
                  autoComplete="username"
                  value={email}
                  onChange={(event) => {
                    if (login.isError) login.reset();
                    setEmail(event.target.value);
                  }}
                  placeholder="admin@example.com"
                  disabled={login.isPending}
                  required
                  autoFocus
                />
                <FieldRoot>
                  <FieldLabel htmlFor="login-password">{t('Password', 'Passwort')}</FieldLabel>
                  <div className="relative">
                    <Input
                      id="login-password" name="password" type={showPassword ? 'text' : 'password'}
                      autoComplete="current-password" className="h-11 pr-12" value={password}
                      onChange={(event) => {
                        if (login.isError) login.reset();
                        setPassword(event.target.value);
                      }}
                      placeholder={t('Your password', 'Dein Passwort')}
                      disabled={login.isPending} required
                    />
                    <Button type="button" variant="ghost" size="icon" className="absolute top-1 right-1 text-muted-foreground"
                      aria-label={showPassword ? t('Hide password', 'Passwort ausblenden') : t('Show password', 'Passwort anzeigen')}
                      disabled={login.isPending} onClick={() => setShowPassword(visible => !visible)}>
                      {showPassword ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
                    </Button>
                  </div>
                </FieldRoot>
              </FieldGroup>}

              {login.isError && (
                <Alert variant="destructive">
                  <CircleAlert aria-hidden="true" />
                  <AlertTitle>{t('Sign-in failed', 'Anmeldung fehlgeschlagen')}</AlertTitle>
                  <AlertDescription>
                    {loginErrorMessage(login.error)}
                  </AlertDescription>
                </Alert>
              )}

              <Button
                type="submit"
                size="lg"
                className="h-11 w-full"
                loading={login.isPending}
                disabled={mfaRequired ? !code.trim() : !email.trim() || !password}
              >
                {login.isPending ? t('Signing in …', 'Anmeldung läuft …') : mfaRequired ? t('Verify and sign in', 'Bestätigen und anmelden') : t('Sign in', 'Anmelden')}
                {!login.isPending && <ArrowRight data-icon="inline-end" aria-hidden="true" />}
              </Button>
              {mfaRequired && <Button type="button" variant="ghost" disabled={login.isPending} onClick={() => { setMfaRequired(false); setCode(""); login.reset(); }}>{t("Back to sign-in", "Zurück zur Anmeldung")}</Button>}
            </form>

            {window.location.protocol === 'https:' && <p className="mt-6 flex items-center justify-center gap-2 border-t pt-5 text-center text-xs text-muted-foreground">
              <ShieldCheck className="size-3.5" aria-hidden="true" />
              {t('Encrypted connection to your installation', 'Verschlüsselte Verbindung zu deiner Installation')}
            </p>}
          </CardContent>
        </Card>

        <BrandFooter />
      </div>
    </main>
  );
}
