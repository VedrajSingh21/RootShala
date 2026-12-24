import { useState, useEffect } from 'react';
import { ref, onValue } from 'firebase/database';
import { onAuthStateChanged } from 'firebase/auth';
import { db, auth } from '../lib/firebase';
import { authFetch } from '../lib/session';

const leadership = ['Super Admin', 'Principal'];
const directRoles: Record<string, string[]> = {
  students: [...leadership, 'Exam Coordinator'], teachers: leadership,
  fees: [...leadership, 'Accountant'], documents: leadership, timetable: [
    ...leadership,'Vice Principal','Class Teacher','Subject Teacher','Exam Coordinator','Accountant','Receptionist','Librarian','Counselor','Transport Manager','IT Support','Security Guard'
  ],
  escalations: leadership, ai_logs: leadership, supplies: leadership, tasks: leadership, attendance: leadership,
};
const scopedRoles: Record<string, string[]> = {
  students: ['Class Teacher','Accountant','Receptionist'],
  attendance: ['Class Teacher'],
  documents: ['Accountant','Receptionist'],
  escalations: ['Accountant']
};

export function useFirebaseState<T>(path: string, initialData: T[] = []): T[] {
  const [data, setData] = useState<T[]>(initialData);
  useEffect(() => {
    let unsubscribeDb: (() => void) | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let generation = 0;
    let closed = false;
    const unsubscribeAuth = onAuthStateChanged(auth, async (user) => {
      const current = ++generation;
      unsubscribeDb?.(); unsubscribeDb = null;
      if (timer) clearTimeout(timer);
      setData([]);
      if (!user) return;
      const active = () => !closed && generation === current;
      try {
        const { claims } = await user.getIdTokenResult();
        if (!active()) return;
        const role = String(claims.role || '');
        if (directRoles[path]?.includes(role)) {
          unsubscribeDb = onValue(ref(db, path), snapshot => {
            if (active()) setData(snapshot.exists() ? Object.values(snapshot.val()) as T[] : []);
          }, () => { if (active()) setData([]); });
        } else if (scopedRoles[path]?.includes(role)) {
          const refresh = async () => {
            try {
              const response = await authFetch('/api/scoped/' + encodeURIComponent(path));
              const result = response.ok ? await response.json() : [];
              if (active()) setData(Array.isArray(result) ? result : []);
            } catch { if (active()) setData([]); }
            if (active()) timer = setTimeout(refresh, 5000);
          };
          void refresh();
        }
      } catch { if (active()) setData([]); }
    });
    return () => { closed = true; ++generation; unsubscribeDb?.(); if (timer) clearTimeout(timer); unsubscribeAuth(); };
  }, [path]);
  return data;
}
