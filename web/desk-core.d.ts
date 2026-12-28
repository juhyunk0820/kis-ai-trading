export const groups:readonly (readonly [string,readonly string[]])[];
export const ownerIds:readonly string[];
export type Focus = {market:'KR'|'US';day:string;symbol?:string;name?:string;decisionRef?:string;orderId?:string;candidateId?:string;origin?:string;asOf?:string};
export function selectFocus(previous:Focus|null,next:Focus):Focus;
export function forSession(focus:Focus|null,market:Focus['market'],day:string):Focus;
export function inquiry(focus:Focus):{market:Focus['market'];day:string;symbol:string;decision?:string;asOf?:string};
