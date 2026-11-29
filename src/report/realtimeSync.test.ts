import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const {
  reactState,
  snapshotListeners,
  fetchMock,
} = vi.hoisted(() => {
  type Cleanup = (() => void) | void;
  interface HookState {
    slots: unknown[];
    cursor: number;
    pendingEffects: Array<{ idx: number; effect: () => Cleanup; deps: unknown[] | undefined }>;
    effectCleanups: Map<number, Cleanup>;
    effectDeps: Map<number, unknown[] | undefined>;
    contextValue: unknown;
    scheduleRender: (() => void) | null;
  }

  const reactState: HookState = {
    slots: [],
    cursor: 0,
    pendingEffects: [],
    effectCleanups: new Map(),
    effectDeps: new Map(),
    contextValue: null,
    scheduleRender: null,
  };

  return {
    reactState,
    snapshotListeners: new Map<string, (snap: unknown) => void>(),
    fetchMock: vi.fn(async () => ({ ok: true, json: async () => ({ synced: true }) })),
  };
});

function depsEqual(a: unknown[] | undefined, b: unknown[] | undefined): boolean {
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (!Object.is(a[i], b[i])) return false;
  }
  return true;
}

vi.mock('react', () => ({
  createContext: (defaultVal: unknown) => ({ _defaultValue: defaultVal }),
  useContext: () => reactState.contextValue,
  useRef: <T,>(init: T) => {
    const idx = reactState.cursor++;
    if (!(idx in reactState.slots)) {
      reactState.slots[idx] = { current: init };
    }
    return reactState.slots[idx] as { current: T };
  },
  useState: <T,>(init: T | (() => T)) => {
    const idx = reactState.cursor++;
    if (!(idx in reactState.slots)) {
      reactState.slots[idx] = typeof init === 'function' ? (init as () => T)() : init;
    }
    const setState = (next: T | ((prev: T) => T)) => {
      const prev = reactState.slots[idx] as T;
      const val = typeof next === 'function' ? (next as (p: T) => T)(prev) : next;
      if (!Object.is(prev, val)) {
        reactState.slots[idx] = val;
        reactState.scheduleRender?.();
      }
    };
    return [reactState.slots[idx] as T, setState] as const;
  },
  useMemo: <T,>(factory: () => T, deps: unknown[]) => {
    const idx = reactState.cursor++;
    const prev = reactState.slots[idx] as { value: T; deps: unknown[] } | undefined;
    if (prev && depsEqual(prev.deps, deps)) {
      return prev.value;
    }
    const value = factory();
    reactState.slots[idx] = { value, deps };
    return value;
  },
  useEffect: (effect: () => (() => void) | void, deps?: unknown[]) => {
    const idx = reactState.cursor++;
    const prevDeps = reactState.effectDeps.get(idx);
    if (!reactState.effectDeps.has(idx) || !depsEqual(prevDeps, deps)) {
      reactState.pendingEffects.push({ idx, effect, deps });
    }
  },
}));

vi.mock('../firebase', () => ({
  auth: {},
  db: { __mockDb: true },
  googleProvider: {},
}));

vi.mock('firebase/auth', () => ({
  getRedirectResult: vi.fn(async () => null),
  onAuthStateChanged: vi.fn(() => () => {}),
  signInWithPopup: vi.fn(),
  signInWithRedirect: vi.fn(),
  signOut: vi.fn(),
}));

vi.mock('firebase/firestore', () => ({
  collection: vi.fn((_db: unknown, ...segs: string[]) => ({ path: segs.join('/') })),
  doc: vi.fn((_db: unknown, ...segs: string[]) => ({ path: segs.join('/') })),
  getDoc: vi.fn(),
  getDocs: vi.fn(),
  onSnapshot: vi.fn((ref: { path: string }, arg2: unknown, arg3?: unknown) => {
    const onNext = (typeof arg2 === 'function' ? arg2 : arg3) as (snap: unknown) => void;
    snapshotListeners.set(ref.path, onNext);
    return () => {
      if (snapshotListeners.get(ref.path) === onNext) {
        snapshotListeners.delete(ref.path);
      }
    };
  }),
  serverTimestamp: vi.fn(),
  setDoc: vi.fn(async () => {}),
  updateDoc: vi.fn(async () => {}),
  writeBatch: vi.fn(),
}));

