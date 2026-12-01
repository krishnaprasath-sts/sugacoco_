import { useEffect, useRef } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api';
import { ORDER_DATA_KEYS } from './stages';

export type Notification = {
  id: number;
  orderId: number | null;
  title: string;
  message: string | null;
  link: string | null;
  readAt: string | null;
  createdAt: string;
};

/**
 * The signed-in person's notifications, checked every 15 s.
 * A new notification means an order just moved (usually into this person's department), so the lists
 * on screen are reloaded at the same moment: the order shows in the queue as soon as the bell does.
 */
export function useNotifications() {
  const qc = useQueryClient();
  const query = useQuery({
    queryKey: ['notifications'],
    queryFn: () => api<{ notifications: Notification[]; unread: number }>('/notifications'),
    refetchInterval: 15_000,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true, // coming back to the tab shows what arrived meanwhile
  });

  const newest = query.data ? (query.data.notifications[0]?.id ?? 0) : null;
  const seen = useRef<number | null>(null);
  useEffect(() => {
    if (newest === null) return;
    // First load only records where we are; later, a higher id is a notification that just arrived.
    if (seen.current !== null && newest > seen.current) {
      for (const key of ORDER_DATA_KEYS) qc.invalidateQueries({ queryKey: [key] });
      qc.invalidateQueries({ queryKey: ['order'] }); // an order page that is open right now
    }
    seen.current = Math.max(seen.current ?? 0, newest);
  }, [newest, qc]);

  return query;
}

export function useMarkRead() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: number | 'all') => api(id === 'all' ? '/notifications/read-all' : `/notifications/${id}/read`, { method: 'POST' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['notifications'] }),
  });
}

/** Delete one notification, or all of them with 'all'. Removes it from the list right away. */
export function useDismissNotification() {
  const qc = useQueryClient();
  type Data = { notifications: Notification[]; unread: number };
  return useMutation({
    mutationFn: (id: number | 'all') => api(id === 'all' ? '/notifications' : `/notifications/${id}`, { method: 'DELETE' }),
    onMutate: async (id) => {
      await qc.cancelQueries({ queryKey: ['notifications'] });
      const prev = qc.getQueryData<Data>(['notifications']);
      if (prev) {
        const left = id === 'all' ? [] : prev.notifications.filter((n) => n.id !== id);
        const removedUnread = prev.notifications.filter((n) => (id === 'all' || n.id === id) && !n.readAt).length;
        qc.setQueryData<Data>(['notifications'], { notifications: left, unread: Math.max(0, prev.unread - removedUnread) });
      }
      return { prev };
    },
    onError: (_e, _id, ctx) => ctx?.prev && qc.setQueryData(['notifications'], ctx.prev),
    onSettled: () => qc.invalidateQueries({ queryKey: ['notifications'] }),
  });
}

export type MoneyFigure = { amount: string; count: number };
/** The figures for one currency. */
export type MoneySummary = { currency: string } & Record<
  'receivedToday' | 'receivedMonth' | 'pendingAdvance' | 'pendingBalance' | 'outstanding' | 'balanceDue',
  MoneyFigure
>;

/**
 * One entry per currency in use (never empty: the default currency when there is nothing yet).
 * `enabled: false` for people who may not see prices: the server refuses them, so it is not asked.
 */
export const useMoneySummary = (enabled = true) =>
  useQuery({
    queryKey: ['accounts', 'money-summary'],
    queryFn: () => api<{ byCurrency: MoneySummary[] }>('/summary/money'),
    refetchInterval: 60_000,
    enabled,
  });
