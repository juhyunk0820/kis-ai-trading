export type Interval = "1m"|"5m"|"15m"|"1h"|"1d"|"1w"|"1mo"|"1y";
export type Bar = {at:string;open:number|null;high:number|null;low:number|null;close:number;volume:number|null};
export type ChartPage = {interval:Interval;bars:Bar[];nextBefore:string|null;notice:string|null;source:string;asOf:string};
export type ChartState = {interval:Interval;page:ChartPage|null;loading:boolean;error:string;older:boolean;newer:boolean};
export const intervals:Record<Interval,string>;
export const minutes:Partial<Record<Interval,number>>;
export function timeLabel(at:string,interval:Interval,market:string,full?:boolean):string;
export function plot(bars:Bar[],width:number,height:number,selected:number|null):null|{svg:string;guides:{y:number;label:string}[];high:number;low:number;index:number;hasCandles:boolean;hasCloses:boolean};
export function createPager(load:(interval:Interval,before:string|null)=>Promise<ChartPage>,onChange:(s:ChartState)=>void):{
  state:()=>ChartState;select:(interval:Interval)=>void;latest:()=>void;older:()=>void;newer:()=>void;retry:()=>void;dispose:()=>void;
};
export type Book = {asks:{level:number;price:number;quantity:number|null}[];bids:{level:number;price:number;quantity:number|null}[];notice:string|null;asOf:string|null;source?:string;refreshAfterMs?:number};
export function watchBook(read:()=>Promise<Book>,publish:(book:Book|null,error:string)=>void,isOpen:()=>boolean|undefined):{active:(v:boolean)=>void;refresh:()=>Promise<void>;dispose:()=>void};
