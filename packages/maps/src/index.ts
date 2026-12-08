export * from "./grid";
export * from "./mesh";
export * from "./research-facility";
export * from "./types";
export * from "./validate";

import { researchFacility } from "./research-facility";
import type { GameMap } from "./types";

/** 能玩的地图，按 id 查。 */
export const maps: Readonly<Record<string, GameMap>> = { [researchFacility.id]: researchFacility };
