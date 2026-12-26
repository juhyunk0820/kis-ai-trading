// AX 도구·카드 등록부. 각 기능 모듈은 자기 조회 도구(AxTool)와 작업 카드(AxAction)를 여기에 등록하고,
// 총괄 AI는 등록된 것만 쓴다. 그래서 새 기능을 붙여도 총괄 AI 쪽 코드는 바뀌지 않는다.
// 규칙: 도구와 카드는 화면(API)과 같은 서비스 함수를 부른다. 조회 도구는 아무것도 바꾸지 않는다.
// 무언가를 바꾸는 일은 모두 카드로 만들고, 오너가 카드 버튼을 눌러야 execute가 실행된다.
import type { Mode } from './config.ts';

/** JSON Schema subset the model and the validator both understand: an object of string, number, integer, boolean or string-array fields. */
export type FieldSchema =
  | { type: 'string'; description?: string; enum?: readonly string[]; maxLength?: number; pattern?: string }
  | { type: 'number' | 'integer'; description?: string; minimum?: number; maximum?: number }
  | { type: 'boolean'; description?: string }
  | { type: 'array'; description?: string; items: { type: 'string'; enum?: readonly string[] }; maxItems?: number };
export type InputSchema = { type: 'object'; properties: Record<string, FieldSchema>; required?: readonly string[]; additionalProperties: false };

export type AxContext = {
  mode: Mode;
  /** true for the owner session. Viewer (demo) sessions only get tools without ownerOnly. */
  owner: boolean;
  /** Set by the supervisor for an authenticated owner's interactive turn only. */
  ownerChat?: boolean;
  strictReplay?: boolean;
  now: () => Date;
};
export type AxTool<I = Record<string, unknown>> = {
  /** snake_case, `영역_동작` (e.g. events_recent, signals_today, data_coverage). Model tool names cannot hold dots. */
  name: string;
  /** One or two Korean sentences: what it returns and when to call it. The model reads this to choose. */
  description: string;
  input: InputSchema;
  ownerOnly?: boolean;
  /** This excludes both delegated MCP clients and background reports. */
  ownerChatOnly?: boolean;
  run(input: I, ctx: AxContext): Promise<unknown>;
};
export type AxCard = {
  title: string;
  /** Lines the owner reads before pressing the button. Say what will change and what will not. */
  description: string;
  confirmLabel: string;
  /** Seconds the card stays valid. Default 600; money-moving cards should be short (90). */
  expiresSec?: number;
  /** Values fixed when the card was drafted (the settings version it was drafted against, a resolved order), handed to execute as input.pin. */
  pin?: unknown;
};
export type AxAction<I = Record<string, unknown>> = {
  name: string;
  description: string;
  input: InputSchema;
  /** A card that sends or approves an order, or widens what autonomous orders may do. On a live account it asks for the owner's password inside the card. */
  moneyMoving: boolean;
  /** Builds the card from the input, or returns a sentence when it cannot (nothing is stored then). Must not change anything. */
  draft(input: I, ctx: AxContext): Promise<AxCard | string>;
  /** Runs after the owner pressed the card's button, with the card's pin if it had one. Returns the result sentence; throw AxActionError for an expected refusal. */
  execute(input: I & { pin?: any }, ctx: AxContext & { cardId: string }): Promise<string>;
};
export class AxActionError extends Error {}

const namePattern = /^[a-z]+(?:_[a-z0-9]+)+$/;
const tools = new Map<string, AxTool<any>>();
const actions = new Map<string, AxAction<any>>();

