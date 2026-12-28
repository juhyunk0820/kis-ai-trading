import type { EvaluationCapture } from './strategy.ts';
import type { PortfolioInput } from './evaluation-portfolio.ts';

export type Market = 'KR'|'US';
export type Side = 'buy'|'sell';
export type Kind = Side|'hold'|'market_hold'|'unselected'|'invalid';
export type EvaluationRun = {
  market:Market; day:string; marker:string; legacy:boolean; decidedAt:string|null;
  eventHash?:string|null;
  strategyVersion:number|null; strategyHash:string|null;
  call:EvaluationCapture['call']|null;
  holdReasons:{buy:string;sell:string}; invalidHolds:number;
  inputs: Array<Pick<EvaluationCapture['inputs'][number], 'ref'|'symbol'|'name'|'exchange'|'kind'|'side'|'reason'|'quantity'|'effectiveQuantity'|'candidateId'|'gate'|'blocked'|'evidence'|'price'>
    & Partial<EvaluationCapture['inputs'][number]> & {executionIssue?:string}>;
};
export type Execution = {
  candidateId:string; market:Market; day:string; symbol:string; side:Side;
  directed:boolean; status:string|null; receipt:boolean; quantity:number|null;
  filled:number; amount:number|null; basis:number|null; observedAt:string|null;
  observationRef?:string|null;
};
export type Bar = {market:Market;kind:'stock'|'index';symbol:string;day:string;revision:number;
  observedAt:string;sessionClose:string;open:number|null;close:number;adjustment:string;source:string};
export type EvaluationData = {
  runs: EvaluationRun[]; orders:Execution[]; prices:Bar[];
  other:{owner:number;rule:number;external:number};
};
export type CalendarDay = {day:string; open:string|null;close:string|null;unknown:boolean};
export type EvaluationInput = EvaluationData & {
  schema:1; mode:'fixture'|'paper'|'live'; asOf:string;
  calendar:Record<Market,CalendarDay[]>; portfolio:PortfolioInput;
};
