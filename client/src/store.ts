// 全局状态：当前用户、大厅、房间。界面订阅变化重新渲染。

import type { ChatLine, RoomState, RoomSummary, UserSelf } from "../../shared/protocol.ts";

export interface AppState {
  user: UserSelf | null;
  rooms: RoomSummary[];
  online: number;
  room: RoomState | null;
  chat: ChatLine[];
  connected: boolean;
}

type Listener = (s: AppState, changed: keyof AppState) => void;

export const state: AppState = { user: null, rooms: [], online: 0, room: null, chat: [], connected: false };
const listeners = new Set<Listener>();

export function set<K extends keyof AppState>(key: K, value: AppState[K]): void {
  state[key] = value;
  for (const l of listeners) l(state, key);
}

export function subscribe(l: Listener): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}
