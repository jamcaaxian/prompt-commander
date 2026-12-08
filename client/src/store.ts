// 本地存储：名字、Agent 列表、模型 Key（只存在你自己的浏览器里）。

import { TEMPLATES, type AgentGraph, type ModelProfile } from "../../shared/nodes.ts";

const K = {
  name: "pc.name",
  agents: "pc.agents",
  selected: "pc.selectedAgent",
  profiles: "pc.profiles",
};

function load<T>(key: string, def: T): T {
  try {
    const v = localStorage.getItem(key);
    return v ? (JSON.parse(v) as T) : def;
  } catch {
    return def;
  }
}
function save(key: string, v: unknown): void {
  localStorage.setItem(key, JSON.stringify(v));
}

export interface SavedAgent {
  id: string;
  graph: AgentGraph;
  updatedAt: number;
  version: number;
}

export const store = {
  get name(): string {
    return load(K.name, "");
  },
  set name(v: string) {
    save(K.name, v);
  },
  agents(): SavedAgent[] {
    let list = load<SavedAgent[]>(K.agents, []);
    if (!list.length) {
      list = [{ id: `a${Date.now()}`, graph: TEMPLATES[0].make(), updatedAt: Date.now(), version: 1 }];
      save(K.agents, list);
    }
    return list;
  },
  saveAgent(a: SavedAgent): void {
    const list = this.agents().filter((x) => x.id !== a.id);
    list.unshift(a);
    save(K.agents, list);
  },
  deleteAgent(id: string): void {
    save(K.agents, this.agents().filter((x) => x.id !== id));
  },
  get selectedId(): string {
    return load(K.selected, "");
  },
  set selectedId(v: string) {
    save(K.selected, v);
  },
  selected(): SavedAgent {
    const list = this.agents();
    return list.find((a) => a.id === this.selectedId) ?? list[0];
  },
  profiles(): ModelProfile[] {
    return load<ModelProfile[]>(K.profiles, []);
  },
  saveProfiles(p: ModelProfile[]): void {
    save(K.profiles, p);
  },
};
