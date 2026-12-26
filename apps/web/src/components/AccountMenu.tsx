import { useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ChevronUp, LogOut, ShieldCheck, UserRoundPen } from 'lucide-react';
import { NavLink, useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { api } from '@/api/client';
import type { Session } from '@/types';
import { useI18n } from '@/i18n';
import { userInitials, userLabel } from '@/utils/format';
import { Button, Field } from './ui';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from './ui/dialog';
import { Avatar, AvatarFallback } from './ui/avatar';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './ui/dropdown-menu';

function DisplayNameForm({ initial, onSaved }: { initial: string; onSaved: () => void }) {
  const { t } = useI18n();
  const client = useQueryClient();
  const [value, setValue] = useState(initial);
  const invalid = /[@\p{Cc}\p{Bidi_Control}]/u.test(value);
  const save = useMutation({
    mutationFn: api.setDisplayName,
    onSuccess: async ({ name }) => {
      await client.cancelQueries({ queryKey: ['session'] });
      client.setQueryData<Session>(['session'], (current) =>
        current?.user ? { ...current, user: { ...current.user, name: name || undefined } } : current,
      );
      toast.success(
        name
          ? t('Display name saved', 'Anzeigename gespeichert')
          : t('Display name removed', 'Anzeigename entfernt'),
      );
      onSaved();
    },
  });
  const blocked = invalid || save.isPending || value.trim() === initial;
  return (
    <form
      className="flex flex-col gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        if (!blocked) save.mutate(value.trim());
      }}
    >
      <DialogHeader>
        <DialogTitle className="font-display text-[1.75rem] font-medium tracking-tight">
          {t('What should we call you?', 'Wie sollen wir dich nennen?')}
        </DialogTitle>
        <DialogDescription>
          {t(
            'Only you see this name on your home page and in the account menu. Clear it to remove it.',
            'Nur du siehst diesen Namen auf deiner Startseite und im Kontomenü. Lass das Feld leer, um ihn zu entfernen.',
          )}
        </DialogDescription>
      </DialogHeader>
      <Field
        label={t('Display name', 'Anzeigename')}
        value={value}
        maxLength={48}
        autoComplete="nickname"
        disabled={save.isPending}
        error={
          invalid
            ? t(
                'Use a name without an email address or control characters.',
                'Bitte gib einen Namen ohne E-Mail-Adresse oder Steuerzeichen ein.',
              )
            : undefined
        }
        onChange={(event) => {
          if (save.isError) save.reset();
          setValue(event.target.value);
        }}
      />
      {save.isError && (
        <p role="alert" className="text-sm text-destructive">
          {t(
            'Could not save your name. Try again.',
            'Dein Name konnte nicht gespeichert werden. Versuche es erneut.',
          )}
        </p>
      )}
      <DialogFooter>
        <DialogClose asChild>
          <Button type="button" variant="outline">
            {t('Cancel', 'Abbrechen')}
          </Button>
        </DialogClose>
        <Button type="submit" disabled={blocked} loading={save.isPending}>
          {value.trim() || !initial ? t('Save', 'Speichern') : t('Remove name', 'Namen entfernen')}
        </Button>
      </DialogFooter>
    </form>
  );
}

export function AccountMenu({ user, onNavigate }: { user: Session['user']; onNavigate: () => void }) {
  const { t } = useI18n();
  const label = userLabel(user);
  const trigger = useRef<HTMLButtonElement>(null);
  const [editing, setEditing] = useState(false);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const logout = useMutation({
    mutationFn: api.logout,
    onSuccess: () => {
      queryClient.setQueryData<Session>(['session'], { user: null, csrfToken: null });
      queryClient.clear();
      navigate('/login', { replace: true });
    },
    onError: (error) =>
      toast.error(t('Sign out failed', 'Abmelden fehlgeschlagen'), {
        description:
          error instanceof Error ? error.message : t('Please try again.', 'Bitte versuche es erneut.'),
      }),
  });

  return (
    <Dialog open={editing} onOpenChange={setEditing}>
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button
            ref={trigger}
            variant="ghost"
            className="h-auto min-w-0 flex-1 justify-start gap-2 px-1.5 py-1 text-left hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
            title={t('Open administrator menu', 'Administratormenü öffnen')}
          >
            <Avatar aria-hidden="true" className="size-8 border border-sidebar-border">
              <AvatarFallback className="bg-sidebar-accent text-xs font-semibold text-sidebar-accent-foreground">
                {userInitials(label)}
              </AvatarFallback>
            </Avatar>
            <span className="min-w-0 flex-1">
              <strong className="block truncate text-xs font-medium">{label}</strong>
              <span className="block truncate text-xs font-normal text-muted-foreground">
                {t('Administrator', 'Administrator')}
              </span>
            </span>
            <ChevronUp className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          side="top"
          align="start"
          className="w-56"
          onCloseAutoFocus={(event) => {
            if (editing) event.preventDefault();
          }}
        >
          <DropdownMenuLabel className="grid gap-0.5">
            <span className="truncate text-foreground">{label}</span>
            <span className="truncate font-normal">
              {user?.name && user.email ? user.email : t('Administrator', 'Administrator')}
            </span>
          </DropdownMenuLabel>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => setEditing(true)}>
            <UserRoundPen aria-hidden="true" /> {t('Display name', 'Anzeigename')}
          </DropdownMenuItem>
          <DropdownMenuItem asChild>
            <NavLink to="/settings/security" onClick={onNavigate}>
              <ShieldCheck aria-hidden="true" /> {t('Security', 'Sicherheit')}
            </NavLink>
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            variant="destructive"
            disabled={logout.isPending}
            onSelect={() => logout.mutate()}
          >
            <LogOut aria-hidden="true" />{' '}
            {logout.isPending ? t('Signing out …', 'Wird abgemeldet …') : t('Sign out', 'Abmelden')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <DialogContent
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          trigger.current?.focus();
        }}
      >
        <DisplayNameForm initial={user?.name ?? ''} onSaved={() => setEditing(false)} />
      </DialogContent>
    </Dialog>
  );
}
