import type { CurrentUser, Permission } from '@dgc/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, useContext, useEffect, type ReactNode } from 'react';
import { ApiError, get, onAuthError, post } from './api';

export interface MeResponse {
  user: CurrentUser;
  mfaPending: boolean;
  mfaEnrollmentRequired: boolean;
  mustChangePassword: boolean;
}

interface AuthState {
  me: MeResponse | null;
  loading: boolean;
  refresh: () => Promise<unknown>;
  can: (p: Permission) => boolean;
}

const Ctx = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['me'],
    queryFn: async () => {
      try {
        return await get<MeResponse>('/api/auth/me');
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) return null;
        throw e;
      }
    },
    staleTime: 60_000,
    retry: false,
  });

  useEffect(
    () =>
      onAuthError((e) => {
        // Session expired or MFA state changed: re-check who we are.
        if (e.code !== 'invalid_credentials' && e.code !== 'invalid_code') qc.invalidateQueries({ queryKey: ['me'] });
      }),
    [qc],
  );

  const me = q.data ?? null;
  const value: AuthState = {
    me,
    loading: q.isLoading,
    refresh: () => qc.invalidateQueries({ queryKey: ['me'] }),
    can: (p) => !!me?.user.permissions.includes(p),
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth() {
  const v = useContext(Ctx);
  if (!v) throw new Error('useAuth outside provider');
  return v;
}

export function useUser(): CurrentUser {
  const { me } = useAuth();
  if (!me) throw new Error('No user');
  return me.user;
}

/** Sign out: revoke the server session, then clear every cached query. */
export function useSignOut() {
  const qc = useQueryClient();
  return async () => {
    try {
      await post('/api/auth/logout');
    } finally {
      qc.removeQueries({ predicate: (q) => q.queryKey[0] !== 'me' });
      qc.setQueryData(['me'], null);
    }
  };
}
