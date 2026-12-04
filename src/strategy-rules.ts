export class StrategyError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const fields = ['close', 'previousClose', 'changePct', 'absChangePct', 'volume', 'tradedValue', 'heldQty'] as const;
const operators = { gt: '>', gte: '>=', lt: '<', lte: '<=', eq: '=' } as const;
export type RuleField = typeof fields[number];
type RuleOperator = keyof typeof operators;
export type StrategyExtras = {
  ruleMatch: 'all' | 'any';
  rules: { field: RuleField; op: RuleOperator; value: number }[];
  considerations: string;
};

export function validateStrategyExtras(input: Record<string, unknown>): StrategyExtras {
  const { ruleMatch = 'all', rules = [], considerations = '' } = input;
  if (ruleMatch !== 'all' && ruleMatch !== 'any')
    throw new StrategyError(400, '추가 조건의 결합 방식을 선택하세요.');
  if (!Array.isArray(rules) || rules.length > 16)
    throw new StrategyError(400, '추가 조건은 최대 16개까지 설정할 수 있습니다.');
  if (typeof considerations !== 'string' || considerations.length > 2000 ||
      considerations.includes('\u0000') || !considerations.isWellFormed())
    throw new StrategyError(400, '개인 고려사항을 2,000자 이내의 텍스트로 입력하세요.');

  return { ruleMatch, considerations, rules: rules.map((rule, i) => {
    if (!rule || typeof rule !== 'object' || Array.isArray(rule) ||
        !fields.includes(rule.field) || typeof rule.op !== 'string' ||
        !Object.hasOwn(operators, rule.op) || typeof rule.value !== 'number' || !Number.isFinite(rule.value))
      throw new StrategyError(400, '추가 조건 ' + (i + 1) + '의 지표, 비교 방식, 숫자를 확인하세요.');
    return {field: rule.field, op: rule.op as RuleOperator, value: rule.value};
  }) };
}

// SQL expressions come exclusively from the shortlist query; every user number is a bound parameter.
export function buildStrategyPredicate(
  extras: StrategyExtras, expressions: Record<RuleField, string>, params: unknown[],
): string {
  if (!extras.rules.length) return 'TRUE';
  const predicates = extras.rules.map(rule => {
    const index = params.push(rule.value);
    return '(' + expressions[rule.field] + ') ' + operators[rule.op] + ' $' + index + '::numeric';
  });
  return '(' + predicates.join(extras.ruleMatch === 'all' ? ' AND ' : ' OR ') + ')';
}

export function strategyInstructions(prompt: string, considerations: string): string {
  return considerations.trim() ? prompt + '\n\n오너가 지정한 추가 고려사항\n' + considerations : prompt;
}
