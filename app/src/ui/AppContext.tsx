import React, { createContext, useContext, useEffect, useReducer } from 'react';
import type { Services } from '../services/AppServices';

const Ctx = createContext<Services | null>(null);

export function ServicesProvider({ services, children }: { services: Services; children: React.ReactNode }) {
  return <Ctx.Provider value={services}>{children}</Ctx.Provider>;
}

export function useServices(): Services {
  const s = useContext(Ctx);
  if (!s) throw new Error('useServices outside ServicesProvider');
  return s;
}

/** Re-render when the repository or outbox changes. */
export function useLiveData() {
  const s = useServices();
  const [, bump] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    const a = s.orders.subscribe(bump);
    const b = s.outbox.subscribe(bump);
    const c = s.net.onChange(bump);
    return () => {
      a();
      b();
      c();
    };
  }, [s]);
  return s;
}
