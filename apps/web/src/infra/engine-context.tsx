import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { createWebEngine, type WebEnginePort } from './create-web-engine';

const EngineContext = createContext<WebEnginePort | null>(null);

export interface EngineProviderProps {
  children: ReactNode;
  /** Injected in tests; production falls back to the mock web engine. */
  engine?: WebEnginePort;
}

export function EngineProvider({ children, engine }: EngineProviderProps) {
  const value = useMemo(() => engine ?? createWebEngine(), [engine]);
  return <EngineContext.Provider value={value}>{children}</EngineContext.Provider>;
}

export function useEngine(): WebEnginePort {
  const value = useContext(EngineContext);
  if (!value) throw new Error('useEngine must be used inside an EngineProvider.');
  return value;
}
