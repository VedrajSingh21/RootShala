import { useState, useEffect } from 'react';
import { ref, onValue } from 'firebase/database';
import { onAuthStateChanged } from 'firebase/auth';
import { db, auth } from '../lib/firebase';

export function useFirebaseState<T>(path: string, initialData: T[] = []): T[] {
  const [data, setData] = useState<T[]>(initialData);

  useEffect(() => {
    let unsubscribeDb: (() => void) | null = null;

    const unsubscribeAuth = onAuthStateChanged(auth, (user) => {
      if (unsubscribeDb) {
        unsubscribeDb();
        unsubscribeDb = null;
      }

      if (!user) {
        setData(initialData);
        return;
      }

      const dataRef = ref(db, path);
      unsubscribeDb = onValue(
        dataRef,
        (snapshot) => {
          const val = snapshot.val();
          if (val) {
            // Firebase returns objects if keys are strings, but we need arrays for our UI
            const arr = Object.values(val) as T[];
            setData(arr);
          } else {
            setData([]);
          }
        },
        (error) => {
          console.error(`Firebase RTDB read error at "${path}":`, error);
        }
      );
    });

    return () => {
      if (unsubscribeDb) {
        unsubscribeDb();
      }
      unsubscribeAuth();
    };
  }, [path]);

  return data;
}