import { useActor, type AuthState } from '../auth/AuthProvider';
import { useRealtimeDriveSync } from './api';

function mountHarness<T>(renderFn: () => T) {
  let latest: T;
  let rendering = false;
  let dirty = false;

  const flushEffects = () => {
    const pending = reactState.pendingEffects.splice(0, reactState.pendingEffects.length);
    for (const item of pending) {
      const prevCleanup = reactState.effectCleanups.get(item.idx);
      if (typeof prevCleanup === 'function') prevCleanup();
      reactState.effectDeps.set(item.idx, item.deps);
      const nextCleanup = item.effect();
      reactState.effectCleanups.set(item.idx, nextCleanup);
    }
  };

  const render = () => {
    if (rendering) {
      dirty = true;
      return latest;
    }
    do {
      dirty = false;
      rendering = true;
      reactState.cursor = 0;
      reactState.pendingEffects = [];
      latest = renderFn();
      rendering = false;
      flushEffects();
    } while (dirty);
    return latest;
  };

  reactState.scheduleRender = () => {
    render();
  };

  render();

  return {
    rerender: () => render(),
    getCurrent: () => latest,
    unmount: () => {
      for (const cleanup of reactState.effectCleanups.values()) {
        if (typeof cleanup === 'function') cleanup();
      }
      reactState.effectCleanups.clear();
      reactState.effectDeps.clear();
    },
  };
}

