import type { AssetGroup } from "../src/asset-allocation-types";
export type AllocationRow={id:string;label:string;detail:string;amount:number|null;value:string;weight:string;color:string};
export function groupView(group:AssetGroup,compact?:boolean,backgroundColor?:string):{rows:AllocationRow[];svg:string|null;total:string;cashWeight:string;status:string|null};