function checkName(kind: string, name: string, taken: Map<string, unknown>) {
  if (!namePattern.test(name) || name.length > 64) throw new Error(kind + ' 이름은 영역_동작 형식이어야 합니다: ' + name);
  if (taken.has(name)) throw new Error(kind + ' 이름이 이미 등록되어 있습니다: ' + name);
}
export function registerTools(...list: AxTool<any>[]) {
  for (const t of list) { checkName('도구', t.name, tools); tools.set(t.name, t); }
}
export function registerActions(...list: AxAction<any>[]) {
  for (const a of list) { checkName('카드', a.name, actions); actions.set(a.name, a); }
}
type ToolAccess = Pick<AxContext, 'owner' | 'ownerChat'>;
function canRead(tool: AxTool<any>, ctx: ToolAccess) {
  return tool.ownerChatOnly ? ctx.owner && ctx.ownerChat === true : ctx.owner || !tool.ownerOnly;
}
export function axTools(ctx: ToolAccess) {
  return [...tools.values()].filter((t) => canRead(t, ctx));
}
export const axTool = (name: string) => tools.get(name);
export const axActions = () => [...actions.values()];
export const axAction = (name: string) => actions.get(name);

/** Returns the cleaned input, or a sentence saying what is wrong. Unknown fields are refused. */
export function checkInput(schema: InputSchema, raw: unknown): Record<string, unknown> | string {
  if (raw === undefined || raw === null) raw = {};
  if (typeof raw !== 'object' || Array.isArray(raw)) return '입력은 객체여야 합니다.';
  const input = raw as Record<string, unknown>;
  for (const key of Object.keys(input)) if (!Object.hasOwn(schema.properties, key)) return '알 수 없는 입력: ' + key;
  for (const key of schema.required ?? []) if (input[key] === undefined || input[key] === null) return '필요한 입력: ' + key;
  const out: Record<string, unknown> = {};
  for (const [key, f] of Object.entries(schema.properties)) {
    const v = input[key];
    if (v === undefined || v === null) continue;
    if (f.type === 'string') {
      if (typeof v !== 'string') return key + '은 문자열이어야 합니다.';
      if (f.enum && !f.enum.includes(v)) return key + ' 값은 ' + f.enum.join(', ') + ' 중 하나여야 합니다.';
      if (v.length > (f.maxLength ?? 500)) return key + '이 너무 깁니다.';
      if (f.pattern && !new RegExp(f.pattern, 'u').test(v)) return key + ' 형식이 올바르지 않습니다.';
    } else if (f.type === 'number' || f.type === 'integer') {
      if (typeof v !== 'number' || !Number.isFinite(v) || (f.type === 'integer' && !Number.isInteger(v))) return key + '은 ' + (f.type === 'integer' ? '정수' : '숫자') + '여야 합니다.';
      if ((f.minimum !== undefined && v < f.minimum) || (f.maximum !== undefined && v > f.maximum)) return key + ' 값이 범위를 벗어났습니다.';
    } else if (f.type === 'boolean') {
      if (typeof v !== 'boolean') return key + '은 true 또는 false여야 합니다.';
    } else if (f.type === 'array') {
      if (!Array.isArray(v) || v.length > (f.maxItems ?? 20) || v.some((x) => typeof x !== 'string' || (f.items.enum && !f.items.enum.includes(x))))
        return key + '은 허용된 문자열 목록이어야 합니다.';
    }
    out[key] = v;
  }
  return out;
}

/** Adds refs and links to a tool's result (set by the data understanding layer, src/semantic/shape.ts). Must not drop or change values. */
type ResultShaper = (tool: string, result: unknown) => unknown;
let shaper: ResultShaper = (_t, r) => r;
export function setResultShaper(fn: ResultShaper) { shaper = fn; }

/** Runs a read tool for the supervisor AI. Errors come back as {error} so the model can say what failed. */
export async function runTool(name: string, raw: unknown, ctx: AxContext): Promise<unknown> {
  const tool = tools.get(name);
  if (!tool || !canRead(tool, ctx)) return { error: '사용할 수 없는 도구입니다: ' + name };
  const input = checkInput(tool.input, raw);
  if (typeof input === 'string') return { error: input };
  return shaper(name, await tool.run(input, ctx));
}

/** The tool list in the shape model APIs take (name, description, JSON Schema parameters). */
export function toolSpecs(ctx: ToolAccess) {
  return axTools(ctx).map((t) => ({ name: t.name, description: t.description, parameters: t.input }));
}