describe('useActor & useRealtimeDriveSync reliability', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.useFakeTimers();
    reactState.slots = [];
    reactState.cursor = 0;
    reactState.pendingEffects = [];
    reactState.effectCleanups.clear();
    reactState.effectDeps.clear();
    reactState.scheduleRender = null;
    snapshotListeners.clear();
    fetchMock.mockClear();
    vi.stubGlobal('window', {
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    globalThis.fetch = originalFetch;
  });

  it('memoizes useActor() across re-renders when uid and name are unchanged', () => {
    const authValue: AuthState = {
      loading: false,
      user: { uid: 'u1', displayName: 'Nhan Vien A', email: 'a@example.com' } as AuthState['user'],
      profile: { uid: 'u1', email: 'a@example.com', displayName: 'Nhan Vien A', approved: true, mang: 1 },
      access: { kind: 'superadmin' },
      signIn: async () => {},
      signOut: async () => {},
    };
    reactState.contextValue = authValue;

    const harness = mountHarness(() => useActor());
    const first = harness.getCurrent();
    expect(first).toEqual({ uid: 'u1', name: 'Nhan Vien A' });

    // Parent re-render with fresh user/profile object references but identical uid & displayName
    reactState.contextValue = {
      ...authValue,
      user: { uid: 'u1', displayName: 'Nhan Vien A', email: 'a@example.com' } as AuthState['user'],
      profile: { ...authValue.profile! },
    };
    harness.rerender();
    expect(harness.getCurrent()).toBe(first);

    // Changing displayName returns a new actor object
    reactState.contextValue = {
      ...authValue,
      profile: { ...authValue.profile!, displayName: 'Admin B' },
    };
    harness.rerender();
    expect(harness.getCurrent()).not.toBe(first);
    expect(harness.getCurrent()).toEqual({ uid: 'u1', name: 'Admin B' });
    harness.unmount();
  });

  it('does not drop pending 1200ms sync when parent re-renders with a new actor object or schedulesLoading settles', async () => {
    let currentDate = '2026-11-10';
    let passFreshActorRef = false;
    reactState.contextValue = {
      loading: false,
      user: { uid: 'u1', displayName: 'Admin', email: 'admin@example.com' } as AuthState['user'],
      profile: { uid: 'u1', email: 'admin@example.com', displayName: 'Admin', approved: true, mang: 1 },
      access: { kind: 'superadmin' },
      signIn: async () => {},
      signOut: async () => {},
    } satisfies AuthState;

    const harness = mountHarness(() => {
      const memoActor = useActor();
      const actor = passFreshActorRef ? { ...memoActor } : memoActor;
      useRealtimeDriveSync(currentDate, actor);
      return actor;
    });

    // Initial snapshots arrive for 2026-11-10 (schedules settles after day & entries)
    snapshotListeners.get('days/2026-11-10')!({
      data: () => ({ counterRevenue: 100_000_000, closed: false }),
    });
    snapshotListeners.get('days/2026-11-10/entries')!({ docs: [] });
    snapshotListeners.get('settings/app')!({ data: () => ({ sheetsWebhookUrl: '' }) });
    // Still loading schedules -> no sync yet
    await vi.advanceTimersByTimeAsync(1500);
    expect(fetchMock).not.toHaveBeenCalled();

    // Schedules settle -> baseline captured, still 0 sync calls
    snapshotListeners.get('days/2026-11-10/schedules')!({ docs: [] });
    await vi.advanceTimersByTimeAsync(1500);
    expect(fetchMock).not.toHaveBeenCalled();

    // User edits counterRevenue -> starts 1200ms debounce timer
    snapshotListeners.get('days/2026-11-10')!({
      data: () => ({ counterRevenue: 200_000_000, closed: false }),
    });

    // At 300ms, parent re-renders (e.g. tab switch) with a brand-new actor object reference
    await vi.advanceTimersByTimeAsync(300);
    passFreshActorRef = true;
    harness.rerender();

    // Advance remaining 900ms -> sync MUST fire!
    await vi.advanceTimersByTimeAsync(950);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse((fetchMock.mock.calls[0] as unknown as [string, { body: string }])[1].body);
    expect(body.date).toBe('2026-11-10');
    expect(body.meta.counterRevenue).toBe(200_000_000);

    // Date switch where days/entries emit BEFORE schedules finishes loading -> 0 premature syncs
    currentDate = '2026-11-11';
    harness.rerender();
    snapshotListeners.get('days/2026-11-11')!({
      data: () => ({ counterRevenue: 50_000_000, closed: false }),
    });
    snapshotListeners.get('days/2026-11-11/entries')!({ docs: [] });
    await vi.advanceTimersByTimeAsync(1500);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Schedules settle for 2026-11-11 -> baseline captured without spurious sync
    snapshotListeners.get('days/2026-11-11/schedules')!({ docs: [] });
    await vi.advanceTimersByTimeAsync(1500);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    harness.unmount();
  });

  it('propagates split-revenue snapshots and equal-total re-split updates after 1200ms debounce', async () => {
    reactState.contextValue = {
      loading: false,
      user: { uid: 'u1', displayName: 'Admin', email: 'admin@example.com' } as AuthState['user'],
      profile: { uid: 'u1', email: 'admin@example.com', displayName: 'Admin', approved: true, mang: 1 },
      access: { kind: 'superadmin' },
      signIn: async () => {},
      signOut: async () => {},
    } satisfies AuthState;

    const harness = mountHarness(() => {
      const actor = useActor();
      useRealtimeDriveSync('2026-11-10', actor);
      return actor;
    });

    snapshotListeners.get('days/2026-11-10')!({
      data: () => ({
        mang1Revenue: 60_000_000,
        mang2Revenue: 0,
        mang3Revenue: 40_000_000,
        counterRevenue: 100_000_000,
        closed: false,
      }),
    });
    snapshotListeners.get('days/2026-11-10/entries')!({ docs: [] });
    snapshotListeners.get('days/2026-11-10/schedules')!({ docs: [] });
    snapshotListeners.get('settings/app')!({ data: () => ({ sheetsWebhookUrl: '' }) });

    await vi.advanceTimersByTimeAsync(1500);
    expect(fetchMock).not.toHaveBeenCalled();

    // Equal-total re-split (60M/40M -> 55M/45M, total unchanged at 100M) must still trigger sync
    snapshotListeners.get('days/2026-11-10')!({
      data: () => ({
        mang1Revenue: 55_000_000,
        mang2Revenue: 0,
        mang3Revenue: 45_000_000,
        counterRevenue: 100_000_000,
        closed: false,
      }),
    });

    await vi.advanceTimersByTimeAsync(1250);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse((fetchMock.mock.calls[0] as unknown as [string, { body: string }])[1].body);
    expect(body.date).toBe('2026-11-10');
    expect(body.meta.mang1Revenue).toBe(55_000_000);
    expect(body.meta.mang2Revenue).toBe(0);
    expect(body.meta.mang3Revenue).toBe(45_000_000);
    expect(body.meta.counterRevenue).toBe(100_000_000);

    harness.unmount();
  });
});
