import { useQuery } from '@tanstack/react-query';
import { get } from './api';

/** Unread message count for the navigation badge (kept outside the lazily loaded Messages page). */
export function useUnreadMessages(enabled: boolean) {
  return useQuery({ queryKey: ['messages-unread'], queryFn: () => get<{ unread: number }>('/api/messages/unread'), refetchInterval: 30_000, enabled });
}
